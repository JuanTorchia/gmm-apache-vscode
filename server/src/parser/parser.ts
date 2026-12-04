import { Range } from 'vscode-languageserver-types';
import { ApacheDocument, Comment, Directive, ParseError, Token } from './ast';
import { LogicalLine, splitLines } from './lines';

interface MutableDirective {
  name: string;
  key: string;
  nameToken: Token;
  args: Token[];
  range: Range;
  block?: MutableBlock;
  parent?: MutableDirective;
}

interface MutableBlock {
  children: MutableDirective[];
  openRange: Range;
  closeRange?: Range;
}

/** True for file names Apache reads as per-directory configuration (`AccessFileName`). */
export function isHtaccessUri(uri: string): boolean {
  const name = decodeURIComponent(uri.split(/[/\\]/).pop() ?? '').toLowerCase();
  return name === '.htaccess' || name === 'htaccess' || name.endsWith('.htaccess');
}

/**
 * Builds a fault-tolerant AST from Apache configuration text. Structural problems
 * (unclosed or mismatched sections, a section tag without `>`) are collected as
 * parse errors and the rest of the file is still parsed.
 */
export function parseApache(text: string, uri: string, htaccess = isHtaccessUri(uri)): ApacheDocument {
  const root: MutableDirective[] = [];
  const comments: Comment[] = [];
  const errors: ParseError[] = [];
  const stack: MutableDirective[] = [];
  const children = (): MutableDirective[] => stack[stack.length - 1]?.block?.children ?? root;

  for (const line of splitLines(text)) {
    if (line.comment) {
      comments.push({ text: line.text, range: line.range });
      continue;
    }
    if (line.unterminatedQuote) errors.push({ message: 'Unterminated quoted string: the closing quote is missing.', range: line.unterminatedQuote });
    const [first, ...rest] = line.words;
    if (first.text.startsWith('</')) {
      closeSection(line, first, stack, errors);
      continue;
    }
    if (first.text.startsWith('<') && first.text.length > 1 && !first.quoted) {
      const directive = openSection(line, first, rest, stack[stack.length - 1], errors);
      children().push(directive);
      stack.push(directive);
      continue;
    }
    children().push({
      name: first.value,
      key: first.value.toLowerCase(),
      nameToken: first,
      args: rest,
      range: line.range,
      parent: stack[stack.length - 1],
    });
  }

  const endOfFile = endPosition(text);
  for (const open of stack) {
    errors.push({ message: `<${open.name}> was not closed: missing </${open.name}>.`, range: open.nameToken.range });
    open.range = { start: open.range.start, end: endOfFile };
  }
  return { uri, directives: root, comments, errors, lineCount: text.split('\n').length, htaccess };
}

function openSection(line: LogicalLine, first: Token, rest: Token[], parent: MutableDirective | undefined, errors: ParseError[]): MutableDirective {
  let name = first.value.slice(1);
  let args = rest;
  let closed = false;
  if (name.endsWith('>')) {
    name = name.slice(0, -1);
    closed = true;
    args = [];
    if (rest.length > 0) errors.push({ message: `Unexpected text after <${name}>.`, range: spanOf(rest) });
  } else if (rest.length > 0) {
    const last = rest[rest.length - 1];
    if (!last.quoted && last.text.endsWith('>')) {
      closed = true;
      const trimmed = last.text.slice(0, -1);
      const end = { line: last.range.end.line, character: last.range.end.character - 1 };
      args = trimmed ? [...rest.slice(0, -1), { text: trimmed, value: trimmed, quoted: false, range: { start: last.range.start, end } }] : rest.slice(0, -1);
    }
  }
  if (!closed) errors.push({ message: `<${name}> directive missing closing '>'.`, range: line.range });
  const end = { line: first.range.start.line, character: first.range.start.character + 1 + name.length };
  const nameToken: Token = { text: first.text.slice(0, name.length + 1), value: name, quoted: false, range: { start: first.range.start, end } };
  return {
    name,
    key: name.toLowerCase(),
    nameToken,
    args,
    range: line.range,
    block: { children: [], openRange: line.range },
    parent,
  };
}

function closeSection(line: LogicalLine, first: Token, stack: MutableDirective[], errors: ParseError[]): void {
  const name = first.value.slice(2).replace(/>$/, '');
  const key = name.toLowerCase();
  if (!first.value.endsWith('>')) errors.push({ message: `</${name}> directive missing closing '>'.`, range: line.range });
  const open = stack[stack.length - 1];
  if (open?.key === key) {
    stack.pop();
    finish(open, line.range);
    return;
  }
  const depth = stack.map((directive) => directive.key).lastIndexOf(key);
  if (!open) {
    errors.push({ message: `</${name}> without matching <${name}> section.`, range: line.range });
    return;
  }
  if (depth === -1) {
    errors.push({ message: `Expected </${open.name}> but saw </${name}>.`, range: line.range });
    return;
  }
  errors.push({ message: `Expected </${open.name}> but saw </${name}>.`, range: line.range });
  while (stack.length > depth + 1) {
    const unclosed = stack.pop()!;
    errors.push({ message: `<${unclosed.name}> was not closed: missing </${unclosed.name}>.`, range: unclosed.nameToken.range });
    unclosed.range = { start: unclosed.range.start, end: line.range.start };
  }
  finish(stack.pop()!, line.range);
}

function finish(open: MutableDirective, close: Range): void {
  open.block!.closeRange = close;
  open.range = { start: open.range.start, end: close.end };
}

function spanOf(tokens: readonly Token[]): Range {
  return { start: tokens[0].range.start, end: tokens[tokens.length - 1].range.end };
}

function endPosition(text: string): Range['end'] {
  const lines = text.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].replace(/\r$/, '').length };
}

/** Depth-first walk over every directive of a document, parents before children. */
export function* walkDirectives(directives: readonly Directive[]): Generator<Directive> {
  for (const directive of directives) {
    yield directive;
    if (directive.block) yield* walkDirectives(directive.block.children);
  }
}

/** The innermost directive (section or simple) whose range contains the position. */
export function directiveAt(directives: readonly Directive[], line: number, character: number): Directive | undefined {
  for (const directive of directives) {
    if (!contains(directive.range, line, character)) continue;
    if (directive.block) {
      const inner = directiveAt(directive.block.children, line, character);
      if (inner) return inner;
    }
    return directive;
  }
  return undefined;
}

export function contains(range: Range, line: number, character: number): boolean {
  if (line < range.start.line || line > range.end.line) return false;
  if (line === range.start.line && character < range.start.character) return false;
  if (line === range.end.line && character > range.end.character) return false;
  return true;
}
