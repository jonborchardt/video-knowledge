// The OAuth policy pages name the analytics permission as Google's consent screen does: on one line (ticket 0741).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../src/shared/io';

describe('policy pages', () => {
  for (const page of ['privacy', 'publishing'])
    it(`${page} keeps yt-analytics.readonly from wrapping at its hyphen`, () => {
      const src = readFileSync(join(ROOT, 'src/pages', `${page}.astro`), 'utf8');
      const codes = [...src.matchAll(/<code([^>]*)>\s*yt-analytics\.readonly\s*<\/code/g)];
      expect(codes).toHaveLength(1);
      expect(codes[0][1]).toContain('whitespace-nowrap');
    });
});
