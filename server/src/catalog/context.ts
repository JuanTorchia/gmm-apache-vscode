import { ApacheDocument, Directive } from '../parser/ast';
import { Catalog, DirectiveInfo } from './catalog';

/** Where a directive sits, in the vocabulary of the httpd docs' "Context:" lines. */
export interface DirectiveContext {
  /**
   * Context names the position satisfies: `server config`, `virtual host`,
   * `directory`, `.htaccess`, `proxy section`. Empty means unknown: the top level
   * of a file included from somewhere else.
   */
  readonly names: readonly string[];
  /** Inside a section whose body is not checked (`<Macro>`, third-party sections). */
  readonly opaque: boolean;
  /** The nearest enclosing section that sets the context (not `<IfModule>` and friends). */
  readonly section?: Directive;
}

/** Conditional and grouping sections: their body has the context of the section itself. */
export const TRANSPARENT_SECTIONS: ReadonlySet<string> = new Set([
  'ifmodule', 'ifdefine', 'ifversion', 'iffile', 'ifdirective', 'ifsection',
  'limit', 'limitexcept', 'requireall', 'requireany', 'requirenone', 'mdomainset', 'mdomain',
]);

/** Sections whose body is per-directory configuration. */
export const DIRECTORY_SECTIONS: ReadonlySet<string> = new Set([
  'directory', 'directorymatch', 'files', 'filesmatch', 'location', 'locationmatch',
  'if', 'elseif', 'else', 'authnprovideralias', 'authzprovideralias',
]);

const PROXY_SECTIONS: ReadonlySet<string> = new Set(['proxy', 'proxymatch']);

const SERVER: DirectiveContext = { names: ['server config'], opaque: false };
const UNKNOWN: DirectiveContext = { names: [], opaque: false };
const HTACCESS: DirectiveContext = { names: ['.htaccess'], opaque: false };
const OPAQUE: DirectiveContext = { names: [], opaque: true };

/** Resolves directive contexts for one document. */
export class ContextResolver {
  private readonly cache = new Map<Directive | undefined, DirectiveContext>();
  private readonly topLevel: DirectiveContext;

  constructor(catalog: Catalog, document: ApacheDocument) {
    this.topLevel = document.htaccess ? HTACCESS : isServerLevelFile(catalog, document) ? SERVER : UNKNOWN;
  }

  /** True when the file's top level could be included anywhere (no server-only directive pins it). */
  get isFragment(): boolean {
    return this.topLevel.names.length === 0;
  }

  /** Context that a directive is written in. */
  contextOf(directive: Directive): DirectiveContext {
    return this.contextInside(directive.parent);
  }

  /** Context of the body of a section (or the top level for undefined). */
  contextInside(section: Directive | undefined): DirectiveContext {
    const cached = this.cache.get(section);
    if (cached) return cached;
    const context = section ? this.childContext(this.contextInside(section.parent), section) : this.topLevel;
    this.cache.set(section, context);
    return context;
  }

  private childContext(parent: DirectiveContext, section: Directive): DirectiveContext {
    if (parent.opaque) return OPAQUE;
    if (TRANSPARENT_SECTIONS.has(section.key)) return parent;
    if (parent.names.includes('.htaccess')) {
      // Sections inside .htaccess still only accept .htaccess directives.
      return DIRECTORY_SECTIONS.has(section.key) ? { names: ['.htaccess'], opaque: false, section } : OPAQUE;
    }
    if (section.key === 'virtualhost') return { names: ['virtual host'], opaque: false, section };
    if (DIRECTORY_SECTIONS.has(section.key)) return { names: ['directory'], opaque: false, section };
    if (PROXY_SECTIONS.has(section.key)) return { names: ['directory', 'proxy section'], opaque: false, section };
    return OPAQUE;
  }
}

/** Entries of a directive that Apache accepts in the given context. */
export function allowedInContext(entries: readonly DirectiveInfo[], context: DirectiveContext): DirectiveInfo[] {
  if (context.names.length === 0) return entries.filter((entry) => !isHtaccessOnly(entry));
  return entries.filter((entry) => entry.accepted.some((name) => context.names.includes(name)));
}

function isHtaccessOnly(entry: DirectiveInfo): boolean {
  return entry.accepted.length === 1 && entry.accepted[0] === '.htaccess';
}

/**
 * A file is read at server level when it has a directive (or section) that
 * Apache only accepts there, such as `Listen`, `LoadModule` or `<VirtualHost>`.
 * Other files may be included inside a `<VirtualHost>` or `<Directory>`.
 */
function isServerLevelFile(catalog: Catalog, document: ApacheDocument): boolean {
  const visit = (directives: readonly Directive[]): boolean =>
    directives.some((directive) => {
      if (directive.block && TRANSPARENT_SECTIONS.has(directive.key)) return visit(directive.block.children);
      const entries = catalog.get(directive.name);
      return entries.length > 0 && entries.every((entry) => entry.accepted.length === 1 && entry.accepted[0] === 'server config');
    });
  return visit(document.directives);
}
