import { basename } from 'node:path';

/** Diagnostic code of a wrongly cased component tag; the name of the ESLint rule. */
export const TAG_NAMING_CODE = 'component-tag-naming';

/** Where the ESLint rules, and what they check, are documented. */
export const ESLINT_GUIDE_URL = 'https://avenx-js.com/guides/eslint';

/**
 * @typedef {import('../avenx/check.js').CheckRecord & {
 *   origin: 'lint',
 *   rule: 'accessibility' | 'componentTagNaming',
 *   remedies?: string[],
 *   docsUrl?: string,
 *   data?: unknown,
 * }} LintRecord
 */

/**
 * The static checks of `avenx-core/tooling` (the ESLint rules) for one
 * component or page file. Only the checks enabled in `settings` run.
 * @param {object} options
 * @param {import('../avenx/adapter.js').AvenxCore} options.core
 * @param {import('../avenx/check.js').Checker} options.checker Applies the `warnings` overrides.
 * @param {import('../project/project.js').Project} options.project
 * @param {string} options.filePath
 * @param {string} options.text The file's current text.
 * @param {import('../settings.js').Settings['diagnostics']} options.settings
 * @returns {LintRecord[]}
 */
export function lintFile({ core, checker, project, filePath, text, settings }) {
  const records = [];

  if (settings.accessibility) {
    const issues = core.accessibilityIssues(text, {
      fileName: basename(filePath),
      customVoidTags: project.config.voidTags,
    });
    for (const issue of issues ?? []) {
      const severity = checker.configuredSeverity(project.config, issue.code, 'warning');
      if (severity === null) {
        continue;
      }
      records.push({
        origin: 'lint',
        rule: 'accessibility',
        file: filePath,
        code: issue.code,
        severity,
        message: issue.message,
        line: issue.line,
        column: issue.column,
        length: issue.length,
        ...(issue.remedy ? { remedies: [issue.remedy] } : {}),
      });
    }
  }

  if (settings.componentTagNaming) {
    const names = new Set(
      project.registry
        .all()
        .filter((entry) => entry.kind === 'component')
        .map((entry) => entry.name),
    );
    for (const tag of core.invalidComponentTags(text, names) ?? []) {
      const { line, column } = lineAndColumn(text, tag.offset);
      records.push({
        origin: 'lint',
        rule: 'componentTagNaming',
        file: filePath,
        code: TAG_NAMING_CODE,
        severity: 'warning',
        message: `Avenx component <${tag.tagName}> must use PascalCase: <${tag.expectedName}>.`,
        line,
        column,
        length: tag.tagName.length,
        docsUrl: ESLINT_GUIDE_URL,
        data: { tagName: tag.tagName, expectedName: tag.expectedName },
      });
    }
  }
  return records;
}

/**
 * 1-based line and column (UTF-16 code units) of an offset.
 * @param {string} text
 * @param {number} offset
 * @returns {{ line: number, column: number }}
 */
function lineAndColumn(text, offset) {
  const before = text.slice(0, offset);
  const lineStart = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r')) + 1;
  return { line: before.split(/\r\n|\r|\n/).length, column: offset - lineStart + 1 };
}
