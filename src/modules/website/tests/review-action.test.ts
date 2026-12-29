// The review page's actions (POST, dev server only) and the job runner behind the long ones: a foreign page cannot
// post, a stale build is refused, a decision is written through the publish verbs, a long verb starts one job at a time.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addOutputTo,
  appendEvent,
  emptyLedger,
  loadLedger,
  publishPath,
  recordApproved,
  recordUploaded,
  saveLedger,
} from '../../publishing/publish';
import { releaseChecklist, reviewView } from '../review-view';
import { JOB_FILE, jobStatus, startJob } from '../review-job';
import { handle, sameOrigin } from '../../../admin/review-action';
import { storySlug } from '../../../shared/io';
import { type Fixture, cliRoot, syntheticProduction, syntheticShort } from '../../../../tests/production-helpers';
import { stagedRelease } from '../../../../tests/automation/publish-fake-cli';

const ORIGIN = 'http://localhost:4321';
const post = (path: string, fields: Record<string, string> | [string, string][], origin: string | null = ORIGIN) => {
  const body = new URLSearchParams(fields);
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(origin ? { origin } : {}) },
  });
};
const pathOf = (f: Fixture) => storySlug(f.story);
const run = async <F extends Fixture>(f: F, body: (f: F) => Promise<void>) => {
  try {
    await body(f);
  } finally {
    f.cleanup();
  }
};
/** A fixture the publishing CLI runs in. */
const inCli = <F extends Fixture>(f: F) => (cliRoot(f.root), f);
const recorder = () => {
  const calls: { label: string; args: string[] }[] = [];
  const start = (_dir: string, label: string, args: string[]) => void calls.push({ label, args });
  return { calls, start };
};

describe('sameOrigin', () => {
  it('needs the Origin header to be the server itself', () => {
    expect(sameOrigin(post('/x', {}))).toBe(true);
    expect(sameOrigin(post('/x', {}, 'https://evil.example'))).toBe(false);
    expect(sameOrigin(post('/x', {}, null))).toBe(false);
  });
});

describe('review actions', () => {
  it('a foreign origin is 403 and starts nothing', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const r = recorder();
      const params = { topic: f.topic, action: 'go-live', path: pathOf(f) };
      const res = await handle(post('/', { by: 'Jon', build: 'releasesha' }, 'https://evil.example'), params, {
        root: f.root,
        start: r.start,
      });
      expect(res.status).toBe(403);
      expect(r.calls).toEqual([]);
    }));

  it('approving a build that is no longer the current one is refused and writes nothing', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const params = { topic: f.topic, action: 'approve', path: pathOf(f) };
      const res = await handle(post('/', { by: 'Jon', build: 'oldsha' }), params, { root: f.root });
      expect(res.status).toBe(303);
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=.*reload/);
      expect(loadLedger(f.topic, f.story, f.root)?.outputs.youtube.events ?? []).toEqual([]);
    }));

  it('approve and request changes go through the publish verbs', { timeout: 60_000 }, () =>
    run(inCli(syntheticProduction('packaged', { release: true })), async (f) => {
      const params = (action: string) => ({ topic: f.topic, action, path: pathOf(f) });
      let res = await handle(
        post('/', { by: 'Jon', build: 'releasesha', notes: '[0:02] slower\nkeep the end' }),
        params('request-changes'),
        { root: f.root },
      );
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(
        /ok=recorded changes-requested \(build releasesha\) at \S+ by Jon$/,
      );
      res = await handle(post('/', { by: 'Jon', build: 'releasesha' }), params('approve'), {
        root: f.root,
      });
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(
        /ok=recorded approved \(build releasesha\) at \S+ by Jon$/,
      );
      const ev = loadLedger(f.topic, f.story, f.root)!.outputs.youtube.events;
      expect(ev.map((e) => e.type)).toEqual(['changes-requested', 'approved']);
      expect(ev[0].notes).toEqual([{ text: 'slower', seconds: 2 }, { text: 'keep the end' }]);
    }),
  );

  it(
    'a refused verb (a checklist count short) shows its bare message and writes nothing; all ticked approves',
    { timeout: 60_000 },
    () =>
      run(inCli(syntheticProduction('packaged', { release: true })), async (f) => {
        const rp = join(f.dir, 'video', 'review', 'review.json');
        writeFileSync(rp, JSON.stringify({ ...JSON.parse(readFileSync(rp, 'utf8')), checklist: ['a', 'b'] }));
        const params = { topic: f.topic, action: 'approve', path: pathOf(f) };
        const one: [string, string][] = [
          ['by', 'Jon'],
          ['build', 'releasesha'],
          ['check', '0'],
        ];
        let res = await handle(post('/', one), params, { root: f.root });
        const error = new URL(res.headers.get('location')!, ORIGIN).searchParams.get('error');
        expect(error).toBe(
          '1 of 2 checklist items ticked; every one is needed to approve (tick them on the review page, or pass --checked 2 after going through video/review/checklist.md)',
        );
        expect(loadLedger(f.topic, f.story, f.root)?.outputs.youtube.events ?? []).toEqual([]);
        res = await handle(post('/', [...one, ['check', '1']]), params, { root: f.root });
        expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/ok=/);
      }),
  );

  it('the decisions run the publish CLI with these arguments, a placed note as --note then its places', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const calls: string[][] = [];
      const fake = (args: string[]) => (calls.push(args), { status: 0, stdout: 'recorded it\n{}\n', stderr: '' });
      const params = (action: string) => ({ topic: f.topic, action, path: pathOf(f) });
      const o = { root: f.root, run: fake };
      const res = await handle(
        post('/', { by: 'Jon', build: 'releasesha', notes: '[1:05] slower\nkeep the end' }),
        params('request-changes'),
        o,
      );
      expect(new URL(res.headers.get('location')!, ORIGIN).searchParams.get('ok')).toBe('recorded it');
      await handle(
        post('/', [
          ['by', 'Jon'],
          ['build', 'releasesha'],
          ['check', '0'],
          ['check', '1'],
        ]),
        params('approve'),
        o,
      );
      expect(calls).toEqual([
        [
          'request-changes',
          f.topic,
          f.story,
          '--by',
          'Jon',
          '--note',
          'slower',
          '--at',
          '65',
          '--note',
          'keep the end',
          '--via',
          'review-page',
        ],
        ['approve', f.topic, f.story, '--by', 'Jon', '--checked', '2', '--via', 'review-page'],
      ]);
    }));

  it('while a release request is open the page shows it and still approves through the verb (review finding 4)', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const calls: string[][] = [];
      const fake = (args: string[]) => (calls.push(args), { status: 0, stdout: 'recorded it\n{}\n', stderr: '' });
      const ledger = loadLedger(f.topic, f.story, f.root) ?? emptyLedger(`${f.topic}/${f.story}`);
      const at = new Date().toISOString();
      saveLedger(
        publishPath(f.topic, f.story, f.root),
        appendEvent(ledger, 'youtube', {
          at,
          type: 'approval-requested',
          by: 'automation',
          request: 'rq-0123456789ab',
          release: 'sha',
          outputs: ['youtube'],
          expiresAt: new Date(Date.now() + 86400_000).toISOString(),
          channel: 'email',
        }).ledger,
      );
      const v = reviewView(f.topic, f.story, f.root);
      expect(v.request).toMatchObject({ id: 'rq-0123456789ab', outputs: ['youtube'] });
      expect(v.can.approve).toBe(true); // the one working path in phase 2: the page's approval, recorded via review-page
      const res = await handle(
        post('/', { by: 'Jon', build: 'releasesha' }),
        { topic: f.topic, action: 'approve', path: pathOf(f) },
        { root: f.root, run: fake },
      );
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/ok=/);
      expect(calls[0]).toContain('--via');
    }));

  it('go-live needs the confirmation and a person', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const r = recorder();
      recordUploaded(f.topic, f.story, { root: f.root, by: 'Jon', id: 'aaaaaaaaaaa' });
      recordApproved(f.topic, f.story, { root: f.root, by: 'Jon' });
      const params = { topic: f.topic, action: 'go-live', path: pathOf(f) };
      const o = { root: f.root, start: r.start };
      let res = await handle(post('/', { by: 'Jon', build: 'releasesha', when: 'now' }), params, o);
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=.*confirm/);
      res = await handle(
        post('/', { by: 'automated: x', build: 'releasesha', when: 'now', confirm: 'yes' }),
        params,
        o,
      );
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=.*person/);
      expect(r.calls).toEqual([]);
      res = await handle(
        post('/', { by: 'Jon', build: 'releasesha', when: 'at', at: '2030-01-02T15:00', confirm: 'yes' }),
        params,
        o,
      );
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/ok=/);
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0].args.slice(0, 4)).toEqual(['publish', 'go-live', f.topic, f.story]);
      expect(r.calls[0].args).toContain('--at');
      expect(r.calls[0].args.at(-1)).toBe(new Date('2030-01-02T15:00').toISOString());
    }));

  it("a Short: go-live before the parent is refused; upload starts the publish verb with the Short's id", () =>
    run(syntheticShort('packaged', { release: true }), async (f) => {
      const r = recorder();
      const source = relative(f.root, f.dir).split(sep).join('/');
      addOutputTo(f.topic, f.parent, 'short:fixture-short', 'youtube-short', {
        derivedFrom: 'youtube',
        source,
        root: f.root,
      });
      const path = `${storySlug(f.parent)}/shorts/fixture-short`;
      const o = { root: f.root, start: r.start };
      await handle(post('/', { by: 'Jon', build: 'shortreleasesha' }), { topic: f.topic, action: 'upload', path }, o);
      expect(r.calls[0].args.slice(0, 4)).toEqual(['publish', 'upload', f.topic, f.story]);
      recordUploaded(f.topic, f.story, { root: f.root, by: 'Jon', id: 'bbbbbbbbbbb' });
      recordApproved(f.topic, f.story, { root: f.root, by: 'Jon' });
      const res = await handle(
        post('/', { by: 'Jon', build: 'shortreleasesha', when: 'now', confirm: 'yes' }),
        { topic: f.topic, action: 'go-live', path },
        o,
      );
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=.*youtube first/);
      expect(r.calls).toHaveLength(1);
    }));

  it('verify starts the publish verb as a job, and needs an upload', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const r = recorder();
      const o = { root: f.root, start: r.start };
      const params = { topic: f.topic, action: 'verify', path: pathOf(f) };
      const res = await handle(post('/', { by: 'Jon', build: 'releasesha' }), params, o);
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=nothing uploaded yet/);
      expect(r.calls).toHaveLength(0);
      recordUploaded(f.topic, f.story, { root: f.root, by: 'Jon', id: 'studio00001' });
      await handle(post('/', { by: 'Jon', build: 'releasesha' }), params, o);
      expect(r.calls[0].args).toEqual(['publish', 'verify', f.topic, f.story, '--by', 'Jon']);
    }));

  describe('release (Approve and publish)', () => {
    /** An uploaded, requested release with one Short, two items to tick for the video and one more for the Short, and
     *  its form as the page posts it. */
    const staged = () => {
      const s = stagedRelease(new Date('2026-10-30T12:00:00Z'));
      const checklist = (dir: string, items: string[]) => {
        const rp = join(dir, 'video', 'review', 'review.json');
        writeFileSync(rp, JSON.stringify({ ...JSON.parse(readFileSync(rp, 'utf8')), checklist: items }));
      };
      checklist(s.f.dir, ['a', 'b']);
      checklist(join(s.f.dir, 'shorts', 'one'), ['a', 'b', 'phone size?']);
      const v = reviewView(s.f.topic, s.f.story, s.f.root);
      const base = { by: 'Jon', build: v.pkg!.mp4Sha, title: v.title };
      const sha = s.manifest.releaseSha;
      const r = recorder();
      const send = async (fields: [string, string][], path = pathOf(s.f), origin = ORIGIN) => {
        const res = await handle(
          post('/', fields, origin),
          { topic: s.f.topic, action: 'release', path },
          { root: s.f.root, start: r.start },
        );
        return { status: res.status, location: decodeURIComponent(res.headers.get('location') ?? '') };
      };
      const form = (over: Record<string, string> = {}, checks = 3): [string, string][] => [
        ...Object.entries({ ...base, release: sha, ...over }),
        ...Array.from({ length: checks }, (_, i): [string, string] => ['check', String(i)]),
      ];
      return { s, r, send, form, sha };
    };

    it('starts the release command on exactly this release', async () => {
      const { s, r, send, form, sha } = staged();
      await run(s.f, async (f) => {
        expect((await send(form())).location).toMatch(/ok=release started/);
        expect(r.calls).toEqual([
          { label: 'release', args: ['run', 'release', f.topic, f.story, '--release', sha, '--by', 'Jon'] },
        ]);
      });
    });

    it('another release, a missing tick, a foreign page or a Short start nothing', async () => {
      const { s, r, send, form } = staged();
      await run(s.f, async (f) => {
        expect((await send(form({ release: 'other' }))).location).toMatch(/error=the release changed.*reload it/);
        expect(releaseChecklist(f.topic, f.story, ['youtube', 'short:one'], f.root)).toEqual([
          'a',
          'b',
          expect.stringMatching(/: phone size\?$/),
        ]);
        expect((await send(form({}, 2))).location).toMatch(/error=2 of 3 checklist items ticked/);
        expect((await send(form({ by: 'automated: x' }))).location).toMatch(/error=.*person/);
        expect((await send(form(), pathOf(f), 'https://evil.example')).status).toBe(403);
        const short = [...form({ build: 'shortonesha' })].filter(([k]) => k !== 'title');
        expect((await send(short, `${pathOf(f)}/shorts/one`)).location).toMatch(
          /error=a Short is released with its video/,
        );
        expect(r.calls).toEqual([]);
      });
    });

    it('a build already approved by hand is released with the button', async () => {
      const { s, r, send, form } = staged();
      await run(s.f, async (f) => {
        recordApproved(f.topic, f.story, { by: 'Jon', checked: 2, root: f.root });
        expect(reviewView(f.topic, f.story, f.root).can.approve).toBe('already approved');
        expect((await send(form())).location).toMatch(/ok=release started/);
        expect(r.calls).toHaveLength(1);
      });
    });

    it('a started, unfinished release is started again without the checklist', async () => {
      const { s, r, send, form } = staged();
      await run(s.f, async (f) => {
        const decide = ['--request', s.request, '--verdict', 'ok', '--by', 'Jon', '--via', 'review-page'];
        expect((await s.run('publish', ['decide', f.topic, f.story, ...decide])).status).toBe(0);
        expect((await send(form({}, 0))).location).toMatch(/ok=release started/);
        expect(r.calls).toHaveLength(1);
      });
    });
  });

  it('an unknown path or action is 404', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      expect(
        (await handle(post('/', {}), { topic: f.topic, action: 'approve', path: '../x' }, { root: f.root })).status,
      ).toBe(404);
      expect(
        (await handle(post('/', {}), { topic: f.topic, action: 'delete', path: pathOf(f) }, { root: f.root })).status,
      ).toBe(404);
    }));
});

describe('jobs', () => {
  const dirWith = (f: Fixture, job: object | null) => {
    mkdirSync(join(f.dir, 'video'), { recursive: true });
    if (job) writeFileSync(join(f.dir, 'video', JOB_FILE), JSON.stringify(job));
    return f.dir;
  };
  it('reads running, done, failed and lost', () =>
    run(syntheticProduction('locked'), async (f) => {
      const base = { label: 'upload', args: ['publish', 'upload'], startedAt: new Date().toISOString() };
      expect(jobStatus(dirWith(f, null))).toBeNull();
      expect(jobStatus(dirWith(f, { ...base, pid: process.pid, exitCode: null }))?.state).toBe('running');
      expect(jobStatus(dirWith(f, { ...base, pid: process.pid, exitCode: 0 }))?.state).toBe('done');
      expect(jobStatus(dirWith(f, { ...base, pid: process.pid, exitCode: 2 }))?.state).toBe('failed');
      expect(jobStatus(dirWith(f, { ...base, pid: 2 ** 30, exitCode: null }))?.state).toBe('lost');
    }));
  it('refuses a second job while one runs', () =>
    run(syntheticProduction('locked'), async (f) => {
      const dir = dirWith(f, {
        label: 'upload',
        args: [],
        startedAt: new Date().toISOString(),
        pid: process.pid,
        exitCode: null,
      });
      expect(() => startJob(dir, 'push', ['publish', 'push'])).toThrow(/running/);
    }));
});

describe('review fixes', () => {
  it('an approval made against another title, or by a name that reads as a flag, is refused', () =>
    run(syntheticProduction('packaged', { release: true }), async (f) => {
      const params = { topic: f.topic, action: 'approve', path: pathOf(f) };
      let res = await handle(post('/', { by: 'Jon', build: 'releasesha', title: 'Not the title' }), params, {
        root: f.root,
      });
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=.*title/);
      res = await handle(post('/', { by: '--at', build: 'releasesha' }), params, { root: f.root });
      expect(decodeURIComponent(res.headers.get('location')!)).toMatch(/error=/);
      expect(loadLedger(f.topic, f.story, f.root)?.outputs.youtube.events ?? []).toEqual([]);
    }));
  it('a job from before this server started is lost even when its pid is alive again', () =>
    run(syntheticProduction('locked'), async (f) => {
      mkdirSync(join(f.dir, 'video'), { recursive: true });
      const job = { label: 'upload', args: [], pid: process.pid, exitCode: null };
      writeFileSync(join(f.dir, 'video', JOB_FILE), JSON.stringify({ ...job, startedAt: '2000-01-01T00:00:00Z' }));
      expect(jobStatus(f.dir)?.state).toBe('lost');
    }));
});
