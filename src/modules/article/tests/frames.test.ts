import { afterEach, describe, expect, it } from 'vitest';
import { fixtureSiteFor } from '../frames';

const saved = process.env.FIXTURE_SITE;
afterEach(() => {
  if (saved === undefined) delete process.env.FIXTURE_SITE;
  else process.env.FIXTURE_SITE = saved;
});

describe('fixtureSiteFor', () => {
  it('sets FIXTURE_SITE for a fixture topic and removes it afterwards', () => {
    delete process.env.FIXTURE_SITE;
    const restore = fixtureSiteFor('test-fixture');
    expect(process.env.FIXTURE_SITE).toBe('1');
    restore();
    expect('FIXTURE_SITE' in process.env).toBe(false);
  });

  it('leaves FIXTURE_SITE unset for a real topic', () => {
    delete process.env.FIXTURE_SITE;
    const restore = fixtureSiteFor('heat-pumps');
    expect(process.env.FIXTURE_SITE).toBeUndefined();
    restore();
    expect(process.env.FIXTURE_SITE).toBeUndefined();
  });

  it('puts back a value set beforehand, also when the work throws', () => {
    process.env.FIXTURE_SITE = '0';
    const restore = fixtureSiteFor('test-fixture');
    expect(() => {
      try {
        expect(process.env.FIXTURE_SITE).toBe('1');
        throw new Error('work failed');
      } finally {
        restore();
      }
    }).toThrow('work failed');
    expect(process.env.FIXTURE_SITE).toBe('0');
  });
});
