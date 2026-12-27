// `npm run audience` as a child: a pull and a report through the fake, and every failure quiet (one line, exit 1),
// the history byte-identical and nothing written under topics/ or .automation/.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../../../shared/cli';
import { ROOT, topicsDir } from '../../../shared/io';
import { appendEvent, emptyLedger, loadLedger, publishPath, saveLedger } from '../../publishing/publish';
import { historyPath, reportPath } from '../index';
import { type Fixture, cliRoot, syntheticProduction } from '../../../../tests/production-helpers';

const fixtures: Fixture[] = [];
afterAll(() => fixtures.forEach((f) => f.cleanup()), 120_000);

/** Every file under `dir` with its size and mtime. */
const snapshot = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => {
          const p = join(e.parentPath, e.name);
          const s = statSync(p);
          return `${p} ${s.size} ${s.mtimeMs}`;
        })
        .sort()
    : [];

describe('npm run audience', () => {
  it('pulls and reports through the fake; fails quietly without a client, on quota and on the network', () => {
    const f = syntheticProduction('packaged', { release: true });
    fixtures.push(f);
    cliRoot(f.root);
    const l = loadLedger(f.topic, f.story, f.root) ?? emptyLedger(`${f.topic}/${f.story}`);
    saveLedger(
      publishPath(f.topic, f.story, f.root),
      appendEvent(l, 'youtube', { at: '2026-10-28T00:00:00Z', type: 'published', by: 'Jon', id: 'vid00000000' }).ledger,
    );
    mkdirSync(join(f.root, 'docs'), { recursive: true });
    copyFileSync(reportPath(ROOT), reportPath(f.root));
    const fake = join(f.root, 'audience-fake.json');
    const base: NodeJS.ProcessEnv = { ...process.env, VK_NO_DOTENV: '1' };
    delete base.AUDIENCE_FAKE;
    const audience = (args: string[], env: NodeJS.ProcessEnv = { ...base, AUDIENCE_FAKE: fake }) =>
      runCli('audience', args, { cwd: f.root, env });
    const lines = (s: string) => s.trim().split('\n').filter(Boolean);

    const empty = audience(['report']);
    expect(empty.status).toBe(1);
    expect(lines(empty.stderr + empty.stdout)).toHaveLength(1);
    expect(empty.stderr).toMatch(/no history/);

    const ok = audience(['pull']);
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/pulled 1 output/);
    const before = readFileSync(historyPath(f.root));
    const watched = () => [...snapshot(topicsDir(f.root)), ...snapshot(join(f.root, '.automation'))];
    const tree = watched();

    const failures: [string, NodeJS.ProcessEnv, RegExp][] = [
      ['no client', base, /no token/],
      ['quota', { ...base, AUDIENCE_FAKE: fake }, /quota/],
      ['network', { ...base, AUDIENCE_FAKE: fake }, /network/],
    ];
    for (const [what, env, message] of failures) {
      if (what !== 'no client') writeFileSync(fake, JSON.stringify({ fail: what }));
      const r = audience(['pull'], env);
      expect(r.status, what).toBe(1);
      expect(lines(r.stderr + r.stdout), what).toHaveLength(1);
      expect(r.stderr, what).toMatch(message);
      expect(readFileSync(historyPath(f.root)).equals(before), what).toBe(true);
      expect(watched(), what).toEqual(tree);
    }

    const rep = audience(['report']);
    expect(rep.status).toBe(0);
    expect(rep.stdout).toMatch(/^## Pull 2: /);
    expect(readFileSync(reportPath(f.root), 'utf8')).toMatch(/\n## Pull 2: [^\n]+\n[\s\S]*\*\*Decision:\*\*\n$/);
  }, 180_000);
});
