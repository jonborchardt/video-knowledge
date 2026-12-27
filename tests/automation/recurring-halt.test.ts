// A recurring defect halt files one orch ticket (ticket 0713): three runs halting the same kind at the same stage in
// seven days file once through a fake orch on PATH; an open ticket, the daily cap, a person's or a service's halt and
// the switch off file nothing; a missing, failing or hanging orch leaves the run's result as it was.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULTS, type Automation } from '../../src/shared/automation';
import type { BoardNext } from '../../src/orchestration/production';
import { type Halt, type JournalEntry, readHalt, readJournal, runDir } from '../../src/orchestration/run/journal';
import { fileRecurringHalt, recordPath } from '../../src/orchestration/run/recurring-halt';
import { runStory } from '../../src/orchestration/run/runner';
import type { StepOutcome } from '../../src/orchestration/run/steps';

const FAKE = join(process.cwd(), 'tests', 'automation', 'fake-orch.mjs');
const T = 'heat-pumps';
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const SECRET = 'sekrit-approval-value';
const on: Automation = { ...DEFAULTS, enabled: { ...DEFAULTS.enabled, recurringTickets: true } };

const roots: string[] = [];
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
afterEach(async () => {
  for (const r of roots.splice(0)) {
    // the timed-out fake (a grandchild under cmd.exe on Windows) is stopped; its folder frees a moment after it ends
    const file = join(r, 'orch', 'hang.pid');
    if (existsSync(file))
      try {
        process.kill(Number(readFileSync(file, 'utf8')));
      } catch {
        /* already gone */
      }
    for (let i = 0; ; i++)
      try {
        rmSync(r, { recursive: true, force: true });
        break;
      } catch (err) {
        if (i >= 50) throw err;
        await sleep(100);
      }
  }
});
/** A temp repo root with the fake orch's shim in `bin/` (or not) and its record folder `orch/`. */
const setup = (shim = true) => {
  const root = mkdtempSync(join(tmpdir(), 'vk-recurring-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'orch'));
  if (shim && process.platform === 'win32')
    writeFileSync(join(bin, 'orch.cmd'), `@"${process.execPath}" "${FAKE}" %*\r\n`);
  else if (shim) {
    writeFileSync(join(bin, 'orch'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
    chmodSync(join(bin, 'orch'), 0o755);
  }
  // PATH is the shim's folder only, so no real orch is ever reached
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^path$/i.test(k))),
    PATH: bin,
    FAKE_ORCH_DIR: join(root, 'orch'),
    APPROVAL_SECRET: SECRET,
  };
  return { root, env };
};
type Call = { argv: string[]; bodyExisted: boolean | null; body: string | null; envKeys: string[] };
const calls = (root: string): Call[] => {
  const p = join(root, 'orch', 'calls.jsonl');
  return existsSync(p)
    ? readFileSync(p, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Call)
    : [];
};

const board = (stage: string): BoardNext =>
  ({
    topic: T,
    story: 's',
    stage,
    next: 'agent: graphics.md',
    steps: [],
    halt: null,
    done: false,
  }) as unknown as BoardNext;
/** One story run that halts `unexpected-edit` at `graphics`, its step log carrying the secret. */
const haltRun = (
  root: string,
  env: NodeJS.ProcessEnv,
  n: number,
  a = on,
  extra: { orchTimeoutMs?: number; now?: () => number } = {},
) =>
  runStory(T, `decision:s${n}`, a, {
    approver: 'automated: test',
    root,
    git: 'none',
    runId: `run-${n}`,
    now: () => NOW + n * 60_000,
    env,
    validate: () => ({ ok: true, output: '' }),
    hooks: {
      snapshot: () => {},
      guard: () => ({ ok: true, why: '', kept: [] }),
      componentCheck: () => ({ ok: true, output: '' }),
    },
    ask: () => ({
      ...board('graphics'),
      steps: [{ kind: 'prompt', text: 'Read src/modules/video/briefs/graphics.md and follow it.\nScenes: sc4' }],
    }),
    exec: async (_a, _s, ctx) => {
      writeFileSync(ctx.logPath, `line one\nApproval key ${SECRET} leaked here\nthe last line of run ${n}\n`);
      return {
        kind: 'prompt',
        ok: false,
        exit: 0,
        ms: 1,
        costUsd: 0,
        sessionId: null,
        guardFailed: true,
        error: `wrote package.json (${SECRET})`,
        log: ctx.logPath,
      } as StepOutcome;
    },
    ...extra,
  });
const ticketLines = (root: string, n: number) =>
  readJournal(runDir(T, `decision:s${n}`, root)).filter((e) => e.kind === 'ticket');

describe('a recurring defect halt files one orch ticket', () => {
  it('three runs file once on the third halt, with the argv, the body file and a redacted body (AC2, AC4, AC7b)', async () => {
    const { root, env } = setup();
    await haltRun(root, env, 1);
    await haltRun(root, env, 2);
    expect(calls(root)).toEqual([]);
    const r = await haltRun(root, env, 3);
    expect(r.halt?.kind).toBe('unexpected-edit');
    const c = calls(root);
    expect(c).toHaveLength(1);
    const [, , title, ...rest] = c[0].argv;
    expect(c[0].argv.slice(0, 2)).toEqual(['ticket', 'add']);
    expect(title).toBe('Recurring halt: unexpected-edit at graphics');
    expect(rest.slice(0, 6)).toEqual(['--type', 'bug', '--area', 'other', '--body-file', rest[5]]);
    expect(rest.slice(6)).toEqual(['--json']);
    expect(c[0].bodyExisted).toBe(true);
    expect(existsSync(rest[5])).toBe(false); // removed afterwards
    const body = c[0].body!;
    expect(body.startsWith('## What')).toBe(true);
    expect(body).toContain('wrote package.json');
    expect(body).toContain('the last line of run 3');
    for (const id of ['run-1', 'run-2', 'run-3']) expect(body).toContain(id);
    expect(body).toContain("Unblock: the files were reverted; read the agent's session");
    expect(body).not.toContain(SECRET);
    expect(body).toContain('[redacted]');
    expect(c[0].envKeys).not.toContain('APPROVAL_SECRET');
    expect(ticketLines(root, 3)).toMatchObject([{ kind: 'ticket', ticket: '900' }]);
  });
  it('the third halt files when the journal stamps its halt line after the halt (an advancing clock)', async () => {
    const { root, env } = setup();
    await haltRun(root, env, 1);
    await haltRun(root, env, 2);
    let t = NOW + 3 * 60_000;
    await haltRun(root, env, 3, on, { now: () => (t += 1) });
    const halt = readHalt(runDir(T, 'decision:s3', root))!;
    const line = readJournal(runDir(T, 'decision:s3', root)).find((e) => e.kind === 'halt')!;
    expect(Date.parse(line.at)).toBeGreaterThan(Date.parse(halt.at));
    expect(calls(root).filter((x) => x.argv[1] === 'add')).toHaveLength(1);
  });
  it('an id outside [A-Za-z0-9_-] is no id: one journal line, no record', async () => {
    const { root, env } = setup();
    for (const n of [1, 2]) await haltRun(root, env, n);
    await haltRun(root, { ...env, FAKE_ORCH_ID: '9%PATH%' }, 3);
    expect(ticketLines(root, 3)).toMatchObject([{ error: expect.stringContaining('printed no ticket id') }]);
    expect(existsSync(recordPath(root))).toBe(false);
  });
  it('a fourth halt while the ticket is open files nothing more; the record holds the key and the id (AC3)', async () => {
    const { root, env } = setup();
    for (const n of [1, 2, 3, 4]) await haltRun(root, env, n);
    const c = calls(root);
    expect(c.map((x) => x.argv.slice(0, 3))).toEqual([
      ['ticket', 'add', 'Recurring halt: unexpected-edit at graphics'],
      ['ticket', 'show', '900'],
    ]);
    const rec = JSON.parse(readFileSync(recordPath(root), 'utf8')) as { filings: { key: string; ticket: string }[] };
    expect(rec.filings).toMatchObject([{ key: 'Recurring halt: unexpected-edit at graphics', ticket: '900' }]);
    expect(ticketLines(root, 4)).toHaveLength(1);
  });
  it('a done ticket lets the key file again', async () => {
    const { root, env } = setup();
    for (const n of [1, 2, 3]) await haltRun(root, env, n);
    await haltRun(root, { ...env, FAKE_ORCH_STATUS: 'done' }, 4);
    expect(calls(root).filter((x) => x.argv[1] === 'add')).toHaveLength(2);
  });
  it('after five filings in 24 hours a sixth key files nothing (AC5)', async () => {
    const { root, env } = setup();
    mkdirSync(join(root, '.automation'));
    const at = new Date(NOW - 3600_000).toISOString();
    writeFileSync(
      recordPath(root),
      JSON.stringify({
        filings: [1, 2, 3, 4, 5].map((i) => ({ key: `Recurring halt: k${i} at s`, ticket: `${i}`, at })),
      }),
    );
    for (const n of [1, 2, 3]) await haltRun(root, env, n);
    expect(calls(root)).toEqual([]);
    expect(ticketLines(root, 3)[0].error).toContain('5 filings in 24 hours');
  });
  it('a person or a service halt in three runs never calls orch (AC6)', () => {
    const { root, env } = setup();
    for (const kind of ['awaiting-person', 'deploy-timeout'] as const)
      for (const n of [1, 2, 3]) {
        const at = new Date(NOW + n * 60_000).toISOString();
        const h: Halt = {
          kind,
          stage: 'release',
          why: 'x',
          unblock: { kind: 'decide', text: 'y' },
          at,
          runId: `${kind}-${n}`,
          board: { stage: 'release', next: '' },
        };
        const dir = runDir(T, `decision:${kind}-${n}`, root);
        const journal = (e: Omit<JournalEntry, 'at' | 'runId'>) =>
          writeFileSync(join(dir, 'journal.jsonl'), JSON.stringify({ at, runId: h.runId, ...e }) + '\n', { flag: 'a' });
        journal({ stage: 'release', next: '', step: kind, kind: 'halt', attempt: 0, error: 'x' });
        fileRecurringHalt(on, h, { root, dir, env, journal });
      }
    expect(calls(root)).toEqual([]);
  });
  it('with the switch off a qualifying halt calls nothing and writes no record (AC8)', async () => {
    const { root, env } = setup();
    for (const n of [1, 2, 3]) await haltRun(root, env, n, DEFAULTS);
    expect(calls(root)).toEqual([]);
    expect(existsSync(recordPath(root))).toBe(false);
  });
  describe('a failing orch leaves the run as the switch off would, with one journal line (AC7)', () => {
    const cases: [string, (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv, boolean, RegExp][] = [
      ['absent from PATH', (env) => env, false, /not on PATH/],
      ['exits 1', (env) => ({ ...env, FAKE_ORCH_MODE: 'fail' }), true, /exited 1/],
      ['hangs past the timeout', (env) => ({ ...env, FAKE_ORCH_MODE: 'hang' }), true, /timed out/],
    ];
    for (const [name, envOf, shim, error] of cases)
      it(
        name,
        async () => {
          const off = setup();
          for (const n of [1, 2]) await haltRun(off.root, off.env, n, DEFAULTS);
          const expected = await haltRun(off.root, off.env, 3, DEFAULTS);
          const { root, env } = setup(shim);
          for (const n of [1, 2]) await haltRun(root, env, n, DEFAULTS);
          const r = await haltRun(root, envOf(env), 3, on, { orchTimeoutMs: 1500 });
          // a fake that hangs may still be starting when the timeout fires: wait for its pid so afterEach stops it
          const pidFile = join(root, 'orch', 'hang.pid');
          for (let i = 0; i < 100 && name.startsWith('hangs') && !existsSync(pidFile); i++) await sleep(100);
          expect({ outcome: r.outcome, halt: r.halt }).toEqual({ outcome: expected.outcome, halt: expected.halt });
          expect(readHalt(runDir(T, 'decision:s3', root))).toEqual(readHalt(runDir(T, 'decision:s3', off.root)));
          const lines = ticketLines(root, 3);
          expect(lines).toHaveLength(1);
          expect(lines[0].error).toMatch(error);
          expect(existsSync(recordPath(root))).toBe(false);
        },
        20_000,
      );
  });
});
