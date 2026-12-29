// One run per story: a lock file with the owner's pid, its process start and a heartbeat. Live while that process is
// (whatever the heartbeat age: a render can go quiet for an hour): the pid alive and, when the lock records
// `processStartedAt`, the OS start time of that pid within 10 s before to 60 s after it (`sameProcess` in proc.ts;
// Windows reuses pids). A lookup that cannot answer counts as alive. A dead owner's lock is taken over and the caller
// journals it.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, unlinkSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readJson, scriptDir, scriptDirs, writeJsonAtomic } from '../../shared/io';
import { alive as pidAlive, ownStartMs, processStartMs, sameProcess } from './proc';

const LOCK = 'lock.json';
const RUN_DIR = 'run';

export interface Lock {
  runId: string;
  pid: number;
  host: string;
  startedAt: string;
  /** When the owner's process started (ISO, the real clock), so a reused pid is told apart; absent on older locks. */
  processStartedAt?: string;
  heartbeatAt: string;
  command: string;
  /** The child or agent running now, so a takeover can kill it (Windows children outlive a killed parent). */
  childPid?: number;
  childStep?: string;
  /** When the child or agent running now started (the live view's elapsed time). */
  childAt?: string;
  /** The files the holder's verb is writing now and commits itself as it returns (the tick's `committing`): until
   *  then they are dirty by a legitimate hand, and a run's tree guard leaves them alone (`tickWriting`). */
  writing?: string[];
}

/** The tick's lock folder, under `.automation/`. */
export const TICK_LOCK = 'tick';

type Alive = (pid: number) => boolean;
type StartTime = (pid: number) => number | null;

/** Whether a lock's owner still runs. The injection rule: the pid check is `alive` or the real one; the start-time
 *  lookup is `startTime` when given, else the real OS lookup when `alive` is not injected, else none (pid alone). */
const live = (l: Lock, alive?: Alive, startTime?: StartTime): boolean =>
  sameProcess(l.pid, l.processStartedAt, alive ?? pidAlive, startTime ?? (alive === undefined ? processStartMs : null));

export const readLock = (dir: string): Lock | null => readJson<Lock>(join(dir, LOCK));

/** Whether a live process holds the lock in `dir` now. */
export const lockHeld = (dir: string): boolean => {
  const l = readLock(dir);
  return !!l && live(l);
};

/** Takes the lock for `command`, or reports the live lock that holds it. A lock whose pid is dead is taken over. */
export function acquire(
  dir: string,
  command: string,
  opts: {
    staleMinutes?: number;
    now?: () => number;
    alive?: (pid: number) => boolean;
    startTime?: (pid: number) => number | null;
    pid?: number;
    /** Test hook: runs between the read and the exclusive create. */
    onBeforeWrite?: () => void;
  } = {},
): { lock: Lock; tookOver: Lock | null } | { held: Lock } {
  const now = new Date((opts.now ?? Date.now)()).toISOString();
  const path = join(dir, LOCK);
  mkdirSync(dir, { recursive: true });
  // read, then create exclusively (O_EXCL): a lock that appears in between wins, whoever holds it
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = readLock(dir);
    if (current && live(current, opts.alive, opts.startTime)) return { held: current };
    opts.onBeforeWrite?.();
    const pid = opts.pid ?? process.pid;
    const lock: Lock = {
      runId: randomUUID().slice(0, 8),
      pid,
      host: hostname(),
      startedAt: now,
      ...(pid === process.pid ? { processStartedAt: new Date(ownStartMs()).toISOString() } : {}),
      heartbeatAt: now,
      command,
    };
    if (current) {
      try {
        unlinkSync(path); // the dead owner's file
      } catch {
        /* gone already */
      }
    }
    try {
      const fd = openSync(path, 'wx');
      writeSync(fd, JSON.stringify(lock, null, 1) + '\n');
      closeSync(fd);
      return { lock, tookOver: current };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      // someone else created it between our read and our write: read again
    }
  }
  const held = readLock(dir);
  if (held) return { held };
  throw new Error(`could not take the lock in ${dir}`);
}

/** Records the child or agent that runs now (only the owner may). */
export function setChild(dir: string, lock: Lock, childPid: number | null, childStep?: string): void {
  const current = readLock(dir);
  if (current?.runId !== lock.runId) return;
  writeJsonAtomic(join(dir, LOCK), {
    ...current,
    childPid: childPid ?? undefined,
    childStep: childPid === null ? undefined : (childStep ?? current.childStep),
    childAt: childPid === null ? undefined : (current.childAt ?? new Date().toISOString()),
  });
}

/** Records the files the owner's verb is writing now, or none (only the owner may). */
export function setWriting(dir: string, lock: Lock, files: string[] | null): void {
  const current = readLock(dir);
  if (current?.runId !== lock.runId) return;
  writeJsonAtomic(join(dir, LOCK), { ...current, writing: files ?? undefined });
}

/** What a live tick's verb is writing and will commit itself (repo-relative, as `ownedFiles` names them); nothing
 *  when no tick runs, it is between verbs, or it died. */
export const tickWriting = (root: string, alive?: Alive, startTime?: StartTime): string[] => {
  const l = readLock(join(root, '.automation', TICK_LOCK));
  return l && live(l, alive, startTime) ? (l.writing ?? []) : [];
};

export function heartbeat(dir: string, lock: Lock, now: () => number = Date.now): void {
  const current = readLock(dir);
  if (current?.runId !== lock.runId) return;
  writeJsonAtomic(join(dir, LOCK), { ...current, heartbeatAt: new Date(now()).toISOString() });
}

/** Every story folder under `root` whose lock belongs to a live process, as `<topic>/<slug>` dir paths. */
export function aliveLocks(root: string, alive?: Alive, startTime?: StartTime): string[] {
  return scriptDirs(root)
    .map((d) => join(d.dir, RUN_DIR))
    .filter((dir) => {
      const l = readLock(dir);
      return l !== null && live(l, alive, startTime);
    });
}

/** A run of the story, or of one of its Shorts, is live. The tick leaves that story's ledger alone until it ends: a
 *  write now would land inside an agent step (the tree guard reverted one on 2026-11-03) or beside the run's own
 *  publish verbs on the one unlocked ledger. */
export function storyRunLive(
  root: string,
  topic: string,
  storyId: string,
  alive?: Alive,
  startTime?: StartTime,
): boolean {
  // the story's own run folder and each of its Shorts' (aliveLocks reads the story folders only)
  const dir = scriptDir(topic, storyId, root);
  const shorts = join(dir, 'shorts');
  const runs = [dir, ...(existsSync(shorts) ? readdirSync(shorts).map((s) => join(shorts, s)) : [])];
  return runs.some((d) => {
    const l = readLock(join(d, RUN_DIR));
    return l !== null && live(l, alive, startTime);
  });
}

/** Only the owner removes its lock. */
export function release(dir: string, lock: Lock): void {
  const p = join(dir, LOCK);
  if (existsSync(p) && readLock(dir)?.runId === lock.runId) unlinkSync(p);
}
