// The digest's "Halts by cause" section (ticket 0712): the week's halts from every run journal, by cause class.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { FakeMailer } from './fake-mailer';
import { DIGEST_PERIOD_MS, renderDigest, sendDigestIfDue, tallyHalts } from '../../src/orchestration/run/digest';

const a = {
  ...DEFAULTS,
  approvals: { ...DEFAULTS.approvals, from: 'automation@example.test', approverName: 'Jon' },
  notifications: { to: 'jon@example.test', digest: { weekday: 'monday' as const, hour: 8 } },
  schedule: { ...DEFAULTS.schedule, timezone: 'America/Los_Angeles' },
};
const NOW = Date.parse('2026-11-02T20:00:00.000Z'); // Monday 12:00 LA, past the 08:00 slot
const FROM = NOW - DIGEST_PERIOD_MS;
const day = (n: number) => new Date(NOW - n * 86400_000).toISOString();

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'vk-digest-halts-'));
  roots.push(root);
  writeFileSync(join(root, 'package.json'), '{"name":"video-knowledge"}');
  return root;
};

type Line = { kind: string; step?: string; stage?: string; at?: string };
const halt = (step: string, stage: string, at = day(1)): Line => ({ kind: 'halt', step, stage, at });
const resume: Line = { kind: 'resume', step: 'resume', stage: 'script' };
const finish: Line = { kind: 'finish', step: 'finish', stage: 'done' };
/** Writes `topics/<rel>/run/journal.jsonl`. */
const journal = (root: string, rel: string, lines: Line[]) => {
  const run = join(root, 'topics', rel, 'run');
  mkdirSync(run, { recursive: true });
  writeFileSync(
    join(run, 'journal.jsonl'),
    lines
      .map((l) => JSON.stringify({ at: day(1), runId: 'r1', stage: 'script', next: '', step: '', attempt: 1, ...l }))
      .join('\n') + '\n',
  );
};
const story = (slug: string) => `heat-pumps/scripts/${slug}`;
const count = (lines: Line[]) => {
  const root = fresh();
  journal(root, story('a'), lines);
  return tallyHalts(root, FROM, NOW).total;
};

describe('halts by cause', () => {
  it('prints each class as n of m with its kinds most frequent first (AC1)', () => {
    const root = fresh();
    // each halt in its own journal or separated by a finish, so none is a repeat
    const sep = (ls: Line[]) => ls.flatMap((l) => [l, finish]);
    journal(root, story('a'), sep([...Array(5)].map(() => halt('awaiting-person', 'release'))));
    journal(root, story('b'), sep([...Array(4)].map(() => halt('needs-person', 'script'))));
    journal(root, story('c'), sep([...Array(3)].map(() => halt('no-progress', 'script'))));
    const t = tallyHalts(root, FROM, NOW);
    const text = renderDigest([], { halts: t }, a).text;
    expect(text).toContain('## Halts by cause');
    expect(text).toContain(
      [
        'person: 9 of 12 halts',
        '  - awaiting-person: 5',
        '  - needs-person: 4',
        'recoverable: 3 of 12 halts',
        '  - no-progress: 3',
      ].join('\n'),
    );
    expect(text).not.toMatch(/defect:|external:|unknown:/);
  });

  it('orders ties by HALT_CAUSES for classes and alphabetically for kinds', () => {
    const root = fresh();
    journal(root, story('a'), [halt('git', 'lock'), finish, halt('timeout', 'x'), finish, halt('cap', 'x')]);
    journal(root, story('b'), [halt('preflight', 'lock')]);
    const t = tallyHalts(root, FROM, NOW);
    expect(t.causes.map((c) => c.cause)).toEqual(['recoverable', 'defect']);
    expect(t.causes[0].kinds.map((k) => k.kind)).toEqual(['cap', 'timeout']);
    expect(t.causes[1].kinds.map((k) => k.kind)).toEqual(['git', 'preflight']);
  });

  it('counts each halt once (AC2)', () => {
    const np = halt('no-progress', 'script');
    expect(count([np, resume, np, resume, np])).toBe(1);
    expect(count([np, resume, np, finish, np])).toBe(2);
    expect(count([halt('timeout', 'script'), resume, halt('cap', 'script'), resume, halt('timeout', 'script')])).toBe(
      3,
    );
    expect(
      count([
        halt('awaiting-person', 'draft-review'),
        resume,
        { kind: 'run', step: 'x' },
        { kind: 'prompt', step: 'x' },
        { kind: 'do', step: 'x' },
        halt('awaiting-person', 'release'),
      ]),
    ).toBe(2);
    expect(count([halt('awaiting-person', 'release'), resume, halt('awaiting-person', 'release')])).toBe(1);
  });

  it('counts across story, Short and research folders, inside the period only (AC3)', () => {
    const root = fresh();
    journal(root, story('a'), [halt('cap', 'script')]);
    journal(root, `${story('a')}/shorts/one`, [halt('cap', 'script')]);
    journal(root, 'heat-pumps/work', [halt('needs-person', 'research')]);
    // opened before the period: neither it nor its repeat inside the period counts
    journal(root, story('b'), [halt('timeout', 'script', day(8)), resume, halt('timeout', 'script', day(1))]);
    // after now
    journal(root, story('c'), [halt('budget', 'script', new Date(NOW + 60_000).toISOString())]);
    const t = tallyHalts(root, FROM, NOW);
    expect(t.total).toBe(3);
    expect(t.causes).toEqual([
      { cause: 'recoverable', count: 2, kinds: [{ kind: 'cap', count: 2 }] },
      { cause: 'person', count: 1, kinds: [{ kind: 'needs-person', count: 1 }] },
    ]);
  });

  it('says no halts when the period had none (AC4)', () => {
    const root = fresh();
    journal(root, story('a'), [halt('cap', 'script', day(9))]);
    expect(renderDigest([], { halts: tallyHalts(root, FROM, NOW) }, a).text).toContain('## Halts by cause\nno halts');
  });

  it('names an unreadable journal and tallies the rest (AC5)', () => {
    const root = fresh();
    mkdirSync(join(root, 'topics', story('bad'), 'run', 'journal.jsonl'), { recursive: true });
    const only = renderDigest([], { halts: tallyHalts(root, FROM, NOW) }, a).text;
    expect(only).toContain('Not counted (journal could not be read): heat-pumps/scripts/bad/run/journal.jsonl');
    expect(only).not.toContain('no halts');
    journal(root, story('a'), [halt('cap', 'script')]);
    const t = tallyHalts(root, FROM, NOW);
    expect(t.total).toBe(1);
    expect(t.unread).toEqual(['heat-pumps/scripts/bad/run/journal.jsonl']);
  });

  it('tallies a retired kind under unknown (AC6)', () => {
    const root = fresh();
    journal(root, story('a'), [halt('retired-kind', 'script')]);
    expect(tallyHalts(root, FROM, NOW).causes).toEqual([
      { cause: 'unknown', count: 1, kinds: [{ kind: 'retired-kind', count: 1 }] },
    ]);
  });

  it('sendDigestIfDue fills the section from root and now; renderDigest without it prints none (AC7)', async () => {
    const root = fresh();
    journal(root, story('a'), [halt('no-progress', 'script')]);
    const mail = new FakeMailer(root);
    expect(await sendDigestIfDue(a, mail, () => NOW, root, [])).toBe('2026-11-02');
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain('## Halts by cause\nrecoverable: 1 of 1 halts\n  - no-progress: 1');
    expect(renderDigest([], {}, a).text).not.toContain('Halts by cause');
  });
});
