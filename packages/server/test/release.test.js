// scripts/release.js, the checks the release workflow runs before publishing,
// and the repository files they read.
import { describe, expect, it } from 'vitest';
import {
  changelogSection,
  checkRelease,
  compatibilityMatrix,
  distTagOf,
  readRepository,
  versionOfTag,
} from '../../../scripts/release.js';
import { SUPPORTED_RANGE } from '../src/avenx/adapter.js';

const CHANGELOG = `# Changelog

## [Unreleased]

## [0.2.0-next.0] - 2027-01-10

### Added

- Pre-release thing.

## [0.1.0] - 2026-12-20

### Added

- First release.

[Unreleased]: https://github.com/Avenx-JS/language-server/compare/v0.1.0...HEAD
`;

const README = `# Avenx Language Server

## Compatibility

| avenx-language-server | avenx-core    | Tested with  |
| --------------------- | ------------- | ------------ |
| \`main\` (unreleased)   | \`^1.0.0\`      | \`1.0.0\`      |
| \`0.2.0-next.0\`        | \`^1.0.0-rc.1\` | \`1.0.0-rc.2\` |
| \`0.1.0\`               | \`^1.0.0-rc.1\` | \`1.0.0-rc.1\` |

## Development
`;

const release = (tag, overrides = {}) =>
  checkRelease({
    tag,
    packageVersion: versionOfTag(tag),
    supportedRange: '^1.0.0-rc.1',
    changelog: CHANGELOG,
    readme: README,
    ...overrides,
  });

describe('versionOfTag', () => {
  it('reads v + SemVer', () => {
    expect(versionOfTag('v0.1.0')).toBe('0.1.0');
    expect(versionOfTag('v0.2.0-next.0')).toBe('0.2.0-next.0');
  });

  it('refuses anything else', () => {
    for (const tag of ['0.1.0', 'v0.1', 'v01.0.0', 'release-0.1.0', 'v0.1.0 ', '', undefined]) {
      expect(versionOfTag(tag), String(tag)).toBeNull();
    }
  });
});

it('publishes pre-releases under next', () => {
  expect(distTagOf('0.1.0')).toBe('latest');
  expect(distTagOf('0.2.0-next.0')).toBe('next');
  expect(distTagOf('1.0.0-rc.1')).toBe('next');
});

describe('changelogSection', () => {
  it('returns the section of a version, up to the next one', () => {
    expect(changelogSection(CHANGELOG, '0.2.0-next.0')).toBe('### Added\n\n- Pre-release thing.');
    // Without the link definitions at the end of the file.
    expect(changelogSection(CHANGELOG, '0.1.0')).toBe('### Added\n\n- First release.');
  });

  it('accepts CRLF line endings', () => {
    expect(changelogSection(CHANGELOG.replace(/\n/g, '\r\n'), '0.2.0-next.0')).toBe(
      '### Added\n\n- Pre-release thing.',
    );
  });

  it('is null for a version without a section', () => {
    expect(changelogSection(CHANGELOG, '0.3.0')).toBeNull();
    // Not a prefix match.
    expect(changelogSection(CHANGELOG, '0.2.0')).toBeNull();
  });
});

it('reads the compatibility matrix', () => {
  expect([...compatibilityMatrix(README)]).toEqual([
    ['avenx-language-server', ['avenx-core', 'Tested with']],
    ['main (unreleased)', ['^1.0.0', '1.0.0']],
    ['0.2.0-next.0', ['^1.0.0-rc.1', '1.0.0-rc.2']],
    ['0.1.0', ['^1.0.0-rc.1', '1.0.0-rc.1']],
  ]);
  expect(compatibilityMatrix('# No matrix\n| a | b |\n').size).toBe(0);
});

describe('checkRelease', () => {
  it('passes a release and a pre-release', () => {
    expect(release('v0.1.0')).toEqual({
      version: '0.1.0',
      distTag: 'latest',
      prerelease: false,
      notes: expect.stringContaining('First release.'),
      problems: [],
    });
    expect(release('v0.2.0-next.0')).toMatchObject({ distTag: 'next', prerelease: true, problems: [] });
  });

  it('refuses a tag that is not a version', () => {
    expect(release('latest').problems).toEqual([expect.stringMatching(/not "v" followed by a SemVer version/)]);
  });

  it('wants the package at the tagged version', () => {
    expect(release('v0.1.0', { packageVersion: '0.0.0' }).problems).toEqual([
      expect.stringContaining('npm version 0.1.0 -w packages/server --no-git-tag-version'),
    ]);
  });

  it('wants a CHANGELOG section and a matrix row', () => {
    expect(release('v0.3.0').problems).toEqual([
      'CHANGELOG.md has no "## [0.3.0]" section.',
      'The compatibility matrix in README.md has no row for 0.3.0.',
    ]);
    const empty = CHANGELOG.replace('### Added\n\n- First release.', '');
    expect(release('v0.1.0', { changelog: empty }).problems).toEqual([
      expect.stringMatching(/section of CHANGELOG.md is empty/),
    ]);
  });

  it('wants the matrix to give the avenx-core range the server depends on', () => {
    expect(release('v0.1.0', { supportedRange: '^1.0.0' }).problems).toEqual([
      'The compatibility matrix in README.md gives avenx-core "^1.0.0-rc.1" for 0.1.0, the server depends on "^1.0.0".',
    ]);
  });
});

describe('the repository', () => {
  const repository = readRepository();

  it('keeps unreleased changes under [Unreleased] in CHANGELOG.md', () => {
    expect(changelogSection(repository.changelog, 'Unreleased')).not.toBeNull();
  });

  it('gives the avenx-core range the server depends on in the README matrix', () => {
    const matrix = compatibilityMatrix(repository.readme);
    expect(matrix.get('main (unreleased)')?.[0]).toBe(SUPPORTED_RANGE);
    if (repository.packageVersion !== '0.0.0') {
      expect(matrix.get(repository.packageVersion)?.[0]).toBe(SUPPORTED_RANGE);
    }
  });
});
