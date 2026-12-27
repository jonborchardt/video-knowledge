// The work plane (phase 1 Task 4): disabled; the job order; a held lock tries the next job once; two instances on
// the same fixture are separated by the lock; the scheduler text is printed, never run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { ROOT, readJson, toJson } from '../../src/shared/io';
import type { Proposal, ProposalReview } from '../../src/shared/types';
import { proposalPath, reviewPath } from '../../src/modules/topic-discovery/proposals';
import { type Halt, appendJournal, runDir, writeHalt } from '../../src/orchestration/run/journal';
import { topicRunFolder } from '../../src/orchestration/run/topic-runner';
import type { RunResult } from '../../src/orchestration/run/runner';
import { readSchedule, writeSchedule } from '../../src/orchestration/run/schedule';
import { type Job, nextJob, scheduleText, work } from '../../src/orchestration/run/work';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'vk-work-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  return root;
};
const on = { ...DEFAULTS, enabled: { ...DEFAULTS.enabled, work: true } };
const T = 'heat-pumps';
const due = (storyId: string) => ({ topic: T, storyId, why: 'backoff' as const, at: 'x' });
const done = (): RunResult => ({ outcome: 'done', stage: 'packaged', halt: null, iterations: 1, costUsd: 0 });
const held = (): RunResult => ({ outcome: 'held', stage: '', halt: null, iterations: 0, costUsd: 0 });
const pick: Job = { kind: 'pick', topic: T, storyId: 'decision:p', why: 'production pick' };

describe('nextJob', () => {
  it('a topic job needs enabled.research as well as enabled.work; the other jobs do not', () => {
    const root = fresh();
    const topic: Job = { kind: 'topic', topic: 'ev-running-costs', why: 'research: the approved proposal' };
    expect(nextJob(on, root, { pick: () => null, topics: () => [topic] })).toBeNull();
    const research = { ...on, enabled: { ...on.enabled, research: true } };
    expect(nextJob(research, root, { pick: () => null, topics: () => [topic] })).toEqual(topic);
    expect(nextJob(on, root, { pick: () => pick, topics: () => [topic] })).toEqual(pick);
  });
  it('a due resume beats the pick; the pick when nothing is due; null when idle', () => {
    const root = fresh();
    expect(nextJob(on, root, { pick: () => pick })).toEqual(pick);
    writeSchedule(root, { due: [due('decision:a')] });
    expect(nextJob(on, root, { pick: () => pick })).toMatchObject({ kind: 'resume', storyId: 'decision:a' });
    writeSchedule(root, { due: [] });
    expect(nextJob(on, root, { pick: () => null })).toBeNull();
  });
  it('no story job while the story runs are at the concurrency cap', () => {
    const root = fresh();
    writeSchedule(root, { due: [due('decision:a')] });
    writeFileSync(
      join(runDir(T, 'decision:z', root), 'lock.json'),
      '{"runId":"x","pid":1,"host":"h","startedAt":"s","heartbeatAt":"s","command":"c"}',
    );
    expect(nextJob(on, root, { pick: () => pick, alive: () => true })).toBeNull();
    expect(nextJob(on, root, { pick: () => pick, alive: () => false })?.kind).toBe('resume');
  });
  it('a topic run halted retryably is offered again as a topic job once its backoff passed (ticket 0733)', () => {
    const root = fresh();
    const slug = 'ev-running-costs';
    const FIX = join(ROOT, 'tests', 'fixtures', 'proposals');
    mkdirSync(join(root, 'proposals'), { recursive: true });
    writeFileSync(
      proposalPath(slug, root),
      toJson({ ...readJson<Proposal>(join(FIX, 'good.json'))!, status: 'approved', decidedBy: 'Jon' }),
    );
    writeFileSync(reviewPath(slug, root), toJson(readJson<ProposalReview>(join(FIX, 'good.review.json'))!));
    const T0 = Date.parse('2026-11-02T10:00:00Z');
    const min = (n: number) => n * 60_000;
    const dir = topicRunFolder(slug, root);
    const halt = (extra: Partial<Halt> = {}): Halt => ({
      kind: 'timeout',
      stage: 'collect',
      why: 'agent hung',
      unblock: { kind: 'run', text: `npm run run -- topic ${slug}` },
      at: new Date(T0).toISOString(),
      runId: 'r1',
      board: { stage: 'collect', next: 'agent: collect.md' },
      ...extra,
    });
    writeHalt(dir, halt());
    const runs = { ...on.runs, retryBackoffMinutes: [15, 60, 240] };
    const research = { ...on, runs, enabled: { ...on.enabled, research: true } };
    const stubs = { pick: () => null, launches: () => [], releases: () => [], scans: () => [], alive: () => false };
    const next = (a: typeof on, t: number) => nextJob(a, root, { ...stubs, now: () => t });
    expect(next(research, T0 + min(10))).toBeNull(); // the backoff has not passed
    expect(next(research, T0 + min(15))).toMatchObject({ kind: 'topic', topic: slug });
    expect(next({ ...research, enabled: { ...research.enabled, research: false } }, T0 + min(15))).toBeNull();
    writeHalt(dir, halt({ kind: 'needs-person', why: 'no approved proposal' }));
    expect(next(research, T0 + min(10_000))).toBeNull(); // a person's halt, at any time
    // a usage limit's reset (ticket 0709): not before notBefore, whatever the backoff says
    const reset = new Date(T0 + min(120)).toISOString();
    writeHalt(dir, halt({ kind: 'step-failed', retryable: true, notBefore: reset }));
    expect(next(research, T0 + min(60))).toBeNull();
    expect(next(research, T0 + min(120))).toMatchObject({ kind: 'topic', topic: slug });
    writeHalt(dir, halt());
    for (let i = 0; i < 3; i++) {
      const at = (m: number) => new Date(T0 - min(100 - m)).toISOString();
      appendJournal(dir, {
        at: at(i * 2),
        runId: 'r',
        stage: 'collect',
        next: '',
        step: 'resume',
        kind: 'resume',
        attempt: 1,
      });
    }
    expect(next(research, T0 + min(10_000))).toBeNull(); // retries spent: a person's, before the tick rewrites it
  });
});

describe('work', () => {
  it('is disabled by default and idle with nothing to do', async () => {
    const root = fresh();
    expect((await work(DEFAULTS, root, {})).outcome).toBe('disabled');
    expect((await work(on, root, { pick: () => null })).outcome).toBe('idle');
  });
  it('runs the one due resume, removes it from the due list and records the job', async () => {
    const root = fresh();
    writeSchedule(root, { due: [due('decision:a'), due('decision:b')] });
    const ran: string[] = [];
    const r = await work(on, root, { now: () => 0, runStory: async (_t, s) => (ran.push(s), done()) });
    expect(r.outcome).toBe('done');
    expect(ran).toEqual(['decision:a']);
    expect(readSchedule(root).due).toEqual([due('decision:b')]);
    expect(readSchedule(root).lastWork).toMatchObject({ kind: 'resume', outcome: 'done' });
  });
  it('a held lock on the only due resume tries the next job once, then idles', async () => {
    const root = fresh();
    writeSchedule(root, { due: [due('decision:a')] });
    const ran: string[] = [];
    const r = await work(on, root, { runStory: async (_t, s) => (ran.push(s), held()), pick: () => null });
    expect(r.outcome).toBe('idle');
    expect(ran).toEqual(['decision:a']);
    expect(readSchedule(root).due?.map((d) => [d.storyId, d.why])).toEqual([['decision:a', 'backoff']]); // kept as it was for the next pass
    const launchOnly = await work(on, root, {
      only: 'launch',
      runStory: async (_t, s) => (ran.push(s), done()),
      pick: () => null,
    });
    expect([launchOnly.outcome, ran.length]).toEqual(['idle', 1]); // --job launch runs no resume
    const r2 = await work(on, root, {
      runStory: async (_t, s) => (ran.push(s), s === 'decision:a' ? held() : done()),
      pick: () => pick,
      runPick: async () => ({ started: 'heat-pumps/decision:p', result: done() }),
    });
    expect(r2.outcome).toBe('done');
    expect(r2.job?.kind).toBe('pick');
  });
  it('two instances on the same fixture: the second finds the lock held and ends idle while the first finishes', async () => {
    const root = fresh();
    writeSchedule(root, { due: [due('decision:a')] });
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const lockDir = runDir(T, 'decision:a', root);
    const first = work(on, root, {
      runStory: async () => {
        writeFileSync(
          join(lockDir, 'lock.json'),
          JSON.stringify({ runId: 'x', pid: process.pid, host: 'h', startedAt: 's', heartbeatAt: 's', command: 'c' }),
        );
        await gate;
        return done();
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    const second = await work(on, root, { runStory: async () => held(), pick: () => null });
    expect(second.outcome).toBe('idle');
    release();
    expect((await first).outcome).toBe('done');
  });
  it('prints the two scheduler commands (the work task launches only, one instance each) and the power lines, and runs nothing', () => {
    const text = scheduleText({ ...on, clone: 'F:/github/video-knowledge-auto' }, 'F:/x', 'win32');
    expect(text).toContain('schtasks /Create /SC MINUTE /MO 15 /TN "video-knowledge tick"');
    expect(text).toContain('schtasks /Create /SC MINUTE /MO 15 /TN "video-knowledge work"');
    expect(text).toContain('cd /d F:/github/video-knowledge-auto');
    // the work task runs launches only (no agent-written code unattended) and one instance at a time (one job)
    expect(text).toContain('npm run -s run -- work --job launch');
    expect(text).toContain('IgnoreNew');
    expect(text).not.toContain('Run a new instance in parallel');
    expect(text).toContain('powercfg /change standby-timeout-ac 0');
    const cron = scheduleText(on, 'F:/x', 'linux');
    expect(cron).toContain('*/15 * * * * cd F:/x');
    expect(cron).toContain('work --job launch');
  });
  it('runs a pick through the pick itself, which records it before the start (never runStory directly)', async () => {
    const root = fresh();
    const ran: string[] = [];
    let recorded = false;
    const r = await work(on, root, {
      pick: () => pick,
      runStory: async (_t, s) => (ran.push(s), done()),
      runPick: async () => ((recorded = true), { started: 'heat-pumps/decision:p', result: done() }),
    });
    expect(r.outcome).toBe('done');
    expect(recorded).toBe(true);
    expect(ran).toEqual([]);
    const idle = await work(on, root, {
      pick: () => pick,
      runStory: async (_t, s) => (ran.push(s), done()),
      runPick: async () => ({ why: 'nothing due' }),
    });
    expect(idle.outcome).toBe('idle');
    expect(ran).toEqual([]);
  });
  it('a due entry for a topic run (the row `research`) is never a story resume: a topic job brings it back', async () => {
    const root = fresh();
    writeSchedule(root, { due: [due('research')] });
    const quiet = { pick: () => null, topics: () => [], scans: () => [] };
    const research = { ...on, enabled: { ...on.enabled, research: true } };
    expect(nextJob(on, root, quiet)).toBeNull();
    expect(nextJob(research, root, quiet)).toBeNull();
    const stories: string[] = [];
    const r = await work(research, root, {
      ...quiet,
      now: () => 0,
      runStory: async (_t, s) => (stories.push(s), done()),
    });
    expect(r.outcome).toBe('idle');
    expect(stories).toEqual([]);
  });
});
