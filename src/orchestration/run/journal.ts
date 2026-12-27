// The runner's own record of a story run, under the story's gitignored run/ folder: one journal line per step
// attempt, the current halt (if any), and the halt kinds the runner adds beside the board's HALT_KINDS. Operational
// state only: nothing here decides a workflow stage (the board re-derives that from the artifacts).
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, readJson, scriptDir, storySlug, topicDir, topicsDir, writeJsonAtomic } from '../../shared/io';
import type { ModelUsage } from './agent';
import type { AgentCause } from './agent-cause';
import type { ReviewRecord } from './review-outcome';

export const RUN_DIR = 'run';
/** A topic run's operational folder: topics/<topic>/work/run/ (the runner's markers and journal; gitignored with work/). */
export const TOPIC_RUN_DIR = 'run';
/** Under a run folder: the whole output of the finish's `npm run validate` when it failed (the halt keeps five lines). */
export const VALIDATE_LOG = 'validate.log';
export function writeValidateLog(dir: string, output: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, VALIDATE_LOG), output);
  return `${dir.replaceAll('\\', '/')}/${VALIDATE_LOG}`;
}
export const topicRunDir = (topic: string, root = ROOT): string => {
  const d = join(topicDir(topic, root), 'work', TOPIC_RUN_DIR);
  mkdirSync(d, { recursive: true });
  return d;
};
const JOURNAL = 'journal.jsonl';
const HALT = 'halt.json';

/** `topics/<topic>/scripts/<slug>/run/`, created on demand. */
export function runDir(topic: string, storyId: string, root = ROOT): string {
  const d = join(scriptDir(topic, storyId, root), RUN_DIR);
  mkdirSync(d, { recursive: true });
  return d;
}

export interface JournalEntry {
  at: string;
  runId: string;
  stage: string;
  next: string;
  step: string;
  /** `ticket`: the orch ticket a recurring halt filed, or why the filing failed (recurring-halt.ts); no step. */
  kind: 'run' | 'prompt' | 'validate' | 'guard' | 'do' | 'halt' | 'resume' | 'finish' | 'ticket';
  attempt: number;
  exit?: number | null;
  ms?: number;
  /** The sum over the step's agent attempts (its validator rounds), as the attempt records hold them one by one. */
  costUsd?: number;
  sessionId?: string;
  error?: string;
  /** M3 usage metadata of a prompt step (absent on every line before it: unknown, never zero). */
  modelRequested?: string;
  models?: ModelUsage[];
  turns?: number;
  apiMs?: number;
  rounds?: number;
  overCap?: boolean;
  /** Why the step's last agent attempt failed, when the classifier (agent-cause.ts) names a cause; on a halt line,
   *  the waiting cause the halt waits on. */
  cause?: AgentCause;
  /** A review step's outcome (review-outcome.ts), added to its line once the next answer shows it (ticket 0714). */
  review?: ReviewRecord;
  /** A `ticket` line's orch ticket id: the one filed, or the open one that kept the key from filing again. */
  ticket?: string;
  /** On a halt line: the halt's `notBefore` (a usage limit's reset), when it has one. */
  notBefore?: string;
}

/** Appends one line and returns its 1-based line number (the key of the step's attempt records). */
export function appendJournal(dir: string, e: JournalEntry): number {
  mkdirSync(dir, { recursive: true });
  const line = nextLine(dir);
  appendFileSync(join(dir, JOURNAL), JSON.stringify(e) + '\n');
  return line;
}
/** Adds `review` to the entry on 1-based line `line`, rewriting the journal atomically; every line keeps its number
 *  (the attempt records are keyed by it). A line that is not there, or not JSON, is left as it is. */
export function annotateJournal(dir: string, line: number, review: ReviewRecord): void {
  const p = join(dir, JOURNAL);
  if (!existsSync(p)) return;
  const raw = readFileSync(p, 'utf8').split('\n');
  let n = 0;
  const i = raw.findIndex((l) => l.trim() && ++n === line);
  if (i < 0) return;
  try {
    raw[i] = JSON.stringify({ ...(JSON.parse(raw[i]) as JournalEntry), review });
  } catch {
    return;
  }
  writeFileSync(`${p}.tmp`, raw.join('\n'));
  renameSync(`${p}.tmp`, p);
}
/** The line number the next appended entry gets. */
export function nextLine(dir: string): number {
  const p = join(dir, JOURNAL);
  if (!existsSync(p)) return 1;
  return (
    readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.trim()).length + 1
  );
}

/** One `claude -p` invocation (an attempt: a round of a step), recorded under `run/agents/<journal line>-<round>.json`
 *  by the step as it runs: written open at spawn (no `finishedAt`), overwritten complete when the process ends.
 *  Usage, outcome and error metadata only: never the prompt, the reply or stdout (the step log keeps the validator's
 *  output). Failed, timed-out and resumed attempts are recorded like the rest; nothing prunes them. */
export interface AttemptRecord {
  line: number;
  round: number;
  at: string;
  finishedAt: string | null;
  step: string;
  role: string;
  modelRequested: string;
  models: ModelUsage[];
  effort: string;
  turns: number | null;
  costUsd: number;
  budgetUsd: number;
  overCap: boolean;
  ms: number;
  apiMs: number | null;
  exit: number | null;
  isError: boolean;
  subtype: string | null;
  stopReason: string | null;
  errors: string[];
  denials: string[];
  sessionId: string | null;
  resumedFrom: string | null;
  pid?: number;
  /** The run that made the attempt: part of the file name, so a crash and a resume that reach the same journal
   *  line keep both records (absent on records written before it). */
  runId?: string;
  /** Why a failed attempt ended, when it was a lapsed login, a limit (a usage limit with its reset) or an
   *  unreachable API (agent-cause.ts); absent on a successful attempt and on an ordinary failure. Never stderr. */
  cause?: AgentCause;
}
export const ATTEMPTS_DIR = 'agents';
export const attemptPath = (dir: string, line: number, round: number, runId?: string) =>
  join(dir, ATTEMPTS_DIR, `${line}-${round}${runId ? `-${runId}` : ''}.json`);
export function writeAttempt(dir: string, r: AttemptRecord): void {
  mkdirSync(join(dir, ATTEMPTS_DIR), { recursive: true });
  writeJsonAtomic(attemptPath(dir, r.line, r.round, r.runId), r);
}
/** Every attempt record of a run folder, by line, round, then run. */
export function readAttempts(dir: string): AttemptRecord[] {
  const d = join(dir, ATTEMPTS_DIR);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((n) => /^\d+-\d+(-[\w.-]+)?\.json$/.test(n))
    .flatMap((n) => readJson<AttemptRecord>(join(d, n)) ?? [])
    .sort((x, y) => x.line - y.line || x.round - y.round || (x.runId ?? '').localeCompare(y.runId ?? ''));
}

export function readJournal(dir: string): JournalEntry[] {
  const p = join(dir, JOURNAL);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as JournalEntry];
      } catch {
        return []; // a kill mid-append leaves a partial last line; it carries nothing a resume needs
      }
    });
}

/** How many attempts the journal records at `next` since the last `resume` or `finish` entry. */
export function attemptsAt(entries: JournalEntry[], next: string): number {
  let n = 0;
  for (const e of entries) {
    if (e.kind === 'resume' || e.kind === 'finish') n = 0;
    else if (e.next === next) n++;
  }
  return n;
}

export const RUN_HALT_KINDS = [
  'awaiting-person',
  'cap',
  'budget',
  'timeout',
  'step-failed',
  'no-progress',
  'retries-spent',
  'lock-stale',
  'unexpected-edit',
  'forbidden-flag',
  'git',
  'preflight',
  'request-expired',
  'deploy-timeout',
  'needs-person',
  'agent-blocked',
] as const;
export type RunHaltKind = (typeof RUN_HALT_KINDS)[number];

export interface Halt {
  kind: RunHaltKind;
  stage: string;
  why: string;
  unblock: { kind: 'run' | 'decide' | 'fix'; text: string };
  at: string;
  runId: string;
  /** The board's answer when the halt was written: a tick resumes a non-retryable halt once this moves. */
  board: { stage: string; next: string };
  /** The halt resumes by backoff without a person (a transient the release loop met: YouTube processing, a retryable
   *  API failure); never emailed, counted by `resumesSince` like a timeout. */
  retryable?: boolean;
  /** A waiting halt's earliest resume (ISO): a usage limit's reset plus a minute. `dueResumes` leaves the halt alone
   *  until then and its resumes do not count toward the backoff. */
  notBefore?: string;
  /** The machine's condition the halt waits on (a usage limit, a rate limit, an unreachable API), as classified. */
  cause?: AgentCause;
}

/** The waiting fields a loop's halt helper passes through to `Halt`. */
export type HaltExtra = Pick<Halt, 'retryable' | 'notBefore' | 'cause'>;
/** The fields of `x` that are set, ready to spread into a `Halt`. */
export const haltFields = (x: HaltExtra): HaltExtra => ({
  ...(x.retryable && { retryable: true }),
  ...(x.notBefore && { notBefore: x.notBefore }),
  ...(x.cause && { cause: x.cause }),
});

/** The causes a run waits out rather than counts as a failed attempt (the machine's condition, not the story's),
 *  each with the words its halt says. */
const WAITING_WORDS = {
  'usage-limit': 'the usage limit is reached',
  'rate-limit': 'the API rate limit was hit',
  'api-unreachable': 'the API could not be reached',
};
export const isWaiting = (c: AgentCause | null | undefined): c is AgentCause =>
  !!c && Object.hasOwn(WAITING_WORDS, c.cause);
/** A minute past a usage limit's reset: the resume never races the reset. */
const RESET_MARGIN_MS = 60_000;
/** The retryable halt's `why` and its `extra` (retryable, the cause, `notBefore`) for a waiting cause met at `at`
 *  (epoch ms) by `step`: a usage limit whose reset is read and after `at` sets `notBefore`; anything else resumes by
 *  the backoff array. */
export function waitingHalt(c: AgentCause, at: number, stepText: string): { why: string; extra: HaltExtra } {
  const step = stepText.split('\n')[0].slice(0, 120);
  const reset = c.cause === 'usage-limit' && c.resetsAtIso ? Date.parse(c.resetsAtIso) : NaN;
  const notBefore = reset > at ? new Date(reset + RESET_MARGIN_MS).toISOString() : undefined;
  const printed = c.cause === 'usage-limit' && c.resetsAt ? ` (resets ${c.resetsAt})` : '';
  return {
    why: `${WAITING_WORDS[c.cause as keyof typeof WAITING_WORDS]}${printed} at ${step}; the run resumes ${notBefore ? `after ${notBefore}` : 'by backoff'}`,
    extra: { retryable: true, cause: c, ...(notBefore && { notBefore }) },
  };
}

export function writeHalt(dir: string, h: Halt): void {
  mkdirSync(dir, { recursive: true });
  writeJsonAtomic(join(dir, HALT), h);
}
export const readHalt = (dir: string): Halt | null => readJson<Halt>(join(dir, HALT));
export function clearHalt(dir: string): void {
  const p = join(dir, HALT);
  if (existsSync(p)) unlinkSync(p);
}

const dirsIn = (d: string): string[] =>
  existsSync(d) ? readdirSync(d).filter((n) => statSync(join(d, n)).isDirectory()) : [];

/** Every story and Short folder under `root` that has a run/ folder: `topics/<t>/scripts/<slug>[/shorts/<slug>]`. */
export function runFolders(root: string): { topic: string; dir: string; storyId: string }[] {
  const out: { topic: string; dir: string; storyId: string }[] = [];
  for (const topic of dirsIn(topicsDir(root))) {
    // a topic run (the research pipeline) keeps its run folder under work/
    const research = join(topicsDir(root), topic, 'work', RUN_DIR);
    if (existsSync(research)) out.push({ topic, dir: join(topicsDir(root), topic, 'work'), storyId: 'research' });
    const scripts = join(topicsDir(root), topic, 'scripts');
    for (const slug of dirsIn(scripts)) {
      const dir = join(scripts, slug);
      const id = idFromDir(dir, slug, topic, root);
      if (existsSync(join(dir, RUN_DIR))) out.push({ topic, dir, storyId: id });
      for (const short of dirsIn(join(dir, 'shorts'))) {
        const sdir = join(dir, 'shorts', short);
        if (existsSync(join(sdir, RUN_DIR))) out.push({ topic, dir: sdir, storyId: `${id}/shorts/${short}` });
      }
    }
  }
  return out;
}

/** The story id a folder belongs to: its script.json names it; a folder without one yet (a run between its first
 *  step and the writer's file) is matched to the topic's stories.json by slug, so its row key is the board's from the
 *  first step; a folder no story explains keeps its slug. */
function idFromDir(dir: string, slug: string, topic: string, root: string): string {
  const script = join(dir, 'script.json');
  if (existsSync(script)) {
    try {
      const s = JSON.parse(readFileSync(script, 'utf8')) as { story?: string };
      if (s.story) return s.story;
    } catch {
      /* fall through */
    }
  }
  const stories = readJson<{ stories?: { id: string }[] }>(join(topicDir(topic, root), 'stories.json'));
  return stories?.stories?.find((s) => storySlug(s.id) === slug)?.id ?? slug;
}

interface JournaledHalt {
  topic: string;
  storyId: string;
  /** The halt's first journal line. */
  entry: JournalEntry;
}
/**
 * Every halt of every run journal under `root`, each once. A halt line repeats the open halt (a failed resume, the
 * article pass's re-journaled halt) when its step and stage both equal that halt's and no `finish` came between; any
 * other halt line opens a new halt, dated by its first line. `unread`: journals whose read threw, relative to topics/.
 */
export function journaledHalts(root: string): { halts: JournaledHalt[]; unread: string[] } {
  const halts: JournaledHalt[] = [];
  const unread: string[] = [];
  for (const d of runFolders(root)) {
    const run = join(d.dir, RUN_DIR);
    let journal;
    try {
      journal = readJournal(run);
    } catch {
      unread.push(relative(topicsDir(root), join(run, JOURNAL)).replaceAll('\\', '/'));
      continue;
    }
    let open: { step: string; stage: string } | null = null;
    for (const e of journal) {
      if (e.kind === 'finish') open = null;
      if (e.kind !== 'halt' || (open && open.step === e.step && open.stage === e.stage)) continue;
      open = { step: e.step, stage: e.stage };
      halts.push({ topic: d.topic, storyId: d.storyId, entry: e });
    }
  }
  return { halts, unread };
}
