// `npm run run -- release`: one person's click on one exact release, carried to the end. It chains what exists and adds
// no check and no state of its own: the decision (`publish decide`), the launch (launch.ts), then the tick's two
// publication steps limited to this story (the probe that takes the video live once its page is up, the Shorts after
// it), and the site once more so the page carries the publication. The ledger and the launch record remember each step,
// so running it again resumes. The review page starts it as its job; release-view.ts is what the page shows.
import type { Automation } from '../../shared/automation';
import { approverProblem } from '../../shared/approver';
import { ROOT } from '../../shared/io';
import { loadLedger, openRequest } from '../../modules/publishing';
import { clearHalt, runDir } from './journal';
import {
  type LaunchDeps,
  announceProblem,
  branchProblem,
  haltLaunch,
  launch,
  launchPaths,
  launchTreeProblem,
  probeLaunches,
  readLaunch,
  refreshSite,
  writeLaunch,
} from './launch';
import { acquire, release, storyRunLive } from './lock';
import type { Mailer } from './mailer';
import { type PublishDeps, clearTries, publishDue } from './publish-due';
import { releaseHalt, releaseLockDir, releaseView } from './release-view';
import { settleFinished } from './resume';
import { committing } from './tick';

export interface PersonReleaseDeps {
  launch: LaunchDeps;
  run: PublishDeps['run']; // the verbs; wrapped in `committing` inside
  mail: Mailer | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}
export interface PersonReleaseResult {
  outcome: 'done' | 'halted' | 'refused';
  why: string | null;
}

const PASS_MS = 60_000;
/** Beyond the deploy's own timeout: the go-live, its read-back and each Short, a pass apart. */
const PUBLISH_MINUTES = 60;

export async function releaseByPerson(
  topic: string,
  storyId: string,
  a: Automation,
  o: { by: string; release: string },
  d: PersonReleaseDeps,
  root = ROOT,
): Promise<PersonReleaseResult> {
  const refused = (why: string): PersonReleaseResult => ({ outcome: 'refused', why });
  const by = o.by.trim();
  const problem =
    approverProblem(by)?.replace('--approved-by', '--by') ??
    (by.startsWith('automated:') ? 'a release is approved by a person, never by an automated run' : null);
  if (problem) return refused(problem);
  const view = releaseView(topic, storyId, root);
  if (view.can !== true) return refused(view.can);
  if (!a.launch.push) return refused('launch.push is off in automation.json: the page would never be deployed');
  if (storyRunLive(root, topic, storyId)) return refused('a run of this story is still going: wait for it to end');
  const tree = launchTreeProblem(topic, a, d.launch.git);
  if (tree) return refused(tree);
  const lockDir = releaseLockDir(topic, storyId, root);
  const got = acquire(lockDir, 'release', { now: d.now, staleMinutes: a.runs.lockStaleMinutes });
  if ('held' in got) return refused(`this release is still running (pid ${got.held.pid})`);
  try {
    return await releaseLocked(topic, storyId, a, { by, release: o.release }, d, root);
  } finally {
    release(lockDir, got.lock);
  }
}

async function releaseLocked(
  topic: string,
  storyId: string,
  a: Automation,
  o: { by: string; release: string },
  d: PersonReleaseDeps,
  root: string,
): Promise<PersonReleaseResult> {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = d.log ?? (() => {});
  const { git } = d.launch;
  const dir = runDir(topic, storyId, root);
  const retriedAt = new Date(now()).toISOString();
  const { run } = committing(d.run, git, {
    root,
    enabled: a.git.commitOn === 'main',
    taken: () => launchPaths(root).flatMap((l) => l.paths),
  });
  /** Ends the run, the reason on the launch record and in the run folder, where the page and the board read it. */
  const halted = (why: string): PersonReleaseResult => {
    const rec = readLaunch(topic, storyId, root);
    if (rec)
      haltLaunch(root, rec, {
        kind: 'step-failed',
        stage: 'launch',
        why,
        unblock: { kind: 'fix', text: 'fix it, then press Try again on the review page' },
        at: new Date(now()).toISOString(),
        runId: 'release',
        board: { stage: 'launch', next: 'the release' },
      });
    return { outcome: 'halted', why };
  };

  // 1. the decision, on the release as the files are now. Before the video is public a resumed release is held to the
  // sha it was approved at (the view compares them); after it the Shorts' links move the sha and nothing is asked.
  const manifestNow = async (): Promise<string | null> => {
    const r = await run('packaging', ['manifest', topic, storyId]);
    return r.status === 0 ? null : lastLine(r.stderr || r.stdout) || `packaging manifest failed (exit ${r.status})`;
  };
  if (!releaseView(topic, storyId, root).steps.find((s) => s.id === 'video')?.done) {
    const why = await manifestNow();
    if (why) return { outcome: 'halted', why };
  }
  const view = releaseView(topic, storyId, root);
  if (!view.started) {
    const { releaseSha } = view;
    if (!releaseSha || releaseSha !== o.release)
      return { outcome: 'refused', why: 'the release changed since the page was loaded: reload it' };
    const open = () => openRequest(loadLedger(topic, storyId, root)!, releaseSha, new Date(now()));
    const verb = async (args: string[]): Promise<string | null> => {
      const r = await run('publish', args);
      return r.status === 0 ? null : lastLine(r.stderr || r.stdout) || `publish ${args[0]} failed (exit ${r.status})`;
    };
    if (!open()) {
      const why = await verb(['request', topic, storyId, '--channel', 'email', '--renew', '--by', o.by]);
      if (why) return { outcome: 'halted', why };
    }
    const request = open()?.request;
    if (!request) return { outcome: 'halted', why: 'no open release request after asking for one' };
    const why = await verb([
      'decide',
      topic,
      storyId,
      ...['--request', request, '--verdict', 'ok', '--by', o.by, '--via', 'review-page'],
    ]);
    if (why) return { outcome: 'halted', why };
    log(`approved by ${o.by} (${request})`);
  }

  // 2. what the last try left: its halt on the record and in the run folder, and the counts of its attempts
  const left = readLaunch(topic, storyId, root);
  if (left?.halt) haltLaunch(root, left, null);
  if (releaseHalt(topic, storyId, root)) clearHalt(dir);
  clearTries(dir);
  settleFinished(root, { by: o.by, only: { topic, storyId } });

  // 3. the page, before the video
  if (!releaseView(topic, storyId, root).steps.find((s) => s.id === 'deploy')?.done) {
    log('checking, building and pushing the site: the checks take the longest');
    const r = await launch(topic, storyId, a, d.launch, root);
    if (r.outcome === 'held') return { outcome: 'halted', why: 'another launch of this story is running' };
    if (r.outcome !== 'done') return { outcome: 'halted', why: r.halt?.why ?? `the launch ended ${r.outcome}` };
    log(`pushed ${r.record?.pushed}`);
  }

  // the record is this command's to finish from here, and the deploy gets its whole time from this try
  const mine = readLaunch(topic, storyId, root);
  if (mine) writeLaunch(root, { ...mine, byButton: true, waitingSince: new Date(now()).toISOString() });

  // 4. the video once its page is up, then each Short, one pass a minute
  // ponytail: a tick started by hand meanwhile runs the same steps beside this; share a lock if the tick is scheduled
  const deadline = now() + (a.launch.deployTimeoutMinutes + PUBLISH_MINUTES) * 60_000;
  for (;;) {
    const branch = branchProblem(a, git);
    if (branch) return halted(branch);
    let failed: string | null = null;
    try {
      const pass = { now, run, mail: d.mail, env: d.env, retriedAt };
      const probed = await probeLaunches(a, root, { ...pass, fetchFn: d.fetchFn, only: { topic, storyId } });
      const due = await publishDue(a, root, { ...pass, stories: () => [[topic, storyId]] });
      for (const line of [...probed, ...due]) log(line);
    } catch (e) {
      failed = (e as Error).message.split('\n')[0];
      log(failed);
    }
    // everything public: a post or a mail that failed is reported, and never keeps the page from its last update
    const wait = announceProblem(topic, storyId, root);
    const posted = readLaunch(topic, storyId, root)?.posted ?? null;
    if (!wait && (posted !== null || failed)) break;
    if (failed) return halted(failed);
    const halt = readLaunch(topic, storyId, root)?.halt ?? releaseHalt(topic, storyId, root);
    if (halt) return { outcome: 'halted', why: halt.why };
    if (now() > deadline) return halted(wait ?? 'the X post is still pending');
    await sleep(PASS_MS);
  }

  // 5. the site once more, now that the video is public
  log('updating the site with the publication');
  const why = await refreshSite(topic, storyId, a, d.launch, root);
  return why ? halted(why) : { outcome: 'done', why: null };
}

const lastLine = (s: string) => s.trim().split('\n').at(-1)!.trim();
