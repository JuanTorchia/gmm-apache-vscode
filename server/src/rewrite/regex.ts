/** PCRE syntax that JavaScript regular expressions do not understand, so they cannot be checked here. */
const PCRE_ONLY = /\(\?[a-zA-Z^-]+[):]|\(\?[>|#(R&+]|\(\?P|\(\?\d|\\[AZzGQEhHvVKRXCg]|[*+?}]\+|\\[pP]|\[\[:|\\[xo]\{|\\N|\(\*/;

/**
 * Compile-checks a mod_rewrite pattern. Apache uses PCRE; JavaScript rejects a
 * subset of what PCRE rejects (unbalanced groups and brackets, a quantifier with
 * nothing to repeat, bad ranges), so a JavaScript error is a real error as long
 * as the pattern uses no PCRE-only syntax.
 * @returns The error message, or undefined when the pattern compiles (or cannot be checked).
 */
export function regexError(pattern: string): string | undefined {
  if (PCRE_ONLY.test(pattern)) return undefined;
  try {
    // eslint-disable-next-line security/detect-non-literal-regexp -- compiled only to validate the user's own pattern
    new RegExp(pattern);
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, '');
  }
}
