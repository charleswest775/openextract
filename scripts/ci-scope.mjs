// Which of CI's jobs a pull request needs (.github/workflows/ci.yml, the scope job).
//
// A pull request that changes only the website (website/) can't change what the engine's tests or the
// app's end-to-end tests see: neither reads anything there. It gets `check` and `js` (npm test, which
// covers the site's functions and pages) and skips `python` and `e2e`, about 3 minutes instead of 12.
// Everything else runs everything, and so does a list that's empty or cut short: a test is only ever
// skipped when every changed file is known.
//
//   gh api repos/<repo>/pulls/<n>/files --paginate --jq '.[] | .filename, (.previous_filename // empty)' \
//     | node scripts/ci-scope.mjs --files <the pull request's count of changed files>
//
// Reads the changed files, one a line (a renamed one's old name too), and prints website_only=true or
// website_only=false, for $GITHUB_OUTPUT.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** True when every changed file is under website/. `count`: how many the pull request says it changes. */
export function websiteOnly(files, count) {
  return files.length > 0 && files.length >= count && files.every(f => f.startsWith('website/') && !f.includes('..'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--files');
  const count = at >= 0 ? Number(process.argv[at + 1]) : NaN;
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  const files = text.split('\n').map(f => f.trim()).filter(Boolean);
  // NaN (no count given): never website-only
  console.log(`website_only=${websiteOnly(files, count)}`);
}
