import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { Diagnostic } from 'vscode-languageserver-types';
import { getCatalog } from '../../server/src/catalog/catalog';
import { parseApache } from '../../server/src/parser/parser';
import { PathResolver } from '../../server/src/navigation/pathResolver';
import { DEFAULT_LINT_OPTIONS, LintOptions } from '../../server/src/validation/rules/shared';
import { validate } from '../../server/src/validation/validator';

export const FIXTURES = path.resolve(__dirname, '../fixtures');

export function fixturePath(relative: string): string {
  return path.join(FIXTURES, relative);
}

export function readFixture(relative: string): string {
  return fs.readFileSync(fixturePath(relative), 'utf8');
}

/** Lints text as if it were the file at `filePath` (default: an untitled-like path with no files around). */
/** Fixed clock for certificate expiry: the fixture leaf certificates are valid until 2027-01-01. */
export const NOW = new Date('2026-06-01T00:00:00Z');

export function lint(
  text: string,
  options: Partial<LintOptions> = {},
  filePath?: string,
  now: Date = NOW,
  workspaceRoots: readonly string[] = [FIXTURES]
): Diagnostic[] {
  const uri = filePath ? pathToFileURL(filePath).toString() : 'untitled:test.conf';
  const document = parseApache(text, uri);
  const paths = filePath ? new PathResolver(filePath, workspaceRoots) : undefined;
  return validate(document, getCatalog(), { ...DEFAULT_LINT_OPTIONS, ...options }, paths, now);
}

export function lintFixture(relative: string, options: Partial<LintOptions> = {}): Diagnostic[] {
  return lint(readFixture(relative), options, fixturePath(relative));
}

export function codes(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => String(d.code));
}

export function describe_(diagnostics: readonly Diagnostic[]): string[] {
  return diagnostics.map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} [${String(d.code)}] ${typeof d.message === 'string' ? d.message : d.message.value}`);
}
