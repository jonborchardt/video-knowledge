// The analytics client the pull asks: the channel's own numbers for one video over one date range. This ticket has
// only the fake (a JSON state file named by AUDIENCE_FAKE, tests only; nothing in the repo sets it); the real client
// over the YouTube Analytics API and its token come later, and may reshape this interface against the API reference.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/** Inclusive dates, `YYYY-MM-DD` (UTC). */
export interface DateRange {
  start: string;
  end: string;
}
export const METRICS = [
  'views',
  'estimatedMinutesWatched',
  'averageViewDuration',
  'averageViewPercentage',
  'subscribersGained',
  'subscribersLost',
] as const;
export type Metrics = Record<(typeof METRICS)[number], number>;
/** One point of the audience-retention curve (the dimension and the two ratio metrics). */
export interface CurvePoint {
  elapsedVideoTimeRatio: number;
  audienceWatchRatio: number;
  relativeRetentionPerformance: number;
}

export interface AnalyticsClient {
  metrics(videoId: string, range: DateRange): Promise<Metrics>;
  /** The retention curve; empty when YouTube draws none (under its minimum of views). */
  retention(videoId: string, range: DateRange): Promise<CurvePoint[]>;
}

export interface FakeState {
  metrics?: Record<string, Partial<Metrics>>;
  curves?: Record<string, CurvePoint[]>;
  fail?: 'quota' | 'network';
  queries?: { kind: 'metrics' | 'retention'; id: string; start: string; end: string }[];
}

/** A recording client over a JSON file: every query is appended to `queries`; `fail` throws on every call. */
export function fakeClient(file: string): AnalyticsClient {
  // A failed call throws an Error whose message the CLI prints on one line.
  const record = (kind: 'metrics' | 'retention', id: string, range: DateRange): FakeState => {
    const s = (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) as FakeState;
    if (s.fail === 'quota') throw new Error('quota exceeded: the YouTube Analytics API refused the query');
    if (s.fail === 'network') throw new Error('network error: the YouTube Analytics API did not answer');
    s.queries = [...(s.queries ?? []), { kind, id, ...range }];
    writeFileSync(file, JSON.stringify(s, null, 1));
    return s;
  };
  return {
    async metrics(id, range) {
      const s = record('metrics', id, range);
      return { ...(Object.fromEntries(METRICS.map((m) => [m, 0])) as Metrics), ...s.metrics?.[id] };
    },
    async retention(id, range) {
      return record('retention', id, range).curves?.[id] ?? [];
    },
  };
}
