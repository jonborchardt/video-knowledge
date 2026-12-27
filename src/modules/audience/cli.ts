// npm run audience -- <command>
//   pull [<topic> <story-id>]   the channel's own analytics for every public output (or one story's) into
//                               docs/audience.json: lifetime and the last 28 days, both ending today minus 3 (UTC),
//                               and a video's lifetime retention curve; a failure prints one line, exits 1, writes nothing
//   report                      appends one dated section to docs/audience.md from docs/audience.json alone
//   auth [--commission <key>]   one-time consent in the browser for the read-only analytics scope: stores its own
//                               refresh token as analyticsRefreshToken in the commission's (or the shared) OAuth client
//                               file under .secrets/, every other key untouched
// The pull reads each topic's commission's analyticsRefreshToken (never the uploader's token, never the environment);
// without one it prints one `no token:` line and exits 1. AUDIENCE_FAKE=<state file> (tests only; nothing in the repo
// sets it): a recording client over a JSON file instead.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { commissions } from '../../config/site';
import { loadDotEnv, ROOT } from '../../shared/io';
import { fakeClient, pull, report } from './index';
import { analyticsClients, authorize } from './youtube-analytics';

loadDotEnv();
const [cmd, topic, storyId] = process.argv.slice(2);
const usage = () => {
  console.error(
    readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .slice(0, 11)
      .map((l) => l.replace(/^\/\/ ?/, ''))
      .join('\n'),
  );
  process.exit(1);
};

async function main() {
  switch (cmd) {
    case 'pull': {
      if (!!topic !== !!storyId) usage();
      const fake = process.env.AUDIENCE_FAKE;
      const { entries, end } = await pull(fake ? fakeClient(fake) : analyticsClients(ROOT, process.env), {
        topic,
        storyId,
      });
      console.log(`pulled ${entries.length} output(s) to ${end} into docs/audience.json`);
      break;
    }
    case 'auth': {
      const args = process.argv.slice(3);
      const i = args.indexOf('--commission');
      if (args.length !== (i < 0 ? 0 : 2) || (i >= 0 && !args[i + 1])) usage();
      const commission = i < 0 ? undefined : args[i + 1];
      if (commission !== undefined && !Object.hasOwn(commissions, commission)) {
        console.error(`unknown commission: ${commission} (one of ${Object.keys(commissions).join(', ')})`);
        process.exit(1);
      }
      const store = await authorize({
        commission,
        open: (url) => {
          const win = process.platform === 'win32';
          console.log(`Grant read-only analytics access in the browser (${win ? 'opening it now' : 'open this URL'}):
${url}`);
          if (win) spawnSync('rundll32', ['url.dll,FileProtocolHandler', url]); // no shell parsing of &
        },
      });
      console.log(
        `stored the analytics refresh token for ${commission ?? 'the shared client file'} in ${store} (gitignored)`,
      );
      break;
    }
    case 'report': {
      const section = report();
      if (!section) {
        console.error('no history: docs/audience.json holds no pull (run npm run audience -- pull)');
        process.exit(1);
      }
      console.log(section.split('\n')[0]);
      break;
    }
    default:
      usage();
  }
}

main().catch((e) => {
  console.error((e instanceof Error ? e.message : String(e)).split('\n')[0]);
  process.exit(1);
});
