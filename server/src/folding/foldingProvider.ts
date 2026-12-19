import { FoldingRange, FoldingRangeKind } from 'vscode-languageserver-types';
import { ApacheDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

const REGION_START = /^#\s*region\b/;
const REGION_END = /^#\s*endregion\b/;

/** Folds every multi-line section, every run of two or more comment lines and every `# region` / `# endregion` pair. */
export function provideFoldingRanges(document: ApacheDocument): FoldingRange[] {
  const ranges: FoldingRange[] = [];
  for (const directive of walkDirectives(document.directives)) {
    const close = directive.block?.closeRange;
    if (!close) continue;
    const start = directive.block.openRange.start.line;
    const end = close.start.line - 1;
    if (end > start) ranges.push({ startLine: start, endLine: end });
  }

  let runStart: number | undefined;
  let previous = -2;
  const flush = (): void => {
    if (runStart !== undefined && previous > runStart) {
      ranges.push({ startLine: runStart, endLine: previous, kind: FoldingRangeKind.Comment });
    }
  };
  for (const comment of document.comments) {
    const line = comment.range.start.line;
    if (line !== previous + 1) {
      flush();
      runStart = line;
    }
    previous = comment.range.end.line;
  }
  flush();

  const openRegions: number[] = [];
  for (const comment of document.comments) {
    const line = comment.range.start.line;
    if (REGION_START.test(comment.text)) {
      openRegions.push(line);
    } else if (REGION_END.test(comment.text)) {
      const start = openRegions.pop();
      if (start !== undefined) ranges.push({ startLine: start, endLine: line, kind: FoldingRangeKind.Region });
    }
  }
  return ranges;
}
