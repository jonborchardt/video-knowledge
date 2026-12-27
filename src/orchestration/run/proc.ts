// Killing a child and everything it started (node, tsx, chrome-headless-shell): Windows needs taskkill's tree flag,
// elsewhere the child is its own process group (spawned detached) and the group is signalled.
import { spawnSync } from 'node:child_process';

export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** When this process started (Unix ms), from the real clock. */
export const ownStartMs = (): number => Date.now() - process.uptime() * 1000;

/** How far the OS start time may sit before the recorded one (`ps` reports whole seconds) and after it (a loaded
 *  machine delays the record). The rule is orch's `classifyStart`. */
export const START_SLACK_BEFORE_MS = 10_000;
export const START_SLACK_AFTER_MS = 60_000;
/** The Windows query takes about 1.5 s idle and tens of seconds on a loaded machine. */
const START_LOOKUP_TIMEOUT_MS = 60_000;

/** When the live process at `pid` started (Unix ms); null when the OS cannot say (no such process, unsupported, an
 *  error, a timeout, unparseable output). Windows: `Win32_Process.CreationDate`; elsewhere `ps -o lstart=`. */
export function processStartMs(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const r =
    process.platform === 'win32'
      ? spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p.CreationDate) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() }`,
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: START_LOOKUP_TIMEOUT_MS, windowsHide: true },
        )
      : spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: START_LOOKUP_TIMEOUT_MS,
          env: { ...process.env, LC_ALL: 'C' },
        });
  if (r.error || r.status !== 0) return null;
  const out = r.stdout.trim();
  if (!out) return null;
  const ms = process.platform === 'win32' ? Number(out) : Date.parse(out);
  return Number.isFinite(ms) ? ms : null;
}

/** Whether the process at `pid`, recorded as started at `startedAt` (ISO), is still that process. A dead pid is not;
 *  without a readable record the pid alone decides (a lock written before the record existed); this process is
 *  compared with its own start; otherwise the OS start must lie in the window, and a lookup that cannot answer (null,
 *  a throw, no lookup) counts as the same process: every doubt errs toward not taking a lock over. */
export function sameProcess(
  pid: number,
  startedAt: string | undefined,
  isAlive: (pid: number) => boolean = alive,
  startTime: ((pid: number) => number | null) | null = processStartMs,
): boolean {
  if (!isAlive(pid)) return false;
  const recorded = startedAt === undefined ? NaN : Date.parse(startedAt);
  if (!Number.isFinite(recorded)) return true;
  let observed: number | null;
  try {
    observed = pid === process.pid ? ownStartMs() : startTime ? startTime(pid) : null;
  } catch {
    observed = null;
  }
  return (
    observed === null || (observed >= recorded - START_SLACK_BEFORE_MS && observed <= recorded + START_SLACK_AFTER_MS)
  );
}
