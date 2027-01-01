import { Position, Range } from 'vscode-languageserver-types';
import { Token } from './ast';

/** One logical configuration line: a physical line plus the lines its trailing `\` continues onto. */
export interface LogicalLine {
  readonly words: readonly Token[];
  readonly range: Range;
  /** First physical line and last physical line (inclusive). */
  readonly firstLine: number;
  readonly lastLine: number;
  /** True for `#` comment lines. */
  readonly comment: boolean;
  /** Raw text of the logical line with continuations joined. */
  readonly text: string;
  /** Set when a quoted word reaches the end of the line without its closing quote. */
  readonly unterminatedQuote?: Range;
}

interface Segment {
  readonly line: number;
  readonly start: number;
  readonly text: string;
}

const CONTINUATION = /\\\r?$/;

/** True when httpd joins the next line: the backslash must be the last character before the line break. */
export function isContinued(line: string): boolean {
  return CONTINUATION.test(line);
}

/**
 * Splits Apache configuration text the way `ap_cfg_getline` and `ap_getword_conf`
 * do: a trailing backslash joins the next line without adding a space, `#` starts a comment only as the
 * first character of a line, words are separated by whitespace and grouped by
 * double or single quotes. A `#` after a directive is an ordinary argument, which
 * only sections and On/Off directives ignore.
 */
export function splitLines(text: string): LogicalLine[] {
  const physical = text.split('\n').map((line) => line.replace(/\r$/, ''));
  const result: LogicalLine[] = [];
  for (let index = 0; index < physical.length; index++) {
    const segments: Segment[] = [];
    let line = index;
    for (;;) {
      const body = physical[line];
      const continued = isContinued(body) && line + 1 < physical.length;
      segments.push({ line, start: 0, text: continued ? body.replace(CONTINUATION, '') : body });
      if (!continued) break;
      line++;
    }
    index = line;
    const logical = buildLine(segments);
    if (logical) result.push(logical);
  }
  return result;
}

function buildLine(segments: readonly Segment[]): LogicalLine | undefined {
  const chars: { ch: string; pos: Position }[] = [];
  segments.forEach((segment) => {
    for (let c = 0; c < segment.text.length; c++) chars.push({ ch: segment.text[c], pos: { line: segment.line, character: c } });
  });
  let offset = 0;
  while (offset < chars.length && /\s/.test(chars[offset].ch)) offset++;
  if (offset >= chars.length) return undefined;
  const first = segments[0].line;
  const last = segments[segments.length - 1].line;
  const lastSegment = segments[segments.length - 1];
  const end: Position = { line: last, character: lastSegment.text.replace(/\s+$/, '').length };
  const start = chars[offset].pos;
  const joined = chars.slice(offset).map((c) => c.ch).join('').replace(/\s+$/, '');

  if (chars[offset].ch === '#') {
    return { words: [], range: { start, end }, firstLine: first, lastLine: last, comment: true, text: joined };
  }

  const words: Token[] = [];
  let unterminatedQuote: Range | undefined;
  while (offset < chars.length) {
    while (offset < chars.length && /\s/.test(chars[offset].ch)) offset++;
    if (offset >= chars.length) break;
    const begin = offset;
    const quote = chars[offset].ch === '"' || chars[offset].ch === "'" ? chars[offset].ch : undefined;
    let value = '';
    if (quote) {
      offset++;
      let closed = false;
      while (offset < chars.length) {
        const ch = chars[offset].ch;
        const next = chars[offset + 1]?.ch;
        if (ch === '\\' && (next === quote || next === '\\')) {
          value += next;
          offset += 2;
          continue;
        }
        offset++;
        if (ch === quote) {
          closed = true;
          break;
        }
        value += ch;
      }
      // httpd takes the rest of the line, which changes nothing in a trailing comment.
      if (!closed && !words.some((word, index) => index > 0 && !word.quoted && word.text.startsWith('#'))) unterminatedQuote ??= rangeOf(chars, begin, offset);
    } else {
      while (offset < chars.length && !/\s/.test(chars[offset].ch)) value += chars[offset++].ch;
    }
    const raw = chars.slice(begin, offset).map((c) => c.ch).join('');
    words.push({ text: raw, value, quoted: quote !== undefined, range: rangeOf(chars, begin, offset) });
  }
  return { words, range: { start, end }, firstLine: first, lastLine: last, comment: false, text: joined, ...(unterminatedQuote ? { unterminatedQuote } : {}) };
}

function rangeOf(chars: readonly { ch: string; pos: Position }[], begin: number, endExclusive: number): Range {
  const lastChar = chars[endExclusive - 1].pos;
  return { start: chars[begin].pos, end: { line: lastChar.line, character: lastChar.character + 1 } };
}
