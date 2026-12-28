// The admin Objects tab's data (M3 2.4): every object the repo keeps, in the column of the stage that makes it, each
// with its owner module, its writer, its validity rule and the file that holds it; the edges between them; and the
// module catalog read from src/modules/README.md (the table), each module's README (its first paragraph) and
// tests/boundaries.json (the read API). One source for the diagram, the tables and tests/admin-reference.test.ts.
// Nothing here is a workflow decision: the board decides stages, this names what exists.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../shared/io';

export interface Box {
  id: string;
  t: string;
  d: string[]; // two short lines in the diagram
  you?: boolean; // hand-written by a person
  owner: string; // the module (a folder under src/modules/, or shared, orchestration)
  writer: string; // who or what writes it
  valid: string; // the rule that makes it valid, in one line
  file: string;
}
export interface Col {
  title: string;
  dir: string;
  boxes: Box[];
}
export type Edge = { from: string; to: string; label: string };

export const cols: Col[] = [
  {
    title: 'Proposals',
    dir: 'proposals/, .automation/discovery/',
    boxes: [
      {
        id: 'proposal',
        t: 'Proposal',
        d: ['<slug>.json: a question for an institution,', 'proposed until a person approves or rejects'],
        owner: 'topic-discovery',
        writer: 'the discovery agent (discover.md): new files only',
        valid:
          'validateProposal: a question no story or earlier proposal asks; status moves only by topics approve|reject (a person) or park (code)',
        file: 'proposals/<slug>.json',
      },
      {
        id: 'preview',
        t: 'Proposal review',
        d: ['<slug>.review.json: an independent agent', 'judges fit and feasibility; parks the weak'],
        owner: 'topic-discovery',
        writer: 'the review agent (proposal-review.md), never the proposer',
        valid: 'validateReview: one review per proposal; the batch parks on fit false or under topics.minOverall',
        file: 'proposals/<slug>.review.json',
      },
      {
        id: 'batch',
        t: 'Proposal batch',
        d: ['pb-<id> in each listed proposal: one mail', 'a week; APPROVE <slug> or REJECT by reply'],
        owner: 'topic-discovery',
        writer: 'npm run topics -- batch (code); sent records the Message-ID',
        valid: 'a pb- id signed with APPROVAL_SECRET, listed per institution; a reply applies once per batch and slug',
        file: 'proposals/<slug>.json (batch)',
      },
      {
        id: 'disc',
        t: 'Discovery record',
        d: ['.automation/discovery/<slot>.json: the agents,', 'their usage and cost, the batch, the mail'],
        owner: 'orchestration',
        writer: 'the discovery job (npm run run -- discover)',
        valid: 'one record per weekly slot, written before any agent runs; a crash never doubles the batch or its mail',
        file: '.automation/discovery/<slot>.json',
      },
    ],
  },
  {
    title: 'Identity',
    dir: 'src/config/site.ts',
    boxes: [
      {
        id: 'inst',
        t: 'Institution',
        d: ['commissions in site.ts: a YouTube', 'channel and the topics it publishes'],
        you: true,
        owner: 'shared',
        writer: 'a person (topics claim adds the topic line)',
        valid:
          'only channels a person created; a topic is claimed by one commission; the fixture topic is fixtureTopics',
        file: 'src/config/site.ts',
      },
    ],
  },
  {
    title: 'Research',
    dir: 'topics/<topic>/',
    boxes: [
      {
        id: 'topic',
        t: 'Topic (inquiry)',
        d: ['store/topics.json: the watcher store;', 'never hand-edited'],
        owner: 'evidence',
        writer: 'npm run record, record-sources, the watcher CLI',
        valid:
          'the store is the only truth of claims and verdicts; a hand edit during a run is reverted by the tree guard, one between runs leaves the tree dirty for the preflight to name',
        file: 'topics/<topic>/store/topics.json',
      },
      {
        id: 'source',
        t: 'Source',
        d: ['a video, post or study: store/videos/*.json', 'and its text in sources/*.txt'],
        owner: 'evidence',
        writer: 'the watcher (fetch), evidence -- fetch-doc (a study)',
        valid: 'a document saved only under sources/, https, a bare .txt name; a cite names a passage of it',
        file: 'topics/<topic>/store/videos/*.json, sources/*.txt',
      },
      {
        id: 'claim',
        t: 'Claim',
        d: ['canonical, one line, mechanism-level;', 'shared by every source that makes it'],
        owner: 'evidence',
        writer: 'npm run record from an extraction batch (h*.json)',
        valid:
          'one line, no numbers of one source; evidence belongs to the claim, so a new source never re-judges old claims',
        file: 'topics/<topic>/store/topics.json (claims)',
      },
      {
        id: 'verdict',
        t: 'Verdict',
        d: ['per claim, cites a passage', '(<file>.txt#L10-L24); npm run record-sources'],
        owner: 'evidence',
        writer: 'npm run record-sources from a study batch (sv_*.json)',
        valid:
          'one per claim and document; a study overrides an AI guess only when at least as confident; a cited pair is replaced only with --replace-cited by a person',
        file: 'topics/<topic>/store/topics.json (assertions), applicability.json',
      },
      {
        id: 'report',
        t: 'Report',
        d: ['report.json by npm run report', '(needs the watcher checkout)'],
        owner: 'evidence',
        writer: 'npm run report',
        valid: 'derived from the store; the build and the board read it; a stale one is regenerated, never edited',
        file: 'topics/<topic>/report.json',
      },
      {
        id: 'record',
        t: 'Public record',
        d: ['public-record.json: exhibit numbers that', 'never renumber, revisions you explain'],
        you: true,
        owner: 'evidence',
        writer:
          'npm run report (exhibits, revisions), article -- correct (an article revision); the note is a person’s (report -- note)',
        valid: 'exhibits never renumber; every revision needs a note or the build test fails',
        file: 'topics/<topic>/public-record.json',
      },
      {
        id: 'dataset',
        t: 'Dataset',
        d: ['data/<id>.json: evidence numbers with', 'a cite per point; shown on /data/'],
        owner: 'evidence',
        writer: 'a person (topics/<topic>/data/*.json, read by evidence datasets.ts)',
        valid: 'every point cites a passage; a tool’s defaults cite a dataset',
        file: 'topics/<topic>/data/<id>.json',
      },
      {
        id: 'markers',
        t: 'Research run markers',
        d: ['work/run/: recorded batches, extracted', 'groups, fetched lists, study and review rounds'],
        owner: 'orchestration',
        writer: 'the topic runner (npm run run -- topic)',
        valid: 'a resumed run never records a batch twice; two empty study rounds park the topic as thin',
        file: 'topics/<topic>/work/run/recorded.json, fetched.json, studies-rounds.json, review-rounds.json',
      },
      {
        id: 'scan',
        t: 'Maintenance scan',
        d: ['maintenance.json: each scan, what it found', 'and recorded; due every everyDays days'],
        owner: 'evidence',
        writer: 'npm run evidence -- scanned (from the scan job)',
        valid: 'one entry per scan with found and recorded counts; lastScan decides when the next is due',
        file: 'topics/<topic>/maintenance.json',
      },
    ],
  },
  {
    title: 'Stories',
    dir: 'topics/<topic>/',
    boxes: [
      {
        id: 'story',
        t: 'Story = one question',
        d: ['stories.json, derived: the question, the', 'claims that answer it, audit, readiness'],
        owner: 'stories',
        writer: 'npm run stories -- discover',
        valid:
          'derived, never hand-edited; references only, no passage text; the evidence gate decides readiness and fails closed',
        file: 'topics/<topic>/stories.json',
      },
      {
        id: 'sreview',
        t: 'Story review',
        d: ['story-review.json: the semantic pass,', 'pruning, chains (up to 3 questions)'],
        you: true,
        owner: 'stories',
        writer: 'the stories.md agent, or a person',
        valid:
          'keyed by stable ids; names a current candidate; applicability may narrow, never widen; a chain never nests',
        file: 'topics/<topic>/story-review.json',
      },
      {
        id: 'decision',
        t: 'Decision',
        d: ['production.json: queued or parked,', 'with a note'],
        you: true,
        owner: 'orchestration',
        writer: 'a person',
        valid: 'queued and parked only; the one hand-written planning input',
        file: 'topics/<topic>/production.json',
      },
    ],
  },
  {
    title: 'Script stage',
    dir: 'topics/<topic>/scripts/<slug>/',
    boxes: [
      {
        id: 'pkg',
        t: 'Evidence package',
        d: ['evidence-package.json: the claims,', 'passages and roles a writer may use'],
        owner: 'script',
        writer: 'npm run script -- package',
        valid:
          'built from stories.json and the store; its fingerprint binds the script; a moved package re-opens the review',
        file: 'scripts/<slug>/evidence-package.json',
      },
      {
        id: 'script',
        t: 'Script',
        d: ['script.json + script-review.json (another', 'agent) + validation; release.json locks'],
        owner: 'script',
        writer: 'a writer agent (script.md); a different reviewer (script-review.md); validate and lock are the CLI’s',
        valid:
          'every factual sentence carries an assertion; approvals by fingerprint; three revisions per pass; lock needs passed, storyboard ok, a real approver',
        file: 'scripts/<slug>/script.json, script-review.json, validation.json, release.json',
      },
      {
        id: 'sb',
        t: 'Storyboard',
        d: ['storyboard.json: scenes, chart points', 'with cites, timing per sentence'],
        owner: 'storyboard',
        writer: 'the storyboard.md agent; npm run script -- storyboard fills and checks it',
        valid: 'no narration of its own; chart data is numeric points with a unit and a cite; assets registered by id',
        file: 'scripts/<slug>/storyboard.json',
      },
      {
        id: 'article',
        t: 'Article',
        d: ['article.json + review + validation;', 'article-release.json is what the site shows'],
        owner: 'article',
        writer:
          'a writer agent (article.md); a different reviewer (article-review.md); lock, correct and reaffirm are the CLI’s',
        valid:
          'the script’s checks over its sentences plus coverage and overlap; only the release snapshot is rendered',
        file: 'scripts/<slug>/article.json, article-review.json, article-validation.json, article-release.json',
      },
      {
        id: 'areq',
        t: 'Article request and correction',
        d: ['article-request.json: ar-<id> bound to the', 'text’s fingerprint; OK by reply releases it'],
        owner: 'article',
        writer: 'npm run article -- request-correction (the pass), sent (the Message-ID), decide (a person)',
        valid:
          'bound to article.json’s fingerprint; a revision voids it; a correction is released only under a person’s name and appends a public-record revision',
        file: 'scripts/<slug>/article-request.json',
      },
      {
        id: 'cta',
        t: 'Calls to action',
        d: ['cta.json from cta.md: destinations in the', 'content graph; a paid one needs your name'],
        owner: 'website',
        writer: 'an agent (cta.md); links -- cta approve records a person’s approval of a paid link',
        valid:
          'a destination whose value check fails is dropped; a commercial one needs a disclosure and a person’s approvedBy and is never primary',
        file: 'scripts/<slug>/cta.json',
      },
    ],
  },
  {
    title: 'Video',
    dir: '.../<slug>/video/',
    boxes: [
      {
        id: 'render',
        t: 'Render plan',
        d: ['render.json: scenes to kinds, cues;', 'bespoke graphics in src/modules/video/bespoke/'],
        owner: 'video',
        writer: 'npm run video -- init from the storyboard; a graphics agent registers bespoke kinds',
        valid:
          'every scene names a kind the registry accepts; a cue names a spoken word; an unsupported scene fails the build',
        file: 'video/render.json, render-check.json, visual-review.json',
      },
      {
        id: 'build',
        t: 'Build',
        d: ['segment.mp4 named by its sha; build-report;', 'review/: the package you watch'],
        owner: 'video',
        writer:
          'npm run video -- spike (the release voice, Azure; a fixture uses edge) and final (re-voices an older edge draft); package writes review/',
        valid:
          'QA RESULT: PASSED; the package refuses an mp4 whose sha QA did not check; a clearance is recorded, never implied',
        file: 'video/segment.mp4, build-report.json, review/review.json',
      },
      {
        id: 'music',
        t: 'Soundtrack',
        d: ['music.json: cues over scene anchors;', 'music/<composition>/ cleared by hand'],
        owner: 'video',
        writer: 'npm run music -- cues; import keeps licence.cleared, intensity and loop',
        valid:
          'cues over scene anchors, never seconds; the mix keeps the peak under the ceiling by turning the music down, never the narration',
        file: 'video/music.json, mix.json; music/<composition>/composition.json',
      },
      {
        id: 'short',
        t: 'Short',
        d: ['shorts/<slug>/: a nested production from', 'one scene; shorts.json + shorts-review.json'],
        owner: 'shorts',
        writer: 'npm run shorts -- discover; the shorts.md agent reviews; the same CLIs produce it',
        valid:
          'shorts.json derived; at most 3 per video; its package is a filter of the parent’s; never touches the store',
        file: 'scripts/<slug>/shorts.json, shorts-review.json, shorts/<slug>/',
      },
      {
        id: 'notes',
        t: 'Notes pass',
        d: ['run/notes-pass.json: a changes-requested', 'routed to the writer or to video-fix, once'],
        owner: 'orchestration',
        writer: 'the runner (npm run run -- story), from a request’s notes or --notes-file',
        valid:
          'once per request: a sentence or unplaced note to script -- send-back and the writer, a scene-only note to video-fix.md and video -- check',
        file: 'scripts/<slug>/run/notes-pass.json',
      },
    ],
  },
  {
    title: 'Publishing',
    dir: '.../<slug>/publish.json, video/review/',
    boxes: [
      {
        id: 'ledger',
        t: 'Ledger',
        d: ['publish.json: per output an event log', '(uploaded, approved, scheduled, published)'],
        owner: 'publishing',
        writer: 'npm run publish (every verb idempotent); metadata may be hand-edited',
        valid:
          'append-only events; a public upload needs a prior approved for that build; only a person approves and decides (a go-live runs under that decision)',
        file: 'scripts/<slug>/publish.json',
      },
      {
        id: 'yt',
        t: 'YouTube video',
        d: ['output youtube: private upload, then', 'go-live; a Short is output short:<slug>'],
        owner: 'publishing',
        writer: 'npm run publish -- upload, push, go-live, sync, verify (plain fetch, no googleapis)',
        valid:
          'upload sends private only; go-live needs approved; a Short goes live after its video; a live video is never replaced',
        file: 'scripts/<slug>/publish.json (outputs)',
      },
      {
        id: 'manifest',
        t: 'Release manifest',
        d: ['release-manifest.json: the outputs, article and', 'calls to action one sha binds; the X text shown'],
        owner: 'packaging',
        writer: 'npm run video -- package (a release build); packaging -- manifest rewrites it',
        valid:
          'releaseSha moves when an output is re-packaged, the article re-locked or a call to action changed, and voids the open request',
        file: 'video/review/release-manifest.json',
      },
      {
        id: 'approval',
        t: 'Approval request and decision',
        d: ['approval-requested binds the manifest sha;', 'decided by the button or a mailed reply'],
        owner: 'publishing',
        writer: 'npm run publish -- request (automation), decide (a person, never automated:)',
        valid:
          'an rq- id signed with APPROVAL_SECRET; expired, decided or moved requests are refused; every step idempotent, decided last',
        file: 'scripts/<slug>/publish.json (events)',
      },
      {
        id: 'shadow',
        t: 'Shadow record',
        d: ['.automation/shadow.json: the draft-review', 'agent’s verdict under review.draft: shadow'],
        owner: 'orchestration',
        writer: 'the release loop (draft-review.md agent)',
        valid:
          'no effect on any decision; the digest reads the agreement with the person and says whether agent may be enabled',
        file: '.automation/shadow.json',
      },
      {
        id: 'launch',
        t: 'Launch record',
        d: ['.automation/launch/: seed, brand, build, freeze,', 'validate, push, liveAt, posted, refreshed'],
        owner: 'orchestration',
        writer: 'Approve and publish (npm run run -- release), or the launch job (run -- launch) and the tick’s probe',
        valid:
          'resumable step by step; live only once the deploy probe answers; the X post after that, or not-configured',
        file: '.automation/launch/<topic>--<slug>.json',
      },
      {
        id: 'post',
        t: 'X post',
        d: ['social.json: an intent before the call, the', 'id after; once per text, never a fixture'],
        owner: 'social',
        writer: 'npm run social -- post (the release command or the tick, when enabled.social)',
        valid:
          'refused while enabled.social is off or the output is not live; not configured without a handle and keys; one post per textSha',
        file: 'scripts/<slug>/social.json',
      },
    ],
  },
  {
    title: 'Operations',
    dir: 'run/, .automation/, readiness.json',
    boxes: [
      {
        id: 'journal',
        t: 'Run journal, halt, lock',
        d: ['run/journal.jsonl: one line per step attempt;', 'halt.json: kind, why, unblock; lock.json: pid'],
        owner: 'orchestration',
        writer: 'the runners (story, topic, scan, article pass)',
        valid:
          'operational, gitignored, decides no stage; a halt names a command or a brief; a dead lock is taken over',
        file: 'scripts/<slug>/run/, topics/<topic>/work/run/',
      },
      {
        id: 'attempt',
        t: 'Attempt record',
        d: ['run/agents/<line>-<round>.json: one claude -p', 'call: models, tokens, cost, turns, exit'],
        owner: 'orchestration',
        writer: 'the step (steps.ts), open at spawn, complete at exit',
        valid:
          'usage and outcome only, never the prompt or the reply; failed and resumed kept; the unit every rollup and estimate sums',
        file: 'scripts/<slug>/run/agents/<line>-<round>.json',
      },
      {
        id: 'readiness',
        t: 'Readiness record',
        d: ['readiness.json: a person’s verification of an', 'integration, bound to evidence that exists'],
        you: true,
        owner: 'orchestration',
        writer: 'npm run run -- verified (a person; the only writer)',
        valid: 'verification only; implemented is code, enabled is automation.json; a verification changes no flag',
        file: 'readiness.json',
      },
      {
        id: 'question',
        t: 'Outbox and questions',
        d: ['mail/outbox.json: every mail, recorded', 'before the send; a question waits there'],
        owner: 'mail',
        writer: 'npm run mail -- send | ask | report | questions (orchestration through the Mailer seam, or a session)',
        valid:
          'to the configured person only; a question’s status is derived (unsent, failed, awaiting, unattended, answered, closed); a timeout stops the waiter, never the question; an answer is never an authorisation',
        file: '.automation/mail/outbox.json',
      },
      {
        id: 'received',
        t: 'Received mail',
        d: ['mail/received.json: every mail fetched', 'once, with the sent mail it answers'],
        owner: 'mail',
        writer: 'npm run mail -- fetch (the only IMAP reader; ask runs it while waiting)',
        valid:
          'deduplicated by Message-ID; the sender must be the person; a bounce or an ambiguous reply matches nothing and is listed',
        file: '.automation/mail/received.json',
      },
      {
        id: 'policy',
        t: 'Automation policy',
        d: ['automation.json: a closed key set, every', 'feature off by default; agent rules are code'],
        you: true,
        owner: 'shared',
        writer: 'a person',
        valid: 'validated at build; agent permissions are never configuration (roles.ts); secrets stay in .env',
        file: 'automation.json',
      },
    ],
  },
];

export const edges: Edge[] = [
  { from: 'preview', to: 'proposal', label: 'judges' },
  { from: 'batch', to: 'proposal', label: 'lists' },
  { from: 'disc', to: 'batch', label: 'records' },
  { from: 'proposal', to: 'inst', label: 'names' },
  { from: 'inst', to: 'topic', label: 'publishes' },
  { from: 'topic', to: 'source', label: 'has' },
  { from: 'source', to: 'claim', label: 'makes' },
  { from: 'verdict', to: 'claim', label: 'judges' },
  { from: 'verdict', to: 'report', label: 'summed in' },
  { from: 'report', to: 'record', label: 'numbered by' },
  { from: 'markers', to: 'topic', label: 'progress of' },
  { from: 'scan', to: 'verdict', label: 'adds' },
  { from: 'claim', to: 'story', label: 'grouped into' },
  { from: 'sreview', to: 'story', label: 'settles' },
  { from: 'story', to: 'pkg', label: 'packaged as' },
  { from: 'pkg', to: 'script', label: 'written from' },
  { from: 'script', to: 'sb', label: 'planned as' },
  { from: 'pkg', to: 'article', label: 'written from' },
  { from: 'article', to: 'areq', label: 'corrected by' },
  { from: 'sb', to: 'render', label: 'drafts' },
  { from: 'render', to: 'build', label: 'renders' },
  { from: 'music', to: 'build', label: 'mixed into' },
  { from: 'sb', to: 'short', label: 'one scene' },
  { from: 'notes', to: 'script', label: 'sends back' },
  { from: 'build', to: 'ledger', label: 'sha = build' },
  { from: 'short', to: 'ledger', label: 'output' },
  { from: 'ledger', to: 'yt', label: 'records' },
  { from: 'manifest', to: 'approval', label: 'bound by' },
  { from: 'approval', to: 'yt', label: 'go-live' },
  { from: 'launch', to: 'post', label: 'then' },
  { from: 'dataset', to: 'source', label: 'cites' },
  { from: 'cta', to: 'build', label: 'description links' },
  { from: 'journal', to: 'attempt', label: 'sums' },
];

export interface ModuleEntry {
  name: string;
  kind: 'module' | 'shared' | 'orchestration';
  responsibility: string;
  paths: string;
  cli: string;
  briefs: string;
  readApi: string[];
  objects: Box[];
  readme: string;
}

const cell = (s: string) => s.replace(/`/g, '').trim();
/** The first paragraph after the H1 of a README, as one line. */
function lead(path: string): string {
  if (!existsSync(path)) return '';
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.findIndex((l) => l.startsWith('# ')) + 1;
  const body: string[] = [];
  for (const l of lines.slice(start)) {
    if (!l.trim()) {
      if (body.length) break;
      continue;
    }
    if (l.startsWith('#')) break;
    body.push(l.trim());
  }
  return body.join(' ').replace(/`/g, '');
}

/** The module catalog: every folder under src/modules/, plus shared and orchestration in their own kind. */
export function moduleCatalog(root = ROOT): ModuleEntry[] {
  const table = readFileSync(join(root, 'src', 'modules', 'README.md'), 'utf8')
    .split('\n')
    .filter((l) => /^\| [a-z-]+ +\|/.test(l) && !/^\| capability/.test(l))
    .map((l) => l.split('|').map(cell))
    .map(([, name, today, cli, briefs]) => ({ name, today, cli, briefs }));
  const row = (name: string) => table.find((r) => r.name === name);
  const boundaries = JSON.parse(readFileSync(join(root, 'tests', 'boundaries.json'), 'utf8')) as {
    readApi: Record<string, string[]>;
  };
  const folders = readdirSync(join(root, 'src', 'modules'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const entry = (name: string, kind: ModuleEntry['kind'], readme: string, responsibility: string): ModuleEntry => ({
    name,
    kind,
    responsibility,
    paths: row(name)?.today ?? '',
    cli: row(name)?.cli ?? '',
    briefs: row(name)?.briefs ?? '',
    readApi: boundaries.readApi[name] ?? [],
    objects: cols.flatMap((c) => c.boxes.filter((b) => b.owner === name)),
    readme,
  });
  return [
    entry('shared', 'shared', 'src/shared/', row('shared')?.today ?? ''),
    entry(
      'orchestration',
      'orchestration',
      'src/orchestration/README.md',
      lead(join(root, 'src', 'orchestration', 'README.md')),
    ),
    ...folders.map((f) =>
      entry(f, 'module', `src/modules/${f}/README.md`, lead(join(root, 'src', 'modules', f, 'README.md'))),
    ),
  ];
}
