// What a review decided, read from the code's own next answer (ticket 0714): the board's, `topicNext`'s, the
// publishing ledger's or the article pass's next action, never a review file. The runner records it on the review
// step's journal line as `review: { brief, outcome, sameModel? }`; ticket 0715 counts the lines.
import type { AgentRole, Automation } from '../../shared/automation';
import type { PublishEvent } from '../../modules/publishing';
import type { Step } from '../production';

export type ReviewOutcome = 'passed' | 'sent-back' | 'unknown';
export interface ReviewRecord {
  brief: string;
  outcome: ReviewOutcome;
  /** The reviewer's model alias is the writer's (absent when the brief has no writer role). */
  sameModel?: boolean;
}

/** The board halts only a person resolves: the story loop stops on them. */
export const PERSON_HALTS = new Set(['revision-limit', 'story-left', 'no-institution', 'published']);

/** Each reviewer brief: the writer briefs a send-back hands the artifact to, and the writer's role. */
const REVIEWS: Record<string, { writers: string[]; role: AgentRole | null }> = {
  'script-review.md': { writers: ['script.md'], role: 'writer' },
  'article-review.md': { writers: ['article.md'], role: 'writer' },
  'page-review.md': { writers: ['article.md'], role: 'writer' },
  'visual-review.md': { writers: ['graphics.md'], role: 'graphics' },
  'shorts.md': { writers: [], role: 'writer' },
  'shorts-review.md': { writers: [], role: 'writer' },
  'stories.md': { writers: [], role: null },
  'proposal-review.md': { writers: [], role: 'discovery' },
  'draft-review.md': { writers: [], role: 'writer' },
};

export const briefOf = (text: string): string | null => /briefs\/([\w-]+\.md)/.exec(text)?.[1] ?? null;
/** The brief of a step whose outcome is recorded, or null. */
export const reviewBriefOf = (step: Step): string | null => {
  const b = step.kind === 'prompt' ? briefOf(step.text) : null;
  return b && b in REVIEWS ? b : null;
};

export function reviewRecord(
  brief: string,
  outcome: ReviewOutcome,
  a: Automation,
  reviewer: AgentRole = brief === 'proposal-review.md'
    ? 'proposalReview'
    : brief === 'draft-review.md'
      ? 'draftReview'
      : 'reviewer',
): ReviewRecord {
  const writer = REVIEWS[brief]?.role;
  return { brief, outcome, ...(writer && { sameModel: a.agents.models[reviewer] === a.agents.models[writer] }) };
}

/** The review's outcome from the next answer, or null while the answer is only checks (the review stays pending).
 *  `personHalt` says which halts end in a person (the topic runner passes every halt). */
export function classifyReview(
  brief: string,
  n: { done: boolean; next: string; steps: Step[]; halt?: { kind: string } | null; park?: unknown },
  personHalt: (kind: string) => boolean = (k) => PERSON_HALTS.has(k),
): ReviewOutcome | null {
  const steps = n.steps.filter((s) => !(s.kind === 'do' && /^Public release is blocked:/.test(s.text)));
  if (n.park || (n.halt && personHalt(n.halt.kind)) || n.next.startsWith('stop:') || steps.some((s) => s.kind === 'do'))
    return 'unknown';
  if (n.done) return 'passed';
  const first = steps.find((s) => s.kind === 'prompt');
  if (!first) return null;
  const b = briefOf(first.text);
  if (b && REVIEWS[brief]?.writers.includes(b)) return 'sent-back';
  return b === brief ? 'unknown' : 'passed';
}

/** A draft review's outcome from its output's ledger events: the agent's first decision since the review's line. */
export function draftOutcome(events: PublishEvent[], since: string): ReviewOutcome {
  const e = events.find(
    (x) =>
      x.at >= since &&
      (x.type === 'approved' || x.type === 'changes-requested') &&
      /^automated: draft-review/.test(x.by),
  );
  return !e ? 'unknown' : e.type === 'approved' ? 'passed' : 'sent-back';
}
