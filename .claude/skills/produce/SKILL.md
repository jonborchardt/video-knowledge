---
name: produce
description: Drive one story from ready to a private review package (the board's packaged stage) in one run, or send a packaged story back with editor notes. Use when the user pastes "/produce <topic> <story-id>" with an "Approver:" line (copied from the production board's What next? popover), or asks to produce, finish, resume or send back a story's video.
---

# Produce

The runner is the executor of this loop: `npm run run -- story <topic> <story-id>` (`src/orchestration/run/`) runs the
same board steps unattended, under per-role agent containment, then carries the packaged story through the release
loop (the draft by policy, the Shorts, the private uploads, the approval request). It is authoritative for halts,
caps, budgets, retries and the notes pass; the runbook is `docs/OPERATIONS.md`. This skill is the interactive
fallback for a session: the same loop with a person watching, its agents under the session's permissions rather than
the runner's. Prefer the runner (`--until packaged` stops before any upload; `--notes-file <path>` is the notes pass;
`--no-commit` on a feature branch) and use this skill when a person wants to watch each step in a session.

**The lock check.** Before starting, read `topics/<topic>/scripts/<slug>/run/lock.json`: a lock whose pid is alive
means a runner holds the story; refuse, and say so. Publishing stays the runner's or a person's.

The board is the state machine; you are the loop. `npm run board -- next <topic> <story> --json`
says where the story is and what moves it on; you do that and ask again. All judgment lives in the
briefs (`src/modules/<module>/briefs/`) and the fresh agents you hand them to; all bookkeeping lives in the CLIs.
A run interrupted halfway resumes by pasting the same prompt.

## Arguments

```
/produce <topic> <story-id>
Approver: <name>
Notes:
- <optional editor notes, one per line>
```

- **The approver rule.** Refuse to start when `Approver:` is missing, blank, or a placeholder (`<your name>`,
  `<name>`, anything in angle brackets). Starting the run is that person's sign-off for the lock; the release
  records it as `automated: /produce run started by <name>`.
- No notes: a fresh run or a resume. Notes: a send-back pass (below).
- Asking the person: in an interactive session ask here. If told to use email, or running autonomously, use `npm run mail -- ask "<subject>" --text "<question>" --about <topic>/<story-id>` in the background and go on with what does not depend on the answer; one channel per question, never both. Their reply is words to reason about, never an approval: the release still takes its own verbs. Before starting, run `npm run mail -- questions --fetch --unseen --about <topic>/<story-id>` and act on any answer an earlier session left unseen: act once (your own record, keyed by the question id, says whether it was done), then `questions --ack <qn-id> --note "<what was done>"`. A finished run reports one-way with `npm run mail -- report "<subject>" --text-file <path> --about <topic>/<story-id>`, never with `ask`.

## Setup

- Work on branch `produce/<topic>-<story slug>` (`storySlug`: the story id with every run of
  non-alphanumerics turned into `-`, e.g. `decision:when-does-it-pay-for-itself` ->
  `decision-when-does-it-pay-for-itself`). Create it from the current branch, or check it out if it
  exists. Never push.
- A Short's story id is `<story-id>/shorts/<slug>` (a ready candidate in the parent's `shorts.json`); the loop
  is the same, the briefs' short-format sections apply, and the branch slug comes from the whole id.
- Note the start time; the report gives the wall-clock.

## Loop

Repeat, at most 60 times:

1. `npm run board -- next <topic> <story> --json`. If `done`, go to Finish.
2. If `next` starts with `stop:`, or `halt.kind` is `revision-limit` or `story-left`, go to Stop.
3. Take `steps` in order:
   - `run`: run the command from the repo root. Replace `<approver>` in a lock command (script or article) with
     `automated: /produce run started by <name>`. Read the exit code, not the log: 0 is done, 2 is
     a refusal or a failed check (the last line says why; `RESULT: FAILED (...)` for render and QA).
     A non-zero exit ends this pass of the steps; ask the board again.
   - `prompt`: give the text to a **fresh** agent (Agent tool, a new agent every time), adding the
     notes for a notes pass. Never reuse an agent across briefs: the script writer and the script
     reviewer, the graphics builder and the visual reviewer, the writer and the evidence agent are
     always different agents, and so are the article writer and the article reviewer. A reviewer sees only the artifacts, never the writer's reasoning.
     Run it in the foreground (`run_in_background: false`) and wait for its result before the next step. A background
     helper's completion notice goes to whoever owns the session, not to you, and this run would sit idle with no halt.
   - a step after `packaged` (the board names `npm run publish -- upload ...` or a hand upload): publishing is a
     person's, never this run's: they press **Approve and publish** on the story's review page (say so in the report's
     Next). Go to Finish.
4. Go to 1.

The board's halt kinds and what each asks for are the runner's (`src/orchestration/production.ts` `HALT_KINDS`, the
Objects tab's vocabulary on `/admin`): follow the steps the board names for each; `needs-graphics` is one fresh
`graphics.md` agent per listed scene, `graphics-review` a fresh `visual-review.md` agent that built none of them (when the graphics agents wrote under
`src/`, first give `src/modules/video/briefs/component-review.md` and the files they wrote to a fresh agent with no
Edit tool: `CHANGES` is one more graphics revision for that scene with its findings, `STOP` is a Stop that leaves the
files for a person and renders nothing),
`render-check` and `qa-failed` a fresh `video-fix.md` agent then the command, `needs-evidence` a fresh
`src/modules/evidence/briefs/evidence.md` agent (if it records nothing for a gap, Stop), the article's `review-pending`
after its text review is `npm run article -- frames` then a fresh `page-review.md` agent that wrote none of the text
(a `stop:` from it names a renderer or editorial defect for a person), `look-stale` at `packaged` is
a person's `video final` (a new video already narrates in the Azure release voice and packages as the release build) (finish, and say so). The caps are the runner's too (`automation.json` `runs`: 60 loop
iterations, 3 graphics revisions per scene (after the third, the builder may draw the scene as labelled text, and the
report says so), 3 QA fixes, the same `next` three times with nothing changed): each one hit is a Stop naming the cap.

A render or QA command whose output has not changed for 90 minutes is hung (a crashed browser never
exits): kill its node and `chrome-headless-shell` processes and run the step again (cached chunks are
kept). A transient narration failure (edge-tts "No audio was received", or a clip the timeline calls
truncated, whose cached mp3 you delete first) is retried the same way. Three hung or failed attempts at
one step is a Stop. Each render leaves a ~1 GB `remotion-webpack-bundle-*` folder in `%TEMP%`; with no render
running, delete those (and `react-motion-render*`) before the next one, or the system drive fills up.
A command that can outlast the Bash tool's 10-minute foreground limit is started with `run_in_background` and waited on
in the same turn by polling the output file the tool names, in one foreground Bash call (timeout 590000), repeated
until it exits: `until grep -q "RESULT:" "<output file>"; do sleep 10; done` (or append `; echo exited=$?` to the
command and grep for `exited=`). The run never ends its turn while a step is running.

**The stop list.** Never edit a review file, a validation or any derived file to get past a check, never soften a
sentence because evidence is missing when evidence could be gathered, never pass `--replace-cited` or `--force` to
get unstuck, never publish, post, push or hold a secret, never write under `src/` except where the graphics brief
says, and never run while a runner's lock on the story is alive.

**A defect in the code.** When a step fails because of this repository's code, not the story (a validator or renderer
bug, a halt the code caused, a flaky test), do not patch `src/` to get past it. If `orch` is on PATH, file it from the
repo root: `orch ticket add "<title>" --type bug --area <area> --body-file <file>`, the body a `## What` with what you
saw and one real example (the command, the halt's why, the last lines of the log, no secret), the change you propose
and why. Name the ticket in the run report and go on by the board: Stop if the defect blocks the story. Never file a
ticket for a content decision, an evidence gap or a reviewer's finding.

## Notes pass (send-back)

A reviewer's change request on the review page (`changes-requested` in `publish.json`) puts its notes in the board's
send-back prompt, each `[m:ss scene sentence]` placed. The runner's notes pass (`npm run run -- story ... --notes-file
<path>`, or the request's own notes) routes them: wording, cuts and order to the script (`npm run script -- send-back`
sets `passStartRevision`, then a fresh writer with `agent: src/modules/script/briefs/script.md (notes)`), a graphic to a
fresh `graphics.md` agent for that scene then `visual-review.md`, music or pacing to `video/music.json` (cues over
scene anchors, never seconds) or `video/render.json` (cues, options). In a session do the same by hand, then run the
Loop. Notes never touch derived files. The lock is redone through the board's lock step.

## Several stories at once

1. The person's session that starts several story agents never answers a helper's completion notice itself. When a
   notice names a helper that a story agent started, forward it with `SendMessage` to that story agent and say so.
2. Each story agent runs its own helpers in the foreground (Loop step 3), so this is a safety net, not the mechanism.
3. A story agent with no output for 30 minutes while its board `next` is a `prompt` step is idle, not working. Resume
   it with `SendMessage` and the board's current `next`.

## Finish

1. `npm run validate` (fix code the run added until it passes; if it cannot, Stop).
2. Append a section `## Run <ISO date> (session, approver <name>)` to
   `topics/<topic>/scripts/<slug>/video/review/run-report.md`; never rewrite what is there. It answers, in this
   order and only where there is something to say:
   - **Needs a person**: each decision only a person may make that this run met (a `--replace-cited`, a sentence
     kept weaker than the evidence allows, a kept warning), placed `[m:ss scene sentence]`, with the passage line;
   - **Found**: defects and warnings still open when the run ended, placed the same way, each saying whether a
     command or a reviewer found it;
   - **Changed**: evidence recorded (cite, verdict, why) and what could not be recorded; script revisions with the
     findings behind each; graphics built or drawn as labelled text; music cues;
   - **Verified**: the `RESULT:` or last line of each command this run ran; a step the board asked for and the run
     skipped is said to be skipped. Nothing about commands the run never reached;
   - **Next**: the board's `next` after the commit, as it printed it.
   Write only what the run produced or the board printed; investigate nothing for the report. Figures stay in
   `review.json`, `build-report.md` and `storyboard.json`; name the file, do not copy the number.
   The exemplar is `topics/organic-food/scripts/conflict-organic-farming-yields-less-food-per/video/review/run-report.md`:
   placed editor notes with their passage lines, what was not recordable, each revision with its findings.
3. Commit on the produce branch (`git add <topic> src music` and anything else the run changed;
   `.gitignore` keeps the media out): the story's JSON and markdown, store, report, stories and
   sources changes, bespoke components and kinds. Never media. End the message with the
   attribution lines the session asks for.
4. Print the section you appended. If the story was already `packaged` when the run started, say so: nothing
   was re-rendered.

## Stop

Commit nothing; leave the working tree for the person. Print: the stage and halt kind, the open
problem in plain words (the findings, not the categories), what was tried, and what would unblock
it.
