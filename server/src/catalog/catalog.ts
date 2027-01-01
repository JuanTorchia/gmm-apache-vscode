import catalogJson from '../data/directives.json';

/** httpd release the argument checks are generated from. */
export const HTTPD_VERSION = catalogJson.httpdVersion;

/** Argument count enforced by httpd's command table; `max` undefined means unbounded. */
export interface Arity {
  readonly min: number;
  readonly max?: number;
}

/** One directive as documented on httpd.apache.org. A few names are documented by several modules. */
export interface DirectiveInfo {
  readonly name: string;
  readonly module: string;
  readonly summary: string;
  readonly syntax: string;
  readonly default?: string;
  /** `server config`, `virtual host`, `directory`, `.htaccess`, `proxy section`, as documented. */
  readonly contexts: readonly string[];
  /** Documented contexts plus those httpd's command table also accepts (what `apachectl -t` enforces). */
  readonly accepted: readonly string[];
  /** AllowOverride classes that permit it in `.htaccess` files. */
  readonly overrides: readonly string[];
  readonly status: string;
  readonly compatibility?: string;
  readonly url: string;
  readonly description: string;
  /** `<Name …> … </Name>` container. */
  readonly section: boolean;
  readonly arity?: Arity;
  /** Takes exactly `On` or `Off`. */
  readonly flag: boolean;
  /** Keyword choices when the documented syntax is a single `A|B|C` argument. */
  readonly choices?: readonly string[];
}

interface CatalogEntry {
  name: string;
  module: string;
  summary: string;
  syntax: string;
  default?: string;
  contexts: string[];
  alsoAccepted?: string[];
  override?: string;
  status: string;
  compatibility?: string;
  url: string;
  description: string;
  section?: boolean;
  args?: { min: number; max?: number };
  flag?: boolean;
}

function toInfo(entry: CatalogEntry): DirectiveInfo {
  const { override, args, section, flag, alsoAccepted, ...rest } = entry;
  const choices = flag ? ['On', 'Off'] : syntaxChoices(entry.syntax, entry.name);
  return {
    ...rest,
    accepted: [...entry.contexts, ...(alsoAccepted ?? [])],
    overrides: override ? override.split(/\s*,\s*|\s+or\s+/).filter(Boolean) : [],
    section: section === true,
    flag: flag === true,
    ...(args ? { arity: args } : {}),
    ...(choices ? { choices } : {}),
  };
}

/** `ServerTokens Major|Minor|Min[imal]|Prod[uctOnly]|OS|Full` → its keywords, optional suffixes expanded. */
export function syntaxChoices(syntax: string, name: string): string[] | undefined {
  const body = syntax.trim().slice(name.length).trim().replace(/^\[(.*)\]$/, '$1');
  // eslint-disable-next-line security/detect-unsafe-regex -- runs once per catalog entry on the bundled docs, never on user input
  if (!/^[A-Za-z][\w[\]-]*(?:\|[A-Za-z][\w[\]-]*)+$/.test(body) || /\[[A-Z|]+\]/.test(body)) return undefined;
  const words = body
    .split('|')
    .filter((word) => !PLACEHOLDERS.has(word))
    .map((word) => word.replace(/\[([^\]]*)\]/g, '$1'));
  return words.length > 1 ? words : undefined;
}

/** Words the docs use for a value to fill in rather than a keyword. */
const PLACEHOLDERS = new Set([
  'charset', 'filename', 'pipe', 'URL', 'wildcard', 'file-path', 'directory-path', 'provider-name', 'media-type',
  'custom-string', 'number', 'seconds', 'string', 'name', 'value', 'url', 'type',
]);

/** Read-only index over the directive catalog generated from httpd.apache.org. */
export class Catalog {
  private readonly byKey = new Map<string, DirectiveInfo[]>();
  readonly modules = new Set<string>();

  constructor(entries: readonly CatalogEntry[]) {
    for (const entry of entries) {
      const info = toInfo(entry);
      const key = info.name.toLowerCase();
      const list = this.byKey.get(key) ?? [];
      list.push(info);
      this.byKey.set(key, list);
      for (const module of info.module.split(/\s*,\s*/)) this.modules.add(module.toLowerCase());
    }
  }

  /** Lookup by directive name, ignoring case. */
  get(name: string): readonly DirectiveInfo[] {
    return this.byKey.get(name.toLowerCase()) ?? [];
  }

  has(name: string): boolean {
    return this.byKey.has(name.toLowerCase());
  }

  all(): IterableIterator<DirectiveInfo[]> {
    return this.byKey.values();
  }

  /**
   * True when an `<IfModule>` argument names a module documented here: `mod_rewrite.c`,
   * `rewrite_module`, `mod_rewrite` (and `!`-negated forms).
   */
  isOfficialModule(reference: string): boolean {
    const name = reference.replace(/^!/, '').toLowerCase();
    const base = name.endsWith('.c') ? name.slice(0, -2) : name.endsWith('_module') ? `mod_${name.slice(0, -7)}` : name;
    if (this.modules.has(base)) return true;
    // Modules without directives (mod_status, mod_ssl's helpers, MPM and core modules).
    return KNOWN_WITHOUT_DIRECTIVES.has(base);
  }
}

/** Official modules that have no directive of their own, so the catalog does not list them. */
const KNOWN_WITHOUT_DIRECTIVES = new Set([
  'mod_status', 'mod_proxy_http', 'mod_proxy_http2', 'mod_proxy_balancer', 'mod_proxy_ajp', 'mod_proxy_uwsgi',
  'mod_lbmethod_byrequests', 'mod_lbmethod_bytraffic', 'mod_lbmethod_bybusyness', 'mod_ratelimit', 'mod_systemd',
  'mod_authz_host', 'mod_authz_user', 'mod_authz_owner', 'mod_access_compat', 'mod_asis', 'mod_slotmem_shm',
  'mod_slotmem_plain', 'mod_socache_shmcb', 'mod_socache_dbm', 'mod_socache_dc', 'mod_unique_id', 'mod_version',
  'mod_data', 'mod_policy', 'mod_firehose', 'mod_mpm_event', 'mod_mpm_worker', 'mod_mpm_prefork', 'mod_mpm_winnt',
  'mpm_event', 'mpm_worker', 'mpm_prefork', 'mpm_winnt', 'mod_cache_disk', 'mod_http2', 'mod_ssl', 'mod_win32',
  'mod_authn_socache', 'mod_auth_form', 'mod_allowhandlers', 'mod_watchdog', 'mod_so', 'http_core', 'mod_ext_filter',
]);

let shared: Catalog | undefined;

/** The catalog bundled with the extension, built once on first use. */
export function getCatalog(): Catalog {
  shared ??= new Catalog((catalogJson as { directives: CatalogEntry[] }).directives);
  return shared;
}
