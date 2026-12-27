// Resume policy and stuck detection (spec §4.4 steps 6 and 7, §10): the tick decides which halted stories are due to
// run again (a retryable halt by backoff; any other once the board's answer moved, because a person acted; a budget
// halt when the ISO week rolled) and which running locks are stuck. Pure over the files; the work plane runs what is due.
import type { Automation } from '../../shared/automation';
import { ROOT, shortOf } from '../../shared/io';
import { decidedOk, loadLedger, openOutput } from '../../modules/publishing';
import { boardNext, loadDecisions } from '../production';
import { type Halt, type JournalEntry, appendJournal, clearHalt, isWaiting, readJournal, writeHalt } from './journal';
import { readLock, release } from './lock';
import { alive as pidAlive, killTree } from './proc';
import { type DueResume, isoWeek, updateSchedule } from './schedule';
import { type StatusRow, statusOf } from './status';
import { isFixtureTopic } from '../../config/site';
import { standingBlock } from './agent-block';

const RETRYABLE_ERROR = /No audio was received|truncated|ECONN|ETIMEDOUT|Session closed|bringToFront/;

/** A halt the tick may clear on its own, by backoff: a hung step, a stale lock, a step that failed on a transient. */
export function retryable(h: Pick<Halt, 'kind' | 'why'> & { retryable?: boolean }): boolean {
  if (h.kind === 'retries-spent') return false; // the retries are over: a person's, whatever flag the halt carried
  if (h.retryable) return true;
  if (h.kind === 'timeout' || h.kind === 'lock-stale') return true;
  return h.kind === 'step-failed' && RETRYABLE_ERROR.test(h.why);
}

/** How many times the story was resumed into the same kind of halt: every failed resume rewrites the halt with a new
 *  `at`, so the count runs from the last finish, or the last halt of another kind, to now. A halt that waited for a
 *  usage limit's reset (its line carries `notBefore`) starts the count again, and the resume after it is not counted:
 *  waiting for a reset is no retry. */
export function resumesSince(dir: string, h: Pick<Halt, 'kind'>): number {
  let n = 0;
  let afterReset = false;
  for (const e of readJournal(dir)) {
    if (e.kind === 'finish') {
      n = 0;
      afterReset = false;
    } else if (e.kind === 'halt') {
      if (e.step !== h.kind || e.notBefore) n = 0;
      afterReset = !!e.notBefore;
    } else if (e.kind === 'resume' && !afterReset) n++;
  }
  return n;
}

/** Waiting on limits has one bound: past it the halt is a person's. */
const WAIT_BOUND_HOURS = 12;
/** When the story began waiting on the machine's condition, in a row, or null: the first halt line with a waiting
 *  cause after the last finish, the last halt line without one, and the last prompt that did not end on one. */
function waitingSince(entries: JournalEntry[]): string | null {
  let since: string | null = null;
  for (const e of entries) {
    if (e.kind === 'finish') since = null;
    else if (e.kind === 'halt') since = isWaiting(e.cause) ? (since ?? e.at) : null;
    else if (e.kind === 'prompt' && !isWaiting(e.cause)) since = null;
  }
  return since;
}

/** The next automatic retry of a retryable halt: a usage limit's `notBefore`, else by the configured backoff; null for
 *  a person's halt, or retries spent. */
export function nextRetry(a: Automation, dir: string, h: Halt): string | null {
  if (!retryable(h)) return null;
  if (h.notBefore) return h.notBefore;
  const attempt = resumesSince(dir, h);
  const backoff = a.runs.retryBackoffMinutes;
  if (attempt >= backoff.length) return null;
  return new Date(Date.parse(h.at) + backoff[attempt] * 60_000).toISOString();
}

/** When the output this story id names went live, or null when it is not live now: the main output, or a Short's own.
 *  Reads the ledger only, so a story the board cannot read still answers. */
export function publishedAt(topic: string, storyId: string, root = ROOT): string | null {
  const short = shortOf(storyId);
  const parent = short?.parent ?? storyId;
  const ledger = loadLedger(topic, parent, root);
  const output = short ? `short:${short.slug}` : undefined;
  if (!ledger || (output && !ledger.outputs[output])) return null;
  const o = openOutput(topic, parent, { root, ...(output && { output }) });
  return o.state.live ? (o.out.events.findLast((e) => e.type === 'published')?.at ?? null) : null;
}

/** The main output as the launch reads it: its state, and the person's `decided ok` when the video is approved and
 *  not yet public (plan B: the page is deployed on the decision, the tick goes live after the probe). */
export function releaseOf(topic: string, storyId: string, root = ROOT) {
  const main = openOutput(topic, storyId, { root });
  const decided = !main.state.live && main.state.status === 'approved' ? decidedOk(main.out) : null;
  return { main, decided };
}

/** When a person decided `ok` on the story's approved, not yet public video (the page goes up first, plan B), or
 *  null. A Short's id answers null: its decision is its parent's. */
export function decidedAt(topic: string, storyId: string, root = ROOT): string | null {
  if (shortOf(storyId) || !loadLedger(topic, storyId, root)) return null;
  return releaseOf(topic, storyId, root).decided?.at ?? null;
}

/** Settles what still asks a person about a release already live: an `awaiting-person` halt older than the output's
 *  publication, on a story the board calls published. The journal keeps the halt whole; its queued resume goes. Any
 *  other halt stays: a needs-person on a live video is a person's. `only` limits it to one story and its Shorts. */
export function settleFinished(
  root = ROOT,
  deps: ResumeDeps & { by: string; only?: { topic: string; storyId: string } },
): string[] {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? boardNext;
  const at = new Date(now()).toISOString();
  const settled: string[] = [];
  for (const r of deps.rows ?? statusOf(root, deps.alive)) {
    const h = r.halt;
    if (r.state !== 'halted' || h?.kind !== 'awaiting-person' || isFixtureTopic(r.topic)) continue;
    const { only } = deps;
    if (only && (r.topic !== only.topic || !`${r.storyId}/`.startsWith(`${only.storyId}/`))) continue;
    // published, or decided ok (plan B: the decision answers the request the halt asked about; the launch then
    // deploys the page and the tick goes live, and launchJobs starts nothing while a person's halt stands)
    const live = publishedAt(r.topic, r.storyId, root);
    const decided = live ? null : decidedAt(r.topic, r.storyId, root);
    // the decision answers the release request; the article pass's halt (a correction that keeps failing) asks
    // about something else and stays
    if (decided && h.stage === 'article') continue;
    const since = live ?? decided;
    if (!since || h.at >= since) continue;
    if (live && ask(r.topic, r.storyId, root).halt?.kind !== 'published') continue;
    clearHalt(r.dir);
    appendJournal(r.dir, {
      at,
      runId: 'settle',
      stage: h.stage,
      next: h.board.next,
      step: 'settle',
      kind: 'do',
      attempt: 0,
      error: `settled by ${deps.by}: ${h.kind} from ${h.at}, ${live ? `live since ${live}` : `decided ok at ${decided}`}: ${h.why}`,
    });
    updateSchedule(root, (s) => ({
      ...s,
      due: (s.due ?? []).filter((d) => !(d.topic === r.topic && d.storyId === r.storyId)),
    }));
    settled.push(`${r.topic}/${r.storyId}`);
  }
  return settled;
}

/** The board's answer for one story, as the resume logic reads it (`boardNext`, or a test's). */
export type Ask = (
  topic: string,
  storyId: string,
  root: string,
) => { stage: string; next: string; halt?: { kind: string } | null };

export interface ResumeDeps {
  now?: () => number;
  ask?: Ask;
  rows?: StatusRow[];
  alive?: (pid: number) => boolean;
}

/** The halted stories due to run again, and the `retries-spent` rewrites the tick makes on the way. A topic run (the
 *  row `research`) is never a story resume: it comes back as a topic job (`topicJobs` in work.ts) or waits for a person;
 *  only its `retries-spent` rewrite happens here. */
export function dueResumes(a: Automation, root = ROOT, deps: ResumeDeps = {}): DueResume[] {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? boardNext;
  const rows = deps.rows ?? statusOf(root, deps.alive);
  const at = new Date(now()).toISOString();
  const due: DueResume[] = [];
  const decisions = loadDecisions(root);
  const blocked = standingBlock(root, now()) !== null;
  for (const r of rows) {
    if (r.state !== 'halted' || !r.halt) continue;
    if (isFixtureTopic(r.topic)) continue; // the fixture is excluded from every automatic selection (spec 5.8)
    if (decisions[`${r.topic}/${r.storyId}`]?.decision === 'parked') continue; // a person said leave it alone
    const h = r.halt;
    const topicRun = r.storyId === 'research';
    if (h.kind === 'agent-blocked') {
      // the machine-wide block's, not the story's: due once it lifts
      if (!blocked && !topicRun) due.push({ topic: r.topic, storyId: r.storyId, why: 'unblocked', at });
      continue;
    }
    if (retryable(h)) {
      // written once, without the retryable flag or a resume time: one halt key, one mail, a date that stays put
      const spent = (why: string, text: string) => {
        const rest = { ...h };
        delete rest.retryable;
        delete rest.notBefore;
        writeHalt(r.dir, { ...rest, kind: 'retries-spent', why, unblock: { kind: 'fix', text }, at });
      };
      const since = isWaiting(h.cause) ? waitingSince(readJournal(r.dir)) : null;
      const waited = since ? now() - Date.parse(since) : 0;
      if (since && waited >= WAIT_BOUND_HOURS * 3_600_000) {
        spent(
          `waited ${Math.floor(waited / 3_600_000)} hours in a row (since ${since}) on ${h.cause!.cause}: ${h.why}`,
          `${h.unblock.text} (once the account can run agents again)`,
        );
        continue;
      }
      if (h.notBefore) {
        // a usage limit's reset: not before it, and its resumes spend no backoff
        if (!topicRun && now() >= Date.parse(h.notBefore))
          due.push({ topic: r.topic, storyId: r.storyId, why: 'backoff', at });
        continue;
      }
      const attempt = resumesSince(r.dir, h);
      const backoff = a.runs.retryBackoffMinutes;
      if (attempt >= backoff.length) {
        spent(`${backoff.length} retries did not clear: ${h.why}`, `${h.unblock.text} (after reading the step log)`);
        continue;
      }
      if (!topicRun && now() - Date.parse(h.at) >= backoff[attempt] * 60_000)
        due.push({ topic: r.topic, storyId: r.storyId, why: 'backoff', at });
      continue;
    }
    if (topicRun) continue;
    if (h.kind === 'budget') {
      if (isoWeek(now()) > isoWeek(Date.parse(h.at)))
        due.push({ topic: r.topic, storyId: r.storyId, why: 'week-rolled', at });
      continue;
    }
    const b = ask(r.topic, r.storyId, root);
    if (b.stage !== h.board.stage || b.next !== h.board.next)
      due.push({ topic: r.topic, storyId: r.storyId, why: 'moved', at });
  }
  return due;
}

export interface StuckDeps {
  now?: () => number;
  ask?: Ask;
  rows?: StatusRow[];
  alive?: (pid: number) => boolean;
  kill?: (pid: number) => void;
}

/** A halt older than `stuckAfterMinutes` that is not retryable and whose board answer has not moved; a running lock
 *  whose journal has been silent that long is killed through its pid and halted `timeout`. Returns what is stuck. */
export function stuckRows(
  a: Automation,
  root = ROOT,
  deps: StuckDeps = {},
): { stuck: StatusRow[]; killed: StatusRow[] } {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? boardNext;
  const alive = deps.alive ?? pidAlive;
  const kill = deps.kill ?? killTree;
  const rows = deps.rows ?? statusOf(root, alive);
  const limit = a.runs.stuckAfterMinutes * 60_000;
  const stuck: StatusRow[] = [];
  const killed: StatusRow[] = [];
  for (const r of rows) {
    if (
      r.state === 'halted' &&
      r.halt &&
      r.halt.kind !== 'agent-blocked' &&
      !retryable(r.halt) &&
      now() - Date.parse(r.halt.at) >= limit
    ) {
      const b = ask(r.topic, r.storyId, root);
      if (b.stage === r.halt.board.stage && b.next === r.halt.board.next) stuck.push(r);
    }
    if (r.state === 'running') {
      const last = readJournal(r.dir).at(-1);
      const silent = last ? now() - Date.parse(last.at) : now() - Date.parse(r.since ?? new Date(now()).toISOString());
      const lock = readLock(r.dir);
      // a live runner heartbeats every minute and its own step timeouts outlast stuckAfterMinutes: only a stale
      // heartbeat (the runner frozen or gone) with a silent journal is stuck; an unreadable heartbeat counts as stale
      const beat = lock ? now() - Date.parse(lock.heartbeatAt) : 0;
      const staleBeat = !(beat < a.runs.lockStaleMinutes * 60_000);
      if (silent >= limit && staleBeat && lock) {
        kill(lock.pid);
        release(r.dir, lock); // the dead run's lock: the halt shows at once and the story is free for a resume
        writeHalt(r.dir, {
          kind: 'timeout',
          stage: r.step ?? 'unknown',
          why: `no journal entry for ${Math.round(silent / 60_000)} minutes at ${r.step ?? 'an unknown step'}; the run was killed (pid ${lock.pid})`,
          unblock: { kind: 'run', text: `npm run run -- story ${r.topic} ${r.storyId}` },
          at: new Date(now()).toISOString(),
          runId: lock.runId,
          board: { stage: r.step ?? '', next: '' },
        });
        killed.push(r);
      }
    }
  }
  return { stuck, killed };
}
