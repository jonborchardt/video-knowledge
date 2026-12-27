// The machine-wide agent block (ticket 0710): a lapsed login or a far-off usage limit met by one run is recorded once
// under .automation/, ends that run at once with an `agent-blocked` halt, keeps the work plane from starting any
// agent job, is reported by the preflight as its one halt (one mail), and lifts by itself on a pong or a passed reset.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { ROOT, readJson, scriptDir, toJson } from '../../src/shared/io';
import type { Proposal, ProposalReview } from '../../src/shared/types';
import { proposalPath, reviewPath } from '../../src/modules/topic-discovery/proposals';
import { HALT_CAUSE_OF } from '../../src/orchestration/halt-cause';
import type { BoardNext, Step } from '../../src/orchestration/production';
import type { TopicNext } from '../../src/orchestration/research';
import type { AgentCause } from '../../src/orchestration/run/agent-cause';
import {
  type AgentBlock,
  FAR_RESET_MS,
  blockPath,
  isBlocking,
  readBlock,
  recordBlock,
  standingBlock,
} from '../../src/orchestration/run/agent-block';
import { type Halt, readHalt, readJournal, runDir, writeHalt } from '../../src/orchestration/run/journal';
import { notifyHalts } from '../../src/orchestration/run/notify';
import { preflight } from '../../src/orchestration/run/preflight';
import { dueResumes, retryable, stuckRows } from '../../src/orchestration/run/resume';
import { type RunOptions, runStory } from '../../src/orchestration/run/runner';
import { type ScheduleState, lastSlot, readSchedule, writeSchedule } from '../../src/orchestration/run/schedule';
import { renderStatus, statusOf } from '../../src/orchestration/run/status';
import type { StepOutcome } from '../../src/orchestration/run/steps';
import { PREFLIGHT_HALT, tick } from '../../src/orchestration/run/tick';
import { runTopic, topicRunFolder } from '../../src/orchestration/run/topic-runner';
import { type Job, nextJob, topicJobs, work } from '../../src/orchestration/run/work';
import { FakeMailer } from './fake-mailer';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const T = 'heat-pumps';
const S1 = 'decision:a';
const S2 = 'decision:b';
const T0 = Date.parse('2026-11-02T20:00:00Z');
const H = 3_600_000;
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'vk-block-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  for (const id of [S1, S2]) {
    runDir(T, id, root);
    writeFileSync(join(scriptDir(T, id, root), 'script.json'), JSON.stringify({ story: id }));
  }
  return root;
};
const on = {
  ...DEFAULTS,
  enabled: { ...DEFAULTS.enabled, tick: true, work: true },
  approvals: { ...DEFAULTS.approvals, from: 'automation@example.test' },
  notifications: { to: 'jon@example.test', digest: { weekday: 'monday', hour: 8 } },
  schedule: { ...DEFAULTS.schedule, timezone: 'America/Los_Angeles' },
};
const pre = (claude: boolean) => ({
  git: (args: string[]) => (args[0] === 'status' ? '' : 'main\n'),
  claude: () => claude,
  env: { MAIL_SMTP_HOST: 'a', MAIL_IMAP_HOST: 'b', MAIL_USER: 'u', MAIL_PASSWORD: 'p' },
  freeGb: () => 100,
  launches: () => [],
  channels: () => [],
});
const SIGNED_OUT: AgentCause = { cause: 'signed-out' };
const LINE = 'Invalid API key · Please run /login';
const usage = (resetsAtIso: string | null): AgentCause => ({ cause: 'usage-limit', resetsAt: null, resetsAtIso });
const outcome = (over: Partial<StepOutcome> = {}): StepOutcome => ({
  kind: 'prompt',
  ok: true,
  exit: 0,
  ms: 1,
  costUsd: 0,
  sessionId: null,
  error: null,
  log: '',
  ...over,
});
const failed = (cause: AgentCause, line = LINE): StepOutcome =>
  outcome({ ok: false, exit: 1, error: 'error_during_execution', cause, causeLine: line });
const PROMPT: Step = { kind: 'prompt', text: 'Read src/modules/script/briefs/script.md and follow it.' };
const board = (storyId: string): BoardNext =>
  ({
    topic: T,
    story: storyId,
    stage: 'script',
    next: 'agent: script.md',
    steps: [PROMPT],
    halt: null,
    done: false,
  }) as unknown as BoardNext;
const noGuard = {
  snapshot: () => {},
  guard: () => ({ ok: true, why: '', kept: [] as string[] }),
  componentCheck: () => ({ ok: true, output: '' }),
};
/** A story run whose every agent step answers `out`; returns the result and how many agent steps ran. */
async function story(root: string, storyId: string, out: StepOutcome, o: Partial<RunOptions> = {}) {
  let agents = 0;
  const r = await runStory(T, storyId, DEFAULTS, {
    approver: 'automated: test',
    root,
    git: 'none',
    validate: () => ({ ok: true, output: '' }),
    hooks: noGuard,
    now: () => T0,
    ask: () => board(storyId),
    exec: async (_a, s) => {
      if (s.kind !== 'prompt') return outcome({ kind: s.kind });
      agents++;
      return out;
    },
    ...o,
  });
  return { r, agents };
}

describe('the block record', () => {
  it('signed-out, or a usage limit further than 12 hours or unread, blocks; 12 hours or nearer, a rate limit, an outage do not (AC2)', () => {
    const at = T0;
    expect(isBlocking(SIGNED_OUT, at)).toBe(true);
    expect(isBlocking(usage(null), at)).toBe(true);
    expect(isBlocking(usage(new Date(at + FAR_RESET_MS + 60_000).toISOString()), at)).toBe(true);
    expect(isBlocking(usage(new Date(at + FAR_RESET_MS).toISOString()), at)).toBe(false);
    expect(isBlocking(usage(new Date(at + H).toISOString()), at)).toBe(false);
    expect(isBlocking({ cause: 'rate-limit' }, at)).toBe(false);
    expect(isBlocking({ cause: 'api-unreachable' }, at)).toBe(false);
    expect(isBlocking(undefined, at)).toBe(false);
  });
  it('the first writer wins while it stands; a passed reset no longer stands (AC3, AC8)', () => {
    const root = fresh();
    const reset = new Date(T0 + 20 * H).toISOString();
    const first = recordBlock(root, usage(reset), 'You have hit your limit · resets 7pm\nsecond line', T0);
    expect(first).toEqual({
      cause: 'usage-limit',
      line: 'You have hit your limit · resets 7pm second line',
      resetsAtIso: reset,
      at: new Date(T0).toISOString(),
    });
    expect(recordBlock(root, SIGNED_OUT, LINE, T0 + H)).toEqual(first);
    expect(readBlock(root)).toEqual(first);
    expect(standingBlock(root, T0 + 20 * H + 1)).toBeNull();
    expect(recordBlock(root, SIGNED_OUT, 'x'.repeat(400), T0 + 21 * H).line).toHaveLength(300);
  });
  it('is an external halt kind (AC12)', () => expect(HALT_CAUSE_OF['agent-blocked']).toBe('external'));
});

describe('the writers (AC1, AC2, AC3)', () => {
  it('a story run meeting a signed-out agent records the block and halts agent-blocked after one agent call', async () => {
    const root = fresh();
    const { r, agents } = await story(root, S1, failed(SIGNED_OUT));
    expect(agents).toBe(1);
    expect(r.outcome).toBe('halted');
    expect(r.halt?.kind).toBe('agent-blocked');
    expect(r.halt?.why).toContain('.automation/agent-block.json');
    expect(r.halt?.why).toContain('Claude is signed out: run claude /login');
    expect(readBlock(root)).toEqual({
      cause: 'signed-out',
      line: LINE,
      resetsAtIso: null,
      at: new Date(T0).toISOString(),
    });
    // the journal keeps the cause, never the CLI's line
    expect(JSON.stringify(readJournal(runDir(T, S1, root)))).not.toContain('Invalid API key');
    // a second story meeting it while it stands: the same one record
    const second = await story(root, S2, failed(usage(null), 'usage limit reached'), { now: () => T0 + H });
    expect(second.agents).toBe(1);
    expect(second.r.halt?.kind).toBe('agent-blocked');
    expect(readBlock(root)).toMatchObject({ cause: 'signed-out', at: new Date(T0).toISOString() });
  });
  it("a near reset, a rate limit or an outage writes no block: the run halts retryable waiting on it (ticket 0709's)", async () => {
    for (const cause of [
      usage(new Date(T0 + 12 * H).toISOString()),
      { cause: 'rate-limit' as const },
      { cause: 'api-unreachable' as const },
    ]) {
      const root = fresh();
      const { r, agents } = await story(root, S1, failed(cause));
      expect(existsSync(blockPath(root))).toBe(false);
      expect(r.halt).toMatchObject({ kind: 'step-failed', retryable: true, cause });
      expect(agents).toBe(1);
    }
    const root = fresh();
    const far = await story(root, S1, failed(usage(new Date(T0 + 12 * H + 60_000).toISOString())));
    expect(far.r.halt?.kind).toBe('agent-blocked');
    expect(readBlock(root)?.cause).toBe('usage-limit');
  });
  it("a step run through the runner's one-step path (the notes pass, the release loop's agents) halts the same way", async () => {
    const root = fresh();
    const calls: string[] = [];
    const r = await runStory(T, S1, DEFAULTS, {
      approver: 'automated: test',
      root,
      git: 'none',
      validate: () => ({ ok: true, output: '' }),
      hooks: noGuard,
      now: () => T0,
      notes: '[0:03 s2] say it plainly',
      ask: () => board(S1),
      exec: async (_a, s) => {
        calls.push(s.kind);
        return s.kind === 'prompt' ? failed(SIGNED_OUT) : outcome({ kind: s.kind });
      },
    });
    expect(calls).toEqual(['run', 'prompt']); // the send-back, then one writer: no retry
    expect(r.halt?.kind).toBe('agent-blocked');
    expect(readBlock(root)?.cause).toBe('signed-out');
  });
  it('a topic run slice whose agents all meet it: one record, one halt, no further slice', async () => {
    const root = fresh();
    const steps: Step[] = [1, 2, 3, 4, 5, 6].map((g) => ({
      kind: 'prompt',
      text: `Read src/modules/evidence/briefs/extract.md and follow it.\nGroup: ${g}`,
    }));
    const next: TopicNext = { topic: T, stage: 'extract', next: 'agent: extract.md', steps, halt: null, done: false };
    let agents = 0;
    const r = await runTopic(T, DEFAULTS, {
      root,
      git: 'none',
      validate: () => ({ ok: true, output: '' }),
      hooks: { snapshot: () => {}, guard: () => ({ ok: true, why: '', kept: [] }) },
      now: () => T0,
      ask: () => next,
      exec: async () => {
        agents++;
        return failed(SIGNED_OUT);
      },
    });
    expect(agents).toBe(DEFAULTS.runs.maxParallelAgents);
    expect(r.halt?.kind).toBe('agent-blocked');
    expect(readHalt(topicRunFolder(T, root))?.kind).toBe('agent-blocked');
    expect(readJournal(topicRunFolder(T, root)).filter((e) => e.kind === 'halt')).toHaveLength(1);
    expect(readBlock(root)?.cause).toBe('signed-out');
  });
});

const blocked = (root: string, at = T0, resetsAtIso: string | null = null) =>
  recordBlock(root, resetsAtIso ? usage(resetsAtIso) : SIGNED_OUT, LINE, at);
const job = (kind: Job['kind'], storyId?: string): Job => ({ kind, topic: T, ...(storyId && { storyId }), why: kind });

describe('the work plane (AC4, AC8)', () => {
  const research = { ...on, enabled: { ...on.enabled, research: true } };
  const discovery = { ...research, enabled: { ...research.enabled, discovery: true } };
  const none = { pick: () => null, releases: () => [], topics: () => [], scans: () => [], launches: () => [] };
  it('starts no agent job while the block stands, one kind at a time; a launch still runs', () => {
    const root = fresh();
    blocked(root, T0, new Date(T0 + 20 * H).toISOString());
    const at = (now: number, deps: object, schedule: ScheduleState = {}, a = research) => {
      writeSchedule(root, schedule);
      return nextJob(a, root, { ...none, now: () => now, ...deps })?.kind ?? null;
    };
    const cases: [Job['kind'], object, ScheduleState, typeof research?][] = [
      ['resume', {}, { due: [{ topic: T, storyId: S1, why: 'backoff', at: 'x' }] }],
      ['release', { releases: () => [job('release', S1)] }, {}],
      ['pick', { pick: () => job('pick', S1) }, {}],
      ['discovery', {}, {}, discovery],
      ['topic', { topics: () => [job('topic')] }, {}],
      ['scan', { scans: () => [job('scan')] }, {}],
    ];
    for (const [kind, deps, schedule, a] of cases) {
      expect(at(T0, deps, schedule, a), kind).toBeNull(); // blocked
      expect(at(T0 + 21 * H, deps, schedule, a), kind).toBe(kind); // the reset passed: offered again
    }
    expect(at(T0, { launches: () => [job('launch', S1)] })).toBe('launch');
  });
  it('work runs nothing while blocked', async () => {
    const root = fresh();
    blocked(root);
    let ran = 0;
    const r = await work(on, root, {
      ...none,
      now: () => T0,
      pick: () => job('pick', S1),
      runPick: async () => (ran++, {}),
      runStory: async () => (ran++, { outcome: 'done', stage: '', halt: null, iterations: 0, costUsd: 0 }),
    });
    expect(r.outcome).toBe('idle');
    expect(ran).toBe(0);
  });
});

describe('the preflight (AC5)', () => {
  const claudeProblems = (p: { problems: string[] }) => p.problems.filter((x) => /claude|Claude/.test(x));
  it('a standing block replaces the generic sentence with its own, the same on every pass', () => {
    const block: AgentBlock = { cause: 'signed-out', line: LINE, resetsAtIso: null, at: 'x' };
    const one = preflight(on, '/r', { ...pre(false), block: () => block });
    expect(claudeProblems(one)).toEqual(['Claude is signed out: run claude /login']);
    expect(preflight(on, '/r', { ...pre(false), block: () => ({ ...block, at: 'y' }) }).problems).toEqual(one.problems);
    const spent = { ...block, cause: 'usage-limit' as const, resetsAtIso: '2026-11-03T08:00:00.000Z' };
    expect(claudeProblems(preflight(on, '/r', { ...pre(false), block: () => spent }))).toEqual([
      'the Claude allowance is spent until 2026-11-03T08:00:00.000Z',
    ]);
    expect(
      claudeProblems(preflight(on, '/r', { ...pre(false), block: () => ({ ...spent, resetsAtIso: null }) })),
    ).toEqual(['the Claude allowance is spent and its reset could not be read']);
  });
  it('without a block the generic sentence is unchanged; a pong passes whatever the block', () => {
    expect(claudeProblems(preflight(on, '/r', pre(false)))).toEqual([
      'claude -p did not answer within 60 s: is Claude Code logged in?',
    ]);
    const ok = preflight(on, '/r', {
      ...pre(true),
      block: () => ({ cause: 'signed-out', line: '', resetsAtIso: null, at: 'x' }),
    });
    expect(ok.ok).toBe(true);
  });
});

describe('the tick (AC6, AC7, AC8, AC10)', () => {
  it('two stories meet a signed-out agent: one mail over two ticks, none naming a story; a pong clears it and both are due', async () => {
    const root = fresh();
    const mail = new FakeMailer(root);
    for (const s of [S1, S2]) expect((await story(root, s, failed(SIGNED_OUT))).r.halt?.kind).toBe('agent-blocked');
    const same = () => ({ stage: 'script', next: 'agent: script.md' });
    // this week's digest already went: the weekly summary lists every halted run by design, and is not a halt mail
    writeSchedule(root, { digest: { lastSlot: lastSlot(T0, 'monday', 8, 'America/Los_Angeles') } });
    const r1 = await tick(on, root, { mail, now: () => T0 + 60_000, preflight: pre(false), ask: same });
    const r2 = await tick(on, root, { mail, now: () => T0 + 120_000, preflight: pre(false), ask: same });
    expect([r1.outcome, r2.outcome]).toEqual(['preflight', 'preflight']);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toContain('automation/preflight (preflight)');
    expect(mail.sent[0].text).toContain('Claude is signed out: run claude /login');
    expect(existsSync(blockPath(root))).toBe(true);
    // --preflight reports the block and writes nothing
    const before = readBlock(root);
    const dry = await tick(on, root, { mail, now: () => T0 + 150_000, preflight: pre(false), preflightOnly: true });
    expect(dry.actions[0]).toContain('Claude is signed out');
    expect(readBlock(root)).toEqual(before);
    // the pong: the block goes, the preflight recovers, both stories are due again in the same pass
    const r3 = await tick(on, root, { mail, now: () => T0 + 180_000, preflight: pre(true), ask: same });
    expect(r3.outcome).toBe('ok');
    expect(r3.actions).toContain('agent block cleared');
    expect(r3.actions).toContain('preflight recovered');
    expect(existsSync(blockPath(root))).toBe(false);
    expect(existsSync(join(root, '.automation', PREFLIGHT_HALT))).toBe(false);
    expect(
      readSchedule(root)
        .due?.map((d) => [d.storyId, d.why])
        .sort(),
    ).toEqual([
      [S1, 'unblocked'],
      [S2, 'unblocked'],
    ]);
    expect(
      nextJob(on, root, { pick: () => null, launches: () => [], releases: () => [], now: () => T0 }),
    ).toMatchObject({ kind: 'resume' });
    for (const m of mail.sent) expect(`${m.subject}\n${m.text}`).not.toMatch(/decision:a|decision:b/);
    expect(mail.sent.filter((m) => /blocked:/.test(m.subject))).toHaveLength(1);
  });
  it('a passed reset lifts it without any pong: the preflight does not report it and the tick removes the file', async () => {
    const root = fresh();
    blocked(root, T0, new Date(T0 + 20 * H).toISOString());
    const past = () => T0 + 21 * H;
    const r = await tick(on, root, { mail: null, now: past, preflight: pre(false) });
    expect(r.outcome).toBe('preflight');
    expect(r.actions).toContain('agent block cleared');
    expect(r.actions.join('\n')).toContain('did not answer'); // the generic sentence: no block stands
    expect(existsSync(blockPath(root))).toBe(false);
  });
});

describe('resume, stuck, notify, status (AC7, AC9, AC11)', () => {
  const h = (extra: Partial<Halt> = {}): Halt => ({
    kind: 'agent-blocked',
    stage: 'script',
    why: 'every agent is blocked',
    unblock: { kind: 'fix', text: 'run claude /login' },
    at: new Date(T0).toISOString(),
    runId: 'r1',
    board: { stage: 'script', next: 'agent: script.md' },
    ...extra,
  });
  const same = () => ({ stage: 'script', next: 'agent: script.md' });
  it('is not retryable, never rewritten, not stuck, not mailed, and not due while the block stands', async () => {
    const root = fresh();
    writeHalt(runDir(T, S1, root), h());
    blocked(root);
    const later = () => T0 + 30 * 24 * H;
    expect(retryable(h())).toBe(false);
    expect(dueResumes(on, root, { now: () => T0, ask: () => ({ stage: 'x', next: 'moved' }) })).toEqual([]);
    expect(readHalt(runDir(T, S1, root))?.kind).toBe('agent-blocked');
    expect(stuckRows(on, root, { now: later, ask: same }).stuck).toEqual([]);
    const mail = new FakeMailer(root);
    expect(await notifyHalts(on, mail, root, { now: () => T0 })).toEqual([]);
    rmSync(blockPath(root));
    expect(dueResumes(on, root, { now: () => T0, ask: same })).toMatchObject([{ storyId: S1, why: 'unblocked' }]);
  });
  it('a halted topic run that named the block comes back as a topic job, never as a story resume', async () => {
    const root = fresh();
    mkdirSync(join(root, 'proposals'), { recursive: true });
    const FIX = join(ROOT, 'tests', 'fixtures', 'proposals');
    const topic = 'ev-running-costs';
    writeFileSync(
      proposalPath(topic, root),
      toJson({ ...readJson<Proposal>(join(FIX, 'good.json'))!, status: 'approved', decidedBy: 'Jon' }),
    );
    writeFileSync(reviewPath(topic, root), toJson(readJson<ProposalReview>(join(FIX, 'good.review.json'))!));
    writeHalt(topicRunFolder(topic, root), h());
    expect(dueResumes(on, root, { now: () => T0, ask: same }).map((d) => d.topic)).not.toContain(topic);
    expect(topicJobs(root, () => false)).toMatchObject([{ kind: 'topic', topic }]);
    writeHalt(topicRunFolder(topic, root), h({ kind: 'step-failed' }));
    expect(topicJobs(root, () => false)).toEqual([]); // any other halt still holds it
  });
  it('status starts with the standing block and is unchanged without one', () => {
    const root = fresh();
    const rows = statusOf(root);
    const plain = renderStatus(rows);
    expect(renderStatus(rows, [], null)).toBe(plain);
    const b = blocked(root, T0, new Date(T0 + 20 * H).toISOString());
    const text = renderStatus(rows, [], b);
    expect(text.split('\n')[0]).toBe(
      `AGENTS BLOCKED (usage-limit, resets ${b.resetsAtIso}) since ${b.at}: no agent job starts until it lifts`,
    );
    expect(text.slice(text.indexOf('\n') + 1)).toBe(plain);
  });
});
