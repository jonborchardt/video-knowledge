import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// The listing returns a name that is gone when it is stat'ed (Git deleting a transient file under .git mid-walk),
// and, when `denied` is set, a name whose stat fails with EACCES.
const GHOST = 'maintenance.lock';
const DENIED = 'denied.pack';
const flags = vi.hoisted(() => ({ denied: false }));
vi.mock('node:fs', async (orig) => {
  const fs = await orig<typeof import('node:fs')>();
  const readdirSync = ((d: string, ...rest: unknown[]) => {
    const names = (fs.readdirSync as (...a: unknown[]) => string[])(d, ...rest);
    if (!String(d).endsWith('objects')) return names;
    return flags.denied ? [...names, GHOST, DENIED] : [...names, GHOST];
  }) as typeof fs.readdirSync;
  const statSync = ((p: string, ...rest: unknown[]) => {
    if (String(p).endsWith(DENIED)) throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' });
    return (fs.statSync as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.statSync;
  return { ...fs, default: { ...fs, readdirSync, statSync }, readdirSync, statSync };
});

const { snapshot } = await import('../../src/orchestration/run/guard');

const root = mkdtempSync(join(tmpdir(), 'vk-vanish-'));
const home = mkdtempSync(join(tmpdir(), 'vk-home-'));
mkdirSync(join(root, '.git', 'objects'), { recursive: true });
writeFileSync(join(root, '.env.local'), 'A=1\n');
afterAll(() => {
  flags.denied = false;
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('snapshot canary walk', () => {
  it('skips a listed name that has vanished before it is stat-ed', () => {
    const snap = snapshot(root, { home, git: () => '' });
    expect([...snap.canaries.keys()].some((f) => f.endsWith('.env.local'))).toBe(true);
    expect([...snap.canaries.keys()].some((f) => f.endsWith(GHOST))).toBe(false);
  });

  it('still throws on any other stat error', () => {
    flags.denied = true;
    try {
      expect(() => snapshot(root, { home, git: () => '' })).toThrow(/EACCES/);
    } finally {
      flags.denied = false;
    }
  });
});
