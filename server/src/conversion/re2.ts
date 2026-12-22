/** An escape, a bracket expression, a `(?` group opener or a possessive quantifier. */
const REGEX_TOKEN = /\\[^]|\[\^?\]?(?:\\[^]|\[:\w+:\]|[^\]\\])*\]|\(\?(?:<[=!]|P[=>]|[+-]?\d|[=!>|#(&R])|[*+?}]\+/g;

/** Whether Go's RE2 engine, used by Caddy, can compile a PCRE pattern: it has no lookaround, backreferences or atomic groups. */
export function isRe2Compatible(pattern: string): boolean {
  return (pattern.match(REGEX_TOKEN) ?? []).every((token) => {
    if (token.startsWith('[')) return !/\\[hHRNV]/.test(token);
    return token.startsWith('\\') && !/^\\[1-9ceghkGHKNRVXZ]/.test(token);
  });
}
