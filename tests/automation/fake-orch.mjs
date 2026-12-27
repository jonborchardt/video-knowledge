#!/usr/bin/env node
// A stand-in for orch in the recurring-halt tests, reached through a shim on PATH. It appends one JSON line per call
// to $FAKE_ORCH_DIR/calls.jsonl (argv, the --body-file's text and whether it existed, the environment's keys) and
// answers by $FAKE_ORCH_MODE: unset answers `ticket add` with the next id ($FAKE_ORCH_ID instead when set) and `ticket show` with $FAKE_ORCH_STATUS
// (default open); `fail` exits 1; `hang` writes its pid to $FAKE_ORCH_DIR/hang.pid and sleeps (at most 20 s).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.FAKE_ORCH_DIR;
const argv = process.argv.slice(2);
const file = argv.includes('--body-file') ? argv[argv.indexOf('--body-file') + 1] : null;
const calls = join(dir, 'calls.jsonl');
const n = existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0;
appendFileSync(
  calls,
  JSON.stringify({
    argv,
    bodyExisted: file ? existsSync(file) : null,
    body: file && existsSync(file) ? readFileSync(file, 'utf8') : null,
    envKeys: Object.keys(process.env),
  }) + '\n',
);
const mode = process.env.FAKE_ORCH_MODE;
if (mode === 'fail') {
  process.stderr.write('orch: refused\n');
  process.exit(1);
}
if (mode === 'hang') {
  writeFileSync(join(dir, 'hang.pid'), String(process.pid));
  await new Promise((r) => setTimeout(r, 20_000));
  process.exit(0);
}
if (argv[0] === 'ticket' && argv[1] === 'add')
  process.stdout.write(JSON.stringify({ id: process.env.FAKE_ORCH_ID ?? 900 + n, status: 'open' }));
else if (argv[0] === 'ticket' && argv[1] === 'show')
  process.stdout.write(
    JSON.stringify({ ticket: { id: Number(argv[2]), status: process.env.FAKE_ORCH_STATUS ?? 'open' } }),
  );
else process.exit(2);
