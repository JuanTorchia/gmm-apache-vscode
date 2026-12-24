/** An escape, a bracket expression, a `(?` group opener or a possessive quantifier. */
const REGEX_TOKEN = /\\[^]|\[\^?\]?(?:\\[^]|\[:\w+:\]|[^\]\\])*\]|\(\?(?:<[=!]|P[=>]|[+-]?\d|[=!>|#(&R])|[*+?}]\+/g;

/** Whether Go's RE2 engine, used by Caddy, can compile a PCRE pattern: it has no lookaround, backreferences or atomic groups. */
export function isRe2Compatible(pattern: string): boolean {
  return (pattern.match(REGEX_TOKEN) ?? []).every((token) => {
    if (token.startsWith('[')) return !/\\[hHRNV]/.test(token);
    return token.startsWith('\\') && !/^\\[1-9ceghkGHKNRVXZ]/.test(token);
  });
}

/** An escape, a bracket expression, a group opener or a possessive quantifier. */
const GROUP_TOKEN = /\\[^]|\[\^?\]?(?:\\[^]|\[:\w+:\]|[^\]\\])*\]|\((?:\?(?:<[=!]|[=!>]))?|\)|[*+?}]\+/g;

/**
 * Drop lookaround, atomic groups and possessive quantifiers. They only reject matches, so the result
 * matches everything `pattern` matches and possibly more. Undefined when that does not make sense of it.
 */
export function widenRegex(pattern: string): string | undefined {
  let result = '';
  let position = 0;
  let skippedDepth = 0;
  const groups: boolean[] = [];
  for (const match of pattern.matchAll(GROUP_TOKEN)) {
    const [token] = match;
    if (skippedDepth === 0) result += pattern.slice(position, match.index);
    position = match.index + token.length;
    if (token === ')') {
      const skipped = groups.pop();
      if (skipped === undefined) return undefined;
      if (!skipped) {
        if (skippedDepth === 0) result += token;
        continue;
      }
      skippedDepth -= 1;
      if (/[*+?{]/.test(pattern[position] ?? '')) return undefined;
    } else if (token.startsWith('(')) {
      const lookaround = /[=!]$/.test(token);
      groups.push(lookaround);
      if (lookaround) skippedDepth += 1;
      else if (skippedDepth === 0) result += token === '(?>' ? '(?:' : token;
    } else if (skippedDepth === 0) {
      result += /^[*+?}]\+$/.test(token) ? token[0] : token;
    }
  }
  return groups.length > 0 ? undefined : result + pattern.slice(position);
}
