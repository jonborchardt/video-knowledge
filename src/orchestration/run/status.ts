// The terminal and admin view of every run: what runs, what is halted and what unblocks it. Read from the run
// folders only (journals, locks, halts); nothing here decides a stage. Every `run/` folder counts, including one of a
// story whose writer never wrote script.json (a halt at `package`) and a Short's.
import { join } from 'node:path';
import { ROOT } from '../../shared/io';
import { type Halt, readHalt, readJournal, RUN_DIR, runFolders } from './journal';
import { readLock } from './lock';
import { alive } from './proc';
import { discoveryHalts, discoveryHaltsDir } from './discovery-state';
import type { Question, QuestionState } from '../../modules/mail';
import { questionLine } from './digest';
import type { AgentBlock } from './agent-block';

export interface StatusRow {
  topic: string;
  storyId: string;
  dir: string;
  state: 'running' | 'halted' | 'idle';
  since: string | null;
  step: string | null;
  halt: Halt | null;
  lastFinish: string | null;
  costUsd: number;
}

export { runFolders };

export function statusOf(root = ROOT, isAlive: (pid: number) => boolean = alive): StatusRow[] {
  const rows: StatusRow[] = [];
  for (const d of runFolders(root)) {
    const run = join(d.dir, RUN_DIR);
    const lock = readLock(run);
    const halt = readHalt(run);
    const journal = readJournal(run);
    const last = journal.at(-1);
    const finishes = journal.filter((e) => e.kind === 'finish');
    const running = lock !== null && isAlive(lock.pid);
    rows.push({
      topic: d.topic,
      storyId: d.storyId,
      dir: run,
      state: running ? 'running' : halt ? 'halted' : 'idle',
      since: running ? lock.startedAt : (halt?.at ?? null),
      step: running ? (lock.childStep ?? last?.step ?? null) : null,
      halt: running ? null : halt,
      lastFinish: finishes.at(-1)?.at ?? null,
      costUsd: journal.reduce((s, e) => s + (e.costUsd ?? 0), 0),
    });
  }
  // the discovery job's halts (a proposal whose review never completed, an institution whose agent failed): rows
  // under the pseudo-topic `proposals`, so the halt mail and the digest carry them like a story's
  for (const h of discoveryHalts(root))
    rows.push({
      topic: 'proposals',
      storyId: h.slug,
      dir: discoveryHaltsDir(root),
      state: 'halted',
      since: h.halt.at,
      step: null,
      halt: h.halt,
      lastFinish: null,
      costUsd: 0,
    });
  return rows;
}

/** The story id a folder belongs to: its script.json names it; a folder without one yet (a run between its first
 *  step and the writer's file) is matched to the topic's stories.json by slug, so its row key is the board's from the
 *  first step; a folder no story explains keeps its slug. */

/** A standing agent block first (agent-block.ts), then the runs, then the open mail questions (an answer nobody
 *  accepted yet, a question nobody answered, one that never went): where a session looks first. Listing acknowledges
 *  nothing; the verb on each line does. */
export function renderStatus(
  rows: StatusRow[],
  questions: (Question & QuestionState)[] = [],
  block: AgentBlock | null = null,
): string {
  const runs = rows.length
    ? rows.map((r) => {
        const head = `${r.topic} ${r.storyId}: ${r.state}${r.since ? ` since ${r.since}` : ''}${r.step ? ` (${r.step})` : ''}`;
        const h = r.halt ? `\n  HALT ${r.halt.kind}: ${r.halt.why}\n  UNBLOCK: ${r.halt.unblock.text}` : '';
        return `${head}${h}\n  spent ${r.costUsd.toFixed(2)} USD; journal ${r.dir}`;
      })
    : ['no runs'];
  const mail = questions.length
    ? [
        '',
        'Mail questions (npm run mail -- questions):',
        ...questions.map((q) => `  ${q.id} ${questionLine(q)}${q.about ? `; about ${q.about}` : ''}: ${q.subject}`),
      ]
    : [];
  const blocked = block
    ? [
        `AGENTS BLOCKED (${block.cause}${block.resetsAtIso ? `, resets ${block.resetsAtIso}` : ''}) since ${block.at}: no agent job starts until it lifts`,
      ]
    : [];
  return [...blocked, ...runs, ...mail].join('\n') + '\n';
}
