/**
 * npm run legal:versions -- <the base branch's legal/ directory>
 *
 * A published legal version keeps its text (PR-24, legal/README.md): fails when a document keeps the base's version
 * while its texts or the controller values changed, since users who accepted that version accepted the old text. CI
 * checks out the pull request's base `legal/` and runs this (.github/workflows/check.yml). Without a base (it has no
 * legal/legal.json yet) there is nothing to compare.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { changedPublishedVersions } from '../infra/src/legal.js';

const base = process.argv[2];
if (!base || !existsSync(path.join(base, 'legal.json'))) {
  console.log('legal:versions: the base has no legal/legal.json, so no version is published yet');
} else {
  const problems = changedPublishedVersions(base);
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log('legal:versions: every published version keeps its text');
}
