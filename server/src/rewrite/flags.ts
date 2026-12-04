const FLAGS_URL = 'https://httpd.apache.org/docs/2.4/rewrite/flags.html';

/** One mod_rewrite flag, with every spelling `cmd_rewriterule_setflag` accepts. */
export interface RewriteFlag {
  /** Short form used in completion, e.g. `R`. */
  readonly name: string;
  /** Every accepted spelling, lowercase. */
  readonly aliases: readonly string[];
  /** `=value` is required (`required`), accepted (`optional`) or ignored (`none`). */
  readonly value: 'required' | 'optional' | 'none';
  /** Placeholder shown in completion and hover, e.g. `code`. */
  readonly valueHint?: string;
  readonly summary: string;
  readonly anchor: string;
}

export const REWRITE_RULE_FLAGS: readonly RewriteFlag[] = [
  { name: 'B', aliases: ['b', 'backrefescaping'], value: 'optional', valueHint: 'chars', summary: 'Escape non-alphanumeric characters in backreferences before applying the substitution (only the listed ones when a value is given).', anchor: 'flag_b' },
  { name: 'BCTLS', aliases: ['bctls'], value: 'none', summary: 'Like B, but only escape control characters and spaces.', anchor: 'flag_bctls' },
  { name: 'BNE', aliases: ['bne'], value: 'required', valueHint: 'chars', summary: 'Characters that B and BCTLS must not escape.', anchor: 'flag_bne' },
  { name: 'BNP', aliases: ['bnp', 'backrefnoplus'], value: 'none', summary: 'Escape spaces in backreferences as %20 instead of +.', anchor: 'flag_bnp' },
  { name: 'C', aliases: ['c', 'chain'], value: 'none', summary: 'Chain this rule with the next one: if this rule does not match, the chained rules are skipped.', anchor: 'flag_c' },
  { name: 'CO', aliases: ['co', 'cookie'], value: 'required', valueHint: 'name:value:domain[:lifetime[:path[:secure[:httponly[:samesite]]]]]', summary: 'Set a cookie in the response.', anchor: 'flag_co' },
  { name: 'DPI', aliases: ['d', 'dpi', 'discardpath'], value: 'none', summary: 'Discard the PATH_INFO portion of the rewritten URI.', anchor: 'flag_dpi' },
  { name: 'E', aliases: ['e', 'env'], value: 'required', valueHint: '[!]VAR[:VAL]', summary: 'Set (or unset with !) an environment variable.', anchor: 'flag_e' },
  { name: 'END', aliases: ['end'], value: 'none', summary: 'Stop the rewriting process immediately, and do not start another round in per-directory context.', anchor: 'flag_end' },
  { name: 'F', aliases: ['f', 'forbidden'], value: 'none', summary: 'Return 403 Forbidden. The substitution is ignored (use "-").', anchor: 'flag_f' },
  { name: 'G', aliases: ['g', 'gone'], value: 'none', summary: 'Return 410 Gone. The substitution is ignored (use "-").', anchor: 'flag_g' },
  { name: 'H', aliases: ['h', 'handler'], value: 'required', valueHint: 'handler', summary: 'Force the request to be handled by the given handler.', anchor: 'flag_h' },
  { name: 'L', aliases: ['l', 'last'], value: 'none', summary: 'Stop processing the rule set. In per-directory context (.htaccess, <Directory>) the rewritten request starts a new round; use END to stop for good.', anchor: 'flag_l' },
  { name: 'N', aliases: ['n', 'next'], value: 'optional', valueHint: 'limit', summary: 'Re-run the rule set from the start with the rewritten URL (at most 10000 rounds, or the given limit).', anchor: 'flag_n' },
  { name: 'NC', aliases: ['nc', 'nocase'], value: 'none', summary: 'Match the pattern case-insensitively.', anchor: 'flag_nc' },
  { name: 'NE', aliases: ['ne', 'noescape'], value: 'none', summary: 'Do not escape special characters such as & and ? into their hex codes in the result.', anchor: 'flag_ne' },
  { name: 'NS', aliases: ['ns', 'nosubreq'], value: 'none', summary: 'Skip this rule for internal sub-requests.', anchor: 'flag_ns' },
  { name: 'P', aliases: ['p', 'proxy'], value: 'none', summary: 'Hand the substitution to mod_proxy as a proxy request (requires mod_proxy). Prefer ProxyPass when possible.', anchor: 'flag_p' },
  { name: 'PT', aliases: ['pt', 'passthrough'], value: 'none', summary: 'Pass the result back to URL mapping, so Alias, ScriptAlias and Redirect apply to it.', anchor: 'flag_pt' },
  { name: 'QSA', aliases: ['qsa', 'qsappend'], value: 'none', summary: 'Append the original query string to the substitution\'s query string instead of replacing it.', anchor: 'flag_qsa' },
  { name: 'QSD', aliases: ['qsd', 'qsdiscard'], value: 'none', summary: 'Discard the original query string.', anchor: 'flag_qsd' },
  { name: 'QSL', aliases: ['qsl', 'qslast'], value: 'none', summary: 'Split the query string at the last ? of the substitution instead of the first.', anchor: 'flag_qsl' },
  { name: 'R', aliases: ['r', 'redirect'], value: 'optional', valueHint: 'code', summary: 'Send an external redirect (302 by default, or the given 3xx code, permanent, temp or seeother). Usually combined with L.', anchor: 'flag_r' },
  { name: 'S', aliases: ['s', 'skip'], value: 'required', valueHint: 'num', summary: 'Skip the next num rules when this rule matches.', anchor: 'flag_s' },
  { name: 'T', aliases: ['t', 'type'], value: 'required', valueHint: 'mime-type', summary: 'Force the MIME type of the target file.', anchor: 'flag_t' },
  { name: 'UnsafeAllow3F', aliases: ['unsafeallow3f'], value: 'none', summary: 'Allow a substitution that contains an encoded question mark (%3f) to be served (disabled by default since 2.4.60).', anchor: 'flag_unsafe_allow_3f' },
  { name: 'UnsafePrefixStat', aliases: ['unsafeprefixstat'], value: 'none', summary: 'Allow a server-context substitution that starts with a variable or backreference to be treated as a file-system path (disabled by default since 2.4.60).', anchor: 'flag_unsafe_prefix_stat' },
  { name: 'UNC', aliases: ['unc'], value: 'none', summary: 'Keep a leading // in the substitution instead of collapsing it (Windows UNC paths).', anchor: 'flag_unc' },
];

export const REWRITE_COND_FLAGS: readonly RewriteFlag[] = [
  { name: 'NC', aliases: ['nc', 'nocase'], value: 'none', summary: 'Compare case-insensitively.', anchor: 'rewritecond' },
  { name: 'OR', aliases: ['or', 'ornext'], value: 'none', summary: 'Combine with the next condition by a logical OR instead of the implicit AND.', anchor: 'rewritecond' },
  { name: 'NV', aliases: ['nv', 'novary'], value: 'none', summary: 'Do not add the tested HTTP header to the Vary response header.', anchor: 'rewritecond' },
];

export function flagUrl(flag: RewriteFlag, condition: boolean): string {
  return condition ? 'https://httpd.apache.org/docs/2.4/mod/mod_rewrite.html#rewritecond' : `${FLAGS_URL}#${flag.anchor}`;
}

/** A `key[=value]` entry of a `[flags]` argument, with its offset inside the argument text. */
export interface FlagEntry {
  readonly key: string;
  readonly value?: string;
  readonly offset: number;
  readonly length: number;
}

/** Splits `[R=301,L]` the way `cmd_parseflagfield` does. Undefined when the brackets are missing. */
export function splitFlags(text: string): FlagEntry[] | undefined {
  if (!text.startsWith('[') || !text.endsWith(']')) return undefined;
  const entries: FlagEntry[] = [];
  let offset = 1;
  for (const part of text.slice(1, -1).split(',')) {
    const leading = part.length - part.trimStart().length;
    const body = part.trim();
    if (body) {
      const eq = body.indexOf('=');
      entries.push({
        key: eq === -1 ? body : body.slice(0, eq),
        ...(eq === -1 ? {} : { value: body.slice(eq + 1) }),
        offset: offset + leading,
        length: body.length,
      });
    }
    offset += part.length + 1;
  }
  return entries;
}

export function findFlag(flags: readonly RewriteFlag[], key: string): RewriteFlag | undefined {
  const lower = key.toLowerCase();
  return flags.find((flag) => flag.aliases.includes(lower));
}
