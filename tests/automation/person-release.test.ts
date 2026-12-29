// `npm run run -- release` (the review page's Approve and publish): one click by a person on one exact release takes
// the video, its Shorts and its page live, the page first, and ends with the site carrying the publication. Real git
// against a bare origin; YouTube is the fake; the clock moves only when the command sleeps.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../src/shared/automation';
import { MANIFEST_FILE, REVIEW_DIR, readJson, shortId, toJson } from '../../src/shared/io';
import type { ReleaseManifest } from '../../src/shared/types';
import { readFakeState, writeFakeState } from '../../src/modules/publishing/fake-youtube';
import { openOutput } from '../../src/modules/publishing/publish';
import { matterPathOf } from '../../src/modules/website/live';
import { readLaunch } from '../../src/orchestration/run/launch';
import { type PersonReleaseDeps, releaseByPerson } from '../../src/orchestration/run/person-release';
import { releaseView } from '../../src/orchestration/run/release-view';
import { type Stage, gitOrigin, stagedRelease } from './publish-fake-cli';

const stages: Stage[] = [];
const bares: string[] = [];
afterAll(() => {
  stages.forEach((s) => s.f.cleanup());
  bares.forEach((b) => rmSync(b, { recursive: true, force: true }));
}, 120_000);
const T0 = new Date('2026-10-30T12:00:00Z');
const a = {
  ...DEFAULTS,
  approvals: { ...DEFAULTS.approvals, approverName: 'Jon' },
  launch: { ...DEFAULTS.launch, push: true, deployTimeoutMinutes: 5 },
};

function scenario(opts: { shorts?: string[]; expiresDays?: number } = {}) {
  const s = stagedRelease(T0, { shorts: opts.shorts ?? [], expiresDays: opts.expiresDays });
  stages.push(s);
  const origin = gitOrigin(s.f.root);
  bares.push(origin.bare);
  let now = T0.getTime();
  const before = origin.originHead();
  const path = matterPathOf(s.f.topic, s.f.story, s.f.root)!;
  const page = { up: true }; // the deploy works; the page still answers only once main was pushed
  const order: string[] = []; // the page's first answer with the id, and each public YouTube update
  const deployed = () => page.up && origin.originHead() !== before;
  const deps: PersonReleaseDeps = {
    launch: {
      now: () => now,
      git: (args) => origin.git(...args),
      run: (cli, args) => {
        if (cli === 'links' && args[0] === 'freeze')
          writeFileSync(join(s.f.root, 'public-urls.json'), toJson([path, '/']));
        return { status: 0, stdout: '', stderr: '' };
      },
      validate: () => ({ ok: true, output: '' }),
    },
    run: async (cli, args) => {
      if (args[0] === 'go-live') order.push(`go-live ${args[2].split('/').at(-1)}`);
      return s.run(cli, args);
    },
    mail: null,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      s.clock.now = new Date(now);
    },
    fetchFn: (async () => {
      if (deployed()) order.push('page');
      return deployed() ? new Response('embed/vid00000000', { status: 200 }) : new Response('soon', { status: 200 });
    }) as unknown as typeof fetch,
    env: {},
  };
  const release = (o: { by?: string; release?: string; story?: string } = {}, d: Partial<PersonReleaseDeps> = {}) =>
    releaseByPerson(
      s.f.topic,
      o.story ?? s.f.story,
      a,
      { by: o.by ?? 'Jon', release: o.release ?? s.manifest.releaseSha },
      { ...deps, ...d },
      s.f.root,
    );
  const view = (story = s.f.story) => releaseView(s.f.topic, story, s.f.root);
  const live = (output = 'youtube') => openOutput(s.f.topic, s.f.story, { root: s.f.root, output }).state.live;
  const decided = () => s.events().filter((e) => e.type === 'decided' && e.verdict === 'ok');
  const advance = (ms: number) => {
    now += ms;
    s.clock.now = new Date(now);
  };
  return { s, origin, deps, release, view, live, decided, page, order, advance };
}
/** The fake's go-live of the video fails with a retryable error this many times (reads and other verbs pass). */
const failGoLive = (s: Stage, times: number) => {
  const fs = readFakeState(s.fake);
  fs.fail = times ? [{ method: 'updateVideo', status: 503, reason: 'backendError', retryable: true, times }] : [];
  writeFakeState(s.fake, fs);
};

describe('releaseByPerson', () => {
  it('one call takes a video and two Shorts live, the page first', async () => {
    const c = scenario({ shorts: ['one', 'two'] });
    expect(c.view()).toMatchObject({ can: true, started: false, done: false, releaseSha: c.s.manifest.releaseSha });
    expect(c.view().steps.map((x) => x.id)).toEqual(['approve', 'deploy', 'page', 'video', 'shorts', 'site']);
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    for (const id of ['youtube', 'short:one', 'short:two']) expect(c.live(id)).toBe(true);
    expect(c.order[0]).toBe('page'); // nothing public before the page answered with the id
    expect(c.order.filter((x) => x !== 'page').map((x) => x.split(' ')[1])).toEqual([
      c.s.f.story.split('/').at(-1),
      'one',
      'two',
    ]);
    expect(c.decided()).toHaveLength(1);
    expect(c.decided()[0]).toMatchObject({ by: 'Jon', via: { channel: 'review-page' } });
    expect(c.view()).toMatchObject({ done: true, stopped: null, can: 'released' });
    expect(c.view().steps.every((x) => x.done)).toBe(true);
    expect(c.origin.originHead()).toBe(readLaunch(c.s.f.topic, c.s.f.story, c.s.f.root)!.refreshed);
    expect(c.origin.git('status', '--porcelain')).toBe('');
  }, 300_000);

  it('an output not uploaded yet names the run that also makes the Shorts, never its own upload', () => {
    const c = scenario();
    const file = join(c.s.f.dir, 'publish.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    ledger.outputs.youtube.events = [];
    writeFileSync(file, JSON.stringify(ledger));
    expect(c.view().can).toMatch(/youtube is not uploaded.*npm run run -- story .*makes the Shorts/);
  });

  it('refuses before writing anything', async () => {
    const c = scenario({ shorts: ['one'] });
    const count = c.s.events().length;
    const refused = async (o: Parameters<typeof c.release>[0], why: RegExp) => {
      const r = await c.release(o);
      expect(r.outcome).toBe('refused');
      expect(r.why).toMatch(why);
    };
    await refused({ by: 'automated: x' }, /person/);
    await refused({ by: ' ' }, /name/);
    await refused({ story: shortId(c.s.f.story, 'one') }, /released with its video/);
    await refused({ release: 'other-sha' }, /reload/);
    c.origin.git('checkout', '-q', '-b', 'feat/x');
    await refused({}, /on feat\/x, not main/);
    c.origin.git('checkout', '-q', 'main');
    writeFileSync(join(c.s.f.root, 'README.md'), 'x');
    await refused({}, /README\.md/);
    expect(c.s.events()).toHaveLength(count);
    expect(readLaunch(c.s.f.topic, c.s.f.story, c.s.f.root)).toBeNull();
  }, 300_000);

  it('an expired request is renewed, not refused', async () => {
    const c = scenario({ expiresDays: 1 });
    c.advance(3 * 86_400_000);
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    expect(c.live()).toBe(true);
    expect(c.view().steps.map((x) => x.id)).not.toContain('shorts');
  }, 300_000);

  it('a killed run resumes without repeating', async () => {
    const c = scenario();
    c.page.up = false;
    const kill = async () => {
      throw new Error('killed');
    };
    await expect(c.release({}, { sleep: kill })).rejects.toThrow('killed');
    expect(c.view()).toMatchObject({ started: true, done: false, can: true });
    c.page.up = true;
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    expect(c.decided()).toHaveLength(1);
    const log = c.origin.git('log', '--format=%s').split('\n');
    expect(log.filter((l) => l.endsWith('is releasing'))).toHaveLength(1);
    expect(c.order.filter((x) => x.startsWith('go-live'))).toHaveLength(1);
  }, 300_000);

  it('a second run while the first holds the lock is refused', async () => {
    const c = scenario();
    c.page.up = false;
    let second: Awaited<ReturnType<typeof c.release>> | null = null;
    const sleep = async (ms: number) => {
      second ??= await c.release();
      c.page.up = true;
      await c.deps.sleep!(ms);
    };
    expect((await c.release({}, { sleep })).outcome).toBe('done');
    expect(second).toMatchObject({ outcome: 'refused', why: expect.stringMatching(/still running/) });
  }, 300_000);

  it('a go-live that failed three times is tried again by a new click', async () => {
    const c = scenario();
    failGoLive(c.s, 99);
    const r = await c.release();
    expect(r.outcome).toBe('halted');
    expect(c.view().stopped).toMatch(/go-live/);
    expect(c.view()).toMatchObject({ started: true, can: true, done: false });
    expect(c.order.filter((x) => x.startsWith('go-live'))).toHaveLength(3);
    failGoLive(c.s, 0);
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    expect(c.view().stopped).toBeNull();
  }, 300_000);

  it('a page that never appears halts with the deploy reason and leaves the video private', async () => {
    const c = scenario();
    c.page.up = false;
    const r = await c.release();
    expect(r).toMatchObject({ outcome: 'halted', why: expect.stringMatching(/deploy.*not live after 5 minutes/) });
    expect(c.view().stopped).toBe(r.why);
    expect(c.live()).toBe(false);
    expect(c.s.publicUpdates()).toHaveLength(0);
  }, 300_000);

  it('a site update that fails is shown as the reason, and a new click finishes it', async () => {
    const c = scenario();
    let builds = 0;
    const run: PersonReleaseDeps['launch']['run'] = (cli, args) =>
      cli === 'build' && ++builds === 2
        ? { status: 1, stdout: '', stderr: 'the build broke' }
        : c.deps.launch.run(cli, args);
    const r = await c.release({}, { launch: { ...c.deps.launch, run } });
    expect(r.outcome).toBe('halted');
    expect(c.live()).toBe(true);
    expect(c.view()).toMatchObject({ started: true, done: false, can: true });
    expect(c.view().stopped).toMatch(/the build broke/);
    expect((await c.release()).outcome).toBe('done');
  }, 300_000);

  it('a release that changed after the approval asks for a new click before anything goes public', async () => {
    const c = scenario();
    c.page.up = false;
    expect((await c.release()).outcome).toBe('halted');
    c.page.up = true;
    // the manifest is written again with another sha (a re-locked article)
    const file = join(c.s.f.dir, 'video', REVIEW_DIR, MANIFEST_FILE);
    writeFileSync(file, toJson({ ...readJson<ReleaseManifest>(file)!, releaseSha: 'moved' }));
    expect(c.view()).toMatchObject({ started: false, releaseSha: 'moved' });
    expect(await c.release()).toMatchObject({ outcome: 'refused', why: expect.stringMatching(/reload/) });
    expect(c.live()).toBe(false);
  }, 300_000);
});

describe('releaseView', () => {
  it('a video released by email reads as done and offers nothing', async () => {
    const c = scenario();
    const { topic, story } = c.s.f;
    const publish = (...args: string[]) => c.s.run('publish', args);
    await publish(
      'decide',
      topic,
      story,
      '--request',
      c.s.request,
      '--verdict',
      'ok',
      '--by',
      'Jon',
      '--via',
      'email:<m>',
    );
    expect(c.view()).toMatchObject({ started: true, done: false, can: true }); // decided, and nothing finished it yet
    await publish('go-live', topic, story, '--by', 'Jon', '--via', `tick:${c.s.request}`);
    expect(c.view()).toMatchObject({ done: true, can: expect.stringMatching(/^live at /) });
  }, 120_000);

  it('writes nothing', () => {
    const c = scenario();
    const ledger = join(c.s.f.dir, 'publish.json');
    const files = () => c.origin.git('status', '--porcelain', '--ignored');
    const before = [readFileSync(ledger, 'utf8'), files()];
    c.view();
    c.view('no-such-story');
    expect([readFileSync(ledger, 'utf8'), files()]).toEqual(before);
  }, 120_000);
});

/** What a person meets after a release stopped: the button must be able to finish it. */
describe('Try again', () => {
  const fail = (s: Stage, ...f: NonNullable<ReturnType<typeof readFakeState>['fail']>) =>
    writeFakeState(s.fake, { ...readFakeState(s.fake), fail: f });

  it('a read-back that comes back pending is read again until it passes', async () => {
    const c = scenario();
    let armed = true;
    const run: PersonReleaseDeps['run'] = (cli, args) => {
      if (args[0] === 'verify' && armed) {
        armed = false;
        fail(c.s, { method: 'listCaptions', status: 503, reason: 'backendError', retryable: true, times: 1 });
      }
      return c.deps.run(cli, args);
    };
    expect(await c.release({}, { run })).toEqual({ outcome: 'done', why: null });
    const reads = c.s.events().filter((e) => e.type === 'verified');
    expect(reads.slice(-2).map((e) => e.result)).toEqual(['pending', 'passed']);
  }, 300_000);

  it('a go-live that failed for good is tried once more by each new click', async () => {
    const c = scenario({ shorts: ['one'] });
    const tries = () => c.order.filter((x) => x.startsWith('go-live')).length;
    const forbidden = { method: 'updateVideo' as const, status: 403, reason: 'forbidden', retryable: false, times: 1 };
    fail(c.s, forbidden);
    expect((await c.release()).outcome).toBe('halted');
    expect(tries()).toBe(1);
    c.advance(1000);
    // the same refusal again: one attempt, not three
    fail(c.s, forbidden);
    expect((await c.release()).outcome).toBe('halted');
    expect(tries()).toBe(2);
    c.advance(1000);
    fail(c.s);
    // now the Short is refused, after the video went through
    let armed = true;
    const run: PersonReleaseDeps['run'] = (cli, args) => {
      if (args[0] === 'go-live' && args[2].endsWith('/one') && armed) {
        armed = false;
        fail(c.s, forbidden);
      }
      return c.deps.run(cli, args);
    };
    expect((await c.release({}, { run })).outcome).toBe('halted');
    expect([c.live(), c.live('short:one')]).toEqual([true, false]);
    c.advance(1000);
    fail(c.s);
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    expect(c.live('short:one')).toBe(true);
  }, 300_000);

  it('the deploy gets its whole time again after a push that failed, and after each click', async () => {
    const c = scenario();
    c.page.up = false;
    let down = true;
    const git: PersonReleaseDeps['launch']['git'] = (args) => {
      if (args[0] === 'push' && down) throw new Error('network down');
      return c.deps.launch.git(args);
    };
    expect((await c.release({}, { launch: { ...c.deps.launch, git } })).why).toMatch(/network down/);
    down = false;
    let slept = 0;
    const sleep = async (ms: number) => {
      slept += ms;
      await c.deps.sleep!(ms);
    };
    for (const click of ['the push goes through', 'another click']) {
      c.advance(60 * 60_000);
      slept = 0;
      expect((await c.release({}, { sleep })).why).toMatch(/not live after 5 minutes/);
      expect(slept, click).toBeGreaterThanOrEqual(5 * 60_000);
    }
  }, 300_000);

  it('a release approved by email and taken over by the button stays its to finish', async () => {
    const c = scenario({ shorts: ['one'] });
    const { topic, story } = c.s.f;
    const decide = ['--request', c.s.request, '--verdict', 'ok', '--by', 'Jon', '--via', 'email:<m>'];
    await c.s.run('publish', ['decide', topic, story, ...decide]);
    const run: PersonReleaseDeps['run'] = async (cli, args) => {
      if (args[0] === 'go-live' && args[2].endsWith('/one')) throw new Error('killed');
      return c.deps.run(cli, args);
    };
    expect((await c.release({}, { run })).outcome).toBe('halted');
    expect(c.live()).toBe(true);
    expect(c.view()).toMatchObject({ done: false, can: true });
    expect(await c.release()).toEqual({ outcome: 'done', why: null });
    expect(c.view()).toMatchObject({ done: true, can: 'released' });
  }, 300_000);

  it('the view says a release is running while its lock is held', async () => {
    const c = scenario();
    expect(c.view().running).toBe(false);
    let during: boolean | null = null;
    const sleep = async (ms: number) => {
      during ??= c.view().running;
      await c.deps.sleep!(ms);
    };
    c.page.up = false;
    await c.release({}, { sleep });
    expect([during, c.view().running]).toEqual([true, false]);
  }, 300_000);
});
