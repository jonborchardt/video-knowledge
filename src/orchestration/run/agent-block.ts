// One machine-wide record that every agent would fail the same way (ticket 0710, orch decision
// `2026-12-07-signed-out-claude-ends-the-run`): a lapsed login, or a usage limit whose reset is more than 12 hours
// away or unreadable. The first run to meet it writes `.automation/agent-block.json` and halts `agent-blocked`; while
// it stands the work plane starts no agent job and the preflight names it. It stands while the file exists and its
// reset, when known, is still ahead (derived at read); the tick deletes it on a `pong` or a passed reset.
// Limits with a near reset and outages are not blocks (0709's).
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../../shared/io';
import type { AgentCause } from './agent-cause';

/** Under `.automation/` (AUTOMATION_DIR in runner.ts, spelled out here: runner.ts imports this module). */
export const BLOCK_FILE = 'agent-block.json';
export const FAR_RESET_MS = 12 * 3_600_000;

export interface AgentBlock {
  cause: 'signed-out' | 'usage-limit';
  /** The CLI's line the classifier matched: one line, secrets redacted, length-capped. */
  line: string;
  resetsAtIso: string | null;
  at: string;
}

export const blockPath = (root: string) => join(root, '.automation', BLOCK_FILE);
export const readBlock = (root: string): AgentBlock | null => readJson<AgentBlock>(blockPath(root));

/** Signed out, or a usage limit whose reset is unknown or strictly more than 12 hours after `at`. */
export const isBlocking = (c: AgentCause | undefined | null, at: number): boolean =>
  c?.cause === 'signed-out' ||
  (c?.cause === 'usage-limit' && (c.resetsAtIso === null || Date.parse(c.resetsAtIso) - at > FAR_RESET_MS));

const stands = (b: AgentBlock | null, now: number): b is AgentBlock =>
  !!b && (b.resetsAtIso === null || Date.parse(b.resetsAtIso) > now);
/** The block, while it stands at `now`; null when there is none or its reset has passed. */
export const standingBlock = (root: string, now: number): AgentBlock | null => {
  const b = readBlock(root);
  return stands(b, now) ? b : null;
};

/** Records the block unless one stands (the first writer wins); returns the one that stands. */
export function recordBlock(root: string, cause: AgentCause, line: string | undefined, now: number): AgentBlock {
  const standing = standingBlock(root, now);
  if (standing) return standing;
  const b: AgentBlock = {
    cause: cause.cause === 'signed-out' ? 'signed-out' : 'usage-limit',
    line: (line ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    resetsAtIso: cause.cause === 'usage-limit' ? cause.resetsAtIso : null,
    at: new Date(now).toISOString(),
  };
  mkdirSync(join(root, '.automation'), { recursive: true });
  writeJsonAtomic(blockPath(root), b);
  return b;
}

export function clearBlock(root: string): boolean {
  if (!existsSync(blockPath(root))) return false;
  unlinkSync(blockPath(root));
  return true;
}

/** For a runner: when the step's agent met a blocking cause, records the block (first writer wins) and answers the
 *  `agent-blocked` halt's text, which names the record; null otherwise. */
export function blockHalt(
  root: string,
  out: { cause?: AgentCause; causeLine?: string },
  now: number,
): { why: string; unblock: { kind: 'fix'; text: string } } | null {
  if (!out.cause || !isBlocking(out.cause, now)) return null;
  const b = recordBlock(root, out.cause, out.causeLine, now);
  return {
    why: `every agent is blocked (.automation/${BLOCK_FILE}, since ${b.at}): ${blockSentence(b)}`,
    unblock: {
      kind: 'fix',
      text:
        b.cause === 'signed-out'
          ? 'run claude /login; the next tick clears the block and this run is due again'
          : 'nothing to do: the block lifts when the allowance resets (or claude answers the tick), and this run is due again',
    },
  };
}

/** The stable sentence the preflight reports (the halt key hashes it): the same block reads the same every pass. */
export const blockSentence = (b: AgentBlock): string =>
  b.cause === 'signed-out'
    ? 'Claude is signed out: run claude /login'
    : b.resetsAtIso
      ? `the Claude allowance is spent until ${b.resetsAtIso}`
      : 'the Claude allowance is spent and its reset could not be read';
