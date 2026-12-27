// Why a `claude -p` agent ended, when the reason is the account or the service and not the work: a lapsed login, a
// spent usage allowance (with its reset when the text carries one), a rate limit, an unreachable API. Pure: no file,
// no clock (time comes only from `now`). The forms are the ones Claude Code is known to print; one missed here
// answers null and the attempt stays an ordinary failure. This module only names the cause: nothing here halts,
// retries or waits.
import type { AgentResult } from './agent';

export type AgentCause =
  | { cause: 'signed-out' | 'rate-limit' | 'api-unreachable' }
  /** `resetsAt` is the reset as printed (less closing punctuation), `resetsAtIso` the instant it resolves to; either
   *  is null when absent or unreadable. */
  | { cause: 'usage-limit'; resetsAt: string | null; resetsAtIso: string | null };

/** "401" alone never matches: it must sit within 40 characters of "unauthorized", either order. */
const SIGNED_OUT =
  /failed to authenticate|oauth token.*\b(?:revoked|expired)\b|authentication_error|invalid api key|please run \/login|\b401\b.{0,40}unauthori[sz]ed|unauthori[sz]ed.{0,40}\b401\b/i;
/** "You've hit your Fable limit": one optional word names the model or "usage"; "rate" is the rate limit's. */
const USAGE =
  /usage limit reached|\b\d+-hour limit reached|weekly limit reached|you(?:'|’)?ve hit your (?:(?!rate\b)[\w.-]+ )?limit/i;
const RATE = /rate_limit_error|\b429 too many requests|api error:? 429\b|status(?: code)?:? 429\b/i;
const UNREACHABLE =
  /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b|can(?:'|’)?t reach the api server|\bapi error:? 5\d\d\b|\bstatus(?: code)?:? 5\d\d\b|\b5\d\d (?:internal server error|bad gateway|service unavailable|gateway timeout)\b|overloaded/i;
/** `|<epoch>` right after the limit text, or what follows "resets" on the line, without its closing punctuation. */
const RESET = /limit reached\|(\d+)|\bresets\s+(.+?)[\s.!]*$/i;

/**
 * The cause, or null. Checked in this order over every line: signed-out, usage limit, rate limit, unreachable. The
 * stderr tail is always read; the result text and each entry of `errors` only when the result says it is an error,
 * so an agent that merely writes about a limit never has one.
 */
export function agentCause(
  r: Pick<AgentResult, 'stderrTail' | 'isError' | 'text' | 'errors'>,
  now: Date,
): AgentCause | null {
  return agentCauseLine(r, now)?.cause ?? null;
}

/** The cause with the line it was read from (raw: the caller redacts it before it is kept anywhere). */
export function agentCauseLine(
  r: Pick<AgentResult, 'stderrTail' | 'isError' | 'text' | 'errors'>,
  now: Date,
): { cause: AgentCause; line: string } | null {
  const lines = [r.stderrTail, ...(r.isError ? [r.text, ...r.errors] : [])].flatMap((t) => t.split(/\r?\n/));
  const signedOut = lines.find((l) => SIGNED_OUT.test(l));
  if (signedOut !== undefined) return { cause: { cause: 'signed-out' }, line: signedOut };
  const usage = lines.find((l) => USAGE.test(l));
  if (usage !== undefined) {
    const m = RESET.exec(usage);
    const resetsAt = (m?.[1] ?? m?.[2])?.trim() || null;
    return { cause: { cause: 'usage-limit', resetsAt, resetsAtIso: resetInstant(resetsAt, now) }, line: usage };
  }
  const rate = lines.find((l) => RATE.test(l));
  if (rate !== undefined) return { cause: { cause: 'rate-limit' }, line: rate };
  const down = lines.find((l) => UNREACHABLE.test(l));
  if (down !== undefined) return { cause: { cause: 'api-unreachable' }, line: down };
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "7pm", "7:30pm", "Nov 11, 7pm", each with an optional "(Zone)". */
const WORDED = new RegExp(
  `^(?:(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)(?:\\s*\\(([^)]+)\\))?$`,
  'i',
);
const DAY = 86_400_000;

/** The zone as `Intl` knows it, or UTC for none or one it rejects. */
function zoneOf(name: string | undefined): string {
  if (name === undefined) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name.trim() });
    return name.trim();
  } catch {
    return 'UTC';
  }
}

/** The wall clock in `zone` at `ms`, as if it were UTC (milliseconds). */
function wall(zone: string, ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
}

/** The instant whose wall clock in `zone` reads `local` (wall-clock milliseconds). */
function fromWall(zone: string, local: number): number {
  const first = local - (wall(zone, local) - local);
  return local - (wall(zone, first) - first);
}

/**
 * The ISO instant a printed reset resolves to, or null when it cannot be read: an epoch in seconds, or a worded
 * reset ("7pm", "7:30pm", "Nov 11, 7pm", optionally with a zone in parentheses; none or an unknown one is UTC). A
 * time of day not after `now` is tomorrow; a month and day is its first occurrence no more than a day before `now`,
 * so "Dec 31, 11pm" read on Jan 1 is last year's.
 */
function resetInstant(resetsAt: string | null, now: Date): string | null {
  if (resetsAt === null) return null;
  if (/^\d{9,11}$/.test(resetsAt)) return new Date(Number(resetsAt) * 1000).toISOString();
  const m = WORDED.exec(resetsAt.trim());
  if (m === null) return null;
  const [, mon, day, hh, mm, ampm, zoneName] = m;
  const hour12 = Number(hh);
  const minute = Number(mm ?? 0);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const hour = (hour12 % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  const zone = zoneOf(zoneName);
  const today = new Date(wall(zone, now.getTime()));
  const at = (y: number, mo: number, d: number) => fromWall(zone, Date.UTC(y, mo, d, hour, minute));
  let y = today.getUTCFullYear();
  let mo = today.getUTCMonth();
  let d = today.getUTCDate();
  if (mon === undefined) {
    if (at(y, mo, d) <= now.getTime()) {
      const next = new Date(Date.UTC(y, mo, d + 1));
      [y, mo, d] = [next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate()];
    }
  } else {
    mo = MONTHS.indexOf(mon.toLowerCase());
    d = Number(day);
    // Last year first: a reset just past (Dec 31 read on Jan 1) must not jump a year ahead.
    if (at(y - 1, mo, d) >= now.getTime() - DAY) y -= 1;
    else if (at(y, mo, d) < now.getTime() - DAY) y += 1;
    const check = new Date(Date.UTC(y, mo, d));
    if (check.getUTCMonth() !== mo || check.getUTCDate() !== d) return null;
  }
  return new Date(at(y, mo, d)).toISOString();
}
