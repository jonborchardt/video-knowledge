// A recurring defect halt files one orch ticket (ticket 0713; orch's rule: 3 runs in 7 days, at most 5 filings in 24
// hours, one live ticket per key). Called from the story and the topic runner's `halt` after the halt line, under the
// run lock; off unless `enabled.recurringTickets`. Every orch call is bounded and every failure is one journal line:
// the run's result, halt and exit code never change.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Automation } from '../../shared/automation';
import { readJson, writeJsonAtomic } from '../../shared/io';
import { redact } from '../../shared/redact';
import { haltCause } from '../halt-cause';
import { REDACTED_KEY, secretValuesOf } from './agent';
import { type Halt, type JournalEntry, journaledHalts } from './journal';

const RECURRING_RUNS = 3;
const WINDOW_MS = 7 * 86400_000;
const DAY_MS = 86400_000;
const FILINGS_PER_DAY = 5;
const ORCH_TIMEOUT_MS = 30_000;
const LOG_TAIL = 20;
/** Under `.automation/` (AUTOMATION_DIR in runner.ts, spelled out here: runner.ts imports this module). */
export const recordPath = (root: string) => join(root, '.automation', 'recurring-halts.json');

interface Filing {
  key: string;
  ticket: string;
  at: string;
}
interface RecordFile {
  filings: Filing[];
}
export interface RecurringOptions {
  root: string;
  /** The halted run's folder (its `steps/<n>.log`). */
  dir: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  journal: (e: Omit<JournalEntry, 'at' | 'runId'>) => unknown;
}

const recurringKey = (h: Pick<Halt, 'kind' | 'stage'>) => `Recurring halt: ${h.kind} at ${h.stage}`;

export function fileRecurringHalt(a: Automation, h: Halt, o: RecurringOptions): void {
  if (!a.enabled.recurringTickets) return;
  const cause = haltCause(h.kind);
  if (cause !== 'defect' && cause !== 'recoverable') return;
  const journalTicket = (e: { error?: string; ticket?: string }) =>
    o.journal({ stage: h.stage, next: '', step: 'orch ticket', kind: 'ticket', attempt: 0, ...e });
  try {
    const now = Date.parse(h.at);
    const runs = new Map<string, { topic: string; storyId: string; at: string }>();
    // no upper bound: `halt()` stamps `h.at` before the journal stamps this halt's own line, which may land later
    for (const { topic, storyId, entry: e } of journaledHalts(o.root).halts) {
      if (e.step === h.kind && e.stage === h.stage && Date.parse(e.at) > now - WINDOW_MS)
        runs.set(e.runId, { topic, storyId, at: e.at });
    }
    if (runs.size < RECURRING_RUNS) return;
    const key = recurringKey(h);
    const record = readJson<RecordFile>(recordPath(o.root)) ?? { filings: [] };
    const last = record.filings.filter((f) => f.key === key).at(-1);
    if (last) {
      const shown = orch(['ticket', 'show', last.ticket, '--json'], o);
      const status = shown.ok ? statusOf(shown.out) : null;
      if (status === null || status === 'open' || status === 'in-progress')
        return void journalTicket({
          ticket: last.ticket,
          error: `not filed: ticket ${last.ticket} for "${key}" is ${status ?? `unreadable (${shown.ok ? 'no status' : shown.error})`}`,
        });
    }
    if (record.filings.filter((f) => Date.parse(f.at) > now - DAY_MS).length >= FILINGS_PER_DAY)
      return void journalTicket({ error: `not filed: ${FILINGS_PER_DAY} filings in 24 hours ("${key}")` });

    const tmp = mkdtempSync(join(tmpdir(), 'vk-ticket-'));
    try {
      const body = join(tmp, 'body.md');
      writeFileSync(
        body,
        bodyOf(
          h,
          [...runs].map(([runId, r]) => ({ runId, ...r })),
          o,
        ),
      );
      const added = orch(['ticket', 'add', key, '--type', 'bug', '--area', 'other', '--body-file', body, '--json'], o);
      if (!added.ok) return void journalTicket({ error: added.error });
      const ticket = idOf(added.out);
      if (!ticket)
        return void journalTicket({ error: `orch ticket add printed no ticket id: ${added.out.slice(0, 200)}` });
      record.filings.push({ key, ticket, at: h.at });
      mkdirSync(dirname(recordPath(o.root)), { recursive: true });
      writeJsonAtomic(recordPath(o.root), record);
      journalTicket({ ticket });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } catch (err) {
    try {
      journalTicket({ error: `orch ticket: ${(err as Error).message}` });
    } catch {
      /* the run's halt stands as written */
    }
  }
}

function bodyOf(h: Halt, runs: { runId: string; topic: string; storyId: string; at: string }[], o: RecurringOptions) {
  const secrets = secretValuesOf(o.env ?? process.env);
  const steps = join(o.dir, 'steps');
  const newest = existsSync(steps)
    ? readdirSync(steps)
        .filter((n) => /^\d+\.log$/.test(n))
        .sort((x, y) => parseInt(y) - parseInt(x))[0]
    : undefined;
  const tail = newest
    ? redact(readFileSync(join(steps, newest), 'utf8'), secrets)
        .trimEnd()
        .split('\n')
        .slice(-LOG_TAIL)
        .join('\n')
    : '(no step log)';
  const text = [
    '## What',
    '',
    `The runner halted \`${h.kind}\` at \`${h.stage}\` (cause: ${haltCause(h.kind)}) in ${runs.length} runs in the last 7 days; filed once by \`src/orchestration/run/recurring-halt.ts\`.`,
    '',
    `Why (the latest): ${h.why}`,
    '',
    'Runs:',
    ...runs.map((r) => `- ${r.topic} / ${r.storyId}, ${r.runId}, ${r.at}`),
    '',
    `Unblock: ${h.unblock.text}`,
    '',
    `The last lines of ${newest ? `steps/${newest}` : 'the step log'}:`,
    '',
    '```text',
    tail,
    '```',
    '',
    'Proposed change: find the code defect behind this halt and fix it, so the same halt stops recurring across runs.',
    '',
  ].join('\n');
  return redact(text, secrets);
}

const parse = (out: string): Record<string, unknown> | null => {
  try {
    const j = JSON.parse(out) as unknown;
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
/** `show --json` prints `{ ticket, ... }`. */
const statusOf = (out: string): string | null => {
  const s = (parse(out)?.ticket as { status?: unknown } | undefined)?.status;
  return typeof s === 'string' ? s : null;
};
/** A mutation's `--json` prints the ticket; an id outside `[A-Za-z0-9_-]` is no id (it reaches a cmd.exe line). */
const idOf = (out: string): string | null => {
  const j = parse(out);
  const id = (j?.ticket as { id?: unknown } | undefined)?.id ?? j?.id;
  const s = typeof id === 'number' || typeof id === 'string' ? String(id) : '';
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
};

type OrchResult = { ok: true; out: string } | { ok: false; error: string };
/** `orch` as a bounded child in the repo root, with no secret in its environment; on win32 the `orch.cmd` shim through
 *  a shell with every argument quoted, since Node refuses a `.cmd` without one (CVE-2024-27980). */
function orch(args: string[], o: RecurringOptions): OrchResult {
  const env = Object.fromEntries(Object.entries(o.env ?? process.env).filter(([k]) => !REDACTED_KEY.test(k)));
  const win = process.platform === 'win32';
  const opts = {
    cwd: o.root,
    env,
    encoding: 'utf8' as const,
    timeout: o.timeoutMs ?? ORCH_TIMEOUT_MS,
    windowsHide: true,
  };
  const r = win
    ? spawnSync(['orch.cmd', ...args].map((x) => `"${x.replaceAll('"', '""')}"`).join(' '), { ...opts, shell: true })
    : spawnSync('orch', args, opts);
  const what = `orch ${args.slice(0, 2).join(' ')}`;
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ETIMEDOUT' || (r.signal && !r.error)) return { ok: false, error: `${what} timed out` };
  if (code === 'ENOENT') return { ok: false, error: 'orch is not on PATH' };
  if (r.error) return { ok: false, error: `${what}: ${r.error.message}` };
  // cmd.exe reports a missing command as exit 1 with this line
  if (win && /is not recognized as an internal or external command/.test(r.stderr ?? ''))
    return { ok: false, error: 'orch is not on PATH' };
  if (r.status !== 0)
    return {
      ok: false,
      error: `${what} exited ${r.status}: ${(r.stderr ?? '').trim().split('\n').slice(-3).join(' | ')}`,
    };
  return { ok: true, out: r.stdout ?? '' };
}
