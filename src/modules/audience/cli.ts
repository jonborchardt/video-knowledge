// npm run audience -- <command>
//   pull [<topic> <story-id>]   the channel's own analytics for every public output (or one story's) into
//                               docs/audience.json: lifetime and the last 28 days, both ending today minus 3 (UTC),
//                               and a video's lifetime retention curve; a failure prints one line, exits 1, writes nothing
//   report                      appends one dated section to docs/audience.md from docs/audience.json alone
// AUDIENCE_FAKE=<state file> (tests only; nothing in the repo sets it): a recording client over a JSON file. Without it
// there is no client yet (no token), so pull fails.
import { readFileSync } from 'node:fs';
import { loadDotEnv } from '../../shared/io';
import { pull, report } from './audience';
import { AnalyticsError, fakeClient } from './client';

loadDotEnv();
const [cmd, topic, storyId] = process.argv.slice(2);
const usage = () => {
  console.error(
    readFileSync(new URL(import.meta.url), 'utf8')
      .split('\n')
      .slice(0, 7)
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
      if (!fake) throw new AnalyticsError('no token: the YouTube Analytics client is not built yet', 'token');
      const { entries, end } = await pull(fakeClient(fake), { topic, storyId });
      console.log(`pulled ${entries.length} output(s) to ${end} into docs/audience.json`);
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
