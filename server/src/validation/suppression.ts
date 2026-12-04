import { Diagnostic } from 'vscode-languageserver-types';
import { ApacheDocument, Comment } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

/** Shared with gmm-nginx-vscode and gmm-haproxy-vscode (docs/tls-lint.md). */
const DIRECTIVE = /^#\s*gmm-lint-disable-next-line\b(.*)$/;

interface Suppression {
  readonly firstLine: number;
  readonly lastLine: number;
  /** Empty means every diagnostic of the line. */
  readonly codes: readonly string[];
}

/**
 * Drops diagnostics silenced by a `# gmm-lint-disable-next-line [ids]` comment on
 * the line above. Apache has no trailing comments, so there is no `disable-line`
 * form. A directive continued with `\` is silenced on all of its lines.
 */
export function applySuppressions(diagnostics: readonly Diagnostic[], document: ApacheDocument): Diagnostic[] {
  const suppressions = document.comments.flatMap((comment) => parseSuppression(comment, document));
  if (suppressions.length === 0) return [...diagnostics];
  return diagnostics.filter(
    (d) =>
      !suppressions.some(
        (s) => d.range.start.line >= s.firstLine && d.range.start.line <= s.lastLine && (s.codes.length === 0 || s.codes.includes(String(d.code)))
      )
  );
}

function parseSuppression(comment: Comment, document: ApacheDocument): Suppression[] {
  const match = DIRECTIVE.exec(comment.text.trim());
  if (!match) return [];
  const codes = match[1].split(/[\s,]+/).filter(Boolean);
  const firstLine = comment.range.end.line + 1;
  const target = [...walkDirectives(document.directives)].find((d) => d.range.start.line === firstLine);
  const lastLine = target ? (target.block ? target.block.openRange.end.line : target.range.end.line) : firstLine;
  return [{ firstLine, lastLine, codes }];
}
