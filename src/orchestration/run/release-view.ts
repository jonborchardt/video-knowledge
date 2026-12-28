// The one-button release as the review page and the command read it (`run release`, person-release.ts): which steps are
// done, whether a person may start or resume it, and why it stopped. Derived at read from the ledger, the manifest, the
// launch record and the run folder's halt; it writes nothing.
import { join } from 'node:path';
import { MANIFEST_FILE, REVIEW_DIR, ROOT, readJson, scriptDir, shortOf } from '../../shared/io';
import type { ReleaseManifest } from '../../shared/types';
import { requestOf } from '../../modules/publishing';
import { type Halt, RUN_DIR, readHalt } from './journal';
import { announceProblem, launchLockDir, launchStale, notVerified, readLaunch } from './launch';
import { lockHeld } from './lock';
import { releaseGroup } from './release';
import { releaseOf } from './resume';

export type ReleaseStepId = 'approve' | 'deploy' | 'page' | 'video' | 'shorts' | 'site';
export interface ReleaseView {
  releaseSha: string | null; // the manifest on disk: what a click binds
  outputs: string[]; // manifest.sequence
  can: true | string; // may be started or resumed, or why not
  started: boolean; // a person's ok is recorded for this release
  done: boolean;
  running: boolean; // the command holds its lock, whoever started it
  steps: { id: ReleaseStepId; label: string; done: boolean }[];
  stopped: string | null; // the halt's why, when started and not done
}

/** The halt of a release in the story's run folder: the launch's or the publication's, never the article pass's. */
export function releaseHalt(topic: string, storyId: string, root = ROOT): Halt | null {
  const h = readHalt(join(scriptDir(topic, storyId, root), RUN_DIR));
  return h && ['launch', 'release'].includes(h.stage) ? h : null;
}

/** The release command's lock: one release of a story at a time. */
export const releaseLockDir = (topic: string, storyId: string, root = ROOT) =>
  launchLockDir(topic, storyId, root).replace(/\.lock$/, '.release.lock');

export function releaseView(topic: string, storyId: string, root = ROOT): ReleaseView {
  const none = (can: string): ReleaseView => ({
    releaseSha: null,
    outputs: [],
    can,
    started: false,
    done: false,
    running: false,
    steps: [],
    stopped: null,
  });
  if (shortOf(storyId)) return none('a Short is released with its video');
  const group = releaseGroup(topic, storyId, root);
  if (!group) return none('no review package yet');
  const manifest = readJson<ReleaseManifest>(join(scriptDir(topic, storyId, root), 'video', REVIEW_DIR, MANIFEST_FILE));
  const outputs = manifest?.sequence ?? [];
  const { main, decided } = releaseOf(topic, storyId, root);
  const { live, url } = main.state;
  const events = main.out.events;
  const ok = events.findLast((e) => e.type === 'decided' && (e.verdict === 'ok' || e.verdict === 'schedule'));
  // before the video is public the decision must be on the release as it is now; after it, a Short's description gains
  // the video's link and the sha moves by itself
  const bound = decided && manifest && requestOf(main.ledger, decided.request!)?.release;
  const started = live || (!!decided && (!bound || bound === manifest!.releaseSha));

  const last = readLaunch(topic, storyId, root);
  const rec = launchStale(last, decided) ? null : last;
  // released another way (an email, by hand), and never taken over by the button
  const elsewhere = live && ok?.via?.channel !== 'review-page' && !rec?.byButton;
  const running = lockHeld(releaseLockDir(topic, storyId, root));
  const steps: ReleaseView['steps'] = [
    { id: 'approve', label: 'Approved', done: started },
    { id: 'deploy', label: 'Site deployed', done: !!rec?.pushed },
    { id: 'page', label: 'Page is up', done: !!rec?.liveAt },
    { id: 'video', label: 'Video is public', done: live && !notVerified(events) },
    ...(outputs.some((id) => id.startsWith('short:'))
      ? [{ id: 'shorts' as const, label: 'Shorts are public', done: announceProblem(topic, storyId, root) === null }]
      : []),
    { id: 'site', label: 'Site updated', done: !!rec?.refreshed },
  ];
  const done = elsewhere || steps.every((s) => s.done);
  const can = (): true | string => {
    if (running) return 'this release is still running';
    if (elsewhere) return `live at ${url}`;
    if (done) return 'released';
    if (started) return true;
    if (events.some((e) => e.type === 'published'))
      return 'published once and taken down: a re-release is a new output';
    const other = group.all.find((o) => o.step.verb !== 'approve' && o.step.verb !== 'go-live');
    if (other) return `${other.id}: ${other.state.next}`;
    return manifest ? true : `no release manifest yet: npm run packaging -- manifest ${topic} ${storyId}`;
  };
  return {
    releaseSha: manifest?.releaseSha ?? null,
    outputs,
    can: can(),
    started,
    done,
    running,
    steps,
    stopped: started && !done ? (rec?.halt?.why ?? releaseHalt(topic, storyId, root)?.why ?? null) : null,
  };
}
