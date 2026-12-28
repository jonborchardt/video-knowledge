import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// The listing returns a name that is gone when it is stat'ed (Git deleting a transient file under .git mid-walk).
const GHOST = 'maintenance.lock';
vi.mock('node:fs', async (orig) => {
  const fs = await orig<typeof import('node:fs')>();
  const readdirSync = ((d: string, ...rest: unknown[]) => {
    const names = (fs.readdirSync as (...a: unknown[]) => string[])(d, ...rest);
    return String(d).endsWith('objects') ? [...names, GHOST] : names;
  }) as typeof fs.readdirSync;
  return { ...fs, default: { ...fs, readdirSync }, readdirSync };
});

const { snapshot } = await import('../../src/orchestration/run/guard');

const root = mkdtempSync(join(tmpdir(), 'vk-vanish-'));
const home = mkdtempSync(join(tmpdir(), 'vk-home-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('snapshot canary walk', () => {
  it('skips a listed name that has vanished before it is stat-ed', () => {
    mkdirSync(join(root, '.git', 'objects'), { recursive: true });
    writeFileSync(join(root, '.env.local'), 'A=1\n');
    const snap = snapshot(root, { home, git: () => '' });
    expect([...snap.canaries.keys()].some((f) => f.endsWith('.env.local'))).toBe(true);
    expect([...snap.canaries.keys()].some((f) => f.endsWith(GHOST))).toBe(false);
  });
});
