// The audience history and its report. `pull` asks the client for every public output's metrics (lifetime and the
// last 28 days, both ending today minus 3) and a video's lifetime retention curve, and records them in
// docs/audience.json keyed by video id; `report` renders one dated section of docs/audience.md from that file alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readJson, ROOT, scriptDirs, topicsDir, writeJsonAtomic } from '../../shared/io';
import { type PublicVideo, storyOutputs } from '../publishing';
import type { AnalyticsClient, CurvePoint, DateRange, Metrics } from './client';

export const historyPath = (root = ROOT) => join(root, 'docs', 'audience.json');
export const reportPath = (root = ROOT) => join(root, 'docs', 'audience.md');

export interface HistoryEntry {
  topic: string;
  storyId: string;
  output: string;
  kind: PublicVideo['kind'];
  id: string;
  title: string;
  seconds: number | null;
  lifetime: DateRange & { metrics: Metrics };
  last28: DateRange & { metrics: Metrics };
  /** A video's lifetime retention curve as the client gave it (empty: none drawn); a Short has none. */
  curve?: CurvePoint[];
}
export interface History {
  videos: Record<string, HistoryEntry[]>;
}

const DAY = 86_400_000;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const loadHistory = (root = ROOT): History | null => readJson<History>(historyPath(root));

/** Every story with a script, its id from script.json (the folder is only its slug). */
function allStories(root: string): { topic: string; storyId: string }[] {
  if (!existsSync(topicsDir(root))) return [];
  return scriptDirs(root).map((s) => ({
    topic: s.topic,
    storyId: readJson<{ story?: string }>(join(s.dir, 'script.json'))?.story ?? s.slug,
  }));
}

/** Pulls every public output (or one story's) and writes the history once every query has answered, so a failure
 *  leaves the file as it was. A pull whose range end matches an entry's replaces it; a later one appends. `client` is
 *  one client, or one per topic (the real client's token is its commission's). */
export async function pull(
  clientOf: AnalyticsClient | ((topic: string) => AnalyticsClient),
  opts: { root?: string; today?: Date; topic?: string; storyId?: string } = {},
): Promise<{ entries: HistoryEntry[]; end: string }> {
  const root = opts.root ?? ROOT;
  const today = opts.today ?? new Date();
  const end = isoDate(today.getTime() - 3 * DAY);
  const last28: DateRange = { start: isoDate(Date.parse(end) - 27 * DAY), end };
  const stories = opts.topic && opts.storyId ? [{ topic: opts.topic, storyId: opts.storyId }] : allStories(root);
  const entries: HistoryEntry[] = [];
  for (const { topic, storyId } of stories) {
    const o = storyOutputs(topic, storyId, root);
    for (const v of [o.video, ...o.shorts]) {
      if (!v) continue;
      const lifetime: DateRange = { start: v.publishedAt.slice(0, 10), end };
      if (lifetime.start > end) continue;
      const client = typeof clientOf === 'function' ? clientOf(topic) : clientOf;
      entries.push({
        topic,
        storyId,
        output: v.output,
        kind: v.kind,
        id: v.id,
        title: v.title,
        seconds: v.seconds,
        lifetime: { ...lifetime, metrics: await client.metrics(v.id, lifetime) },
        last28: { ...last28, metrics: await client.metrics(v.id, last28) },
        ...(v.kind === 'youtube-video' && { curve: await client.retention(v.id, lifetime) }),
      });
    }
  }
  const history = loadHistory(root) ?? { videos: {} };
  for (const e of entries) {
    const list = history.videos[e.id] ?? [];
    const i = list.findIndex((x) => x.lifetime.end === e.lifetime.end);
    history.videos[e.id] = i >= 0 ? list.with(i, e) : [...list, e];
  }
  mkdirSync(dirname(historyPath(root)), { recursive: true });
  writeJsonAtomic(historyPath(root), history);
  return { entries, end };
}

// ---- the report ----

const mss = (s: number) => {
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
};
export function label(e: Pick<HistoryEntry, 'kind' | 'title' | 'seconds'>): string {
  const title = e.title.replaceAll('|', '\\|');
  const len = e.seconds === null ? '' : mss(e.seconds);
  return e.kind === 'youtube-short' ? `Short: ${title}${len && ` (${len})`}` : `${title} (video${len && `, ${len}`})`;
}
const minutes = (m: number) => `${m.toFixed(1)} min`;
const secs = (s: number) => `${Math.round(s)} s`;

// ponytail: cells padded by string length, as prettier does for ASCII; a wide (CJK, emoji) title would misalign.
function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, c) => Math.max(3, ...rows.map((r) => r[c].length)));
  const line = (r: string[]) => `| ${r.map((x, c) => x.padEnd(widths[c])).join(' | ')} |`;
  return [line(rows[0]), line(widths.map((w) => '-'.repeat(w))), ...rows.slice(1).map(line)];
}

function rangeTable(entries: HistoryEntry[], range: 'lifetime' | 'last28'): string[] {
  const rows = entries.map((e) => {
    const m = e[range].metrics;
    const short = e.kind === 'youtube-short';
    return [
      label(e),
      String(m.views),
      minutes(m.estimatedMinutesWatched),
      secs(m.averageViewDuration),
      short ? '' : `${Math.round(m.averageViewPercentage)}%`,
    ];
  });
  const views = entries.reduce((n, e) => n + e[range].metrics.views, 0);
  const watched = entries.reduce((n, e) => n + e[range].metrics.estimatedMinutesWatched, 0);
  return table([
    ['Output', 'Views', 'Watch time', 'Avg view duration', 'Avg % viewed'],
    ...rows,
    ['**All outputs**', String(views), minutes(watched), views ? secs((watched * 60) / views) : '', ''],
  ]);
}

const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

/** The next section of docs/audience.md from the history alone: the newest range end's entries, one per output. */
export function renderSection(history: History, md: string, today: Date): string {
  const latest = Object.values(history.videos)
    .filter((l) => l.length)
    .map((l) => l.reduce((a, b) => (b.lifetime.end >= a.lifetime.end ? b : a)));
  const end = latest.reduce((a, e) => (e.lifetime.end > a ? e.lifetime.end : a), '');
  const shown = latest.filter((e) => e.lifetime.end === end);
  const left = latest.filter((e) => e.lifetime.end !== end);
  const start = shown.reduce((a, e) => (e.lifetime.start < a ? e.lifetime.start : a), end);
  const n = Math.max(0, ...[...md.matchAll(/^## Pull (\d+)/gm)].map((m) => Number(m[1]))) + 1;
  const sum = (k: keyof Metrics, r: 'lifetime' | 'last28') => shown.reduce((x, e) => x + e[r].metrics[k], 0);
  const videos = shown.filter((e) => e.kind === 'youtube-video');
  const drawn = videos.filter((e) => e.curve?.length);
  const none = videos.filter((e) => !e.curve?.length);
  const retention = !videos.length
    ? 'Retention: no video in this section, and a Short has no curve.'
    : `Retention (each video's lifetime, in \`docs/audience.json\`): ${[
        ...drawn.map((e) => `${label(e)} has a curve of ${e.curve!.length} point${e.curve!.length === 1 ? '' : 's'}`),
        ...none.map((e) => `${label(e)} has no retention curve (below the minimum of views the curve needs)`),
      ].join('; ')}.`;
  return [
    `## Pull ${n}: ${isoDate(today.getTime())} (YouTube Analytics API, ${start} to ${end})`,
    '',
    'Written by `npm run audience -- report` from `docs/audience.json` (pulled by `npm run audience -- pull`). Average view duration in the totals is watch time divided by views; a Short has no average percentage viewed here.',
    '',
    `Lifetime, from each output's publication to ${end}:`,
    '',
    ...rangeTable(shown, 'lifetime'),
    '',
    `Last 28 days, ${shown[0].last28.start} to ${shown[0].last28.end}:`,
    '',
    ...rangeTable(shown, 'last28'),
    '',
    `Subscribers: ${sum('subscribersGained', 'lifetime')} gained and ${sum('subscribersLost', 'lifetime')} lost over the lifetimes, ${sum('subscribersGained', 'last28')} gained and ${sum('subscribersLost', 'last28')} lost in the last 28 days.`,
    '',
    retention,
    ...(left.length
      ? [
          '',
          `Not in this section, their latest pull ending earlier: ${list(left.map((e) => `${label(e)} (ends ${e.lifetime.end})`))}.`,
        ]
      : []),
    '',
    '**Enough traffic to read anything?**',
    '',
    '**Drop-offs the structure explains?**',
    '',
    '**Anything to do differently?**',
    '',
    '**Decision:**',
    '',
  ].join('\n');
}

/** Appends the next section to docs/audience.md; null when the history holds nothing to report. */
export function report(opts: { root?: string; today?: Date } = {}): string | null {
  const root = opts.root ?? ROOT;
  const history = loadHistory(root);
  if (!history || !Object.values(history.videos).some((l) => l.length)) return null;
  const path = reportPath(root);
  const md = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const section = renderSection(history, md, opts.today ?? new Date());
  writeFileSync(path, `${md}${md && !md.endsWith('\n') ? '\n' : ''}${md ? '\n' : ''}${section}`);
  return section;
}
