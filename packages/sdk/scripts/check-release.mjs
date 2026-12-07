// Checks a release before it is published: the tag names package.json's version, CHANGELOG.md
// has a dated section for it, npm can publish with trusted publishing, and the package holds
// only what it should. Run after the build. Usage: node scripts/check-release.mjs <version>
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const dir = new URL('..', import.meta.url);
// On Windows npm is a .cmd script, which Node starts only through a shell. Fixed arguments only.
const npm = (args, options = {}) =>
  process.platform === 'win32'
    ? execSync(`npm ${args.join(' ')}`, { encoding: 'utf8', ...options })
    : execFileSync('npm', args, { encoding: 'utf8', ...options });
const problems = [];

const [tagVersion] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'));
if (tagVersion !== version) {
  problems.push(`The tag says ${String(tagVersion)}, but package.json says ${version}.`);
}

const changelog = readFileSync(new URL('CHANGELOG.md', dir), 'utf8');
const heading = new RegExp(
  `^## ${version.replaceAll('.', '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`,
  'm',
);
if (!heading.test(changelog)) {
  problems.push(`CHANGELOG.md needs a dated section for it: "## ${version} (YYYY-MM-DD)".`);
}

// Trusted publishing needs npm 11.5.1 or later (docs.npmjs.com/trusted-publishers).
const npmVersion = npm(['--version']).trim();
const [major = 0, minor = 0, patch = 0] = npmVersion.split('.').map(Number);
if (major < 11 || (major === 11 && (minor < 5 || (minor === 5 && patch < 1)))) {
  problems.push(`npm ${npmVersion} is too old for trusted publishing: 11.5.1 or later.`);
}

const [packed] = JSON.parse(npm(['pack', '--dry-run', '--json'], { cwd: dir }));
const files = packed.files.map((file) => file.path).sort();
const expected = [
  'CHANGELOG.md',
  'LICENSE',
  'README.md',
  'dist/index.cjs',
  'dist/index.d.cts',
  'dist/index.d.mts',
  'dist/index.mjs',
  'package.json',
];
if (JSON.stringify(files) !== JSON.stringify(expected)) {
  problems.push(`The package would hold ${files.join(', ')}; expected ${expected.join(', ')}.`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(
  `Ready to publish @birr-rail/sdk ${version}: ${files.length} files, npm ${npmVersion}.`,
);
