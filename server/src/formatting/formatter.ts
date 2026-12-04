import { TextEdit } from 'vscode-languageserver-types';
import { splitLines } from '../parser/lines';

export interface FormatOptions {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
}

interface LineLayout {
  /** Indentation level, or undefined for lines that carry no token (blank lines). */
  depth?: number;
  /** Continuation lines (after a trailing `\`) are left exactly as they are. */
  frozen: boolean;
  /** The line ends with `\`: its trailing whitespace is kept. */
  keepTrailing: boolean;
}

/**
 * Re-indents Apache configuration by section depth. It only ever changes the
 * whitespace at the start and end of a line: it never joins, splits, adds or
 * removes lines, never touches comment text or continuation lines, so a
 * formatted file always has the same lines and the same words.
 */
export function formatText(text: string, options: FormatOptions): string {
  const lines = text.split('\n');
  const layout = analyze(text, lines.length);
  const unit = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  return lines.map((line, index) => formatLine(line, layout[index], unit)).join('\n');
}

/** The same result as {@link formatText}, as one edit per changed line. */
export function formatEdits(text: string, options: FormatOptions): TextEdit[] {
  const before = text.split('\n');
  const after = formatText(text, options).split('\n');
  const edits: TextEdit[] = [];
  before.forEach((line, index) => {
    if (line === after[index]) return;
    const end = line.endsWith('\r') ? line.length - 1 : line.length;
    edits.push({
      range: { start: { line: index, character: 0 }, end: { line: index, character: end } },
      newText: after[index].replace(/\r$/, ''),
    });
  });
  return edits;
}

function formatLine(line: string, layout: LineLayout, unit: string): string {
  if (layout.frozen) return line;
  const carriageReturn = line.endsWith('\r') ? '\r' : '';
  const body = carriageReturn ? line.slice(0, -1) : line;
  const content = layout.keepTrailing ? body.trimStart() : body.trim();
  if (content === '' || layout.depth === undefined) return content + carriageReturn;
  return unit.repeat(layout.depth) + content + carriageReturn;
}

function analyze(text: string, lineCount: number): LineLayout[] {
  const layout: LineLayout[] = Array.from({ length: lineCount }, () => ({ frozen: false, keepTrailing: false }));
  let depth = 0;
  for (const line of splitLines(text)) {
    const first = line.words[0]?.text ?? '';
    const closes = !line.comment && first.startsWith('</');
    const opens = !line.comment && !closes && first.startsWith('<') && first.length > 1 && !line.words[0].quoted;
    if (closes) depth = Math.max(0, depth - 1);
    layout[line.firstLine].depth = depth;
    for (let i = line.firstLine; i < line.lastLine; i++) layout[i].keepTrailing = true;
    for (let i = line.firstLine + 1; i <= line.lastLine; i++) layout[i].frozen = true;
    if (opens) depth++;
  }
  return layout;
}
