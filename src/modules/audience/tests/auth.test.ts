// The audience module's own authorisation and its real client: `authorize` writes only `analyticsRefreshToken` into
// the commission's client file, the pull sends only a refresh grant and reports GETs, and without the key it fails
// closed before any request (never falling back to the uploader's token or the environment).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../../../shared/cli';
import { readJson } from '../../../shared/io';
import { appendEvent, emptyLedger, loadLedger, publishPath, saveLedger } from '../../publishing/publish';
import { analyticsClients, authorize, historyPath, pull } from '../index';
import { ANALYTICS_SCOPE, TOKEN_KEY } from '../youtube-analytics';
import { type Fixture, cliRoot, syntheticProduction } from '../../../../tests/production-helpers';

const roots: string[] = [];
const fixtures: Fixture[] = [];
afterAll(() => {
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
  fixtures.forEach((f) => f.cleanup());
}, 120_000);

const tmp = () => {
  const r = mkdtempSync(join(tmpdir(), 'vk-audience-auth-'));
  roots.push(r);
  cliRoot(r);
  mkdirSync(join(r, '.secrets'));
  return r;
};
const client = { installed: { client_id: 'cid', client_secret: 'csecret' } };
const write = (p: string, x: object) => writeFileSync(p, JSON.stringify(x, null, 1) + '\n');
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A recording fetch: the token endpoint answers `token`; anything else a report with `rows`. */
function recorder(token: object, report: object = { columnHeaders: [], rows: [] }) {
  const calls: { method: string; url: string; body: string }[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), body: String(init?.body ?? '') });
    return String(url).startsWith('https://oauth2.googleapis.com/token') ? json(token) : json(report);
  }) as typeof fetch;
  return { calls, fn };
}

/** Runs `authorize`, follows the consent URL's redirect with a code, and returns the consent URL. */
async function consent(opts: Omit<Parameters<typeof authorize>[0], 'open'>): Promise<URL> {
  let url!: URL;
  await authorize({
    ...opts,
    open: (u) => {
      url = new URL(u);
      void fetch(`${url.searchParams.get('redirect_uri')}/?code=the-code`).catch(() => undefined);
    },
  });
  return url;
}

describe('audience auth', () => {
  it('asks for the read-only scope and writes only analyticsRefreshToken into the commission file', async () => {
    const root = tmp();
    const own = join(root, '.secrets', 'spending.json');
    const shared = join(root, '.secrets', 'shared.json');
    const dflt = join(root, '.youtube-token.json');
    write(own, { ...client, refresh_token: 'uploader', other: { a: 1 } });
    write(shared, client);
    write(dflt, { refresh_token: 'default-uploader' });
    const env = {
      YOUTUBE_OAUTH_CREDENTIALS_PATH: '.secrets/shared.json',
      YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/spending.json',
      YOUTUBE_REFRESH_TOKEN: 'env-uploader',
    };
    const untouched = [shared, dflt].map((p) => readFileSync(p));
    const before = readJson<Record<string, unknown>>(own)!;

    const rec = recorder({ access_token: 'a', refresh_token: 'analytics-1' });
    const url = await consent({ root, env, commission: 'spending', fetch: rec.fn });
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(ANALYTICS_SCOPE);
    expect(ANALYTICS_SCOPE).toBe('https://www.googleapis.com/auth/yt-analytics.readonly');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(rec.calls).toHaveLength(1);
    expect(new URLSearchParams(rec.calls[0].body).get('grant_type')).toBe('authorization_code');

    const after = readJson<Record<string, unknown>>(own)!;
    expect(after[TOKEN_KEY]).toBe('analytics-1');
    const rest = { ...after };
    delete rest[TOKEN_KEY];
    expect(rest).toEqual(before);
    if (process.platform !== 'win32') expect(statSync(own).mode & 0o777).toBe(0o600);
    expect([shared, dflt].map((p) => readFileSync(p))).toEqual(untouched);

    // A second auth replaces only the key; a response without a refresh token leaves the file byte for byte.
    await consent({ root, env, commission: 'spending', fetch: recorder({ refresh_token: 'analytics-2' }).fn });
    expect(readJson<Record<string, unknown>>(own)).toEqual({ ...before, [TOKEN_KEY]: 'analytics-2' });
    const bytes = readFileSync(own);
    await expect(
      consent({ root, env, commission: 'spending', fetch: recorder({ access_token: 'a' }).fn }),
    ).rejects.toThrow(/no refresh token/);
    expect(readFileSync(own).equals(bytes)).toBe(true);

    // A client file with no uploader token authorises too (the shared one, no commission named).
    await consent({ root, env, fetch: recorder({ refresh_token: 'analytics-shared' }).fn });
    expect(readJson(shared)).toEqual({ ...client, [TOKEN_KEY]: 'analytics-shared' });
  });

  it('refuses without a client file named under .secrets/: one line, nothing asked, nothing written', () => {
    const root = tmp();
    const dflt = join(root, '.youtube-token.json');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      VK_NO_DOTENV: '1',
      YOUTUBE_CLIENT_ID: 'cid',
      YOUTUBE_CLIENT_SECRET: 's',
    };
    for (const k of Object.keys(env)) if (k.startsWith('YOUTUBE_OAUTH_CREDENTIALS_PATH')) delete env[k];
    const cases: [string[], string | null][] = [
      [['auth'], null],
      [['auth', '--commission', 'spending'], JSON.stringify({ refresh_token: 'u', [TOKEN_KEY]: 'old' })],
    ];
    for (const [args, existing] of cases) {
      if (existing) writeFileSync(dflt, existing);
      const r = runCli('audience', args, { cwd: root, env });
      expect(r.status, args.join(' ')).toBe(1);
      const out = (r.stdout + r.stderr).trim().split('\n');
      expect(out, args.join(' ')).toHaveLength(1);
      expect(out[0]).toMatch(/YOUTUBE_OAUTH_CREDENTIALS_PATH\b/);
      expect(out[0]).toMatch(/\.secrets\//);
      if (args.includes('--commission')) expect(out[0]).toMatch(/YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING/);
      expect(out[0]).not.toMatch(/Grant/); // the consent URL was never opened
      if (existing) expect(readFileSync(dflt, 'utf8')).toBe(existing);
      else expect(existsSync(dflt)).toBe(false);
    }
  });
});

describe('audience pull with the real client', () => {
  function live(): Fixture {
    const f = syntheticProduction('packaged', { release: true });
    fixtures.push(f);
    const l = loadLedger(f.topic, f.story, f.root) ?? emptyLedger(`${f.topic}/${f.story}`);
    saveLedger(
      publishPath(f.topic, f.story, f.root),
      appendEvent(l, 'youtube', { at: '2026-10-28T00:00:00Z', type: 'published', by: 'Jon', id: 'vid00000000' }).ledger,
    );
    mkdirSync(join(f.root, '.secrets'), { recursive: true });
    return f;
  }
  const today = new Date('2026-12-26T12:00:00Z');

  it('sends only a refresh grant with the analytics token and reports GETs, mapping columns by name', async () => {
    const f = live();
    write(join(f.root, '.secrets', 'spending.json'), { ...client, [TOKEN_KEY]: 'analytics-1' });
    const env = { YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/spending.json' };
    const report = {
      columnHeaders: [{ name: 'subscribersLost' }, { name: 'views' }, { name: 'averageViewPercentage' }],
      rows: [[1, 42, 33.5]],
    };
    const rec = recorder({ access_token: 'bearer', expires_in: 3600 }, report);
    const { entries } = await pull(analyticsClients(f.root, env, rec.fn), { root: f.root, today });
    const [token, ...gets] = rec.calls;
    expect(token.method).toBe('POST');
    expect(token.url).toBe('https://oauth2.googleapis.com/token');
    expect(Object.fromEntries(new URLSearchParams(token.body))).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'analytics-1',
      client_id: 'cid',
    });
    expect(gets).toHaveLength(3);
    for (const g of gets) {
      expect(g.method).toBe('GET');
      expect(g.url.startsWith('https://youtubeanalytics.googleapis.com/v2/reports?')).toBe(true);
      expect(new URL(g.url).searchParams.get('ids')).toBe('channel==MINE');
      expect(new URL(g.url).searchParams.get('filters')).toBe('video==vid00000000');
    }
    expect(entries[0].lifetime.metrics).toEqual({
      views: 42,
      estimatedMinutesWatched: 0,
      averageViewDuration: 0,
      averageViewPercentage: 33.5,
      subscribersGained: 0,
      subscribersLost: 1,
    });
    expect(new URL(gets[2].url).searchParams.get('dimensions')).toBe('elapsedVideoTimeRatio');

    // A report with no rows: zero metrics and an empty curve.
    const empty = recorder({ access_token: 'bearer' });
    const r = await pull(analyticsClients(f.root, env, empty.fn), { root: f.root, today });
    expect(r.entries[0].lifetime.metrics.views).toBe(0);
    expect(r.entries[0].curve).toEqual([]);
  });

  it('fails closed without the analytics key: no request, the history byte for byte, no fallback', async () => {
    const f = live();
    const file = join(f.root, '.secrets', 'spending.json');
    write(file, { ...client, refresh_token: 'uploader' });
    write(join(f.root, '.youtube-token.json'), { ...client, [TOKEN_KEY]: 'never-read' });
    mkdirSync(join(f.root, 'docs'), { recursive: true });
    writeFileSync(historyPath(f.root), '{"videos":{}}\n');
    const before = readFileSync(historyPath(f.root));
    const cases: Record<string, string | undefined>[] = [
      { YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/spending.json', YOUTUBE_REFRESH_TOKEN: 'env-uploader' },
      { YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/missing.json' },
      { YOUTUBE_CLIENT_ID: 'cid', YOUTUBE_CLIENT_SECRET: 's', YOUTUBE_REFRESH_TOKEN: 'env-uploader' },
    ];
    for (const env of cases) {
      const rec = recorder({ access_token: 'x' });
      const err = await pull(analyticsClients(f.root, env, rec.fn), { root: f.root, today }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/^no token: [^\n]*npm run audience -- auth/);
      expect(rec.calls).toHaveLength(0);
      expect(readFileSync(historyPath(f.root)).equals(before)).toBe(true);
    }
  });

  it('a refused stored token (400 invalid_grant) gives the one no-token line and no reports GET', async () => {
    const f = live();
    write(join(f.root, '.secrets', 'spending.json'), { ...client, [TOKEN_KEY]: 'revoked' });
    const env = { YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/spending.json' };
    const calls: string[] = [];
    const fn = (async (url: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
      return String(url).startsWith('https://oauth2.googleapis.com/token')
        ? json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
        : json({ columnHeaders: [], rows: [] });
    }) as typeof fetch;
    const err = await pull(analyticsClients(f.root, env, fn), { root: f.root, today }).catch((e: Error) => e);
    expect((err as Error).message).toBe(
      'no token: the stored analytics token was refused (expired or revoked); run `npm run audience -- auth [--commission <key>]`',
    );
    expect(calls).toEqual(['POST https://oauth2.googleapis.com/token']);
  });

  it('a 401 invalid_client (wrong client secret) keeps the raw refusal, not the no-token line', async () => {
    const f = live();
    write(join(f.root, '.secrets', 'spending.json'), { ...client, [TOKEN_KEY]: 'fine' });
    const env = { YOUTUBE_OAUTH_CREDENTIALS_PATH_SPENDING: '.secrets/spending.json' };
    const fn = (async (url: string | URL) =>
      String(url).startsWith('https://oauth2.googleapis.com/token')
        ? json({ error: 'invalid_client' }, 401)
        : json({ columnHeaders: [], rows: [] })) as typeof fetch;
    const err = await pull(analyticsClients(f.root, env, fn), { root: f.root, today }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^token request refused \(401\): .*invalid_client/);
  });
});

describe('audience auth --commission', () => {
  it('refuses an unknown commission key before consent: one line naming the keys, nothing written', () => {
    const root = tmp();
    const shared = join(root, '.secrets', 'shared.json');
    write(shared, client);
    const bytes = readFileSync(shared);
    const env: NodeJS.ProcessEnv = { ...process.env, VK_NO_DOTENV: '1', YOUTUBE_OAUTH_CREDENTIALS_PATH: shared };
    const r = runCli('audience', ['auth', '--commission', 'spendng'], { cwd: root, env });
    expect(r.status).toBe(1);
    const out = (r.stdout + r.stderr).trim().split('\n');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^unknown commission: spendng \(one of .*spending/);
    expect(readFileSync(shared).equals(bytes)).toBe(true);
  });
});
