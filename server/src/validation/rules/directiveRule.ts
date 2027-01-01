import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { Arity, DirectiveInfo } from '../../catalog/catalog';
import { allowedInContext, DirectiveContext } from '../../catalog/context';
import { Directive } from '../../parser/ast';
import { startsComment, walkDirectives } from '../../parser/parser';
import { fcgidCurrentName, isInsideThirdPartyIfModule, isThirdPartyDirective } from '../thirdParty';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

/** Directives that `core` only accepts in a `<Directory>` written without a regular expression. */
const PLAIN_DIRECTORY_ONLY = new Set(['allowoverride', 'allowoverridelist']);

/**
 * Checks every directive against the catalog the way `apachectl -t` does:
 * known name, allowed in this context (and in `.htaccess` by the AllowOverride
 * classes in effect), section or plain directive, and argument count.
 */
export const directiveRule: Rule = (context) => {
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(context.document.directives)) {
    const where = context.contexts.contextOf(directive);
    if (where.opaque) continue;
    const found = checkDirective(context, directive, where);
    if (found) diagnostics.push(found);
  }
  return diagnostics;
};

function checkDirective(context: RuleContext, directive: Directive, where: DirectiveContext): Diagnostic | undefined {
  const { catalog, options } = context;
  const range = directive.nameToken.range;
  const label = directive.block ? `<${directive.name}>` : directive.name;
  const entries = catalog.get(directive.name);

  if (entries.length === 0) {
    if (options.ignoredDirectives.some((name) => name.toLowerCase() === directive.key)) return undefined;
    const fcgidName = fcgidCurrentName(directive.name);
    if (fcgidName) {
      return diagnostic(
        range,
        `${directive.name} is the old mod_fcgid name of ${fcgidName}. Both work; ${fcgidName} is the documented one.`,
        Codes.fcgidLegacyName,
        DiagnosticSeverity.Hint
      );
    }
    if (!options.unknownDirectives || isThirdPartyDirective(directive.name)) return undefined;
    if (isInsideThirdPartyIfModule(directive, catalog)) return undefined;
    return diagnostic(
      range,
      `Unknown directive "${label}". It is not part of Apache httpd or its official modules; if it comes from a third-party module, add it to "apache.validate.ignoredDirectives".`,
      Codes.unknownDirective,
      DiagnosticSeverity.Warning
    );
  }

  const section = entries.some((entry) => entry.section);
  if (section !== Boolean(directive.block)) {
    const message = section
      ? `${entries[0].name} is a section: write <${entries[0].name} …> … </${entries[0].name}>.`
      : `${entries[0].name} is not a section: write it as a plain directive, without < >.`;
    return diagnostic(range, message, Codes.wrongSectionSyntax);
  }

  const allowed = allowedInContext(entries, where);
  if (allowed.length === 0) {
    const message = where.names.includes('.htaccess')
      ? `${label} is not allowed in .htaccess files. Allowed in: ${describeContexts(entries)}.`
      : `${label} is not allowed here (${describeContext(where)}). Allowed in: ${describeContexts(entries)}.`;
    return diagnostic(range, message, Codes.notAllowedHere);
  }

  if (PLAIN_DIRECTORY_ONLY.has(directive.key) && !isPlainDirectory(where.section)) {
    return diagnostic(
      range,
      `Useless use of ${label}: it only works in a <Directory> section without a regular expression, not ${describeContext(where)}, so Apache ignores it.`,
      Codes.notAllowedHere,
      DiagnosticSeverity.Warning
    );
  }

  if (where.names.includes('.htaccess')) {
    const overrideProblem = checkOverride(context, directive, allowed);
    if (overrideProblem) return overrideProblem;
  }

  return checkArguments(directive, allowed);
}

function checkOverride(context: RuleContext, directive: Directive, entries: readonly DirectiveInfo[]): Diagnostic | undefined {
  const granted = context.options.allowOverride.map((name) => name.toLowerCase());
  if (granted.length === 0 || granted.includes('all') || granted.includes('none')) return undefined;
  const required = entries.flatMap((entry) => entry.overrides);
  if (required.length === 0 || required.some((name) => granted.includes(name.toLowerCase()))) return undefined;
  return diagnostic(
    directive.nameToken.range,
    `${directive.name} needs "AllowOverride ${required.join(' or ')}", but "apache.htaccess.allowOverride" only grants ${context.options.allowOverride.join(', ')}. Apache answers 500 Internal Server Error for this .htaccess.`,
    Codes.overrideNotAllowed
  );
}

function checkArguments(directive: Directive, entries: readonly DirectiveInfo[]): Diagnostic | undefined {
  // `${VAR}` is replaced before the line is split, so it may stand for several words.
  if (directive.args.some((arg) => arg.value.includes('${'))) return undefined;
  const arities = entries.map((entry) => entry.arity);
  if (arities.some((arity) => arity === undefined)) return undefined;
  const arity = combine(arities as Arity[]);
  const flag = entries.every((entry) => entry.flag);
  // httpd reads the first word of an On/Off directive (AP_INIT_FLAG) and ignores the rest of the line.
  const count = flag && directive.args[1] && startsComment(directive.args[1]) ? 1 : directive.args.length;
  const range = directive.nameToken.range;
  if (count < arity.min || (arity.max !== undefined && count > arity.max)) {
    const comment = directive.args.findIndex(startsComment);
    const hint = comment >= 0 && count > (arity.max ?? Infinity) ? ' Apache has no trailing comments here: "#" and the words after it are arguments. Move the comment to its own line.' : '';
    return diagnostic(
      range,
      `${directive.name} takes ${describeArity(arity)}, got ${count}.${hint} Syntax: ${entries[0].syntax}`,
      Codes.argumentCount
    );
  }
  if (flag && count === 1 && !/^(?:on|off)$/i.test(directive.args[0].value)) {
    return diagnostic(directive.args[0].range, `${directive.name} must be On or Off.`, Codes.invalidFlag);
  }
  return undefined;
}

function isPlainDirectory(section: Directive | undefined): boolean {
  return section?.key === 'directory' && section.args[0]?.value !== '~';
}

function combine(arities: readonly Arity[]): Arity {
  const max = arities.some((arity) => arity.max === undefined) ? undefined : Math.max(...arities.map((arity) => arity.max!));
  return { min: Math.min(...arities.map((arity) => arity.min)), ...(max === undefined ? {} : { max }) };
}

function describeArity({ min, max }: Arity): string {
  const plural = (n: number): string => `${n} argument${n === 1 ? '' : 's'}`;
  if (max === undefined) return `at least ${plural(min)}`;
  if (min === max) return min === 0 ? 'no arguments' : `exactly ${plural(min)}`;
  return `${min} to ${max} arguments`;
}

function describeContext(where: DirectiveContext): string {
  if (where.section) return `inside <${where.section.name}>`;
  if (where.names.includes('server config')) return 'at server level';
  return where.names.join(', ');
}

function describeContexts(entries: readonly DirectiveInfo[]): string {
  return [...new Set(entries.flatMap((entry) => entry.contexts))].join(', ');
}
