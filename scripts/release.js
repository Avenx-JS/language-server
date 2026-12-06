#!/usr/bin/env node
/**
 * Release checks of .github/workflows/release.yml (see "Releasing" in
 * CONTRIBUTING.md). Run before anything is published:
 *
 *   node scripts/release.js check v0.1.0 [--github-output] [--notes <file>]
 *
 * Fails unless the tag names the version in packages/server/package.json,
 * CHANGELOG.md has a section for it and the compatibility matrix in README.md
 * has a row for it with the avenx-core range the server depends on. Prints
 * the npm dist-tag (`next` for a pre-release, else `latest`); --github-output
 * also writes `version`, `dist-tag` and `prerelease` to $GITHUB_OUTPUT, and
 * --notes writes the CHANGELOG section to a file for the release notes.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

const ROOT = new URL('../', import.meta.url);

/**
 * The version a release tag names.
 * @param {string} tag `v1.2.3` or `v1.2.3-next.0`.
 * @returns {string | null} The version, or null for a tag that is not `v` + SemVer.
 */
export function versionOfTag(tag) {
  const match = /^v(.+)$/.exec(tag ?? '');
  return match && semver.valid(match[1]) === match[1] ? match[1] : null;
}

/**
 * The npm dist-tag a version is published under: a pre-release goes to `next`,
 * so a bare `npm install avenx-language-server` never resolves to one.
 * @param {string} version
 * @returns {'next' | 'latest'}
 */
export function distTagOf(version) {
  return semver.prerelease(version) ? 'next' : 'latest';
}

/**
 * The body of the `## [version]` section of a Keep-a-Changelog file.
 * @param {string} changelog
 * @param {string} version
 * @returns {string | null} The text between the heading and the next `## `, trimmed, without the
 *   link definitions (`[0.1.0]: https://…`) at the end of the file; null without a section.
 */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start < 0) {
    return null;
  }
  const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .filter((line) => !/^\[[^\]]+\]:\s/.test(line))
    .join('\n')
    .trim();
}

/**
 * The rows of the compatibility matrix in a README: the table under
 * `## Compatibility`, by the first cell without backticks.
 * @param {string} readme
 * @returns {Map<string, string[]>} Cells without backticks, by server version.
 */
export function compatibilityMatrix(readme) {
  const rows = new Map();
  const lines = readme.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^## Compatibility\b/.test(line));
  if (heading < 0) {
    return rows;
  }
  for (const line of lines.slice(heading + 1)) {
    if (/^## /.test(line)) {
      break;
    }
    if (!line.startsWith('|') || /^\|\s*-/.test(line)) {
      continue;
    }
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim().replace(/`/g, ''));
    rows.set(cells[0], cells.slice(1));
  }
  return rows;
}

/**
 * Checks that a tag can be released.
 * @param {object} input
 * @param {string} input.tag The pushed tag.
 * @param {string} input.packageVersion `version` of packages/server/package.json.
 * @param {string} input.supportedRange The server's `avenx-core` dependency range.
 * @param {string} input.changelog CHANGELOG.md.
 * @param {string} input.readme README.md.
 * @returns {{ version: string | null, distTag: string | null, prerelease: boolean, notes: string | null, problems: string[] }}
 */
export function checkRelease({ tag, packageVersion, supportedRange, changelog, readme }) {
  const problems = [];
  const version = versionOfTag(tag);
  if (!version) {
    problems.push(`The tag "${tag}" is not "v" followed by a SemVer version (v0.1.0, v0.2.0-next.0).`);
    return { version, distTag: null, prerelease: false, notes: null, problems };
  }
  if (version !== packageVersion) {
    problems.push(
      `The tag names ${version}, packages/server/package.json has ${packageVersion}. ` +
        `Bump it first: npm version ${version} -w packages/server --no-git-tag-version`,
    );
  }
  const notes = changelogSection(changelog, version);
  if (notes === null) {
    problems.push(`CHANGELOG.md has no "## [${version}]" section.`);
  } else if (!notes) {
    problems.push(`The "## [${version}]" section of CHANGELOG.md is empty.`);
  }
  const row = compatibilityMatrix(readme).get(version);
  if (!row) {
    problems.push(`The compatibility matrix in README.md has no row for ${version}.`);
  } else if (row[0] !== supportedRange) {
    problems.push(
      `The compatibility matrix in README.md gives avenx-core "${row[0]}" for ${version}, ` +
        `the server depends on "${supportedRange}".`,
    );
  }
  return { version, distTag: distTagOf(version), prerelease: Boolean(semver.prerelease(version)), notes, problems };
}

/**
 * Reads the repository files `checkRelease` needs.
 * @param {URL} [root] The repository root.
 */
export function readRepository(root = ROOT) {
  const read = (path) => readFileSync(new URL(path, root), 'utf8');
  const pkg = JSON.parse(read('packages/server/package.json'));
  return {
    packageVersion: pkg.version,
    supportedRange: pkg.dependencies['avenx-core'],
    changelog: read('CHANGELOG.md'),
    readme: read('README.md'),
  };
}

/** @param {string[]} argv */
function main(argv) {
  const [command, tag, ...options] = argv;
  if (command !== 'check' || !tag) {
    console.error('Usage: node scripts/release.js check <tag> [--github-output] [--notes <file>]');
    return 2;
  }
  const result = checkRelease({ tag, ...readRepository() });
  if (result.problems.length) {
    for (const problem of result.problems) {
      console.error(`::error::${problem}`);
    }
    return 1;
  }
  console.log(`Releasing avenx-language-server ${result.version} under the npm dist-tag "${result.distTag}".`);
  if (options.includes('--github-output')) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `version=${result.version}\ndist-tag=${result.distTag}\nprerelease=${result.prerelease}\n`,
    );
  }
  const notesIndex = options.indexOf('--notes');
  if (notesIndex >= 0) {
    writeFileSync(options[notesIndex + 1], `${result.notes}\n`);
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
