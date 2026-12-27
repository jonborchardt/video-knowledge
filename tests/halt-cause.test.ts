import { describe, expect, it } from 'vitest';
import { HALT_CAUSE_OF, HALT_CAUSES, haltCause } from '../src/orchestration/halt-cause';
import { HALT_KINDS } from '../src/orchestration/production';
import { RUN_HALT_KINDS } from '../src/orchestration/run/journal';

describe('halt cause table', () => {
  it('has exactly one row per kind of both lists, each a class of the closed set', () => {
    const kinds: string[] = [...HALT_KINDS, ...RUN_HALT_KINDS];
    expect(new Set(kinds).size).toBe(kinds.length); // no kind in both lists
    expect(Object.keys(HALT_CAUSE_OF).sort()).toEqual([...kinds].sort());
    for (const c of Object.values(HALT_CAUSE_OF)) expect(HALT_CAUSES).toContain(c);
    expect([...HALT_CAUSES]).toEqual(['person', 'recoverable', 'defect', 'external', 'unknown']);
  });

  it('pins the assignment', () => {
    const byClass: Record<string, string[]> = {};
    for (const [k, c] of Object.entries(HALT_CAUSE_OF)) (byClass[c] ??= []).push(k);
    for (const c of Object.keys(byClass)) byClass[c]!.sort();
    expect(byClass).toEqual({
      person: [
        'awaiting-person',
        'look-stale',
        'needs-person',
        'no-institution',
        'published',
        'request-expired',
        'story-left',
      ],
      recoverable: ['budget', 'cap', 'no-progress', 'retries-spent', 'revision-limit', 'timeout'],
      defect: ['forbidden-flag', 'git', 'lock-stale', 'preflight', 'unexpected-edit'],
      external: ['agent-blocked', 'deploy-timeout'],
      unknown: [
        'blocking-findings',
        'graphics-review',
        'lock',
        'missing',
        'needs-evidence',
        'needs-graphics',
        'qa-failed',
        'render-check',
        'review-findings',
        'review-pending',
        'stale',
        'step-failed',
        'storyboard-blocked',
      ],
    });
  });

  it('looks up by kind alone; a kind in neither list is unknown', () => {
    expect(haltCause('awaiting-person')).toBe('person');
    expect(haltCause('deploy-timeout')).toBe('external');
    expect(haltCause('retired-kind')).toBe('unknown');
    expect(haltCause('toString')).toBe('unknown');
  });
});
