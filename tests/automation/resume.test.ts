// Resume policy and stuck detection (phase 1 Task 3): backoff for retryable halts counted across the halts the runner
// rewrites, `retries-spent` past the array, a moved board answer for the rest, the next ISO week for a budget halt,
// a running lock with a stale heartbeat and a silent journal killed and halted, the fixture never due.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { scriptDir } from '../../src/shared/io';
import { type Halt, appendJournal, readHalt, runDir, writeHalt } from '../../src/orchestration/run/journal';
import { dueResumes, resumesSince, retryable, stuckRows } from '../../src/orchestration/run/resume';
import type { AgentCause } from '../../src/orchestration/run/agent-cause';
import { readFileSync } from 'node:fs';
import { statusOf } from '../../src/orchestration/run/status';
import { topicRunFolder } from '../../src/orchestration/run/topic-runner';

const a = { ...DEFAULTS, runs: { ...DEFAULTS.runs, retryBackoffMinutes: [15, 60, 240], stuckAfterMinutes: 180 } };
const T = 'heat-pumps';
const S = 'decision:a';
const T0 = Date.parse('2026-11-02T10:00:00Z');
const min = (n: number) => n * 60_000;
const halt = (extra: Partial<Halt> = {}): Halt => ({
  kind: 'timeout',
  stage: 'video',
  why: 'render hung',
  unblock: { kind: 'run', text: 'npm run run -- story heat-pumps decision:a' },
  at: new Date(T0).toISOString(),
  runId: 'r1',
  board: { stage: 'video', next: 'npm run video -- spike heat-pumps decision:a' },
  ...extra,
});
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'vk-resume-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  runDir(T, S, root);
  writeFileSync(join(scriptDir(T, S, root), 'script.json'), JSON.stringify({ story: S })); // status names the story from it
  return root;
};
const same = () => ({ stage: 'video', next: 'npm run video -- spike heat-pumps decision:a' });
const rows = (root: string, alive = () => false) => statusOf(root, alive);
const entry = (at: number, runId: string, kind: 'resume' | 'halt' | 'finish', step: string = kind) => ({
  at: new Date(at).toISOString(),
  runId,
  stage: 'video',
  next: '',
  step,
  kind,
  attempt: 1,
  ...(kind === 'halt' && { error: 'render hung' }),
});
const lockOf = (pid: number, heartbeatAt: string, childStep = 'render') =>
  JSON.stringify({
    runId: 'r9',
    pid,
    host: 'h',
    startedAt: new Date(T0).toISOString(),
    heartbeatAt,
    command: 'c',
    childStep,
  });

describe('retryable', () => {
  it('names the halts the tick may retry on its own', () => {
    expect(retryable({ kind: 'timeout', why: 'x' })).toBe(true);
    expect(retryable({ kind: 'lock-stale', why: 'x' })).toBe(true);
    expect(retryable({ kind: 'step-failed', why: 'edge-tts: No audio was received' })).toBe(true);
    expect(retryable({ kind: 'step-failed', why: 'validation blocked' })).toBe(false);
    for (const kind of [
      'awaiting-person',
      'cap',
      'budget',
      'no-progress',
      'unexpected-edit',
      'forbidden-flag',
      'git',
      'needs-person',
    ] as const)
      expect(retryable({ kind, why: 'ECONNRESET' })).toBe(false);
  });
});

describe('dueResumes', () => {
  it('honours the backoff per attempt across the halts a failed resume rewrites, and ends in retries-spent', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    appendJournal(dir, entry(T0 - min(1), 'r1', 'halt', 'timeout'));
    writeHalt(dir, halt());
    const due = (t: number) => dueResumes(a, root, { now: () => t, rows: rows(root), ask: same });
    expect(due(T0 + min(10))).toEqual([]);
    expect(due(T0 + min(15)).map((d) => d.why)).toEqual(['backoff']);
    // the work plane resumed once and the step failed again: the runner writes a halt entry and rewrites halt.json
    // with a new `at` (as it does); the attempt count must still grow
    appendJournal(dir, entry(T0 + min(16), 'r2', 'resume'));
    appendJournal(dir, entry(T0 + min(17), 'r2', 'halt', 'timeout'));
    writeHalt(dir, halt({ at: new Date(T0 + min(17)).toISOString(), runId: 'r2' }));
    expect(due(T0 + min(30))).toEqual([]);
    expect(due(T0 + min(17 + 59))).toEqual([]);
    expect(due(T0 + min(17 + 60))).toHaveLength(1);
    appendJournal(dir, entry(T0 + min(78), 'r3', 'resume'));
    appendJournal(dir, entry(T0 + min(79), 'r3', 'halt', 'timeout'));
    writeHalt(dir, halt({ at: new Date(T0 + min(79)).toISOString(), runId: 'r3' }));
    expect(due(T0 + min(79 + 239))).toEqual([]);
    expect(due(T0 + min(79 + 240))).toHaveLength(1);
    appendJournal(dir, entry(T0 + min(320), 'r4', 'resume'));
    appendJournal(dir, entry(T0 + min(321), 'r4', 'halt', 'timeout'));
    writeHalt(dir, halt({ at: new Date(T0 + min(321)).toISOString(), runId: 'r4' }));
    // the fourth attempt is not made: the halt becomes retries-spent, which is not retryable (so it is emailed)
    expect(due(T0 + min(2000))).toEqual([]);
    const h = readHalt(dir)!;
    expect(h.kind).toBe('retries-spent');
    expect(h.why).toMatch(/3 retries/);
    expect(retryable(h)).toBe(false);
  });
  it("a retryable step-failed halt (the release loop's) ends in a retries-spent that is not retryable and keeps its date", () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const h = halt({ kind: 'step-failed', why: 'youtube: verify failed: 503', retryable: true, stage: 'release' });
    for (let i = 0; i < 3; i++) {
      appendJournal(dir, entry(T0 + min(i * 10), 'r', 'resume'));
      appendJournal(dir, entry(T0 + min(i * 10 + 1), 'r', 'halt', 'step-failed'));
    }
    writeHalt(dir, h);
    const t1 = T0 + min(100);
    expect(dueResumes(a, root, { now: () => t1, rows: rows(root), ask: same })).toEqual([]);
    const spent = readHalt(dir)!;
    expect(spent.kind).toBe('retries-spent');
    expect(spent.retryable).toBeUndefined();
    expect(retryable(spent)).toBe(false); // so notifyHalts emails it, once
    // a later tick leaves it as it is: the same halt, the same date (one halt key, one mail)
    expect(dueResumes(a, root, { now: () => t1 + min(30), rows: rows(root), ask: same })).toEqual([]);
    expect(readHalt(dir)).toEqual(spent);
  });
  it('a finished stage or a halt of another kind resets the count', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    for (let i = 0; i < 3; i++) {
      appendJournal(dir, entry(T0 + min(i * 10), 'r', 'resume'));
      appendJournal(dir, entry(T0 + min(i * 10 + 1), 'r', 'halt', 'timeout'));
    }
    appendJournal(dir, entry(T0 + min(40), 'r', 'halt', 'awaiting-person')); // a person's halt in between
    appendJournal(dir, entry(T0 + min(50), 'r', 'resume'));
    appendJournal(dir, entry(T0 + min(51), 'r', 'halt', 'timeout'));
    writeHalt(dir, halt({ at: new Date(T0 + min(51)).toISOString() }));
    // one attempt since the other halt: the second backoff (60 minutes) applies, not retries-spent
    expect(dueResumes(a, root, { now: () => T0 + min(51 + 59), rows: rows(root), ask: same })).toEqual([]);
    expect(dueResumes(a, root, { now: () => T0 + min(51 + 60), rows: rows(root), ask: same })).toHaveLength(1);
    expect(readHalt(dir)!.kind).toBe('timeout');
  });
  it('an alive lock is never due', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    writeHalt(dir, halt());
    writeFileSync(join(dir, 'lock.json'), lockOf(1, new Date(T0).toISOString()));
    expect(dueResumes(a, root, { now: () => T0 + min(100), rows: rows(root, () => true), ask: same })).toEqual([]);
  });
  it('a person-only halt is due once the board moved, not before, and reads stuck after the limit', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    writeHalt(
      dir,
      halt({
        kind: 'awaiting-person',
        why: 'revision limit',
        unblock: { kind: 'decide', text: 'authorise a corrective pass' },
      }),
    );
    const later = T0 + min(200);
    expect(dueResumes(a, root, { now: () => later, rows: rows(root), ask: same })).toEqual([]);
    expect(stuckRows(a, root, { now: () => later, rows: rows(root), ask: same }).stuck.map((r) => r.storyId)).toEqual([
      S,
    ]);
    expect(stuckRows(a, root, { now: () => T0 + min(100), rows: rows(root), ask: same }).stuck).toEqual([]);
    const moved = () => ({ stage: 'script', next: 'npm run script -- validate heat-pumps decision:a' });
    expect(dueResumes(a, root, { now: () => later, rows: rows(root), ask: moved }).map((d) => d.why)).toEqual([
      'moved',
    ]);
    expect(stuckRows(a, root, { now: () => later, rows: rows(root), ask: moved }).stuck).toEqual([]);
  });
  it('a budget halt is due in the next ISO week', () => {
    const root = fresh();
    writeHalt(runDir(T, S, root), halt({ kind: 'budget', why: 'week spent', at: '2026-11-04T10:00:00.000Z' }));
    expect(dueResumes(a, root, { now: () => Date.parse('2026-11-06T10:00:00Z'), rows: rows(root), ask: same })).toEqual(
      [],
    );
    expect(
      dueResumes(a, root, { now: () => Date.parse('2026-11-09T10:00:00Z'), rows: rows(root), ask: same }).map(
        (d) => d.why,
      ),
    ).toEqual(['week-rolled']);
  });
  it('a parked story is never due, even once the board moved (a person said leave it alone)', () => {
    const root = fresh();
    writeFileSync(
      join(root, 'production.json'),
      JSON.stringify({ [T + '/' + S]: { decision: 'parked', note: 'not for this channel', date: '2026-11-03' } }),
    );
    writeHalt(
      runDir(T, S, root),
      halt({ kind: 'awaiting-person', why: 'draft', unblock: { kind: 'decide', text: 'x' } }),
    );
    const moved = () => ({ stage: 'packaged', next: 'parked: not for this channel' });
    expect(dueResumes(a, root, { now: () => T0 + min(1000), rows: rows(root), ask: moved })).toEqual([]);
  });
  it('the fixture is never due, whatever its halt (it is excluded from every automatic selection)', () => {
    const root = fresh();
    const F = 'test-fixture';
    const id = 'decision:most-discussed-claims';
    const dir = runDir(F, id, root);
    writeFileSync(join(scriptDir(F, id, root), 'script.json'), JSON.stringify({ story: id }));
    writeHalt(dir, halt());
    expect(
      dueResumes(a, root, { now: () => T0 + min(1000), rows: rows(root), ask: () => ({ stage: 'x', next: 'y' }) }),
    ).toEqual([]);
  });
  it('a halted topic run (the row research) is never a story resume, whatever its halt (ticket 0733)', () => {
    const root = fresh();
    const dir = topicRunFolder(T, root);
    writeHalt(dir, halt({ stage: 'collect', board: { stage: 'collect', next: 'agent: collect.md' } }));
    const asked: string[] = [];
    const ask = (_t: string, id: string) => (asked.push(id), { stage: 'x', next: 'moved' });
    const due = (t: number) => dueResumes(a, root, { now: () => t, rows: rows(root), ask });
    expect(rows(root).map((r) => r.storyId)).toContain('research');
    expect(due(T0 + min(15))).toEqual([]); // retryable and past the first backoff: still not a story resume
    writeHalt(dir, halt({ retryable: true, notBefore: new Date(T0 + min(5)).toISOString() }));
    expect(due(T0 + min(15))).toEqual([]); // past a usage limit's reset (ticket 0709): still not a story resume
    writeHalt(dir, halt({ kind: 'needs-person', why: 'no approved proposal' }));
    expect(due(T0 + min(1000))).toEqual([]); // a person's halt whose board answer moved
    writeHalt(dir, halt({ kind: 'budget', why: 'week spent', at: '2026-11-04T10:00:00.000Z' }));
    expect(due(Date.parse('2026-11-09T10:00:00Z'))).toEqual([]); // a budget halt after the week rolled
    expect(asked).not.toContain('research');
  });
  it("a topic run's retries end in retries-spent, as a story's, with nothing queued", () => {
    const root = fresh();
    const dir = topicRunFolder(T, root);
    for (let i = 0; i < 3; i++) {
      appendJournal(dir, entry(T0 + min(i * 10), 'r', 'resume'));
      appendJournal(dir, entry(T0 + min(i * 10 + 1), 'r', 'halt', 'timeout'));
    }
    writeHalt(dir, halt());
    expect(dueResumes(a, root, { now: () => T0 + min(1000), rows: rows(root), ask: same })).toEqual([]);
    expect(readHalt(dir)!.kind).toBe('retries-spent');
  });
});

describe('stuck locks', () => {
  it('a running lock whose heartbeat went stale and whose journal is silent past the limit is killed and halted timeout', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    appendJournal(dir, {
      ...entry(T0, 'r9', 'resume'),
      kind: 'run',
      step: 'npm run video -- spike heat-pumps decision:a',
    });
    const killed: number[] = [];
    const deps = { alive: () => true, kill: (pid: number) => void killed.push(pid), ask: same };
    // a live runner heartbeats every minute: a silent journal alone (a long render) is never stuck
    writeFileSync(join(dir, 'lock.json'), lockOf(4242, new Date(T0 + min(181) - 30_000).toISOString()));
    expect(stuckRows(a, root, { ...deps, now: () => T0 + min(181), rows: rows(root, () => true) }).killed).toEqual([]);
    expect(killed).toEqual([]);
    // a stale heartbeat but a journal entry within the limit: not yet
    writeFileSync(join(dir, 'lock.json'), lockOf(4242, new Date(T0).toISOString()));
    expect(stuckRows(a, root, { ...deps, now: () => T0 + min(100), rows: rows(root, () => true) }).killed).toEqual([]);
    // both stale: killed, the lock released, halted timeout
    const r = stuckRows(a, root, { ...deps, now: () => T0 + min(181), rows: rows(root, () => true) });
    expect(r.killed.map((x) => x.storyId)).toEqual([S]);
    expect(killed).toEqual([4242]);
    const h = readHalt(dir)!;
    expect(h.kind).toBe('timeout');
    expect(h.why).toMatch(/killed \(pid 4242\)/);
    expect(h.unblock.text).toBe('npm run run -- story heat-pumps decision:a');
  });
});

// Ticket 0709: a usage limit, a rate limit or an unreachable API halts retryable; a reset sets notBefore, the rest
// follows the backoff array, and twelve hours of waiting in a row hand the halt to a person.
describe('waiting halts', () => {
  const usage: AgentCause = {
    cause: 'usage-limit',
    resetsAt: '9pm',
    resetsAtIso: new Date(T0 + min(120)).toISOString(),
  };
  const rate: AgentCause = { cause: 'rate-limit' };
  const unreachable: AgentCause = { cause: 'api-unreachable' };
  const waitHalt = (at: number, cause: AgentCause, notBefore?: string): Halt =>
    halt({
      kind: 'step-failed',
      why: `${cause.cause} at a step`,
      retryable: true,
      cause,
      at: new Date(at).toISOString(),
      ...(notBefore && { notBefore }),
    });
  const waitLine = (at: number, cause: AgentCause | null, notBefore?: string) => ({
    ...entry(at, 'r', 'halt', 'step-failed'),
    ...(cause && { cause }),
    ...(notBefore && { notBefore }),
  });
  const due = (root: string, t: number) => dueResumes(a, root, { now: () => t, rows: rows(root), ask: same });

  it('a usage limit with a reset is due at notBefore, not before, and never spends the backoff', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const nb = new Date(T0 + min(121)).toISOString();
    appendJournal(dir, waitLine(T0, usage, nb));
    writeHalt(dir, waitHalt(T0, usage, nb));
    expect(due(root, T0 + min(15))).toEqual([]);
    expect(due(root, T0 + min(120))).toEqual([]);
    expect(due(root, T0 + min(121)).map((d) => d.why)).toEqual(['backoff']);
    // five more resumes into the same limit: still waiting on the reset, never retries-spent
    for (let i = 1; i <= 5; i++) {
      appendJournal(dir, entry(T0 + min(121 * i), 'r', 'resume'));
      appendJournal(dir, waitLine(T0 + min(121 * i + 1), usage, nb));
    }
    writeHalt(dir, waitHalt(T0 + min(606), usage, nb));
    expect(resumesSince(dir, readHalt(dir)!)).toBe(0);
    expect(due(root, T0 + min(607))).toHaveLength(1);
    expect(readHalt(dir)!.kind).toBe('step-failed');
  });
  it('a rate limit after a reset halt starts the backoff at its first step', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const nb = new Date(T0 + min(121)).toISOString();
    appendJournal(dir, waitLine(T0, usage, nb));
    appendJournal(dir, entry(T0 + min(122), 'r', 'resume'));
    appendJournal(dir, waitLine(T0 + min(123), rate));
    writeHalt(dir, waitHalt(T0 + min(123), rate));
    expect(resumesSince(dir, readHalt(dir)!)).toBe(0);
    expect(due(root, T0 + min(123 + 14))).toEqual([]);
    expect(due(root, T0 + min(123 + 15))).toHaveLength(1);
  });
  it('three rate-limit or unreachable results follow 15, 60, 240 minutes, then retries-spent', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const causes = [unreachable, rate, unreachable];
    const waits = [15, 60, 240];
    let t = T0;
    for (let i = 0; i < 3; i++) {
      if (i) appendJournal(dir, entry(t - min(1), 'r', 'resume'));
      appendJournal(dir, waitLine(t, causes[i]));
      writeHalt(dir, waitHalt(t, causes[i]));
      expect(due(root, t + min(waits[i] - 1))).toEqual([]);
      expect(due(root, t + min(waits[i]))).toHaveLength(1);
      t += min(waits[i] + 2);
    }
    appendJournal(dir, entry(t - min(1), 'r', 'resume'));
    appendJournal(dir, waitLine(t, unreachable));
    writeHalt(dir, waitHalt(t, unreachable));
    expect(due(root, t + min(1000))).toEqual([]);
    expect(readHalt(dir)!.kind).toBe('retries-spent');
  });
  it('a usage limit without a usable reset follows the backoff; an ordinary retryable halt counts in the same series', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const noReset: AgentCause = { cause: 'usage-limit', resetsAt: null, resetsAtIso: null };
    appendJournal(dir, waitLine(T0, noReset));
    appendJournal(dir, entry(T0 + min(16), 'r', 'resume'));
    appendJournal(dir, waitLine(T0 + min(17), rate));
    appendJournal(dir, entry(T0 + min(80), 'r', 'resume'));
    appendJournal(dir, waitLine(T0 + min(81), null)); // a YouTube transient: no cause
    writeHalt(
      dir,
      halt({ kind: 'step-failed', why: 'youtube 503', retryable: true, at: new Date(T0 + min(81)).toISOString() }),
    );
    expect(due(root, T0 + min(81 + 239))).toEqual([]);
    expect(due(root, T0 + min(81 + 240))).toHaveLength(1);
    appendJournal(dir, entry(T0 + min(330), 'r', 'resume'));
    appendJournal(dir, waitLine(T0 + min(331), noReset));
    writeHalt(dir, waitHalt(T0 + min(331), noReset));
    expect(due(root, T0 + min(2000))).toEqual([]);
    expect(readHalt(dir)!.kind).toBe('retries-spent');
  });
  it('twelve hours of waiting in a row become one retries-spent a person sees, written once', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    const far = new Date(T0 + min(20 * 60)).toISOString(); // a reset past the bound
    appendJournal(dir, { ...entry(T0 - min(5), 'r', 'resume'), kind: 'prompt', step: 'agent', error: 'bad file' });
    appendJournal(dir, waitLine(T0, usage, new Date(T0 + min(121)).toISOString()));
    appendJournal(dir, entry(T0 + min(122), 'r', 'resume'));
    appendJournal(dir, { ...entry(T0 + min(123), 'r', 'resume'), kind: 'prompt', step: 'agent', cause: usage });
    appendJournal(dir, waitLine(T0 + min(124), usage, far));
    writeHalt(dir, waitHalt(T0 + min(124), usage, far));
    expect(due(root, T0 + min(12 * 60 - 1))).toEqual([]);
    expect(readHalt(dir)!.kind).toBe('step-failed');
    expect(due(root, T0 + min(12 * 60))).toEqual([]);
    const spent = readHalt(dir)!;
    expect(spent.kind).toBe('retries-spent');
    expect(spent.retryable).toBeUndefined();
    expect(spent.notBefore).toBeUndefined();
    expect(spent.why).toMatch(/waited 12 hours in a row .* on usage-limit/);
    expect(retryable(spent)).toBe(false);
    const bytes = readFileSync(join(dir, 'halt.json'), 'utf8');
    expect(due(root, T0 + min(30 * 60))).toEqual([]);
    expect(readFileSync(join(dir, 'halt.json'), 'utf8')).toBe(bytes);
  });
  it('a prompt that did not end on a limit starts the twelve hours again', () => {
    const root = fresh();
    const dir = runDir(T, S, root);
    appendJournal(dir, waitLine(T0, rate));
    appendJournal(dir, entry(T0 + min(16), 'r', 'resume'));
    appendJournal(dir, { ...entry(T0 + min(600), 'r', 'resume'), kind: 'prompt', step: 'agent' }); // it ran
    appendJournal(dir, waitLine(T0 + min(601), rate));
    writeHalt(dir, waitHalt(T0 + min(601), rate));
    expect(due(root, T0 + min(12 * 60 + 10))).toHaveLength(1); // the backoff, not the bound
    expect(readHalt(dir)!.kind).toBe('step-failed');
  });
});
