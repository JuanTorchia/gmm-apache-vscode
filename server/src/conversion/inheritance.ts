import { Directive } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

/** The directives outside every <VirtualHost> that one VirtualHost inherits, in the order the targets need them. */
export interface Inherited {
  /** Every global directive outside a section, whether or not the site inherits it. */
  readonly all: readonly Directive[];
  readonly settings: readonly Directive[];
  /** Apache tries the redirects of the VirtualHost first. */
  readonly redirects: readonly Directive[];
  readonly rewrites: readonly Directive[];
  /** RewriteOptions InheritBefore: the global rules run before those of the site. */
  readonly rewritesFirst: boolean;
  /** The <IfModule> sections around them. */
  readonly moduleSections: readonly Directive[];
  /** Directives the VirtualHost replaces, so they do not apply to it. */
  readonly replaced: readonly Directive[];
  /** Rewrite directives Apache leaves out of the VirtualHost. */
  readonly notInherited: readonly Directive[];
}

export interface HeaderRule {
  /** Apache keeps the `always` headers apart and sends both when a name is in the two lists. */
  readonly always: boolean;
  readonly action: string;
  readonly name: string;
  readonly value: string;
  /** Set for a rule that only applies to some requests, or whose value is computed. */
  readonly conditional: boolean;
}

const REWRITE_KEYS = ['rewriterule', 'rewritecond'];

export function inheritedDirectives(global: readonly Directive[], site: readonly Directive[]): Inherited {
  const all = withoutModuleSections(global).filter((directive) => directive.key !== 'virtualhost');
  const own = withoutModuleSections(site);
  const replaced = all.filter((directive) => isReplaced(directive, own));
  const inEffect = all.filter((directive) => !replaced.includes(directive));
  const isRedirect = ({ key }: Directive): boolean => key === 'redirect' || key === 'redirectmatch';
  const isRewrite = ({ key }: Directive): boolean => REWRITE_KEYS.includes(key);
  const rewrites = inEffect.filter(isRewrite);
  // Apache skips mod_rewrite in a VirtualHost without any directive of its own for it.
  const order = [...walkDirectives(site)].some(({ key }) => key.startsWith('rewrite')) ? rewriteInheritance(all, own) : undefined;
  return {
    all,
    settings: inEffect.filter((directive) => !isRedirect(directive) && !isRewrite(directive)),
    redirects: inEffect.filter(isRedirect),
    rewrites: order ? rewrites : [],
    rewritesFirst: order === 'before',
    moduleSections: moduleSections(global),
    replaced,
    notInherited: order ? [] : rewrites,
  };
}

/** Splice in the content of <IfModule>, whose directives are converted wherever they are. */
export function withoutModuleSections(directives: readonly Directive[]): Directive[] {
  return directives.flatMap((directive) => directive.key === 'ifmodule' && directive.block ? withoutModuleSections(directive.block.children) : [directive]);
}

function moduleSections(directives: readonly Directive[]): Directive[] {
  return directives.flatMap((directive) => directive.key === 'ifmodule' && directive.block ? [directive, ...moduleSections(directive.block.children)] : []);
}

/** Every directive outside the <VirtualHost> sections, also those inside other sections. */
export function* outsideVirtualHosts(directives: readonly Directive[]): Generator<Directive> {
  for (const directive of directives) {
    if (directive.key === 'virtualhost') continue;
    yield directive;
    if (directive.block) yield* outsideVirtualHosts(directive.block.children);
  }
}

export function headerRule(directive: Directive): HeaderRule | undefined {
  if (directive.key !== 'header') return undefined;
  const args = directive.args.map((arg) => arg.value);
  const table = /^(?:always|onsuccess)$/i.test(args[0] ?? '') ? args.shift()!.toLowerCase() : 'onsuccess';
  const [action, name, ...values] = args;
  if (!action || !name) return undefined;
  return {
    always: table === 'always',
    action: action.toLowerCase(),
    name,
    value: values.join(' '),
    conditional: values.some((value) => /^(?:env=|expr=|early$)/i.test(value)) || /%[^%]/.test(values.join(' ').replaceAll('%%', '')),
  };
}

/** The Header directives a later one for the same name makes void. */
export function voidHeaders(directives: readonly Directive[]): Directive[] {
  return directives.filter((directive, index) => {
    const rule = headerRule(directive);
    return rule && directives.slice(index + 1).some((later) => {
      const next = headerRule(later);
      return next && !next.conditional && ['set', 'unset'].includes(next.action) && sameHeader(rule, next);
    });
  });
}

export function sameHeader(a: HeaderRule, b: HeaderRule): boolean {
  return a.always === b.always && a.name.toLowerCase() === b.name.toLowerCase();
}

function isReplaced(directive: Directive, own: readonly Directive[]): boolean {
  const same = own.filter(({ key }) => key === directive.key);
  const first = (item: Directive): string | undefined => item.args[0]?.value.toLowerCase();
  switch (directive.key) {
    case 'directoryindex':
    case 'expiresactive':
    case 'expiresdefault':
    case 'rewriteengine':
      return same.length > 0;
    case 'errordocument':
      return same.some((item) => first(item) === first(directive));
    case 'expiresbytype':
      return same.some((item) => first(item) === first(directive)) || own.some((item) => item.key === 'expiresactive' && first(item) === 'off');
    case 'options':
      // Options without a sign replace the inherited ones; `+` and `-` change them.
      return same.some((item) => item.args.some(({ value }) => !/^[+-]/.test(value) || /^.indexes$/i.test(value)));
    default:
      return false;
  }
}

/** Where the rewrite rules of the main server run in a VirtualHost, or undefined when Apache does not use them there. */
function rewriteInheritance(global: readonly Directive[], own: readonly Directive[]): 'before' | 'after' | undefined {
  const engine = [...global, ...own].filter(({ key }) => key === 'rewriteengine').at(-1);
  if (engine?.args[0]?.value.toLowerCase() !== 'on') return undefined;
  const options = (directives: readonly Directive[]): string[] =>
    directives.filter(({ key }) => key === 'rewriteoptions').flatMap(({ args }) => args.map(({ value }) => value.toLowerCase()));
  const site = options(own);
  const down = site.includes('ignoreinherit') ? [] : options(global);
  if (site.includes('inherit') || down.includes('inheritdown')) return 'after';
  return site.includes('inheritbefore') || down.includes('inheritdownbefore') ? 'before' : undefined;
}
