// The real analytics client and its own authorisation. `authorize` is a desktop consent (loopback redirect, code
// exchange) for exactly the read-only analytics scope; it keeps the refresh token under its own key,
// `analyticsRefreshToken`, in the commission's OAuth client file under .secrets/ (the file `loadCredentials` names),
// every other key as it was: the uploader's token and scope are never read or changed here, and this token cannot
// upload. No environment variable carries it. `analyticsClient` answers the pull from the YouTube Analytics API v2
// (`reports.query`). Plain fetch, injectable for tests.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { commissionKey, commissionOf } from '../../config/site';
import { ROOT, readJson } from '../../shared/io';
import { loadCredentials } from '../publishing';
import { type AnalyticsClient, type CurvePoint, type DateRange, METRICS, type Metrics } from './client';

export const ANALYTICS_SCOPE = 'https://www.googleapis.com/auth/yt-analytics.readonly';
export const TOKEN_KEY = 'analyticsRefreshToken';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REPORTS = 'https://youtubeanalytics.googleapis.com/v2/reports';
const AUTH_HELP = 'run `npm run audience -- auth [--commission <key>]`';
const PATH_VAR = 'YOUTUBE_OAUTH_CREDENTIALS_PATH';

type Env = Record<string, string | undefined>;
interface Client {
  clientId: string;
  clientSecret: string;
  store: string;
}

/** The commission's OAuth client and the file under .secrets/ that keeps its keys. Throws one line when no
 *  credentials path variable names a file (the uploader's default `.youtube-token.json` never holds this token). */
function analyticsStore(root: string, env: Env, commission?: string): Client {
  const c = loadCredentials(root, env, { requireToken: false, commission });
  if (!c.store || resolve(c.store) === resolve(join(root, '.youtube-token.json'))) {
    const own = commission ? `${PATH_VAR}_${commission.toUpperCase().replace(/-/g, '_')} or ` : '';
    throw new Error(`no client file: set ${own}${PATH_VAR} in .env to the Desktop OAuth client's JSON under .secrets/`);
  }
  return { clientId: c.clientId, clientSecret: c.clientSecret, store: c.store };
}

/** The stored analytics refresh token for a commission; throws a `no token:` line when there is none. */
export function analyticsCredentials(root: string, env: Env, commission?: string): Client & { refreshToken: string } {
  let c: Client;
  try {
    c = analyticsStore(root, env, commission);
  } catch (e) {
    throw new Error(`no token: ${(e as Error).message.split('\n')[0]}; then ${AUTH_HELP}`, { cause: e });
  }
  const refreshToken = readJson<Record<string, unknown>>(c.store)?.[TOKEN_KEY];
  if (typeof refreshToken !== 'string' || !refreshToken)
    throw new Error(`no token: ${c.store} has no ${TOKEN_KEY}; ${AUTH_HELP}`);
  return { ...c, refreshToken };
}

const form = (x: Record<string, string>) => new URLSearchParams(x).toString();

async function tokenRequest(body: Record<string, string>, fetchFn: typeof fetch) {
  const r = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form(body),
  });
  if (!r.ok) {
    const text = await r.text();
    throw Object.assign(new Error(`token request refused (${r.status}): ${text.replace(/\s+/g, ' ').slice(0, 200)}`), {
      status: r.status,
    });
  }
  return (await r.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
}

/** Sets only `analyticsRefreshToken` in the file, every other key kept; mode 0600. */
function saveToken(store: string, token: string): void {
  const kept = JSON.parse(readFileSync(store, 'utf8')) as Record<string, unknown>;
  writeFileSync(store, JSON.stringify({ ...kept, [TOKEN_KEY]: token }, null, 1) + '\n');
  chmodSync(store, 0o600); // the file already exists, so tighten its mode here
}

/** The one-time consent for the analytics scope; `open` receives the consent URL. Resolves with the file written. */
export function authorize(opts: {
  root?: string;
  env?: Env;
  commission?: string;
  open: (url: string) => void;
  fetch?: typeof fetch;
}): Promise<string> {
  const c = analyticsStore(opts.root ?? ROOT, opts.env ?? process.env, opts.commission);
  const fetchFn = opts.fetch ?? fetch;
  return new Promise((done, fail) => {
    let redirect = '';
    const server = createServer(async (req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      const code = u.searchParams.get('code');
      const denied = u.searchParams.get('error');
      if (!code && !denied) return void res.writeHead(404).end();
      res
        .writeHead(200, { 'content-type': 'text/plain' })
        .end(code ? 'Authorised. You can close this tab.' : `Consent failed: ${denied}`);
      server.close();
      if (!code) return fail(new Error(`consent failed: ${denied}`));
      try {
        const t = await tokenRequest(
          {
            grant_type: 'authorization_code',
            code,
            client_id: c.clientId,
            client_secret: c.clientSecret,
            redirect_uri: redirect,
          },
          fetchFn,
        );
        if (!t.refresh_token)
          throw new Error(
            'Google returned no refresh token; revoke the app at myaccount.google.com/permissions and run auth again',
          );
        saveToken(c.store, t.refresh_token);
        done(c.store);
      } catch (e) {
        fail(e);
      }
    });
    server.on('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const a = server.address();
      if (!a || typeof a === 'string') return fail(new Error('loopback server has no port'));
      redirect = `http://127.0.0.1:${a.port}`;
      opts.open(
        `${AUTH_URL}?${form({
          client_id: c.clientId,
          redirect_uri: redirect,
          response_type: 'code',
          scope: ANALYTICS_SCOPE,
          access_type: 'offline',
          prompt: 'consent',
        })}`,
      );
    });
  });
}

interface Report {
  columnHeaders?: { name: string }[];
  rows?: (string | number)[][];
}

/** The analytics client over one refresh token: a refresh grant once per hour, then `reports.query` GETs. */
export function analyticsClient(
  creds: { clientId: string; clientSecret: string; refreshToken: string },
  fetchFn: typeof fetch = fetch,
): AnalyticsClient {
  let bearer: { token: string; until: number } | null = null;
  const token = async () => {
    if (bearer && bearer.until > Date.now()) return bearer.token;
    const t = await tokenRequest(
      {
        grant_type: 'refresh_token',
        refresh_token: creds.refreshToken,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      },
      fetchFn,
    ).catch((e: Error & { status?: number }) => {
      // Only 400 invalid_grant means the stored token was revoked or lapsed (the fix is a fresh consent); anything
      // else, a 401 invalid_client (a wrong or rotated client secret) included, keeps Google's own answer.
      // The match reads the message text tokenRequest builds (the body's first 200 characters, `error` first in
      // Google's body), not a parsed body; the auth test pins it. If that message format changes, carry the parsed
      // `error` on the thrown error and match that instead.
      if (e.status === 400 && /"invalid_grant"/.test(e.message))
        throw new Error(`no token: the stored analytics token was refused (expired or revoked); ${AUTH_HELP}`, {
          cause: e,
        });
      throw e;
    });
    bearer = { token: t.access_token, until: Date.now() + ((t.expires_in ?? 3600) - 60) * 1000 };
    return bearer.token;
  };
  const query = async (q: Record<string, string>): Promise<Record<string, number>[]> => {
    const r = await fetchFn(`${REPORTS}?${form({ ids: 'channel==MINE', ...q })}`, {
      headers: { authorization: `Bearer ${await token()}` },
    });
    if (!r.ok) {
      const why = (await r.text()).replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`YouTube Analytics API refused the query (${r.status}): ${why}`);
    }
    const j = (await r.json()) as Report;
    const names = (j.columnHeaders ?? []).map((h) => h.name);
    return (j.rows ?? []).map((row) => Object.fromEntries(names.map((n, i) => [n, Number(row[i])])));
  };
  const range = (videoId: string, r: DateRange) => ({
    startDate: r.start,
    endDate: r.end,
    filters: `video==${videoId}`,
  });
  return {
    async metrics(videoId, r) {
      const [row] = await query({ ...range(videoId, r), metrics: METRICS.join(',') });
      return Object.fromEntries(METRICS.map((m) => [m, row?.[m] ?? 0])) as Metrics;
    },
    async retention(videoId, r) {
      const rows = await query({
        ...range(videoId, r),
        dimensions: 'elapsedVideoTimeRatio',
        metrics: 'audienceWatchRatio,relativeRetentionPerformance',
        sort: 'elapsedVideoTimeRatio',
      });
      return rows.map((x): CurvePoint => ({
        elapsedVideoTimeRatio: x.elapsedVideoTimeRatio,
        audienceWatchRatio: x.audienceWatchRatio,
        relativeRetentionPerformance: x.relativeRetentionPerformance,
      }));
    },
  };
}

/** The pull's client per topic: its commission's file (as `publish` resolves it), one client per file. Throws a
 *  `no token:` line, before any request, for a topic whose file holds no analytics token. */
export function analyticsClients(
  root = ROOT,
  env: Env = process.env,
  fetchFn: typeof fetch = fetch,
): (topic: string) => AnalyticsClient {
  const byStore = new Map<string, AnalyticsClient>();
  return (topic) => {
    const c = commissionOf(topic);
    const creds = analyticsCredentials(root, env, c ? commissionKey(c) : undefined);
    const hit = byStore.get(creds.store) ?? analyticsClient(creds, fetchFn);
    byStore.set(creds.store, hit);
    return hit;
  };
}
