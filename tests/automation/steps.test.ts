import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadAutomation } from '../../src/shared/automation';
import { alive } from '../../src/orchestration/run/proc';
import { ENV_BASE } from '../../src/orchestration/run/agent';
import {
  envFor,
  execStep,
  outcomeFields,
  parseRun,
  roleOf,
  timeoutFor,
  validatorFor,
} from '../../src/orchestration/run/steps';
import { type AttemptRecord, readAttempts } from '../../src/orchestration/run/journal';

const tmp = mkdtempSync(join(tmpdir(), 'vk-steps-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const a = loadAutomation(tmp);
const FAKE_STEP = join(process.cwd(), 'tests', 'automation', 'fake-step.mjs');
const FAKE_CLAUDE = join(process.cwd(), 'tests', 'automation', 'fake-claude.mjs');
const fakeStep =
  (...args: string[]) =>
  (): [string, string[]] => [process.execPath, [FAKE_STEP, ...args]];
const ctx = (over: Record<string, unknown> = {}) => ({
  topic: 'heat-pumps',
  storyId: 'decision:when-does-it-pay',
  root: tmp,
  approver: 'automated: run 1',
  role: 'writer' as const,
  logPath: join(tmp, `step-${Math.random().toString(36).slice(2, 7)}.log`),
  env: {
    PATH: process.env.PATH,
    AZURE_SPEECH_KEY: 'k',
    YOUTUBE_OAUTH_CREDENTIALS_PATH: 'p',
    MAIL_USER: 'm',
    X_A_API_KEY: 'x',
  },
  ...over,
});

describe('parseRun', () => {
  it('splits an npm run line and fills the approver placeholder', () => {
    const r = parseRun('npm run script -- lock t s --approved-by "<approver>"', 'automated: run 1');
    expect(r).toEqual({ cli: 'script', args: ['lock', 't', 's', '--approved-by', 'automated: run 1'] });
  });
  it('anything else is null', () => expect(parseRun('watch the draft', 'x')).toBeNull());
  it('timeoutFor reads the verb, then the cli, then the default', () => {
    expect(timeoutFor(a, 'video', ['render', 't', 's'])).toBe(240 * 60_000);
    expect(timeoutFor(a, 'script', ['validate'])).toBe(30 * 60_000);
  });
});

describe('roleOf and validatorFor', () => {
  const prompt = (brief: string) => ({
    kind: 'prompt' as const,
    text: `Read src/modules/x/briefs/${brief} and follow it.\nTopic: t\nStory: s`,
  });
  it('maps briefs to roles', () => {
    expect(roleOf(prompt('script-review.md'))).toBe('reviewer');
    expect(roleOf(prompt('graphics.md'))).toBe('graphics');
    expect(roleOf(prompt('extract.md'))).toBe('extraction');
    expect(roleOf(prompt('collect.md'))).toBe('collect');
    expect(roleOf(prompt('draft-review.md'))).toBe('draftReview');
    expect(roleOf(prompt('page-review.md'))).toBe('reviewer');
    expect(roleOf(prompt('script.md'))).toBe('writer');
  });
  it('names the validator the brief used to run itself', () => {
    expect(validatorFor(prompt('script.md'), 't', 's')).toEqual({ cli: 'script', args: ['validate', 't', 's'] });
    expect(validatorFor(prompt('graphics.md'), 't', 's')).toEqual({ cli: 'video', args: ['check', 't', 's'] });
    expect(validatorFor(prompt('stories.md'), 't', 's')).toEqual({ cli: 'stories', args: ['discover', 't'] });
    expect(validatorFor({ kind: 'do', text: 'x' }, 't', 's')).toBeNull();
  });
});

describe('envFor (one key family per verb, nothing for the rest)', () => {
  const env = {
    PATH: '/bin',
    AZURE_SPEECH_KEY: 'k',
    YOUTUBE_OAUTH_CREDENTIALS_PATH: 'p',
    MAIL_USER: 'm',
    X_A_API_KEY: 'x',
    APPROVAL_SECRET: 's',
  };
  it('a renderer-loading verb gets no secret', () => {
    const e = envFor('video', ['check', 't', 's'], env);
    for (const k of [
      'AZURE_SPEECH_KEY',
      'YOUTUBE_OAUTH_CREDENTIALS_PATH',
      'MAIL_USER',
      'X_A_API_KEY',
      'APPROVAL_SECRET',
    ])
      expect(e[k]).toBeUndefined();
    expect(e.PATH).toBe('/bin');
    expect(e.VK_AGENT).toBeUndefined();
  });
  it('a child never gets the OpenAI or Anthropic keys', () => {
    const e = envFor('video', ['spike', 't', 's'], { ...env, OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'k' });
    expect(e.OPENAI_API_KEY).toBeUndefined();
    expect(e.ANTHROPIC_API_KEY).toBeUndefined();
    expect(envFor('publish', ['upload'], { ...env, OPENAI_API_KEY: 'o' }).OPENAI_API_KEY).toBeUndefined();
  });
  it("a child never inherits the runner's own node and tsx settings (a tsconfig path relative to another cwd broke a spawned CLI)", () => {
    const e = envFor('validate', [], { ...env, NODE_OPTIONS: '--import x', TSX_TSCONFIG_PATH: 'tsconfig.json' });
    expect(e.NODE_OPTIONS).toBeUndefined();
    expect(e.TSX_TSCONFIG_PATH).toBeUndefined();
    expect(e.PATH).toBe('/bin');
  });
  it('no video verb gets the Azure key: final narrates through the worker, which loads .env itself', () => {
    const e = envFor('video', ['final', 't', 's'], env);
    expect(e.AZURE_SPEECH_KEY).toBeUndefined();
    expect(e.VK_NO_DOTENV).toBe('1');
  });
  it('publish gets YouTube only, social X only', () => {
    expect(envFor('publish', ['upload'], env).YOUTUBE_OAUTH_CREDENTIALS_PATH).toBe('p');
    expect(envFor('publish', ['upload'], env).MAIL_USER).toBeUndefined();
    expect(envFor('social', ['post'], env).X_A_API_KEY).toBe('x');
    expect(envFor('social', ['post'], env).YOUTUBE_OAUTH_CREDENTIALS_PATH).toBeUndefined();
    expect(envFor('video', ['final', 't', 's'], env).YOUTUBE_OAUTH_CREDENTIALS_PATH).toBeUndefined();
  });
  // the families as they stand in steps.ts: a change there must change this table too
  const FAMILIES: Record<string, RegExp | undefined> = {
    publish: /^(YOUTUBE_|APPROVAL_)/,
    social: /^X_/,
    topics: /^APPROVAL_/,
    article: /^APPROVAL_/,
    mail: /^MAIL_/,
    video: undefined,
    validate: undefined,
  };
  const mixed = {
    ...env,
    Path: 'C:\\bin',
    SystemRoot: 'C:\\Windows',
    WATCHER_DIR: '../w',
    CLOUDFLARE_API_TOKEN: 'c',
    GH_TOKEN: 'g',
    ACME_SIGNING_SECRET: 'a',
    CLAUDE_CODE_OAUTH_TOKEN: 't',
    OPENAI_API_KEY: 'o',
    ANTHROPIC_API_KEY: 'k',
    VK_AGENT: '1',
    VK_WRITABLE: 'x',
    VK_SHELL: 'y',
    NODE_OPTIONS: '--import x',
    TSX_TSCONFIG_PATH: 'tsconfig.json',
  };
  it("is an allow-list for every verb: the base names, the verb's family and VK_NO_DOTENV, nothing else", () => {
    const base = new Set(ENV_BASE.map((k) => k.toUpperCase()));
    for (const [cli, family] of Object.entries(FAMILIES)) {
      const e = envFor(cli, [], mixed);
      const expected = Object.keys(mixed).filter((k) => base.has(k.toUpperCase()) || family?.test(k));
      expect(Object.keys(e).sort(), cli).toEqual([...expected, 'VK_NO_DOTENV'].sort());
      for (const k of ['CLOUDFLARE_API_TOKEN', 'GH_TOKEN', 'ACME_SIGNING_SECRET', 'CLAUDE_CODE_OAUTH_TOKEN'])
        expect(k in e, `${cli} ${k}`).toBe(false);
      for (const k of ['VK_AGENT', 'VK_WRITABLE', 'VK_SHELL', 'NODE_OPTIONS', 'TSX_TSCONFIG_PATH'])
        expect(k in e, `${cli} ${k}`).toBe(false);
    }
  });
  it('a Windows-cased name passes under the casing it came with', () => {
    const e = envFor('video', ['check'], mixed);
    expect(e.Path).toBe('C:\\bin');
    expect(e.SystemRoot).toBe('C:\\Windows');
  });
});

describe('execStep: run', () => {
  it('RESULT: FAILED with exit 0 is not ok', async () => {
    const o = await execStep(
      a,
      { kind: 'run', text: 'npm run video -- qa t s' },
      ctx({ argvOf: fakeStep('--print', 'RESULT: FAILED (x)') }),
    );
    expect(o.ok).toBe(false);
    expect(o.exit).toBe(0);
  });
  it('a timed-out child is killed and leaves no orphan', async () => {
    const o = await execStep(
      a,
      { kind: 'run', text: 'npm run video -- qa t s' },
      ctx({ argvOf: fakeStep('--sleep', '5000'), timeoutMs: 1000 }),
    );
    expect(o.error).toBe('timeout');
    expect(o.pid).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(o.pid!)).toBe(false);
  });
  it('the child of a renderer-loading verb sees no secret family', async () => {
    const dump = join(tmp, 'child-env.json');
    const o = await execStep(
      a,
      { kind: 'run', text: 'npm run video -- check t s' },
      ctx({ argvOf: fakeStep('--dump-env', dump) }),
    );
    expect(o.ok).toBe(true);
    const env = JSON.parse(readFileSync(dump, 'utf8')) as Record<string, string>;
    for (const k of ['AZURE_SPEECH_KEY', 'YOUTUBE_OAUTH_CREDENTIALS_PATH', 'MAIL_USER', 'X_A_API_KEY'])
      expect(env[k]).toBeUndefined();
  });
  it('stale render bundles are deleted before a render, not before a validate', async () => {
    const t = join(tmp, 'temp');
    const mk = () => {
      mkdirSync(join(t, 'remotion-webpack-bundle-x'), { recursive: true });
      mkdirSync(join(t, 'react-motion-render-y'), { recursive: true });
      mkdirSync(join(t, 'unrelated'), { recursive: true });
    };
    mk();
    await execStep(a, { kind: 'run', text: 'npm run script -- validate t s' }, ctx({ argvOf: fakeStep(), tmpDir: t }));
    expect(existsSync(join(t, 'remotion-webpack-bundle-x'))).toBe(true);
    await execStep(a, { kind: 'run', text: 'npm run video -- render t s' }, ctx({ argvOf: fakeStep(), tmpDir: t }));
    expect(existsSync(join(t, 'remotion-webpack-bundle-x'))).toBe(false);
    expect(existsSync(join(t, 'react-motion-render-y'))).toBe(false);
    expect(existsSync(join(t, 'unrelated'))).toBe(true);
  });
  it('reports the child pid as it spawns, so a takeover can kill it', async () => {
    const pids: number[] = [];
    const o = await execStep(
      a,
      { kind: 'run', text: 'npm run video -- qa t s' },
      ctx({ argvOf: fakeStep(), onSpawn: (pid: number) => pids.push(pid) }),
    );
    expect(pids).toEqual([o.pid]);
  });
  it('a do step is a person’s', async () => {
    const o = await execStep(a, { kind: 'do', text: 'watch it' }, ctx());
    expect(o.ok).toBe(false);
    expect(o.error).toMatch(/person/);
  });
});

describe('execStep: prompt with the validator loop', () => {
  const fake = { ...a, agents: { ...a.agents, command: `node ${FAKE_CLAUDE}` } };
  const prompt = {
    kind: 'prompt' as const,
    text: 'Read src/modules/script/briefs/script.md and follow it.\nTopic: t\nStory: s',
  };
  const scenario = (name: string) => {
    const p = join(tmp, `${name}.json`);
    writeFileSync(p, JSON.stringify([{ match: '.', actions: [], cost: 0.5 }]));
    return p;
  };
  it('a validator that fails once resumes the same session exactly once', async () => {
    const once = join(tmp, 'once-a');
    const log = join(tmp, 'claude-log-a.jsonl');
    const o = await execStep(
      fake,
      prompt,
      ctx({
        argvOf: fakeStep('--once-file', once),
        env: { ...process.env, FAKE_CLAUDE_SCENARIO: scenario('s1'), FAKE_CLAUDE_LOG: log },
      }),
    );
    expect(o.ok).toBe(true);
    expect(o.costUsd).toBe(1);
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain('--resume');
    expect(calls[1][calls[1].indexOf('--resume') + 1]).toBe(o.sessionId);
    expect(calls[1][calls[1].indexOf('-p') + 1]).toMatch(/findings: one sentence/);
  });
  it('a validator that never passes ends the step not ok after the rounds, with the last findings', async () => {
    const log = join(tmp, 'claude-log-b.jsonl');
    const o = await execStep(
      fake,
      prompt,
      ctx({
        argvOf: fakeStep('--print', 'findings: still wrong', '--exit', '2'),
        env: { ...process.env, FAKE_CLAUDE_SCENARIO: scenario('s2'), FAKE_CLAUDE_LOG: log },
      }),
    );
    expect(o.ok).toBe(false);
    expect(o.error).toMatch(/still wrong/);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(1 + a.runs.validationRounds);
  });
  it('two validator rounds record two attempts under the journal line and one outcome whose cost and tokens are the sums', async () => {
    const once = join(tmp, 'once-c');
    const run = join(tmp, 'run-c');
    const sc = join(tmp, 's-sum.json');
    writeFileSync(
      sc,
      JSON.stringify([{ match: '.', actions: [], cost: 0.5, tokens: { input: 100, output: 20 }, turns: 3 }]),
    );
    const o = await execStep(
      fake,
      prompt,
      ctx({
        argvOf: fakeStep('--once-file', once),
        env: { ...process.env, FAKE_CLAUDE_SCENARIO: sc },
        attempts: { dir: run, line: 7 },
      }),
    );
    expect(o.ok).toBe(true);
    expect(o.rounds).toBe(2);
    expect(o.costUsd).toBe(1);
    expect(o.modelRequested).toBe('opus');
    expect(o.models).toEqual([
      {
        model: 'fake-sonnet',
        canonical: 'fake-sonnet',
        tokens: { input: 200, output: 40, cacheRead: 0, cacheCreate: 0 },
        costUsd: 1,
      },
    ]);
    expect(o.turns).toBe(6);
    expect(o.apiMs).toBe(1600);
    expect(o.overCap).toBe(false);
    expect(existsSync(join(run, 'agents', '7-1.json'))).toBe(true);
    expect(existsSync(join(run, 'agents', '7-2.json'))).toBe(true);
    const recs = readAttempts(run);
    expect(recs.map((r) => [r.line, r.round])).toEqual([
      [7, 1],
      [7, 2],
    ]);
    const r1 = recs[0];
    expect(r1).toMatchObject({
      step: 'Read src/modules/script/briefs/script.md and follow it.',
      role: 'writer',
      modelRequested: 'opus',
      effort: a.agents.effort,
      turns: 3,
      costUsd: 0.5,
      budgetUsd: 8,
      overCap: false,
      exit: 0,
      isError: false,
      subtype: 'success',
      stopReason: 'end_turn',
      errors: [],
      denials: [],
      resumedFrom: null,
    });
    expect(r1.models[0].model).toBe('fake-sonnet');
    expect(r1.sessionId).toBe(o.sessionId);
    expect(r1.finishedAt).toBeTruthy();
    expect(recs[1].resumedFrom).toBe(o.sessionId);
    // usage, outcome and error metadata only: never the prompt, the reply or stdout
    const raw = JSON.parse(readFileSync(join(run, 'agents', '7-1.json'), 'utf8')) as Record<string, unknown>;
    for (const k of ['prompt', 'text', 'result', 'stdout', 'reply']) expect(raw).not.toHaveProperty(k);
    expect(JSON.stringify(raw)).not.toContain('fake agent:');
  });
  it('a failed attempt (is_error) is recorded with its cost; the outcome carries the same', async () => {
    const run = join(tmp, 'run-d');
    const sc = join(tmp, 's-err.json');
    writeFileSync(sc, JSON.stringify([{ match: '.', actions: [], cost: 0.7, error: true }]));
    const o = await execStep(
      fake,
      prompt,
      ctx({ argvOf: fakeStep(), env: { ...process.env, FAKE_CLAUDE_SCENARIO: sc }, attempts: { dir: run, line: 2 } }),
    );
    expect(o.ok).toBe(false);
    expect(o.costUsd).toBe(0.7);
    const [r] = readAttempts(run);
    expect(r).toMatchObject({
      line: 2,
      round: 1,
      costUsd: 0.7,
      isError: true,
      exit: 1,
      subtype: 'error_during_execution',
    });
    expect(r.models[0].costUsd).toBe(0.7);
  });
  it('a usage limit is recorded as the cause on the attempt and the journal fields; the outcome is otherwise the same', async () => {
    const run = join(tmp, 'run-cause');
    const sc = join(tmp, 's-limit.json');
    const entry = { match: '.', actions: [], cost: 0, error: true, log: 'stderr-marker: retrying' };
    writeFileSync(sc, JSON.stringify([{ ...entry, result: 'Claude AI usage limit reached|1765918800' }]));
    const env = { ...process.env, FAKE_CLAUDE_SCENARIO: sc };
    const o = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 1 } }));
    const cause = { cause: 'usage-limit', resetsAt: '1765918800', resetsAtIso: '2025-12-16T21:00:00.000Z' };
    expect(readAttempts(run)[0].cause).toEqual(cause);
    expect(outcomeFields(o).cause).toEqual(cause);
    // what the runner acts on is what it was before the cause existed
    expect([o.ok, o.error, o.exit, o.rounds]).toEqual([false, 'error_during_execution', 1, 1]);
    expect(readFileSync(join(run, 'agents', '1-1.json'), 'utf8')).not.toContain('stderr-marker');

    writeFileSync(sc, JSON.stringify([{ ...entry, result: 'API Error: 401 Unauthorized' }]));
    const out = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 2 } }));
    expect(readAttempts(run)[1].cause).toEqual({ cause: 'signed-out' });
    expect(outcomeFields(out).cause).toEqual({ cause: 'signed-out' });
    expect([out.ok, out.error, out.exit, out.rounds]).toEqual([false, 'error_during_execution', 1, 1]);
  });
  it('the line a cause was read from rides on the outcome, redacted and one line, and never into the journal fields', async () => {
    const sc = join(tmp, 's-line.json');
    const key = 'sk-ant-a-test-key-value';
    writeFileSync(
      sc,
      JSON.stringify([{ match: '.', actions: [], cost: 0, error: true, result: `starting\nInvalid API key ${key}` }]),
    );
    const env = { ...process.env, FAKE_CLAUDE_SCENARIO: sc, ANTHROPIC_API_KEY: key };
    const o = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env }));
    expect(o.cause).toEqual({ cause: 'signed-out' });
    expect(o.causeLine).toBe('Invalid API key [redacted]');
    expect(outcomeFields(o)).not.toHaveProperty('causeLine');
  });
  it("the cause line redacts the agent's own token", async () => {
    const sc = join(tmp, 's-line-token.json');
    const token = 'sk-ant-oat01-test-token-value';
    writeFileSync(
      sc,
      JSON.stringify([{ match: '.', actions: [], cost: 0, error: true, result: `Invalid API key ${token}` }]),
    );
    const env = { ...process.env, FAKE_CLAUDE_SCENARIO: sc, CLAUDE_CODE_OAUTH_TOKEN: token };
    const o = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env }));
    expect(o.causeLine).toBe('Invalid API key [redacted]');
  });
  it('an ordinary failure and a success carry no cause field, whatever stderr or the reply says', async () => {
    const run = join(tmp, 'run-nocause');
    const sc = join(tmp, 's-nocause.json');
    const env = { ...process.env, FAKE_CLAUDE_SCENARIO: sc };
    writeFileSync(sc, JSON.stringify([{ match: '.', actions: [], cost: 0, error: true, result: 'bad file' }]));
    const bad = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 1 } }));
    expect([bad.ok, bad.error, bad.exit, bad.rounds]).toEqual([false, 'error_during_execution', 1, 1]);
    // a successful agent whose stderr shows a retried 429 and whose reply quotes a limit
    const quoted = { match: '.', actions: [], cost: 0, log: 'API Error: 429', result: 'usage limit reached' };
    writeFileSync(sc, JSON.stringify([quoted]));
    const good = await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 2 } }));
    expect([good.ok, good.error, good.exit, good.rounds]).toEqual([true, null, 0, 1]);
    for (const r of readAttempts(run)) expect(r).not.toHaveProperty('cause');
    for (const o of [bad, good]) {
      expect(o).not.toHaveProperty('cause');
      expect(outcomeFields(o)).not.toHaveProperty('cause');
    }
  });
  it('two runs that reach the same journal line (a crash, then a resume) keep both attempt records (review finding 8)', async () => {
    const run = join(tmp, 'run-f');
    const sc = join(tmp, 's-two.json');
    writeFileSync(sc, JSON.stringify([{ match: '.', actions: [], cost: 0.3 }]));
    const env = { ...process.env, FAKE_CLAUDE_SCENARIO: sc };
    await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 4, runId: 'r1' } }));
    await execStep(fake, prompt, ctx({ argvOf: fakeStep(), env, attempts: { dir: run, line: 4, runId: 'r2' } }));
    expect(existsSync(join(run, 'agents', '4-1-r1.json'))).toBe(true);
    expect(existsSync(join(run, 'agents', '4-1-r2.json'))).toBe(true);
    const recs = readAttempts(run);
    expect(recs.map((r) => [r.line, r.round, r.runId])).toEqual([
      [4, 1, 'r1'],
      [4, 1, 'r2'],
    ]);
    expect(recs.reduce((n, r) => n + r.costUsd, 0)).toBeCloseTo(0.6, 5);
  });
  it('a spawn error is recorded too: exit null, no cost, no model used, the model requested', async () => {
    const run = join(tmp, 'run-e');
    const broken = { ...fake, agents: { ...fake.agents, command: join(tmp, 'no-such-claude') } };
    const o = await execStep(broken, prompt, ctx({ argvOf: fakeStep(), attempts: { dir: run, line: 1 } }));
    expect(o.ok).toBe(false);
    const [r] = readAttempts(run);
    expect(r).toMatchObject({ exit: null, costUsd: 0, models: [], modelRequested: 'opus' });
    expect(r.finishedAt).toBeTruthy();
    const open: AttemptRecord | undefined = readAttempts(join(tmp, 'nowhere'))[0];
    expect(open).toBeUndefined();
  });
  it('the injected guard runs after every agent turn and a failing guard ends the step', async () => {
    const calls: string[] = [];
    const o = await execStep(
      fake,
      prompt,
      ctx({
        argvOf: fakeStep(),
        env: { ...process.env, FAKE_CLAUDE_SCENARIO: scenario('s3') },
        guard: () => {
          calls.push('guard');
          return { ok: false, why: 'package.json changed' };
        },
      }),
    );
    expect(calls).toEqual(['guard']);
    expect(o.ok).toBe(false);
    expect(o.error).toMatch(/package.json changed/);
    expect(o.guardFailed).toBe(true);
  });
});
