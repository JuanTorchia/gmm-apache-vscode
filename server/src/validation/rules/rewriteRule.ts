import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { DIRECTORY_SECTIONS, TRANSPARENT_SECTIONS } from '../../catalog/context';
import { Directive, Token } from '../../parser/ast';
import { startsComment, walkDirectives } from '../../parser/parser';
import { findFlag, REWRITE_COND_FLAGS, REWRITE_RULE_FLAGS, RewriteFlag, splitFlags } from '../../rewrite/flags';
import { regexError } from '../../rewrite/regex';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

/** Status codes httpd knows (`ap_index_of_response`); any other `R=` code is rejected at startup. */
const KNOWN_STATUS = new Set([
  100, 101, 102, 103, 200, 201, 202, 203, 204, 205, 206, 207, 208, 226, 300, 301, 302, 303, 304, 305, 306, 307, 308,
  400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 421, 422, 423, 424,
  425, 426, 428, 429, 431, 451, 500, 501, 502, 503, 504, 505, 506, 507, 508, 510, 511,
]);

const CONDITION_TESTS = /^(?:-[fsdxhLlUF]|-(?:lt|le|gt|ge|eq|ne).+|[<>=].*)$/;

/**
 * mod_rewrite checks: argument lines and flags rejected by `apachectl -t`,
 * patterns that do not compile, `^/` patterns that can never match in
 * per-directory context, and conditions not followed by any rule.
 */
export const rewriteRule: Rule = (context) => {
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(context.document.directives)) {
    if (context.contexts.contextOf(directive).opaque) continue;
    if (directive.key === 'rewriterule') diagnostics.push(...checkRewriteRule(context, directive));
    else if (directive.key === 'rewritecond') diagnostics.push(...checkRewriteCond(directive));
  }
  diagnostics.push(...danglingConditions(context));
  return diagnostics;
};

function checkRewriteRule(context: RuleContext, directive: Directive): Diagnostic[] {
  const { args } = directive;
  if (hasBadArguments(args)) return [badArguments(directive, 'Pattern Substitution [flags]')];
  const diagnostics = flagProblems(args[2], REWRITE_RULE_FLAGS, 'RewriteRule');
  const pattern = args[0];
  diagnostics.push(...patternProblems(pattern, 'RewriteRule'));
  if (/^\^\/(?![?*])/.test(pattern.value) && isPerDirectory(context, directive)) {
    diagnostics.push(
      diagnostic(
        pattern.range,
        'In .htaccess and <Directory> context the path a RewriteRule sees has no leading slash, so a pattern starting with "^/" never matches. Use "^" (or "^/?" to also work at server level).',
        Codes.rewriteLeadingSlash,
        DiagnosticSeverity.Warning
      )
    );
  }
  return diagnostics;
}

function checkRewriteCond(directive: Directive): Diagnostic[] {
  const { args } = directive;
  if (hasBadArguments(args)) return [badArguments(directive, 'TestString CondPattern [flags]')];
  const diagnostics = flagProblems(args[2], REWRITE_COND_FLAGS, 'RewriteCond');
  const testString = args[0].value;
  const pattern = args[1];
  const body = pattern.value.replace(/^!/, '');
  if (testString.toLowerCase() !== 'expr' && !CONDITION_TESTS.test(body)) diagnostics.push(...patternProblems(pattern, 'RewriteCond'));
  return diagnostics;
}

/** mod_rewrite reads three words and ignores the rest, so a comment may follow the flags, but not take their place. */
function hasBadArguments(args: readonly Token[]): boolean {
  return args.length < 2 || (args.length > 3 && !startsComment(args[3]));
}

function badArguments(directive: Directive, syntax: string): Diagnostic {
  return diagnostic(
    directive.nameToken.range,
    `${directive.name}: bad argument line, expected ${syntax} (got ${directive.args.length} argument${directive.args.length === 1 ? '' : 's'}). Quote arguments that contain spaces.`,
    Codes.argumentCount
  );
}

function patternProblems(pattern: Token, name: string): Diagnostic[] {
  const source = pattern.value.replace(/^!/, '');
  if (source.includes('${')) return [];
  const error = regexError(source);
  return error ? [diagnostic(pattern.range, `${name}: cannot compile regular expression: ${error}.`, Codes.rewriteRegex)] : [];
}

function flagProblems(token: Token | undefined, flags: readonly RewriteFlag[], name: string): Diagnostic[] {
  if (!token || token.value.includes('${')) return [];
  const entries = splitFlags(token.value);
  if (!entries) return [diagnostic(token.range, `${name}: bad flag delimiters. Flags are written in square brackets, e.g. [L] or [R=301,L].`, Codes.rewriteFlag)];
  const diagnostics: Diagnostic[] = [];
  for (const entry of entries) {
    const range = subRange(token, entry.offset, entry.length);
    const flag = findFlag(flags, entry.key);
    if (!flag) {
      const known = flags.map((f) => f.name).join(', ');
      diagnostics.push(diagnostic(range, `${name}: unknown flag '${entry.key}'. Known flags: ${known}.`, Codes.rewriteFlag));
      continue;
    }
    if (flag.value === 'required' && flag.name === 'BNE' && !entry.value) {
      diagnostics.push(diagnostic(range, `${name}: flag 'BNE' wants a list of characters (i.e. [BNE=...]).`, Codes.rewriteFlag));
    }
    if (flag.name === 'R' && entry.value && /^\d/.test(entry.value) && !KNOWN_STATUS.has(Number.parseInt(entry.value, 10))) {
      diagnostics.push(diagnostic(range, `${name}: invalid HTTP response code '${entry.value}' for flag 'R'.`, Codes.rewriteFlag));
    }
  }
  return diagnostics;
}

/** Range of `length` characters at `offset` inside a token written on one line. */
function subRange(token: Token, offset: number, length: number): Range {
  const { start, end } = token.range;
  if (start.line !== end.line) return token.range;
  const base = start.character + (token.quoted ? 1 : 0);
  return { start: { line: start.line, character: base + offset }, end: { line: start.line, character: base + offset + length } };
}

function isPerDirectory(context: RuleContext, directive: Directive): boolean {
  const where = context.contexts.contextOf(directive);
  if (where.names.includes('.htaccess')) return true;
  return where.section !== undefined && DIRECTORY_SECTIONS.has(where.section.key) && where.section.key.startsWith('directory');
}

/** A RewriteCond applies to the next RewriteRule of the same configuration scope; without one it is dropped. */
function danglingConditions(context: RuleContext): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const scopes: (readonly Directive[])[] = [context.document.directives];
  for (const directive of walkDirectives(context.document.directives)) {
    if (directive.block && !TRANSPARENT_SECTIONS.has(directive.key) && !context.contexts.contextInside(directive).opaque) {
      scopes.push(directive.block.children);
    }
  }
  for (const scope of scopes) {
    const sequence = flatten(scope);
    sequence.forEach((directive, index) => {
      if (directive.key !== 'rewritecond') return;
      const rest = sequence.slice(index + 1);
      if (rest.some((d) => d.key === 'rewriterule' || d.key === 'include' || d.key === 'includeoptional')) return;
      diagnostics.push(
        diagnostic(directive.nameToken.range, 'This RewriteCond is not followed by a RewriteRule in the same context, so it is ignored.', Codes.rewriteDanglingCond, DiagnosticSeverity.Warning)
      );
    });
  }
  return diagnostics;
}

/** Directives of a scope in order, with `<IfModule>` and other transparent sections expanded. */
function flatten(directives: readonly Directive[]): Directive[] {
  return directives.flatMap((directive) =>
    directive.block && TRANSPARENT_SECTIONS.has(directive.key) ? flatten(directive.block.children) : directive.block ? [] : [directive]
  );
}
