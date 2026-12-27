import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  acquire,
  aliveLocks,
  heartbeat,
  readLock,
  release,
  setChild,
  storyRunLive,
  tickWriting,
} from '../../src/orchestration/run/lock';
import { ownStartMs, processStartMs, sameProcess } from '../../src/orchestration/run/proc';

const tmp = mkdtempSync(join(tmpdir(), 'vk-lock-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const dir = (n: string) => join(tmp, n);

describe('story lock', () => {
  it('a second acquire on a live lock is held', () => {
    const d = dir('a');
    const a = acquire(d, 'x', { alive: () => true });
    expect('lock' in a).toBe(true);
    const b = acquire(d, 'y', { alive: () => true });
    expect('held' in b && b.held.command).toBe('x');
  });
  it('a live pid with an old heartbeat is still held (a long render)', () => {
    const d = dir('b');
    acquire(d, 'x', { alive: () => true, now: () => 0 });
    const b = acquire(d, 'y', { alive: () => true, now: () => 60 * 60_000, staleMinutes: 10 });
    expect('held' in b).toBe(true);
  });
  it('a dead pid is taken over, whatever the heartbeat age, and the caller sees whose it was', () => {
    const d = dir('c');
    acquire(d, 'x', { alive: () => true });
    const r = acquire(d, 'y', { alive: () => false });
    expect('tookOver' in r && r.tookOver?.command).toBe('x');
    expect(readLock(d)?.command).toBe('y');
  });
  it('heartbeat moves heartbeatAt and keeps the rest', () => {
    const d = dir('d');
    const a = acquire(d, 'x', { now: () => 1000 });
    if (!('lock' in a)) throw new Error('not acquired');
    heartbeat(d, a.lock, () => 5000);
    expect(readLock(d)?.heartbeatAt).toBe(new Date(5000).toISOString());
    expect(readLock(d)?.runId).toBe(a.lock.runId);
  });
  it('the lock file is created exclusively: a file that appears between the read and the write wins', () => {
    const d = dir('x');
    // a lock written by another process with a live pid, after this process read "no lock"
    let reads = 0;
    const r = acquire(d, 'late', {
      alive: () => true,
      onBeforeWrite: () => {
        if (reads++ === 0)
          writeFileSync(
            join(d, 'lock.json'),
            JSON.stringify({
              runId: 'first',
              pid: process.pid,
              host: 'h',
              startedAt: 'x',
              heartbeatAt: 'x',
              command: 'first',
            }),
          );
      },
    });
    expect('held' in r && r.held.runId).toBe('first');
  });
  it('setChild records the running child and a takeover hands it back to be killed', () => {
    const d = dir('y');
    const a = acquire(d, 'x', { alive: () => true });
    if (!('lock' in a)) throw new Error('not acquired');
    setChild(d, a.lock, 4242, 'agent: storyboard.md');
    expect(readLock(d)?.childPid).toBe(4242);
    expect(readLock(d)?.childStep).toBe('agent: storyboard.md');
    const r = acquire(d, 'y', { alive: () => false });
    expect('tookOver' in r && r.tookOver?.childPid).toBe(4242);
  });
  it('release by another runId is a no-op; the owner removes it', () => {
    const d = dir('e');
    const a = acquire(d, 'x');
    if (!('lock' in a)) throw new Error('not acquired');
    release(d, { ...a.lock, runId: 'someone-else' });
    expect(existsSync(join(d, 'lock.json'))).toBe(true);
    release(d, a.lock);
    expect(existsSync(join(d, 'lock.json'))).toBe(false);
  });
});

describe('a lock is live only while the process that took it is', () => {
  const R = Date.parse('2026-12-01T00:00:00.000Z');
  const FOREIGN = 999_999; // never this process; the pid check is injected
  const yes = () => true;

  // a repo-shaped root with one story's run lock and the tick's lock, all held by FOREIGN started at R
  // (`processStartedAt` null: a lock written before the field existed)
  const repo = (n: string, processStartedAt: string | null = new Date(R).toISOString()) => {
    const root = dir(n);
    const lock = {
      runId: 'old',
      pid: FOREIGN,
      host: 'h',
      startedAt: 's',
      heartbeatAt: 's',
      command: 'old',
      writing: ['f'],
    };
    const body = JSON.stringify(processStartedAt === null ? lock : { ...lock, processStartedAt });
    const run = join(root, 'topics', 't', 'scripts', 's1', 'run');
    const tick = join(root, '.automation', 'tick');
    mkdirSync(run, { recursive: true });
    mkdirSync(tick, { recursive: true });
    writeFileSync(join(run, '..', 'script.json'), '{}'); // scriptDirs lists a story folder by its script
    writeFileSync(join(run, 'lock.json'), body);
    writeFileSync(join(tick, 'lock.json'), body);
    return { root, run };
  };

  it('acquire records the real process start even when now is injected; startedAt keeps the injected time', () => {
    const d = dir('ps1');
    acquire(d, 'x', { now: () => 0 });
    const l = readLock(d);
    expect(l?.startedAt).toBe(new Date(0).toISOString());
    expect(Math.abs(Date.parse(l?.processStartedAt ?? '') - ownStartMs())).toBeLessThan(5000);
  });

  it('the window runs from 10 s before to 60 s after the recorded start', () => {
    const at = (ms: number) => sameProcess(FOREIGN, new Date(R).toISOString(), yes, () => ms);
    expect(at(R - 10_000)).toBe(true);
    expect(at(R + 60_000)).toBe(true);
    expect(at(R - 10_001)).toBe(false);
    expect(at(R + 60_001)).toBe(false);
  });

  it('a reused pid (alive, wrong start time) is taken over', () => {
    const { root, run } = repo('reused');
    const wrong = () => R + 3_600_000;
    expect(aliveLocks(root, yes, wrong)).toEqual([]);
    expect(storyRunLive(root, 't', 's1', yes, wrong)).toBe(false);
    expect(tickWriting(root, yes, wrong)).toEqual([]);
    const r = acquire(run, 'new', { alive: yes, startTime: wrong });
    expect('tookOver' in r && r.tookOver?.runId).toBe('old');
  });

  it('an unknown answer (null or a throw) is not taken over', () => {
    for (const unknown of [
      () => null,
      () => {
        throw new Error('no ps');
      },
    ]) {
      const { root, run } = repo('unknown');
      expect(aliveLocks(root, yes, unknown)).toHaveLength(1);
      expect(storyRunLive(root, 't', 's1', yes, unknown)).toBe(true);
      expect(tickWriting(root, yes, unknown)).toEqual(['f']);
      const r = acquire(run, 'new', { alive: yes, startTime: unknown });
      expect('held' in r && r.held.runId).toBe('old');
    }
  });

  it('the OS is asked only for a live pid with a readable start; an older lock is judged by its pid alone', () => {
    let calls = 0;
    const counting = () => (calls++, R);
    expect(sameProcess(FOREIGN, new Date(R).toISOString(), () => false, counting)).toBe(false);
    for (const old of [null, 'garbage']) {
      const { root, run } = repo(`old-${old}`, old);
      expect(storyRunLive(root, 't', 's1', yes, counting)).toBe(true);
      expect(storyRunLive(root, 't', 's1', () => false, counting)).toBe(false);
      expect('held' in acquire(run, 'new', { alive: yes, startTime: counting })).toBe(true);
    }
    expect(calls).toBe(0);
  });

  it('an injected pid check without a lookup is the pid check alone, as before', () => {
    const { root, run } = repo('inject', new Date(R - 3 * 365 * 86_400_000).toISOString());
    expect(aliveLocks(root, yes)).toHaveLength(1);
    expect('held' in acquire(run, 'new', { alive: yes })).toBe(true);
    expect(aliveLocks(root, yes, () => R)).toEqual([]);
    expect('tookOver' in acquire(run, 'new', { alive: yes, startTime: () => R })).toBe(true);
  });

  it('this process is compared with its own start, never by asking the OS', () => {
    let calls = 0;
    const counting = () => (calls++, null);
    expect(sameProcess(process.pid, new Date(ownStartMs()).toISOString(), yes, counting)).toBe(true);
    expect(sameProcess(process.pid, new Date(ownStartMs() - 3_600_000).toISOString(), yes, counting)).toBe(false);
    expect(calls).toBe(0);
  });

  it('reads the real start time of a real child process', { timeout: 90_000 }, async () => {
    const before = Date.now();
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
      });
      const pid = child.pid ?? 0;
      const started = processStartMs(pid);
      expect(started).not.toBeNull();
      expect(started ?? 0).toBeGreaterThanOrEqual(before - 10_000);
      expect(started ?? 0).toBeLessThanOrEqual(Date.now() + 1_000);
      expect(sameProcess(pid, new Date(before).toISOString())).toBe(true);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
