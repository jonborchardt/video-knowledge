// The weekly digest (spec §11): what went live, what is in production, what is blocked and the unblock, what waits on
// the person, what was parked and why, the outbox's unsent mail, the queue quantities of §5.4 and the week's spend.
// Rendered from the status rows and what later phases hand in through DigestExtra; sent once per configured slot.
import { join, relative } from 'node:path';
import type { Automation } from '../../shared/automation';
import { ROOT, topicsDir } from '../../shared/io';
import { HALT_CAUSES, type HaltCause, haltCause } from '../halt-cause';
import { readJournal, RUN_DIR } from './journal';
import { type OutMail, type Question, type QuestionState, openCorQuestions } from '../../modules/mail';
import type { Mailer } from './mailer';
import { type OutboxEntry, secretsOf, unsentOutbox } from './notify';
import { redact } from '../../shared/redact';
import { lastSlot, readSchedule, updateSchedule } from './schedule';
import { runFolders, type StatusRow } from './status';
import { MIN_REVIEWS, type ReviewRow, reviewRollup } from './usage';

export interface DigestExtra {
  liveThisWeek?: { topic: string; storyId: string; url: string }[];
  awaiting?: { request: string; story: string; ageHours: number }[]; // open approval requests (phase 2, 3)
  proposals?: { pending: string[]; parked: { slug: string; why: string }[] }; // phase 4
  parked?: { what: string; why: string }[]; // topics and stories (phase 5)
  studio?: { story: string; step: string; record: string }[]; // outstanding optional Studio steps (phase 3)
  shadow?: ShadowCriteria; // draft-review shadow verdicts against the enabling criteria (spec §5.5)
  unsent?: OutboxEntry[];
  questions?: (Question & QuestionState)[]; // open mail questions: answers unaccepted, nobody waiting, never sent
  queue?: { readyStories: number; approvedTopics: number; awaitingApproval: number };
  spend?: { weekUsd: number; perWeekUsd: number };
  halts?: HaltTally; // the period's halts by cause class (ticket 0712)
  reviewers?: ReviewRow[]; // every review ever recorded, by brief and model version (ticket 0715)
  secrets?: string[]; // what a body must never carry; the environment's secret families by default
}

/** Where an open question stands and the verb that moves it. No automation acts on one: a session or a person does. */
export const questionLine = (q: Question & QuestionState): string =>
  q.status === 'answered'
    ? `answered, not yet accepted (npm run mail -- questions --ack ${q.id})`
    : `${q.status === 'unattended' ? 'unanswered, nobody waiting' : q.status} (npm run mail -- ask --resume ${q.id})`;

const section = (title: string, lines: string[]): string[] => (lines.length ? ['', `## ${title}`, ...lines] : []);

/** The shadow record's agreement figures (release.ts shadowAgreement). */
export interface ShadowCriteria {
  drafts: number;
  agreed: number;
  streak: number;
  notesAgreed: number;
  notesDisagreed: number;
  acceptedThenSentBack: number;
}
export const SHADOW_STREAK = 6; // spec §5.5: six consecutive drafts agreed, no disagree mark, no accepted draft sent back
/** One sentence a person reads before flipping `review.draft` to `agent` (register D7), and what is still short. */
export function shadowSentence(s: ShadowCriteria): string {
  const recent = Math.min(s.drafts, SHADOW_STREAK);
  const head = `${s.streak >= SHADOW_STREAK ? SHADOW_STREAK : Math.min(s.streak, recent)} of the last ${recent} draft${recent === 1 ? '' : 's'} agreed`;
  if (s.streak >= SHADOW_STREAK && s.acceptedThenSentBack === 0)
    return `${head}, no note marked disagree, no agent-accepted draft sent back at release: \`review.draft: agent\` may be enabled (set it in automation.json; \`shadow\` restores this review).`;
  const short = [
    s.streak < SHADOW_STREAK &&
      `${SHADOW_STREAK - s.streak} more agreeing draft${SHADOW_STREAK - s.streak === 1 ? '' : 's'} in a row`,
    s.notesDisagreed > 0 && `${s.notesDisagreed} note${s.notesDisagreed === 1 ? '' : 's'} marked disagree`,
    s.acceptedThenSentBack > 0 &&
      `${s.acceptedThenSentBack} agent-accepted draft${s.acceptedThenSentBack === 1 ? '' : 's'} sent back at release`,
  ].filter(Boolean);
  return `${head} (${s.agreed} of ${s.drafts} overall); not yet: ${short.join(', ')}. \`review.draft\` stays as it is.`;
}
export interface HaltTally {
  total: number;
  /** Classes with at least one halt, most first (ties in HALT_CAUSES order), each with its kinds most first. */
  causes: { cause: HaltCause; count: number; kinds: { kind: string; count: number }[] }[];
  /** Journals whose read threw, relative to topics/. */
  unread: string[];
}

export const DIGEST_PERIOD_MS = 7 * 86400_000;

/**
 * Every halt of every run journal that opened in (from, to]. A halt line repeats the open halt (a failed resume, the
 * article pass's re-journaled halt) when its step and stage both equal that halt's and no `finish` came between;
 * any other halt line opens a new halt, dated by its first line.
 */
export function tallyHalts(root: string, from: number, to: number): HaltTally {
  const kinds = new Map<string, number>();
  const unread: string[] = [];
  for (const d of runFolders(root)) {
    const run = join(d.dir, RUN_DIR);
    let journal;
    try {
      journal = readJournal(run);
    } catch {
      unread.push(relative(topicsDir(root), join(run, 'journal.jsonl')).replaceAll('\\', '/'));
      continue;
    }
    let open: { step: string; stage: string } | null = null;
    for (const e of journal) {
      if (e.kind === 'finish') open = null;
      if (e.kind !== 'halt' || (open && open.step === e.step && open.stage === e.stage)) continue;
      open = { step: e.step, stage: e.stage };
      const t = Date.parse(e.at);
      if (t > from && t <= to) kinds.set(e.step, (kinds.get(e.step) ?? 0) + 1);
    }
  }
  const byCount = (a: { count: number }, b: { count: number }) => b.count - a.count;
  const causes = HALT_CAUSES.map((cause) => {
    const ks = [...kinds]
      .filter(([k]) => haltCause(k) === cause)
      .map(([kind, count]) => ({ kind, count }))
      .sort((x, y) => byCount(x, y) || x.kind.localeCompare(y.kind));
    return { cause, count: ks.reduce((s, k) => s + k.count, 0), kinds: ks };
  })
    .filter((c) => c.count > 0)
    .sort(byCount); // stable: ties keep HALT_CAUSES order
  return { total: causes.reduce((s, c) => s + c.count, 0), causes, unread };
}

const haltLines = (t: HaltTally): string[] => [
  '',
  '## Halts by cause',
  ...(t.total === 0 && t.unread.length === 0 ? ['no halts'] : []),
  ...t.causes.flatMap((c) => [
    `${c.cause}: ${c.count} of ${t.total} halts`,
    ...c.kinds.map((k) => `  - ${k.kind}: ${k.count}`),
  ]),
  ...t.unread.map((p) => `Not counted (journal could not be read): ${p}`),
];
/** One row per brief and model version: a rate only from MIN_REVIEWS recorded reviews; informational only. */
const reviewerLines = (rows: ReviewRow[]): string[] => [
  '',
  '## Reviewers',
  ...(rows.length ? [] : ['no reviews recorded']),
  ...rows.map((r) =>
    [
      `- ${r.brief} on ${r.model}: `,
      r.recorded >= MIN_REVIEWS
        ? `${r.sentBack} of ${r.recorded} sent back (${Math.round((100 * r.sentBack) / r.recorded)}%)`
        : `not judged (${r.sentBack} sent back of ${r.recorded} recorded)`,
      r.notRecorded > 0 ? `, ${r.notRecorded} not recorded` : '',
      `, ${r.sameModel} of ${r.reviews} with the reviewer on the writer's model`,
    ].join(''),
  ),
];
const h = (n: number) => (n === 1 ? '1 hour' : `${Math.round(n)} hours`);

export function renderDigest(rows: StatusRow[], extra: DigestExtra, a: Automation): Omit<OutMail, 'messageId'> {
  const running = rows.filter((r) => r.state === 'running');
  const blocked = rows.filter((r) => r.halt);
  const clean = (t: string) => redact(t, extra.secrets ?? secretsOf());
  const lines = [
    'The week at the Commonwealth of Reason.',
    ...section(
      'Live this week',
      (extra.liveThisWeek ?? []).map((x) => `- ${x.topic} / ${x.storyId}: ${x.url}`),
    ),
    ...section(
      'In production',
      running.map((r) => `- ${r.topic} / ${r.storyId}: ${r.step ?? 'running'} since ${r.since ?? '?'}`),
    ),
    ...section(
      'Blocked',
      blocked.flatMap((r) => [
        `- ${r.topic} / ${r.storyId}: ${r.halt!.kind} at ${r.halt!.stage} since ${r.halt!.at}: ${clean(r.halt!.why)}`,
        `  Unblock: ${clean(r.halt!.unblock.text)}`,
      ]),
    ),
    ...section(
      'Awaiting you',
      (extra.awaiting ?? []).map((x) => `- ${x.story}: request ${x.request}, open ${h(x.ageHours)}`),
    ),
    ...section(
      'Proposals pending',
      (extra.proposals?.pending ?? []).map((s) => `- ${s}`),
    ),
    ...section('Parked', [
      ...(extra.proposals?.parked ?? []).map((p) => `- proposal ${p.slug}: ${p.why}`),
      ...(extra.parked ?? []).map((p) => `- ${p.what}: ${p.why}`),
    ]),
    ...section(
      'Optional Studio steps outstanding',
      (extra.studio ?? []).map((s) => `- ${s.story}: ${s.step} (record it with: ${s.record})`),
    ),
    ...(extra.shadow ? ['', `## Draft review shadow`, shadowSentence(extra.shadow)] : []),
    ...section(
      'Questions',
      (extra.questions ?? []).map(
        (q) => `- ${q.id} ${questionLine(q)}${q.about ? ` (${q.about})` : ''}: ${clean(q.subject)}`,
      ),
    ),
    ...(extra.halts ? haltLines(extra.halts) : []),
    ...(extra.reviewers ? reviewerLines(extra.reviewers) : []),
    ...section(
      'Mail that could not be sent',
      (extra.unsent ?? []).map((e) => `- ${e.kind} "${e.subject}" to ${e.to} (${e.attempts} attempts)`),
    ),
    ...(extra.queue
      ? [
          '',
          '## Queue',
          `Ready stories: ${extra.queue.readyStories}. Approved topics awaiting research: ${extra.queue.approvedTopics}. Releases awaiting approval: ${extra.queue.awaitingApproval} (cap ${a.production.maxAwaitingApproval}).`,
          `Cadence: ${a.production.storiesPerWeek} a week, ${a.production.perInstitutionPerWeek} per institution; ${a.runs.maxConcurrentStoryRuns} in production at once.`,
        ]
      : []),
    ...(extra.spend
      ? ['', '## Spend', `${extra.spend.weekUsd.toFixed(2)} USD of ${extra.spend.perWeekUsd.toFixed(0)} USD this week.`]
      : []),
    '',
  ];
  return {
    from: a.approvals.from || a.notifications.to,
    to: a.notifications.to,
    subject: `[CoR] weekly digest: ${running.length} in production, ${blocked.length} blocked, ${(extra.awaiting ?? []).length} awaiting you`,
    text: lines.join('\n'),
  };
}

/** Once per configured slot (weekday and hour in the configured timezone): the slot's id is recorded in schedule.json. */
export async function sendDigestIfDue(
  a: Automation,
  mail: Mailer,
  now: () => number,
  root = ROOT,
  rows: StatusRow[],
  extra: DigestExtra = {},
): Promise<string | null> {
  const slot = lastSlot(now(), a.notifications.digest.weekday, a.notifications.digest.hour, a.schedule.timezone);
  if (readSchedule(root).digest?.lastSlot === slot) return null;
  await mail.sendTracked(
    renderDigest(
      rows,
      {
        ...extra,
        unsent: extra.unsent ?? unsentOutbox(root),
        questions: extra.questions ?? openCorQuestions(root, now()),
        halts: extra.halts ?? tallyHalts(root, now() - DIGEST_PERIOD_MS, now()),
        reviewers: extra.reviewers ?? reviewRollup(root),
      },
      a,
    ),
    'digest',
    {
      now,
    },
  );
  updateSchedule(root, (s) => ({ ...s, digest: { lastSlot: slot } }));
  return slot;
}
