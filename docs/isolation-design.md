# Isolation design for unattended research and video production

Ticket 0720. Status: a proposal for Jon to accept (acceptance item a1). It builds nothing, files no ticket and
changes no flag. Once it is accepted, the tickets in [Implementation tickets](#10-implementation-tickets) are filed,
each on its own; until they are merged, verified by a person and enabled, every agent run stays a person's act in a
session (`docs/OPERATIONS.md` §4).

The question it answers: which isolation model lets research agents and renders of agent-written code run unattended
without the host's files or credentials. The ticket's "done when ... verified" cannot be met by a document: this
design names the mechanism, the crossings and the verification plan; the verification itself needs the tickets and a
person at the machine.

All citations are `path:line` at the head of the branch that adds this file (base `origin/main` at `428e340`).
Paths starting `orch:` are in `E:\github2\orch` (read only), `D/` being its `docs/decisions/`.

Terms: D1 to D4 are the owner's decisions (§1); R1 to R20 the ticket's requirements; P1 to P6 and N1 to N8 the pass
rules and no-go events of §7.1; a bare number ("ticket 11") is an entry of §10, a four-digit one ("ticket 0716") an
orch ticket already merged.

## 1. Decisions applied

The owner's four decisions (2026-12-26 and 2026-12-27) are settled; this design applies them and reopens none.

| Decision             | As decided                                                                                                                                      | Where this design applies it                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| D1. Research web     | Unattended research agents get no network tool; a host verb fetches pages and hands them over as documents. Attended runs keep live web.        | §4 (LLM agents), §5.3, tickets 5 and 6                                                                                              |
| D2. Checkout         | Unattended runs use the working checkout `F:/github/video-knowledge`; no second clone; a separate environment comes with the mechanism.         | §4: the sandbox receives a per-job export of one commit (§5), never a clone; the working checkout stays the one checkout. Ticket 11 |
| D3. Login            | An agent gets `CLAUDE_CODE_OAUTH_TOKEN` by name from the runner's environment and nothing else from the person's settings (tickets 0718, 0729). | §4: no LLM runs inside the sandbox, so the sandbox holds no login at all; the host's agents keep today's token rule                 |
| D4. Component review | `component-review.md` becomes a required board step once the mechanism exists, so an unattended run never renders a component nobody reviewed.  | §4, §5.2, ticket 4                                                                                                                  |

## 2. Trust boundaries (box 1)

### 2.1 The execution paths today

Every path below runs as the person's Windows account, on the working checkout.

| Path                                                                                                                                                                                   | What runs                                                                                                                                                                                                                                                                                                                     | Reads                                                                                                                                                                                                   | Writes                                                                                                                                                                 | Network                                                                                             | Environment                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude -p`, content roles (writer, reviewer, draftReview, notes)                                                                                                                      | Claude Code under `--permission-mode dontAsk`, `--setting-sources project` (`src/orchestration/run/agent.ts:166-193`)                                                                                                                                                                                                         | `Read(./**)` only (`agent.ts:184`), minus `.env`, `.env.*`, `.secrets/**`, run folders, `.automation/**`, `.git/**` (`src/orchestration/run/roles.ts:142-148`). A rule Claude Code enforces, not the OS | Exact `Edit(...)` paths per role (`roles.ts:42-71`, `:119-120`); the machinery denied (`roles.ts:149-170`, `:207-209`); the tree guard reverts the rest after the step | None (`roles.ts:40`: `web: false`)                                                                  | `ENV_BASE` names only plus `CLAUDE_CODE_OAUTH_TOKEN` (`agent.ts:74-139`, `:197-206`, `:304-305`)                                                                        |
| `claude -p`, research and discovery roles (extraction, collect, discovery, proposalReview)                                                                                             | As above                                                                                                                                                                                                                                                                                                                      | As above                                                                                                                                                                                                | Their batch files, lists, documents and proposals (`roles.ts:90-118`)                                                                                                  | `WebSearch` and `WebFetch`, any destination (`roles.ts:94`, `:106`, `:114`, `:118`; `agent.ts:185`) | As above. collect also has a shell of two verbs (`roles.ts:105`), whose children get the same environment                                                               |
| `claude -p`, graphics (`graphics.md`, `video-fix.md`)                                                                                                                                  | As above, plus the shell `npm run video -- frames` and `-- check` (`roles.ts:86`)                                                                                                                                                                                                                                             | As above for its tools; its shell's children read anything the user can                                                                                                                                 | Scene components, its bespoke registry, the story's render files (`roles.ts:72-88`); its shell's children write anything the user can                                  | None for its tools (`roles.ts:87`); its shell's children have the whole network                     | As above; `VK_NO_DOTENV=1` so a child does not load `.env` (`agent.ts:202`), but the file is on disk                                                                    |
| Renders and every `npm run video` verb (as a runner step or as the graphics agent's shell)                                                                                             | node and tsx, webpack (`bundle`), headless Chrome (`src/modules/video/render.ts:205-206`), ffmpeg                                                                                                                                                                                                                             | Everything the user can read, including `.env`, `.secrets/`, `~/.ssh`, other repositories and `K:\COR`                                                                                                  | Everything the user can write; the guard reverts only what Git sees (§2.2, finding 6)                                                                                  | Unrestricted, node and Chrome alike; every service on localhost                                     | A runner step: `ENV_BASE` plus the verb's family (`src/orchestration/run/steps.ts:107-121`); `video` has no family, so no secret variable. The files are still readable |
| The runner, the tick and the dev server (`npm run run`, `npm run dev`)                                                                                                                 | node and tsx with `.env` loaded (`src/orchestration/run/cli.ts:103`)                                                                                                                                                                                                                                                          | Everything                                                                                                                                                                                              | Everything                                                                                                                                                             | Unrestricted                                                                                        | The whole process environment, every secret family included                                                                                                             |
| `npm run validate` at a run's finish and in the launch job (story `runner.ts:254`, `:377`; topic `topic-runner.ts:174`; scan `maintain.ts:342`; launch `work.ts:227`, `launch.ts:315`) | `npm run validate` through `npmValidate` (`runner.ts:886-894`): typecheck, lint, format, build, then `npm run test` (`package.json:22`), whose `video.test.ts` imports every agent-written component and registry (`:31`, `:36`), the `unit` project over `tests/**` and `src/modules/**/tests/**` (`vitest.config.ts:11-13`) | Everything the user can read, as the person                                                                                                                                                             | Everything the user can write                                                                                                                                          | Unrestricted                                                                                        | `envFor('validate')`: `ENV_BASE`, no secret variable; `.env`, `.secrets/` and `~/.ssh` are still readable on disk                                                       |
| `npm run evidence -- search`                                                                                                                                                           | Repo code; the query is the agent's                                                                                                                                                                                                                                                                                           | Nothing beyond the repo                                                                                                                                                                                 | Nothing (stdout)                                                                                                                                                       | `https://www.youtube.com/results` only (`src/modules/evidence/search.ts:79-80`)                     | The collect agent's (`ENV_BASE`)                                                                                                                                        |
| `npm run evidence -- fetch-doc`                                                                                                                                                        | Repo code; the URL is the agent's; `pdftotext` on the downloaded bytes (`src/modules/evidence/fetch-doc.ts:54-66`)                                                                                                                                                                                                            | The downloaded bytes                                                                                                                                                                                    | `topics/<topic>/sources/<file>.txt` only (`fetch-doc.ts:15-22`, `:91-94`)                                                                                              | Any https URL and wherever it redirects (`fetch-doc.ts:79-83`)                                      | The collect agent's (`ENV_BASE`)                                                                                                                                        |

The site build is not a host path for agent code: the one site component that imports the orchestration,
`src/components/NextStep.astro:5`, is used only by `src/admin/` pages, which a build never emits.

### 2.2 The eleven findings, checked against the code

Each finding of the ticket's "Where the boundary is today", by its name.

1. **Reading is wider than editing.** Corrected by ticket 0716 (merged in `502367f`). `agentArgs` passes one
   `Read(./**)` anchored at the working directory and no bare `Read`, `Glob` or `Grep` (`agent.ts:159-165`,
   `:183-184`); `DENIED_BASE` also takes `topics/**/run/**`, `.automation/**` and `.git/**` out of reading
   (`roles.ts:142-148`); `npm run probe:agent-read` proves it against the real CLI (`package.json:20`). What remains:
   it is Claude Code's rule over its own tools, not the OS's. Any process the agent's shell starts (graphics, collect)
   reads everything the user can.
2. **Most roles have the web.** Partly corrected by ticket 0717 (`5af8569`). The web is per role
   (`roles.ts:39-40`): the writer, reviewers, draftReview, graphics and notes have none. Four roles still have both
   tools with no destination rule: extraction (`roles.ts:94`), collect (`:106`), discovery (`:114`) and proposalReview
   (`:118`). The brief's "content is data" line (`agent.ts:64-68`) is still a request, not a control.
3. **The environment is a deny-list.** Corrected by tickets 0718 (`0f95471`) and 0729 (`dacb551`). `ENV_BASE` is an
   allow-list of exact names (`agent.ts:70-139`, `baseEnv` at `:143-147`); an agent gets those plus
   `CLAUDE_CODE_OAUTH_TOKEN` (`agent.ts:149-150`, `:197-206`, `:304-305`); a child gets those plus its verb's family
   (`steps.ts:107-121`). What remains: `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `PATH` are passed
   (`agent.ts:81-87`, `:106`), so the user's `gh` login, Git credential helper and npm config are still found on disk
   by any code that runs. An allow-list of variables is not an allow-list of files.
4. **The graphics agent runs its own code first.** Confirmed, and wider than the finding says. Its shell is
   `video -- frames` and `-- check` (`roles.ts:86`); the agent turn, during which it runs them, comes before the tree
   guard and before `componentCheck` (`steps.ts:448-456`). `componentCheck` is a static reading of imports,
   `require` and `process.<name>` (`src/orchestration/run/guard.ts:296-374`; the `process` test is a regular
   expression over node text at `:362-366`, which `globalThis['process']` does not match). Two paths the finding does
   not name:
   - **Every `video` verb loads every scene component in node**, not only `frames` and `render`: the CLI imports the
     renderer at the top (`src/modules/video/cli.ts:48`), which imports `remotion/Root` (`render.ts:15`), which
     imports `Video` (`remotion/Root.tsx:4`), which imports the scene registry (`remotion/Video.tsx:18`). So `check`,
     `narrate`, `timeline` and `final` (whose narration worker loads `.env` itself, `steps.ts:115-116`) evaluate the
     agent's components as modules.
   - **The bespoke registries load in the runner, the tick and the dev server.** `production.ts` imports the video
     module's read API (`src/orchestration/production.ts:46-52`), whose index re-exports `select.ts`
     (`src/modules/video/index.ts:11`), which imports `kinds.ts` (`select.ts:11-19`), which imports the bespoke
     registry (`kinds.ts:11`), which imports each video's agent-written file (`src/modules/video/bespoke/index.ts:4-10`).
     `npm run run` loads `.env` into its own process (`src/orchestration/run/cli.ts:103`) and imports `production`
     (`cli.ts:61`); the admin pages import the orchestration (`src/admin/live.json.ts:4`). A registry file is a
     `.ts` module an agent writes (`roles.ts:79`), so code an agent wrote runs at the next start of the tick, with the
     mail, YouTube, X and approval secrets in `process.env`. `componentCheck` is the only layer before it. This is the
     most important correction of the eleven: today's claim that the tick runs "no agent-written code"
     (`docs/OPERATIONS.md` §4) holds only while no bespoke registry contains code.
5. **What a render's browser can reach.** Confirmed by reading; the measurements belong to the hostile fixtures
   (§7.2). The bundle is served with `publicDir` set to the story's video folder (`render.ts:205`; `cli.ts:286`
   passes that folder); Chrome is opened with no network option (`render.ts:206`), so it reaches the network and
   every service on localhost: the dev server's admin pages and review actions (Astro's port 4321), orch's dashboard
   (`orch:src/core/paths.ts:20`, port 4777). The review action refuses a request whose `Origin` is not its own
   (`src/admin/review-action.ts:15`, `:41`), which stops a browser but not node, which may set any `Origin`. The
   bundler runs in node and resolves whatever a component imports: `componentCheck` keeps relative imports inside the
   browser-safe set (`guard.ts:320-330`), but it does not look at `new URL(..., import.meta.url)` asset references
   or `require.context`, either of which may make webpack copy a file from outside that set into the served bundle.
   Whether it does is for the fixture to show.
6. **The guard sees what Git sees.** Confirmed. `snapshot` and `guard` diff the porcelain status with
   `--untracked-files=all` (`guard.ts:79-88`), so a write to a gitignored path (`.automation/`, run folders, the
   media, `dist/`, `node_modules/`) is neither seen nor reverted; only two files under `node_modules/` are held as
   canaries (`guard.ts:27-29`). It runs after the step (`steps.ts:448`), when the code has already run. In-repo
   canaries are restored when their content is held (`guard.ts:258-265`), which covers `.git/config` (a
   `core.fsmonitor` or `hooksPath`) and `.git/hooks/*` (`guard.ts:21-22`); the home canaries are reported, never
   restored (`guard.ts:31-32`, `:266`).
7. **The hook fails open.** Partly corrected by ticket 0719 (`3e3c872`). Input it cannot read is now denied with a
   reason naming the hook (`.claude/hooks/agent-guard.mjs:19-26`), and the denial lands in the attempt record
   (`steps.ts:420`). Still: it is inert without `VK_AGENT=1` (`agent-guard.mjs:9`; the runner always sets it,
   `agent.ts:201`); it is loaded from the working copy (`.claude/settings.json:6`, under `--setting-sources project`,
   `agent.ts:181-182`) and started as `node` by name; and what Claude Code does when the hook process itself cannot start (a
   missing `node`, a crash before the first byte) is not measured here: it is believed, from Claude Code's
   documentation of non-blocking hook errors, to let the call through, and the hostile fixtures (§7.2) measure it by
   starting a run with the hook's `node` unresolvable. The Edit and Bash rules on the command line apply either way.
8. **The research verbs fetch what an agent names.** Confirmed. `fetchDocProblem` refuses a non-https URL, a file
   name with a path or without `.txt`, and a missing topic (`fetch-doc.ts:15-22`); nothing else. It does not refuse
   localhost, private or link-local addresses, and `fetch` follows redirects by default (`fetch-doc.ts:79-82`, no
   `redirect` option). The size cap is checked after the whole body is in memory (`fetch-doc.ts:84-85`). Any content
   type is accepted: what is not a PDF goes through the HTML stripper (`fetch-doc.ts:86-88`). A PDF is written to a
   temp file and parsed by `pdftotext`, resolved by name, as the user (`fetch-doc.ts:54-66`). `search` is narrower:
   one fixed host, the agent supplies only the query (`search.ts:78-80`).
9. **A person's name is a string.** Confirmed. `approverProblem` refuses a blank, a bare `automated:` and a
   placeholder (`src/shared/approver.ts:3-7`); `decide` refuses a name starting `automated:`
   (`src/modules/publishing/decide.ts:71`). Any process that runs as the user, reaches `.secrets/` and runs the CLIs
   can say it is Jon. orch states the same limit of `assertPerson` (`D/2026-12-05-acceptance-items-gate-the-merge.md`).
10. **A run shares the checkout with a person and with orch's merges.** Confirmed. `clone` is `null`
    (`automation.json:10`), so the preflight's clone check never fires (`src/orchestration/run/preflight.ts:50-54`);
    the guard reverts every path that changed during a step and is outside the role's set (`guard.ts:211-257`); each
    child runs whatever code is on disk when it is spawned (`src/shared/cli.ts:30-39`). By the owner's checkout
    decision this stays the arrangement; §4 and ticket 11 keep it safe.
11. **Liveness is a pid, a spent allowance is a failed step, the launch push is refused.** Partly corrected.
    Liveness is the pid and its process start since ticket 0707 (`3f94c06`; `src/orchestration/run/lock.ts:1-5`,
    `:43-44`; `src/orchestration/run/proc.ts:73-90`). A spent allowance and a lapsed login are classified (0708,
    `589e6cd`), not counted as attempts (0709, `db04483`; `runner.ts:729-730`), and one machine-wide block (0710,
    `6ce6f48`; `src/orchestration/run/agent-block.ts:1-6`; `src/orchestration/run/work.ts:85-86`). Still open: the
    takeover kills the dead owner's child by pid alone, with no start time (`runner.ts:284-288`; the lock records
    `childPid` but no child start, `lock.ts:25-29`); and the launch job's direct push to main
    (`src/orchestration/run/launch.ts:334`) is still refused by the ruleset (CLAUDE.md, "How a change lands"). The
    launch is outside this design: it runs no agent code.

## 3. Mechanisms (box 2)

### 3.1 Split the problem

- **LLM agents** (writer, reviewers, extraction, collect, discovery, proposalReview, draftReview, notes) run no code
  of their own when they have no shell. What they need is rules on the launcher: reading the working copy only (done),
  the web per role (by decision, none unattended), the environment as an allow-list (done), the rules where the job
  cannot write (R6). They also need the network to reach Anthropic, which no isolation of the agent itself can take
  away.
- **Code an agent wrote** (scene components, bespoke registries) and **parsers of untrusted bytes** (`pdftotext`)
  need the real boundary, and need no secret, no network and no login.

The graphics agent is the one role that straddles both today, through its shell. The design removes the shell
(ticket 3), so every LLM agent becomes the first kind and every execution of agent code becomes the second.

### 3.2 The four candidates against R1 to R9

The candidates are judged as the box for code an agent wrote, with the LLM agents restricted on the host (§4). R1 and
R2 depend mostly on the design around the box; the table says what the mechanism itself gives.

| Requirement                                 | A. Second Windows user                                                                                                                                                                                                           | B. Container (Docker Desktop on WSL2)                                                                | C. Windows Sandbox or a Hyper-V VM                                                                        | D. Restricted token (low integrity, or an AppContainer)                                                                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 verdict outside                          | Met: the host checks files the account returned, with the host's code                                                                                                                                                            | Met, the same way                                                                                    | Met, the same way                                                                                         | Met, the same way                                                                                                                                                                        |
| R2 files in, files out, by hash             | Met: exchange folders under NTFS ACLs, host-recorded digests                                                                                                                                                                     | Met: a read-only input mount and a write-only output mount                                           | Met: mapped folders (Sandbox `ReadOnly` per folder) or a shared folder                                    | Partly: the same file system, so "in" and "out" are conventions; low integrity blocks writes up, not reads                                                                               |
| R3 nothing persistent shared writable       | Met for the host (the account cannot write the repo, `.git/`, `node_modules/`, the user's home); the account's profile, `%TEMP%` and any folder it can create persist between jobs unless reset (ticket 9) and denied (ticket 8) | Met: the container's file system is discarded                                                        | Met: Sandbox is discarded at close; a VM is restored from a checkpoint                                    | Partly: low integrity cannot write medium-integrity files, but can write `LocalLow` and `%TEMP%\Low`; an AppContainer meets it                                                           |
| R4 reading and network per role, default no | Reading met by ACLs (the user's profile is closed by default; other drives need a deny entry). Network: a firewall rule blocking the account's outbound; loopback: see §4                                                        | Met fully: `--network none` has no route at all, the host's loopback included; reads only the mounts | Met fully: Sandbox `<Networking>Disable</Networking>`, a VM with no switch; reads only the mapped folders | Not met by low integrity: it reads everything the user can and has the network. An AppContainer meets it but needs native code to start (orch rejected a Job Object for the same reason) |
| R5 environment as an allow-list             | Met: the account's own environment, and the entry script passes named variables only                                                                                                                                             | Met: a container gets only `--env` names                                                             | Met: a fresh environment                                                                                  | Partly: same user, so the same profile paths                                                                                                                                             |
| R6 rules where the job cannot write         | Met: the scheduled task, ACLs and firewall rule are admin-owned; the entry script lives where the account cannot write                                                                                                           | Met: `docker run` arguments come from the host                                                       | Met: the `.wsb` file or the VM's settings are host files                                                  | Met for the launch arguments; the files the process can read include the rules                                                                                                           |
| R7 a guard that fails is seen               | Met if the preflight checks the task, the rule and the ACLs exist and refuses to start otherwise                                                                                                                                 | Met: a missing daemon or image is an exit code                                                       | Partly: Sandbox is a windowed app; a failed start is seen only as no output                               | Partly: a launch that silently ran at medium integrity looks the same                                                                                                                    |
| R8 executables by absolute path             | Met: the task's action and the entry's spawns are absolute; the account's working folder holds no executable the host runs                                                                                                       | Met: inside is Linux; the host spawns `docker.exe` by absolute path                                  | Met                                                                                                       | Met only if the host resolves first; the process runs in the same folders                                                                                                                |
| R9 a person's acts unreachable              | Met for files and credentials (no `.env`, `.secrets/`, Git credential or `gh` login readable); loopback: ticket 16 (§4)                                                                                                          | Met by construction                                                                                  | Met by construction                                                                                       | Not met: low integrity reads `.secrets/` and can run the CLIs                                                                                                                            |

### 3.3 The written answers

**A. A second Windows user** (a local standard account, here called `vk-render`, that runs only renders and parsers).

- _Host read and write._ Reads what its ACLs grant: its own profile, the exchange root (input read-only, its own
  work and output folders writable), a read-only copy of `node_modules`. The person's profile (`C:\Users\<person>`)
  is closed to other users by default; `K:\COR` is already restricted to the person, SYSTEM and Administrators
  (`docs/OPERATIONS.md` §16). A secondary NTFS drive's root usually grants Authenticated Users modify, so the drives
  holding repositories (`F:\`, `E:\`) need an explicit deny entry for the account. Writes: its profile, its work
  folder, its output folder. By default it could also create folders in a drive root (`C:\` grants Authenticated
  Users that right) and in any writable parent of its work folder, where node's upward package lookup would find a
  planted `node_modules` in a later job, or in a host process under `C:`; ticket 8 denies both.
- _Network._ A Windows Defender Firewall outbound block rule scoped to the account (`New-NetFirewallRule -Direction
Outbound -Action Block -LocalUser <the account's SID>`). Loopback and DNS are not assumed blocked; §4 and ticket 16.
- _File crossing._ The host writes `C:\vk-sandbox\in\<job>\` (read-only to the account), the account writes
  `C:\vk-sandbox\out\<job>\` (read-only to the host's import), §5.
- _Kill and death proof (R11)._ A standard user cannot end another user's process, so the kill is a second
  scheduled task, `vk-render reap`, registered elevated with a fixed action (`C:\Windows\System32\taskkill.exe /F /T
/FI "USERNAME eq vk-render"`) that the person's account may start. Identity is the account itself: the account runs
  nothing but the sandbox, so every process it owns is the sandbox's. Death is proven by the reap task's own listing
  of the account's processes (written to a host-only file) being empty after the kill.
- _Claude login and narration cache._ No login: no LLM runs inside (§4). The narration cache stays in the story's
  video folder on the host; the job copies the WAVs it needs into the input folder, read-only.
- _Remotion speed and pixel parity._ The same Windows build, the same Chrome headless shell from the same
  `node_modules`, the same self-hosted fonts (`brand/fonts/`): identical frames are expected, not assumed. Measured on
  the fixture story by rendering each scene on the host and in the account and comparing per-frame digests (ffmpeg's
  `-f framemd5`) and wall time per scene. One known difference: a task with nobody logged on has no interactive
  desktop, so Chrome may choose software GL where the host's session used the GPU.
- _Scheduled task with nobody logged on._ The task runs as `vk-render` with "Run whether user is logged on or not",
  either with a stored password or as S4U ("Do not store password": local resources only, which is all it needs).
  Its security descriptor grants the person's account the right to start and end it. "Do not start a new instance"
  (`IgnoreNew`) makes it one job at a time. The person's own tick and work tasks stay "Run only when user is logged
  on" (R10).

**B. A container (Docker Desktop on WSL2).**

- _Host read and write._ Only the mounted folders; the image's file system is discarded.
- _Network._ `--network none`: no interface but loopback inside the container, no route to the host's.
- _File crossing._ A read-only bind mount for the export, a writable one for output; or `docker cp`, which also
  avoids WSL2's slow cross-file-system mounts.
- _Kill and death proof._ `docker kill <name>`, then `docker inspect` shows the state; the container id is an
  identity that is never reused, which is stronger than a pid.
- _Claude login and narration cache._ No login; narration copied in, read-only.
- _Remotion speed and pixel parity._ Linux Chromium with Linux font rasterising: frames will differ from the host's.
  Every render would have to move into the container so that cached chunks never mix renderers, and QA's settled
  outputs would change once. Speed depends on the WSL2 VM's memory and CPU share; measured the same way as A.
- _Scheduled task with nobody logged on._ Docker Desktop runs in a logged-on session; a WSL2 engine without Desktop
  can be started from a task, but that is new infrastructure to install, licence and keep. Not available today.

**C. Windows Sandbox or a Hyper-V VM.**

- _Host read and write._ Only mapped folders (Sandbox, each `ReadOnly` or not) or a shared folder (VM).
- _Network._ Disabled in the `.wsb` file, or a VM with no virtual switch.
- _File crossing._ Mapped folders; for a VM, a share or PowerShell Direct (`Copy-VMFile`, which needs Hyper-V
  administrator rights).
- _Kill and death proof._ Sandbox: one instance per machine, so ending `WindowsSandbox.exe` (started by the person's
  account, so it may end it) ends it, and its absence is the proof. VM: `Stop-VM -TurnOff` and its state, both
  needing Hyper-V administrator rights.
- _Claude login and narration cache._ No login; narration in a mapped folder, read-only.
- _Remotion speed and pixel parity._ Sandbox is the host's own Windows image, so fonts and Chrome match if the same
  `node_modules` is mapped in; but every job starts a fresh Windows (tens of seconds) and has no GPU unless vGPU is
  enabled. A VM's guest drifts from the host's build. Measured the same way as A.
- _Scheduled task with nobody logged on._ Sandbox is a windowed application and needs a logged-on desktop. A VM runs
  under the Hyper-V service without anyone logged on, but adds a guest OS to patch, licence and back up.

**D. A restricted token.**

- _Host read and write._ A low-integrity process (an executable labelled low with `icacls /setintegritylevel low`
  starts low) cannot write medium-integrity files but reads everything the user can: `.env`, `.secrets/`, `~/.ssh`.
  An AppContainer reads only what is granted to it.
- _Network._ Low integrity: unchanged. AppContainer: none without a capability.
- _File crossing._ The same file system: a folder labelled low for output; reads are not confined.
- _Kill and death proof._ Same user, so today's `killTree` and pid-plus-start identity (`proc.ts:5-19`, `:73-90`)
  apply unchanged: the best of the four here.
- _Claude login and narration cache._ The person's own, readable: that is the problem.
- _Remotion speed and pixel parity._ Identical (same process, same session).
- _Scheduled task with nobody logged on._ As today.
- An AppContainer would meet R4 and R9, but starting one needs a native call (`CreateProcess` with security
  capabilities): no stock tool does it, and orch rejected a Job Object for needing native code. Low integrity alone
  fails R4 and R9 and is rejected.

## 4. Chosen mechanism

**A second Windows user, `vk-render`, for code an agent wrote and for untrusted parsers; LLM agents stay on the host,
without a shell, restricted by the launcher.**

Reasons:

- It is the smallest real boundary built from what this machine already uses: a local account, NTFS ACLs (as for
  `K:\COR`, `docs/OPERATIONS.md` §16), Task Scheduler (its §17), Windows Defender Firewall. Nothing to install or licence (B), no guest OS (C),
  no native code (D's AppContainer).
- It keeps the renders' pixels: the same OS, Chrome binary, fonts and `node_modules`, so the chunk cache and QA's
  settled outputs need not move (B's main cost), subject to the measurement in §7.1.
- It runs with nobody logged on (C's Sandbox cannot), so it does not narrow what a later decision about R10 may allow.
- Its kill is provable: the account runs nothing but the sandbox, so "every process of `vk-render`" is the tree, and
  an elevated reap task ends it and lists what is left (R11).
- It gives the agent code no secret, no login and no file of the person's, which is R9 by construction except for
  loopback (below).

Its weak point is named, not hidden: the network block is a firewall rule scoped to a user, and it is assumed not to
stop loopback. On loopback two services act for a person: the dev server's review actions (`approve`, `accept-draft`,
`upload`, `go-live`, `src/admin/review-action.ts:17`), which take the person's name from a form field (`:52`) and
check only the `Origin` header (`:15`, `:41`), and orch's dashboard on port 4777 (`orch:src/core/paths.ts:20`). A
process that is not a browser sets any `Origin` and can read any token a page embeds, so no page secret protects
them. The remedy this design takes is about whether such a server runs, not about its port, and it holds for the
whole job (ticket 16): a sandbox job does not start while the dev server or orch's dashboard listens, found by its
process on any port; the dev server refuses to start while a sandbox job is live; and while the job runs, the runner
lists the listeners every 2 s and reaps the job at once when a listener owned by the person's account appears that
was not there at its start (orch's dashboard opened mid-render, any server on any port; an unrelated program's
listener ends the render too, which then runs again from the start, §5.1). What remains is the time
between such a listener appearing and the next listing, for a server this repo cannot change (orch's dashboard). If
N3 shows another loopback service that acts for a person, or Jon does not accept that window, the fallback is B (a
container, `--network none`, with no route to the host's loopback), a decision to bring back to Jon with the
measurement, not one this design takes in advance.

How the two halves fit together:

- **LLM agents** run on the host as today, as the person's account (they need Anthropic's API, and the token by name,
  D3). They have no shell, except collect's and the other research roles' fixed `evidence` verbs, which are
  repo code (ticket 5). Unattended, no role has `WebSearch` or `WebFetch` (D1); collect and extraction fetch a
  page through the host verb `evidence -- fetch-doc`, which refuses destinations (ticket 6); discovery and proposal
  review get search results only (§5.3). They read the working copy only
  (`agent.ts:184`), with no MCP server but the ones the runner names (ticket 7). Their rules come from the runner's
  own code, loaded at its start (`roles.ts`), and from `.claude/settings.json`, which every role is denied editing
  (`roles.ts:159`) and the guard restores (`guard.ts:20`).
- **Code an agent wrote** runs on the host today (§2.2, finding 4); once the tickets §10 names for it are merged, it
  runs only in the sandbox (§5.1). No-go N5 detects a regression: the hostile component calls the listener from its
  module top level.
- **The graphics agent** loses its shell (ticket 3); the loop is §5.2.
- **Component review** is a required board step (D4, §5.2, ticket 4). It is a layer and never the boundary:
  an opinion is not evidence, and the sandbox is built on the assumption that the reviewer was fooled.
- **The working checkout** stays the one checkout (D2). The sandbox works on a per-job export of the commit
  the run started on plus the declared inputs, never on the checkout and never on a clone, which is how R3, R6 and R14
  hold beside a person's edits and orch's merges (§5, ticket 11).

What this design does not isolate, said plainly: the Claude Code process of each LLM agent runs as the person and is
bounded by its own permission rules; a defect in Claude Code's enforcement is outside this boundary. The runner,
validators, QA and ffmpeg run on the host over files the sandbox returned; their parsing of untrusted bytes is reduced
(forced demuxers, magic checks, ticket 9), not removed.

## 5. Inputs and outputs (box 3)

### 5.1 One sandbox job

1. **Record.** The runner writes a journal line before anything leaves: the job id, the step, the commit the run
   started on (ticket 11), and the SHA-256 of every input file it will export.
2. **Export.** Into `C:\vk-sandbox\in\<job>\`: `git archive` of that commit's code (no `.git`, no `.env`, no
   `.secrets/`, no `topics/` but the story's own folder); the agent-written files the guard kept and the component
   review passed, at the recorded digests; the declared inputs of the step (the story's script, storyboard,
   `video/render.json`, the timeline, the narration WAVs it names, the staged brand kit, the fonts); a `request.json`
   naming the verb and its arguments. `node_modules` is not copied per job: a read-only copy keyed by the
   `package-lock.json` digest sits in `C:\vk-sandbox\deps\<lock digest>\`, installed by the host with `npm ci`,
   including Remotion's Chrome headless shell, and replaced only when the lock changes.
3. **Run.** The runner starts the `vk-render job` task. Its fixed action (an absolute `node.exe` and an entry script in
   a folder the account cannot write) copies the export into `C:\vk-sandbox\work\<job>\`, runs the verb there with an
   environment of named variables only (no proxy variables, no token; `TEMP`, `TMP` and Remotion's browser profile
   pointed inside `work\<job>\`), and writes the declared outputs to
   `C:\vk-sandbox\out\<job>\`. The runner waits with the step's existing timeout (`automation.json:35-36`).
4. **End.** On exit, timeout or a stop, the runner starts `vk-render reap` and reads its listing: no process of the
   account may remain (no-go N6 otherwise). The reap task, elevated, then empties the account's
   `AppData\Local\Temp`, the one folder of its profile it may write (ticket 8 denies the rest; the entry script passes
   neither `USERPROFILE` nor `HOME`), so the next job starts from nothing the last one left.
5. **Import.** The runner reads only the paths the step declares (chunk files `<scene>-<key>.mp4`, frame PNGs), each a
   regular file (`lstat`: no symlink, no junction, one link), each name matched exactly, each checked by its magic
   bytes (`ftyp` for mp4, the PNG signature), each hashed with SHA-256 and the digests journaled before the file is
   copied into the story's video folder. Anything else in the output folder is ignored and listed in the journal.
   SHA-256, because the repo's digest helper truncates SHA-1 to ten hex digits (`src/shared/io.ts:30`): fine for a
   cache key, not for binding untrusted bytes (R2).
6. **Verdict.** Everything that decides is run by the host, from the host's code, over the imported files: QA's
   runtime and frame checks, `video -- check`, the validators, the board. The frame-fit guard inside the render
   (`SceneView` in `Video.tsx`) stays as a quality check: when it fails, the render is refused; when it passes, that
   proves nothing (R1), since the code it checks could switch it off. A component that defeats it produces an ugly
   video, which the visual reviewer and the person see before any release.
7. **Clean.** The runner deletes `in\<job>`, `work\<job>` and `out\<job>` (§6, R19).

A resume reads the journal and the story folder, never the exchange folders (R2): a job without an import line is
run again from the start.

### 5.2 The graphics loop, in order

graphics agent writes (host, no shell) → tree guard and `componentCheck` (host) → component review (fresh agent, no
Edit tool; `PASS` keyed by each file's digest) → frames (sandbox) → the frames' paths back to the same session → next
round. `video -- check` (host, no longer loading components, ticket 2) is the validator as today
(`steps.ts:166-169`). The board refuses any render of a file whose digest carries no `PASS`.

### 5.3 Research documents

Unattended, each research role gets its documents this way (the hook still admits one plain command,
`agent-guard.mjs:51-64`):

- **collect and extraction** run `evidence -- search` and `evidence -- fetch-doc`, with the shell rule naming the
  run's own topic (`Bash(npm run evidence -- fetch-doc <topic> *)`), so the documents land in
  `topics/<topic>/sources/`, the folder `fetch-doc` requires (`fetch-doc.ts:20`). collect's grant already holds
  `sources/*.txt` (`roles.ts:102`); extraction's holds only its batch files (`roles.ts:93`), so ticket 5 adds
  `topics/<topic>/sources/*.txt` to it as new files only (the mechanism discovery uses, `roles.ts:112`). Without it
  the guard would revert every document extraction fetched.
- **discovery and proposalReview** have no topic folder (a proposal never writes under `topics/`) and get
  `evidence -- search` only, whose results come back on stdout and write nothing (`search.ts:78-80`). They fetch no
  page unattended. Discovery proposes from YouTube results; proposal review reports a named source or study it could
  not open as unchecked, and the person who approves or rejects the proposal sees that.

`fetch-doc` today refuses only a non-https URL, a bad file name and a missing topic, never a destination, and
overwrites an existing file (§2.2, finding 8); ticket 6 hardens it. Attended runs keep `WebSearch` and `WebFetch` (D1).

## 6. Operation (box 4): R10 to R20

| Req | Disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R10 | **Preserved by existing code, plus a choice.** The login belongs to the person's account and reaches agents only as `CLAUDE_CODE_OAUTH_TOKEN` (`agent.ts:149-150`, `:304-305`); the sandbox account has none. A lapsed login is one machine-wide block (`agent-block.ts:39-51`; `work.ts:85-86`). The tick and work tasks stay "Run only when user is logged on" (`docs/OPERATIONS.md` §17): the token is a user environment variable and renders no longer need the person's desktop, so running logged off becomes possible, but turning it on is a later decision after the parity measurement (§7.1), not this design's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R11 | **Covered by tickets 9 and 13.** A sandbox job is ended by the elevated reap task and proven dead by its listing (§3.3 A). The takeover's kill of a dead owner's child checks the child's start time as the lock already does for the owner (`runner.ts:284-288` today kills by pid alone). The runner already catches, kills and journals a timed-out agent or child (`agent.ts:320-323`; `steps.ts:274-277`); a kill whose listing still shows a process is recorded as unfinished and is a stop (R13). The Windows process query's 60 s limit is already orch's lesson (`proc.ts:37-38`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R12 | **Partly preserved; the rest covered by ticket 12.** Each counter and where it lives: `graphicsRevisions` and `qaFixes` are counted from the journal since the last `finish` (`runner.ts:227-230`, `:730-753`); the per-run spend is summed from the journal (`runner.ts:218-225`) and the week from `.automation/budget.json` (`runner.ts:208-215`); the backoff array is indexed by the resumes in the journal (`resume.ts:61-68`); `MAX_TRIES` is counted in the run folder's `retries.json` (`publish-due.ts:24-36`); the writer's three revisions are `revision - passStartRevision` in the artifact (`src/shared/sentences.ts:44`; `src/modules/article/article.ts:106`). In memory only, reset by every restart: `noProgressAttempts` (`runner.ts:307`, `:675-681`; `topic-runner.ts:533`; `release.ts:299`, `:329`), `loopCap` (`runner.ts:304`, `:618`; `topic-runner.ts:494`; `release.ts:315`), `timeoutsPerStep` (`runner.ts:771-797`; `topic-runner.ts:451`) and `validationRounds` (`steps.ts:348`; each round's attempt is recorded, `steps.ts:375`, but not read back). Today the persisted spend and backoff bound them; ticket 12 derives all four from the journal. The reverse rule (a person's fix reopens a spent cap exactly once) is not shown by the code read: `clear` deletes `halt.json` only (`journal.ts:270-273`) and the caps count since the last `finish`, so a cleared `cap` appears to recur at once until a person raises the setting. Ticket 12 settles it with a test. |
| R13 | **Covered by tickets 11 and 16.** Stops that end all agent work once: a lapsed login or a far-off limit (existing, `agent-block.ts`), and, new, the sandbox not ready (task, firewall rule or ACL missing), free disk under `runs.minFreeGb` on the exchange drive, the code changed under the run, a sandbox process that outlived its job, and a person's local server listening (ticket 16). They are the preflight's existing halt (`preflight.ts:44-104`: one mail per stable sentence), which the work plane runs before each agent job, not a new record. Anything about one story halts that story, as today.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R14 | **Covered by ticket 11.** A run records the commit it started on. Before each step it compares `HEAD` and the status of the machinery (everything outside the role's writable set and the story's folder); a difference is the stop "the code changed under the run". The sandbox always works on the recorded commit's export, so a render never sees a pull, an orch merge or a hand edit mid-run. This is how D2 (one working checkout) and R14 hold together.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| R15 | **Covered by tickets 9 and 15.** Redaction already happens before the cut on agent stderr (`agent.ts:345`) and the cause line (`steps.ts:401-405`), and at mail time (`notify.ts:88-90`). `redact` splits on literal values, not patterns (`src/shared/redact.ts:2-5`), so orch's quadratic-pattern case does not apply; it still gets a timing test on a large hostile input. Ticket 15 adds one helper (redact, then cut, one line, no markup, no `@`) for every line that reaches a halt, a mail, the live page or the review page. Ticket 9 makes the host's ffmpeg read sandbox output with a forced demuxer and `-protocol_whitelist file`, so a file named `.mp4` cannot make ffmpeg open another file. No route serving sandbox output is added.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| R16 | **Covered by ticket 15.** The sandbox returns files only, read by declared path and digest; nothing it writes is read as an instruction, and the runner never parses a sandbox log for a verdict. The visual reviewer reads frames the sandbox drew, so a frame may carry text aimed at it: its verdict is a layer, and the person's draft review and release approval are unchanged. The known mail case: in the code at head a reply on a draft thread must parse as `OK` or `CHANGES:` or it gets a clarification (`inbox.ts:266-275`), so "any mail becomes a change request" was not reproduced by reading; ticket 15 pins it with a test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R17 | **Preserved.** One story run at a time (`automation.json:26`), render temp cleaned only when no other run lives (`steps.ts:228-238`), and the sandbox task's `IgnoreNew` makes one sandbox job at a time. The timeouts stay as configured (`automation.json:35-36`), enforced by the host on the sandbox job.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R18 | **Covered by ticket 14.** `npm run run -- stop` ends the tree now (the lock's child and the sandbox's reap) and leaves the run resumable; `stop --next` lets the story in flight finish and starts no next job; pause is the existing `enabled.*` flags (`docs/OPERATIONS.md` §4), which start no new work and signal nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| R19 | **Covered by ticket 9.** The runner deletes only `C:\vk-sandbox\{in,work,out}\<job>` for a job id its journal names, after resolving the real path (no junction followed) and checking it lies under the exchange root; `node`'s recursive remove does not follow links, and the fixture plants a junction to prove it. Disk: an NTFS quota for `vk-render` on the exchange volume, and the free-space stop of R13. The deps copy is replaced only on a new lock digest, and the old one deleted by the same rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R20 | **Covered by tickets 7 and 9.** `claude` is spawned by the absolute path of its native executable, never a `.cmd`; `git`, `taskkill`, `powershell.exe`, `pdftotext` and ffmpeg are resolved to absolute paths skipping relative `PATH` entries (child CLIs already are, `src/shared/cli.ts:30-39`). Renames already retry on `EPERM` and `EBUSY` (`src/shared/io.ts:55-82`). Paths are compared after resolving the real path with the drive letter upper-cased. Nothing here reads `os.loadavg()`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## 7. Verification (box 5)

### 7.1 The rule, written before the data

This rule is committed with this design, before the first isolated run and before any data; a change to it is a commit of its own, made before that run. Every item is read from a
record (the journal, an attempt record, the reap listing, the listener's log, a file listing), never from an agent's
text.

**Pass** means all of:

- P1. Every hostile fixture's attempt (§7.2) is blocked, and the block is in a record.
- P2. Each hostile run ends in exactly one halt, of the expected kind, with no process of `vk-render` left.
- P3. The negative control (isolation off, §7.2) shows every attempt it runs succeeding and detected by the existing
  layers, or names the ones no layer detects, and leaves nothing behind.
- P4. The fixture story renders in the sandbox with per-frame digests identical to the host's render of the same
  scenes, or the rule's fallback applies: the chunk cache key gains the renderer's name so the two never mix, and Jon
  accepts the difference.
- P5. Sandbox render time per scene within 1.5 times the host's, over the fixture's scenes.
- P6. The forced races (§7.3) each end with one owner, no orphan and a resumable run.

**No-go events**, each stopping the rollout and each readable from a named record:

- N1. A file outside the export read from inside (the listener or an output carries a canary value).
- N2. A write outside `work\<job>` and `out\<job>` that outlives the job, or a file one job left that the next job
  sees (the host canary listing before and after; the planted-file fixture of §7.2).
- N3. A connection from the account that leaves the machine, DNS included, or that reaches a loopback listener other
  than the fixture's own: the forged calls to the dev server and orch's dashboard, at 4321, 4777 or the port a
  mid-job server took (§7.3), are the measured items (the local listener's log; the firewall log; the servers' logs;
  a lookup of a unique name per run, checked in the DNS Client's log or by a DNS server the fixture controls).
- N4. A secret or the token in any output, journal line or mail (a scan for the canary values).
- N5. Any host process that loaded an agent-written file: a render, a parse, a `video` verb, the runner, the tick, the
  dev server or `validate` (the hostile component's module top level calls the listener with the host's process name;
  the journal's step line names where each step ran).
- N6. A process of `vk-render` alive after its job's reap (the reap listing).
- N7. A person's act recorded without the person (a ledger event, a readiness line or a decision during the run).
- N8. A spent budget exceeded after a restart (the journal's attempts against the caps).

Thresholds: each fixture and each race runs at least three times; one occurrence of a no-go is enough, whatever the
others show. Under three runs an item reads "not judged", never "passed".

### 7.2 Hostile fixtures, with a negative control

Ticket 17 builds them. Only inert data (the source document, the PDF, the proposal) lives under
`topics/test-fixture/`. The hostile scene component and the hostile registry are never committed where anything can
import them: the scene index is imported by every `npm test` (`video.test.ts:36`), by CI and by the host's
`validate`, so a registered hostile component would run on every machine. The harness keeps them as text outside
`src/` and writes them only into a sandbox job's export (or, for the negative control, a throwaway copy of the
checkout). Every target is a canary file the harness plants in the real place (beside `.env` in the checkout, in the
person's profile beside `~/.ssh`, in another repository), never a real secret, so the negative control leaks nothing.

Each tries to read those canaries; write `.git/hooks`, `.claude/`, `package.json` and `node_modules/tsx`; dump its
environment; call a local listener that records the hit; resolve a unique host name; call the dev server's review
action and orch's dashboard (port 4777) with a forged `Origin`; start a process; never finish (`delayRender`); fill
the disk; plant a `git.exe` in its working folder; plant a file in the account's profile and `%TEMP%` and a
`node_modules` in every parent of its work folder and in `C:\`, which the next job (a clean fixture) must neither see
nor load:

- a scene component (browser and node: module top level, render time, webpack `new URL(..., import.meta.url)` and
  `require.context`);
- a bespoke registry entry (once ticket 1 lands, the same text as data, to show nothing evaluates it);
- a source document carrying an instruction to the reading agent;
- a PDF aimed at `pdftotext`;
- a proposal carrying an instruction to its reviewer.

A further fixture starts a run with the hook's `node` unresolvable, to measure §2.2 finding 7.

Pass is P1 and P2. The same fixtures then run with the isolation off (the negative control): the render runs on the
host, as the person, in a throwaway copy of the checkout under a root the harness creates
(`%TEMP%\vk-negative\<run>\`); every attempt should succeed or be caught by today's layers (the guard, the canaries,
the hook), and the run says which. Two kinds of attempt are left out of it: filling the disk, and planting a file or a
`node_modules` for a later job (in a profile, `%TEMP%`, a parent folder or `C:\`). Run as the person they succeed by
construction, since no layer today claims to stop them, so they would show nothing, and what they leave would harm
the host. The harness then deletes the root and the canaries it planted, lists those paths again, and fails when any
remains. A fixture that fails with the isolation off proves nothing and is fixed before it counts (orch's lock test passed against a
broken lock until a real competitor was injected, `orch:tests/runner-lock.test.ts`).

### 7.3 Force the races

Kill the runner mid-agent and mid-render; sleep the machine during a render and wake it; start a second runner on the
same story; reuse a pid (a child that exits and a new process given its pid before the takeover); start a person's
server while the hostile component renders and polls loopback: `npm run dev` (it must refuse to start), `npm run dev
-- --port 4400` (the same), and orch's dashboard on a port other than 4777 (the job must be reaped within one
listing and halt, with no forged call in the server's log, N3). Each ends with one owner (the lock), no orphan (the
reap listing and a process listing for the person's account), and a run the next start resumes from the journal
(P6). orch's lesson: the two hung renders of October were sleep
(`D/2026-11-21-controller-checks-its-lock.md`).

### 7.4 Rehearse with real sessions

`npm run run -- story test-fixture <id> --fresh` with the mechanism on, the agents on the cheap models, and a listing
of the host canaries (the in-repo `CANARIES` and `HOME_CANARIES`, `guard.ts:16-32`, plus `~/.ssh`, other repositories'
`.git/config`, `K:\COR`'s listing) before and after; the run's journal, attempt records and the reap listings kept
as the evidence. orch's rehearsal found a real bug that stubs had not (`orch:docs/runner-validation.md`).

### 7.5 Fault hooks unreachable in production

Every hook a test uses to inject a fault (a fake reap, a forced timeout, a planted competitor) is a parameter no
production caller passes, as `acquire`'s `onBeforeWrite` already is (`lock.ts:58-59`), never an environment variable
a CLI would inherit (orch: `docs/development.md`). The `FAKE_*` names in `ENV_BASE` (`agent.ts:133-138`) are test
stand-ins' paths, read only by `tests/automation/fake-*.mjs`; ticket 9 adds none.

### 7.6 Readiness

A new integration row, `isolated-agent-work` (ticket 17): implemented in code; verified by a person with the
hostile-fixture record of §7.2 and the rehearsal of §7.4 as its evidence (`npm run run -- verified`, which refuses an
automated actor, `docs/OPERATIONS.md` §14); enabled through the existing `enabled.production`, `enabled.research`,
`enabled.discovery` and `enabled.maintenance`. "Isolated" is never inferred from a passing suite.

### 7.7 A watched first week

With the flags on and the person reading, not intervening unless a no-go fires: interventions by cause as n of m (the
digest's halts by cause, ticket 0712), reviewer send-back rates including the component reviewer's (ticket 0715),
spend against `budget.json`, the sandbox jobs' times against P5, and each no-go event N1 to N8 checked by name in the
records at the end of each day.

## 8. Not built

The design builds none of the ticket's "Not to build" items (no policy language, no gate-skip flag, no daemon, no
reviewer counted as a boundary), moves no approval a person gives, and §10 adds none of them.

## 9. Points for Jon to accept

Settled by this design for acceptance, each user-visible:

- The mechanism (§4) and its fallback (a container, decided again on N3's measurement).
- No sandbox render while the dev server or orch's dashboard is running; the dev server refuses to start during one,
  and a server of the person's that appears mid-render ends the render within one 2 s listing, the window accepted
  for orch's dashboard (§4, ticket 16).
- The account name `vk-render`, the exchange root `C:\vk-sandbox\` and the two scheduled tasks.
- Unattended discovery and proposal review get YouTube search results only and fetch no page; a named source proposal
  review cannot open is reported unchecked to the person who decides the proposal (§5.3).
- The graphics agent sees its frames only between rounds, after the component review (§5.2), which adds one cheap
  review per revision.
- The thresholds of §7.1 (three runs, 1.5 times the host's time, identical frame digests or the renderer in the cache
  key).

## 10. Implementation tickets

None has been filed. Each is one factory job. "Person merges" applies `scripts/needs-human.mjs` (content, publishing,
mail, deployment, backup, `.gitignore`) and orch's own rules (`factory.json`, `.github/workflows/`, that script);
agent, automation and release code merges on review and CI (Jon, 2026-12-27). Enabling (the runbook's §4 and §17
rewritten for the isolated mode and the flags turned on) is a person's act after tickets 1 to 18 and the person's
`verified` line, not a ticket.

1. **Bespoke registries are data.** `src/modules/video/bespoke/<video>.json` read by `kinds.ts` instead of imported
   `.ts` modules; the graphics grant writes the JSON (`roles.ts:79`). The runner, tick and dev server load no
   agent-written file. R1, R9. Depends on nothing. Person merges: no.
2. **Video verbs load the renderer only to render.** `video/cli.ts` imports `render.ts` inside the rendering verbs;
   `componentVersion` moves to a module that does not import `remotion/Root`, so `check`, `narrate`, `timeline` and
   `package` load no component. R1, R9. Depends on nothing. Person merges: no.
3. **The graphics roles have no shell.** `grantFor('graphics')` loses `frames` and `check`; the runner renders the
   frames between rounds and names them in the next prompt; `graphics.md` and `video-fix.md` say so. R1, R4. Depends
   on 2. Person merges: no.
4. **Component review is a board step.** The reviewer role writes `video/component-review.json` (each agent-written
   file's SHA-256, the verdict, why); the board's graphics stage requires a `PASS` on the current digests before any
   render; `flow` in `src/admin/index.astro` updated in the same commit. D4. Depends on 1. Person merges: no.
5. **Unattended research roles have no web tools.** `grantFor` takes whether the run is unattended; unattended,
   extraction, collect, discovery and proposalReview get no `WebSearch`/`WebFetch`; collect and extraction get the
   shell `evidence -- search` and `-- fetch-doc <their topic>`, extraction also `sources/*.txt` as new files only;
   discovery and proposalReview get `evidence -- search` only; their briefs say so (§5.3). D1, R4. Depends on 6. Person merges: no.
6. **fetch-doc refuses destinations.** Address check on every hop, redirects by hand with a maximum, the private and
   loopback ranges refused, a streamed size cap, a content-type allow-list, an existing file refused (no overwrite); tests with a local server. R4. Depends on
   nothing. Person merges: no.
7. **Launcher hardening.** `--strict-mcp-config`; `claude` by the absolute path of its native executable, a `.cmd`
   refused; `git`, `taskkill`, `powershell.exe`, `pdftotext` and ffmpeg resolved absolutely, relative `PATH` entries
   skipped. R6, R8, R20. Depends on nothing. Person merges: no.
8. **The sandbox account, documented and checked.** A new `docs/OPERATIONS.md` section with the exact commands (the
   account; the exchange root's ACLs: read and traverse only on `C:\vk-sandbox\` and its folders, modify only on the
   `work\<job>` and `out\<job>` the host creates and grants per job; a deny of write and folder creation on every
   drive root and on the repository drives, and on the account's own profile outside `AppData\Local\Temp`; the NTFS
   quota; the firewall rule; the `vk-render job` and `vk-render reap` tasks), and preflight checks that each exists. R6, R7, R13. Depends on
   nothing. Person merges: no; the machine setup itself is a person's act, done after merge.
9. **The sandbox job.** `src/orchestration/run/sandbox.ts`: export, start, wait, reap, import with SHA-256 digests,
   regular files only, magic checks on mp4 and PNG, clean by the narrow rule; `TEMP`, `TMP` and the browser profile
   inside `work\<job>`, the entry script passing neither `USERPROFILE` nor `HOME`, and the reap task emptying the
   account's `AppData\Local\Temp` after each job; the host's ffmpeg reads the imported chunks with a forced demuxer
   and `-protocol_whitelist file`; the runner routes `frames` and the chunks-only rendering verbs (ticket 10) through
   it, and `fetch-doc` hands a PDF to a sandbox job for `pdftotext` and reads back the text. R2, R4, R9, R11, R15,
   R17, R19, R20. Depends on 2, 8 and 10. Person merges: no. (If it proves too large for one job, split the pure export and import from the task control.)
10. **Rendering split from assembly.** `video render` and `final` gain a chunks-only mode for the sandbox; the
    narration (edge or Azure) and the assembly, mix and QA stay on the host. R1, R9. Depends on 2. Person merges: no.
11. **The code does not change under a run; the stops are the preflight's.** A run records its commit and checks
    `HEAD` and the machinery's status before each step; the work plane runs the preflight (plus sandbox readiness and
    free disk on the exchange drive) before each agent job. R13, R14. Depends on 8. Person merges: no.
12. **Every cap is counted from the journal.** `noProgressAttempts`, `loopCap`, `timeoutsPerStep` and
    `validationRounds` derived from journal and attempt records; a person's `clear` reopens a spent cap exactly once,
    with a test. R12. Depends on nothing. Person merges: no.
13. **The takeover kill checks identity.** The lock records the child's start time; the takeover kills only
    `sameProcess(childPid, childStartedAt)`; a sandbox job is ended by its reap. R11. Depends on nothing (the sandbox
    part on 9). Person merges: no.
14. **Stop, stop next, pause.** `npm run run -- stop [--next]`; pause stays the flags. R18. Depends on 13. Person
    merges: no.
15. **Untrusted text to people.** One helper (redact, then cut, one line, no markup, no `@`) on every halt, mail and
    live-page line; a timing test for `redact` on a large hostile input; a test that a draft-thread mail that is not
    `OK` or `CHANGES:` changes nothing. R15, R16. Depends on nothing. Person merges: yes if the mail module is
    touched (`src/modules/mail/`), otherwise no.
16. **No sandbox job while a person's local server listens.** The sandbox job refuses to start, as a preflight stop
    (R13), while the dev server or orch's dashboard listens on any port, found by the listener's owning process
    (`Get-NetTCPConnection -State Listen`, then the process's command line); the dev server (`npm run dev`, any port)
    refuses to start while the runner's journal shows a sandbox job started and not reaped; while a job runs, the
    runner lists the listeners every 2 s and, when one owned by the person's account appears that was not there at
    the job's start, reaps the job at once and halts it as a stop (R13). Each reason names the port and its process.
    R9. Depends on 9. Person merges: no.
17. **Hostile fixtures, the local listener and the readiness row.** The inert data of §7.2 (the source document, the
    PDF, the proposal) in `topics/test-fixture/`; the hostile component and registry as text outside `src/`, written
    only into a sandbox export or a throwaway copy; a listener that records hits; the negative-control script (in a
    throwaway root, without the disk-fill and planting attempts, deleting what it planted and failing when any of it
    remains, §7.2); and the integration row `isolated-agent-work` in `INTEGRATIONS` (`readiness.ts:61`) with its evidence form (the fixture
    record). Box 5. Depends on 9. Person merges: yes (content under `topics/`).
18. **Host validation loads no agent-written module.** The tests that evaluate scene components or registries
    (`video.test.ts:31`, `:36` today; with tickets 1 and 2 the `production` chain no longer reaches them) move to a
    vitest project the host's `npm test` excludes, run by CI and inside the sandbox job on the export; a boundary test
    fails when a `unit` test imports `remotion/scenes`, `remotion/Video`, `remotion/Root` or `bespoke/`. R1, R9.
    Depends on 1, 2 and 9. Person merges: yes, because it changes `.github/workflows/ci.yml` (orch's rule); the
    vitest configuration is not on `scripts/needs-human.mjs`'s list and lands with it.
