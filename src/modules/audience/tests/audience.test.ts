// The audience pull and report in process, over a synthetic production with a live video and a live Short and the
// fake client's state file (the CLI's failures are cli.test.ts).
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as prettier from 'prettier';
import { afterAll, describe, expect, it } from 'vitest';
import { readJson, ROOT, toJson, topicsDir } from '../../../shared/io';
import { appendEvent, emptyLedger, loadLedger, publishPath, saveLedger } from '../../publishing/publish';
import { type FakeState, type History, fakeClient, historyPath, label, pull, report, reportPath } from '../index';
import { type Fixture, syntheticProduction } from '../../../../tests/production-helpers';

const fixtures: Fixture[] = [];
afterAll(() => fixtures.forEach((f) => f.cleanup()), 120_000);

const DAY1 = new Date('2026-12-26T12:00:00Z'); // range end 2026-12-23
const DAY2 = new Date('2026-12-30T12:00:00Z'); // range end 2026-12-27
const metrics = (views: number, minutes: number, avg: number, pct: number) => ({
  views,
  estimatedMinutesWatched: minutes,
  averageViewDuration: avg,
  averageViewPercentage: pct,
  subscribersGained: 1,
  subscribersLost: 0,
});

/** A live video (published 2026-10-28, 8:10) and a live Short (no length) in the fixture's ledger, plus a private
 *  Short and one published after the range end; the repo's docs/audience.md copied in. */
function live(): Fixture & { fake: string } {
  const f = syntheticProduction('packaged', { release: true });
  fixtures.push(f);
  const rp = join(f.dir, 'video', 'review', 'review.json');
  writeFileSync(rp, toJson({ ...readJson<object>(rp)!, seconds: 490, title: 'Is it | cheaper' }));
  let l = loadLedger(f.topic, f.story, f.root) ?? emptyLedger(`${f.topic}/${f.story}`);
  const short = (id: string) => ({
    kind: 'youtube-short' as const,
    derivedFrom: 'youtube',
    metadata: { title: id },
    events: [],
  });
  l.outputs['short:one'] = short('one');
  l.outputs['short:private'] = short('private');
  l.outputs['short:late'] = short('late');
  const ev = (output: string, at: string, id: string, visibility?: 'private') =>
    (l = appendEvent(l, output, { at, type: 'published', by: 'Jon', id, ...(visibility && { visibility }) }).ledger);
  ev('youtube', '2026-10-28T10:00:00Z', 'vidAAAAAAAA');
  ev('short:one', '2026-11-04T10:00:00Z', 'vidSSSSSSSS');
  ev('short:private', '2026-11-04T10:00:00Z', 'vidPPPPPPPP', 'private');
  ev('short:late', '2026-12-24T10:00:00Z', 'vidLLLLLLLL');
  saveLedger(publishPath(f.topic, f.story, f.root), l);
  mkdirSync(join(f.root, 'docs'), { recursive: true });
  copyFileSync(reportPath(ROOT), reportPath(f.root));
  const fake = join(f.root, 'audience-fake.json');
  const state: FakeState = {
    metrics: { vidAAAAAAAA: metrics(9, 3.8, 25, 5.2), vidSSSSSSSS: metrics(8, 1.4, 10, 22) },
    curves: {
      vidAAAAAAAA: [{ elapsedVideoTimeRatio: 0.01, audienceWatchRatio: 1, relativeRetentionPerformance: 0.5 }],
    },
  };
  writeFileSync(fake, JSON.stringify(state));
  return { ...f, fake };
}
const queries = (fake: string) => readJson<FakeState>(fake)!.queries ?? [];
const history = (root: string) => readJson<History>(historyPath(root))!;

describe('audience pull', () => {
  it('asks for each public output over its lifetime and the last 28 days, and a video curve once', async () => {
    const f = live();
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1 });
    expect(queries(f.fake)).toEqual([
      { kind: 'metrics', id: 'vidAAAAAAAA', start: '2026-10-28', end: '2026-12-23' },
      { kind: 'metrics', id: 'vidAAAAAAAA', start: '2026-11-26', end: '2026-12-23' },
      { kind: 'retention', id: 'vidAAAAAAAA', start: '2026-10-28', end: '2026-12-23' },
      { kind: 'metrics', id: 'vidSSSSSSSS', start: '2026-11-04', end: '2026-12-23' },
      { kind: 'metrics', id: 'vidSSSSSSSS', start: '2026-11-26', end: '2026-12-23' },
    ]);
    const h = history(f.root);
    expect(Object.keys(h.videos).sort()).toEqual(['vidAAAAAAAA', 'vidSSSSSSSS']);
    const [v] = h.videos.vidAAAAAAAA;
    expect(v).toMatchObject({
      topic: f.topic,
      storyId: f.story,
      output: 'youtube',
      kind: 'youtube-video',
      id: 'vidAAAAAAAA',
      title: 'Is it | cheaper',
      seconds: 490,
      lifetime: { start: '2026-10-28', end: '2026-12-23', metrics: metrics(9, 3.8, 25, 5.2) },
      last28: { start: '2026-11-26', end: '2026-12-23' },
      curve: [{ elapsedVideoTimeRatio: 0.01, audienceWatchRatio: 1, relativeRetentionPerformance: 0.5 }],
    });
    const [s] = h.videos.vidSSSSSSSS;
    expect(s).toMatchObject({ output: 'short:one', kind: 'youtube-short', title: 'one', seconds: null });
    expect(s).not.toHaveProperty('curve');

    // a later pull appends, a repeat of the same range replaces
    await pull(fakeClient(f.fake), { root: f.root, today: DAY2 });
    const h2 = history(f.root);
    expect(h2.videos.vidAAAAAAAA.map((e) => e.lifetime.end)).toEqual(['2026-12-23', '2026-12-27']);
    expect(h2.videos.vidAAAAAAAA[0]).toEqual(v);
    expect(h2.videos.vidLLLLLLLL.map((e) => e.lifetime.end)).toEqual(['2026-12-27']);
    await pull(fakeClient(f.fake), { root: f.root, today: DAY2 });
    expect(history(f.root).videos.vidAAAAAAAA).toHaveLength(2);
  }, 120_000);

  it('pull <topic> <story-id> writes only that story', async () => {
    const f = live();
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1, topic: f.topic, storyId: 'no-such-story' });
    expect(history(f.root).videos).toEqual({});
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1, topic: f.topic, storyId: f.story });
    expect(Object.keys(history(f.root).videos).sort()).toEqual(['vidAAAAAAAA', 'vidSSSSSSSS']);
  }, 120_000);

  it('no file under src/ outside the module names the history', () => {
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
      );
    const named = walk(join(ROOT, 'src'))
      .map((p) => relative(ROOT, p).replaceAll('\\', '/'))
      .filter((p) => !p.startsWith('src/modules/audience/'))
      .filter((p) => /audience\.json/.test(readFileSync(join(ROOT, p), 'utf8')));
    expect(named).toEqual([]);
  });
});

describe('audience report', () => {
  it('labels outputs from the entry', () => {
    expect(label({ kind: 'youtube-video', title: 'A | B', seconds: 490 })).toBe('A \\| B (video, 8:10)');
    expect(label({ kind: 'youtube-video', title: 'A', seconds: null })).toBe('A (video)');
    expect(label({ kind: 'youtube-short', title: 'S', seconds: 47 })).toBe('Short: S (0:47)');
    expect(label({ kind: 'youtube-short', title: 'S', seconds: null })).toBe('Short: S');
  });

  it('appends one section from the history alone, formatted, the text before it unchanged', async () => {
    const f = live();
    const before = readFileSync(reportPath(f.root), 'utf8');
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1 });
    rmSync(topicsDir(f.root), { recursive: true, force: true });
    const section = report({ root: f.root, today: DAY1 })!;
    const md = readFileSync(reportPath(f.root), 'utf8');
    expect(md.startsWith(before)).toBe(true);
    expect(md.slice(before.length)).toBe(`\n${section}`);
    expect(section.split('\n')[0]).toBe('## Pull 2: 2026-12-26 (YouTube Analytics API, 2026-10-28 to 2026-12-23)');
    expect(section).toContain('Last 28 days, 2026-11-26 to 2026-12-23:');
    expect(section).toMatch(/^\| Output +\| Views \| Watch time \| Avg view duration \| Avg % viewed \|$/m);
    expect(section).toMatch(/^\| Is it \\\| cheaper \(video, 8:10\) +\| 9 +\| 3\.8 min +\| 25 s +\| 5% +\|$/m);
    // a Short: views, watch time and average duration, no percentage
    expect(section).toMatch(/^\| Short: one +\| 8 +\| 1\.4 min +\| 10 s +\| +\|$/m);
    expect(section).toMatch(/^\| \*\*All outputs\*\* +\| 17 +\| 5\.2 min +\| 18 s +\| +\|$/m);
    expect(section).toContain('Subscribers: 2 gained and 0 lost');
    expect(section).toContain('Is it \\| cheaper (video, 8:10) has a curve of 1 point');
    expect(section).toMatch(/\*\*Decision:\*\*\n$/);
    for (const banned of ['Impressions', 'CTR', 'shown in feed', 'swiped away']) expect(section).not.toContain(banned);
    const options = { ...(await prettier.resolveConfig(reportPath(ROOT))), filepath: reportPath(f.root) };
    expect(await prettier.check(md, options)).toBe(true);
  }, 120_000);

  it('reports only the newest range end and names the outputs left out', async () => {
    const f = live();
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1 });
    // a second story's video: pulled once at the first date only
    const h = history(f.root);
    const other = { ...h.videos.vidAAAAAAAA[0], storyId: 'other', id: 'vidOOOOOOOO', title: 'Other' };
    writeFileSync(historyPath(f.root), toJson({ videos: { ...h.videos, vidOOOOOOOO: [other] } }));
    await pull(fakeClient(f.fake), { root: f.root, today: DAY2, topic: f.topic, storyId: f.story });
    const section = report({ root: f.root, today: DAY2 })!;
    expect(section).not.toMatch(/^\| Other/m);
    expect(section).toContain(
      'Not in this section, their latest pull ending earlier: Other (video, 8:10) (ends 2026-12-23).',
    );
    // vidAAAAAAAA 9, the Short 8, the late Short 0
    expect(section).toMatch(/^\| \*\*All outputs\*\* +\| 17 +\|/m);
    expect(section).toMatch(/^\| Short: late +\| 0 +\|/m);
  }, 120_000);

  it('names a video without a retention curve', async () => {
    const f = live();
    writeFileSync(f.fake, JSON.stringify({ ...readJson<FakeState>(f.fake), curves: {} }));
    await pull(fakeClient(f.fake), { root: f.root, today: DAY1 });
    expect(history(f.root).videos.vidAAAAAAAA[0].curve).toEqual([]);
    const section = report({ root: f.root, today: DAY1 })!;
    expect(section).toContain(
      'Is it \\| cheaper (video, 8:10) has no retention curve (below the minimum of views the curve needs)',
    );
  }, 120_000);
});
