// orch's humanReview command (factory.json): exit 0 lets orch merge a verified head where the user opted in, any
// other exit leaves the merge to a person, with the first lines printed here as the reason. It reads only the names
// of the files a job changed against its merge base (ORCH_REVIEW_BASE, set by orch verify). The list is where a
// person's authority, an agent's containment or public content lives; orch itself already holds factory.json,
// .github/workflows/ and this file. Try it by hand: ORCH_REVIEW_BASE=<commit> node scripts/needs-human.mjs
import { execFileSync } from 'node:child_process';

const GUARDED = [
  [/^src\/orchestration\/run\/(roles|guard|agent|steps)\.ts$/, 'agent containment'],
  [/^\.claude\/(hooks\/|settings)/, 'agent containment'],
  [/^(automation|readiness)\.json$/, 'the automation policy and the readiness record'],
  [/^src\/shared\/(automation|approver|redact|request)\.ts$/, 'the automation policy, approvers and redaction'],
  [/^src\/orchestration\/run\/(launch|inbox|replies|publish-due|tick|release|readiness)\.ts$/, 'release and go-live'],
  [/^src\/modules\/(publishing|social|mail)\/(?!tests\/|README)/, 'publishing, posting and mail'],
  [/^src\/pages\/(privacy|terms|publishing)\./, "the publisher's own pages"],
  [/^(topics|proposals|music)\//, 'content, which never lands through a factory job'],
  [/^(production|public-urls)\.json$/, 'content decisions and frozen URLs'],
  [/^(wrangler\.jsonc|scripts\/backup\.ps1|\.gitignore)$/, 'deployment, backup and what git ignores'],
];

const base = process.env.ORCH_REVIEW_BASE;
if (!base) {
  console.log('ORCH_REVIEW_BASE is not set (orch verify sets it).');
  process.exit(1);
}
const found = execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .flatMap((f) => {
    const rule = GUARDED.find(([re]) => re.test(f));
    return rule ? [`${f} (${rule[1]})`] : [];
  });
if (found.length > 0) {
  console.log(`A person merges this: it changes ${found.slice(0, 8).join(', ')}`);
  if (found.length > 8) console.log(`and ${found.length - 8} more guarded paths.`);
  process.exit(1);
}
