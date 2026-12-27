// The digest's "Reviewers" section (ticket 0715): every review ever journaled, by brief and model version, its
// send-back rate as n of m only from MIN_REVIEWS recorded reviews; an unknown or missing outcome is not recorded.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { renderDigest } from '../../src/orchestration/run/digest';
import { writeDiscovery } from '../../src/orchestration/run/discovery-state';
import {
  type AttemptRecord,
  type JournalEntry,
  appendJournal,
  runDir,
  writeAttempt,
} from '../../src/orchestration/run/journal';
import type { ReviewRecord } from '../../src/orchestration/run/review-outcome';
import { reviewRollup } from '../../src/orchestration/run/usage';

const a = {
  ...DEFAULTS,
  approvals: { ...DEFAULTS.approvals, from: 'automation@example.test', approverName: 'Jon' },
  notifications: { to: 'jon@example.test', digest: { weekday: 'monday' as const, hour: 8 } },
};
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'vk-digest-reviewers-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  mkdirSync(join(root, 'topics', 'heat-pumps', 'scripts', 'decision-x'), { recursive: true });
  writeFileSync(join(root, 'topics', 'heat-pumps', 'scripts', 'decision-x', 'script.json'), '{"story":"decision:x"}');
  return root;
};
const AT = '2026-11-03T10:00:00.000Z';
const OPUS = 'claude-opus-4-1-20250805';
const SONNET = 'claude-sonnet-4-5-20250929';
const model = (m: string, usd: number) => ({
  model: m,
  canonical: m.replace(/-\d{8}$/, ''),
  tokens: { input: 1, output: 1, cacheRead: 0, cacheCreate: 0 },
  costUsd: usd,
});
const step = (brief: string) => `Read src/modules/script/briefs/${brief} and follow it.`;
const record = (line: number, round: number, brief: string, m: string): AttemptRecord => ({
  line,
  round,
  at: AT,
  finishedAt: AT,
  step: step(brief),
  role: brief === 'script.md' ? 'writer' : 'reviewer',
  modelRequested: 'opus',
  models: [model(m, 0.5)],
  effort: 'high',
  turns: 1,
  costUsd: 0.5,
  budgetUsd: 8,
  overCap: false,
  ms: 10,
  apiMs: 10,
  exit: 0,
  isError: false,
  subtype: 'success',
  stopReason: 'end_turn',
  errors: [],
  denials: [],
  sessionId: 's',
  resumedFrom: null,
});
/** One review line in story `decision:x` with its attempt records (one per round), each on model `m`. */
const review = (root: string, brief: string, m: string, rec?: Partial<ReviewRecord>, rounds = 1) => {
  const dir = runDir('heat-pumps', 'decision:x', root);
  const e: JournalEntry = {
    at: AT,
    runId: 'r1',
    stage: 'script',
    next: '',
    step: step(brief),
    kind: 'prompt',
    attempt: 1,
    exit: 0,
    ...(rec && { review: { brief, outcome: 'passed', ...rec } }),
  };
  const line = appendJournal(dir, e);
  for (let r = 1; r <= rounds; r++) writeAttempt(dir, record(line, r, brief, m));
};
const many = (root: string, n: number, sentBack: number) => {
  for (let i = 0; i < n; i++)
    review(root, 'script-review.md', OPUS, { outcome: i < sentBack ? 'sent-back' : 'passed' });
};
const text = (root: string) => renderDigest([], { reviewers: reviewRollup(root) }, a).text;

describe('reviewers', () => {
  it('two model versions of one brief kept apart (AC1); a two-round line is one review', () => {
    const root = fresh();
    review(root, 'script-review.md', OPUS, { outcome: 'sent-back' }, 2);
    review(root, 'script-review.md', OPUS, { outcome: 'passed' });
    review(root, 'script-review.md', SONNET, { outcome: 'passed' });
    review(root, 'script.md', OPUS); // a writer: never a review
    expect(reviewRollup(root)).toEqual([
      {
        brief: 'script-review.md',
        model: OPUS,
        reviews: 2,
        recorded: 2,
        sentBack: 1,
        notRecorded: 0,
        sameModel: 0,
      },
      {
        brief: 'script-review.md',
        model: SONNET,
        reviews: 1,
        recorded: 1,
        sentBack: 0,
        notRecorded: 0,
        sameModel: 0,
      },
    ]);
  });

  it('the 20 threshold (AC2)', () => {
    const r19 = fresh();
    many(r19, 19, 4);
    expect(text(r19)).toContain(`- script-review.md on ${OPUS}: not judged (4 sent back of 19 recorded)`);
    expect(text(r19)).not.toContain('%');
    const r20 = fresh();
    many(r20, 20, 5);
    expect(text(r20)).toContain(`- script-review.md on ${OPUS}: 5 of 20 sent back (25%)`);
  });

  it('an unknown outcome, and a line with no review field, are not recorded (AC3)', () => {
    const root = fresh();
    review(root, 'script-review.md', OPUS, { outcome: 'unknown' });
    review(root, 'script-review.md', OPUS); // before 0714
    review(root, 'script-review.md', OPUS, { outcome: 'sent-back' });
    const [row] = reviewRollup(root);
    expect(row).toMatchObject({ reviews: 3, recorded: 1, sentBack: 1, notRecorded: 2 });
    expect(text(root)).toContain('not judged (1 sent back of 1 recorded), 2 not recorded');
  });

  it('the digest lists the rows with the same-model count (AC4), and says when there are none', () => {
    const root = fresh();
    review(root, 'script-review.md', OPUS, { outcome: 'passed', sameModel: true });
    review(root, 'script-review.md', OPUS, { outcome: 'passed', sameModel: false });
    expect(text(root)).toContain(
      `## Reviewers\n- script-review.md on ${OPUS}: not judged (0 sent back of 2 recorded), 1 of 2 with the reviewer on the writer's model`,
    );
    expect(text(fresh())).toContain('## Reviewers\nno reviews recorded');
  });

  it('a discovery proposal review counts under proposal-review.md (AC6)', () => {
    const root = fresh();
    const run = (review?: ReviewRecord) => ({
      session: 's',
      costUsd: 0.2,
      ok: true,
      models: [model(OPUS, 0.2)],
      ...(review && { review }),
    });
    writeDiscovery(root, {
      slot: '2026-11-06',
      startedAt: AT,
      finishedAt: AT,
      institutions: {
        spending: {
          ...run(),
          proposals: ['a', 'b'],
          reviews: {
            a: run({ brief: 'proposal-review.md', outcome: 'sent-back', sameModel: false }),
            b: run(),
          },
          done: true,
        },
      },
      batch: null,
      emailed: true,
      costUsd: 0.6,
    });
    expect(reviewRollup(root)).toEqual([
      {
        brief: 'proposal-review.md',
        model: OPUS,
        reviews: 2,
        recorded: 1,
        sentBack: 1,
        notRecorded: 1,
        sameModel: 0,
      },
    ]);
  });
});
