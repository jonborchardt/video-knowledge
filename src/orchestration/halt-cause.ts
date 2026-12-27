// The cause class of every halt kind, the board's (HALT_KINDS) and the runner's (RUN_HALT_KINDS): a fact looked up by
// kind from this one table, never read from a halt's prose. Pure: type-only imports, no file, env or clock.
import type { HaltKind } from './production';
import type { RunHaltKind } from './run/journal';

export const HALT_CAUSES = ['person', 'recoverable', 'defect', 'external', 'unknown'] as const;
export type HaltCause = (typeof HALT_CAUSES)[number];

/** What each class means, for the pages that show it. */
export const HALT_CAUSE_MEANING: Record<HaltCause, string> = {
  person: 'a decision only a person makes',
  recoverable: 'a spent budget or bound the code could have cleared',
  defect: "this repository's code or an agent's breach",
  external: 'a service outside',
  unknown: 'fits none plainly',
};

/** One row per kind; typed total over both lists, so a new kind without a row fails the typecheck. */
export const HALT_CAUSE_OF: Record<HaltKind | RunHaltKind, HaltCause> = {
  // the board's
  missing: 'unknown',
  stale: 'unknown',
  'blocking-findings': 'unknown',
  'revision-limit': 'recoverable',
  'needs-evidence': 'unknown',
  'review-pending': 'unknown',
  'review-findings': 'unknown',
  'storyboard-blocked': 'unknown',
  'render-check': 'unknown',
  'needs-graphics': 'unknown',
  'graphics-review': 'unknown',
  lock: 'unknown',
  'qa-failed': 'unknown',
  'look-stale': 'person',
  'story-left': 'person',
  'no-institution': 'person',
  published: 'person',
  // the runner's
  'awaiting-person': 'person',
  cap: 'recoverable',
  budget: 'recoverable',
  timeout: 'recoverable',
  'step-failed': 'unknown',
  'no-progress': 'recoverable',
  'retries-spent': 'recoverable',
  'lock-stale': 'defect',
  'unexpected-edit': 'defect',
  'forbidden-flag': 'defect',
  git: 'defect',
  preflight: 'defect',
  'request-expired': 'person',
  'deploy-timeout': 'external',
  'needs-person': 'person',
  'agent-blocked': 'external',
};

/** The class of a kind; a kind in neither list (a retired kind in an old journal) is `unknown`. */
export const haltCause = (kind: string): HaltCause =>
  Object.hasOwn(HALT_CAUSE_OF, kind) ? HALT_CAUSE_OF[kind as HaltKind | RunHaltKind] : 'unknown';
