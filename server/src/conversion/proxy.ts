import { Directive } from '../parser/ast';
import { globRegex, isGlob, isRegexSection, prefixRegex, targetTest } from './access';
import { and, bound, Expr, FALSE, not, or, TRUE } from './expression';

export interface Upstream {
  readonly scheme: 'http' | 'https';
  /** Host and port as written in the URL. */
  readonly authority: string;
  /** What Apache sends in `Host`: the authority without the default port of the scheme. */
  readonly host: string;
  /** The URL path that replaces the source path, or an empty string. */
  readonly path: string;
  readonly preserveHost: boolean;
}

/** A ProxyPass or ProxyPassMatch. Without an upstream or an exception, its requests must not reach another handler. */
export interface ProxyMapping {
  readonly directive: Directive;
  readonly covers: Expr;
  /** The literal URL path, if it has one. */
  readonly prefix?: string;
  /** The same path; undefined when the mapping is not converted. */
  readonly source?: string;
  readonly upstream?: Upstream;
}

/** A location the target needs for a mapping: `/app/` stands for everything below it and `/app` for that path alone. */
export interface ProxyRoute {
  readonly path: string;
  readonly mapping: ProxyMapping;
}

const PLAIN_PATH = /^\/[\w./~@:+,=-]*$/;
const UPSTREAM_URL = /^(https?):\/\/(\[[\da-f:.]+\]|[\w.-]+)(?::(\d+))?(\/[\w./~@:+,=%-]*)?$/i;

/** The mappings of a site in the order Apache tries them: locations from last to first, the main server, the site itself. */
export function proxyMappings(lists: readonly (readonly Directive[])[], target: 'nginx' | 'caddy'): ProxyMapping[] {
  const scopes = lists.map(unconditional);
  const locations = scopes.flat().filter((directive) => directive.block && directive.key.startsWith('location'));
  const inLocations = locations.flatMap((section) =>
    unconditional(section.block!.children).filter(isProxyPass).slice(-1).map((directive) => {
      const [source, regex] = locationPath(section);
      return mapping(directive, source, regex, directive.args[0]?.value, scopes, target);
    }));
  const inServer = scopes.flat().filter(isProxyPass).map((directive) => {
    const [source, destination] = directive.args.map((arg) => arg.value);
    const regex = directive.key === 'proxypassmatch';
    return mapping(directive, regex ? undefined : source, regex ? source : undefined, destination, scopes, target);
  });
  return [...inLocations.reverse(), ...inServer];
}

/** The requests a mapping takes, which Apache never maps to a file. */
export function proxiedRequests(mappings: readonly ProxyMapping[]): Expr {
  return [...mappings].reverse().reduce<Expr>((proxied, item) => isException(item) ? and(not(item.covers), proxied) : or(item.covers, proxied), FALSE);
}

/** The requests of mappings that are not converted, without those an earlier mapping takes. */
export function closedRequests(mappings: readonly ProxyMapping[]): Expr {
  const closed = mappings.map((item, index) =>
    item.source === undefined ? and(item.covers, ...mappings.slice(0, index).map((earlier) => not(earlier.covers))) : FALSE);
  return bound(or(...closed), 'upper');
}

/** The converted mappings as locations. The targets pick the longest path, so the ones an earlier mapping covers are left out. */
export function proxyRoutes(mappings: readonly ProxyMapping[]): ProxyRoute[] {
  return mappings.flatMap((item, index) => {
    if (item.source === undefined) return [];
    const paths = item.source.endsWith('/') ? [item.source] : [`${item.source}/`, item.source];
    return paths
      .filter((path) => !mappings.slice(0, index).some((earlier) => earlier.prefix !== undefined && coversPath(earlier.prefix, path)))
      .map((path) => ({ path, mapping: item }));
  });
}

export function isException({ source, upstream }: ProxyMapping): boolean {
  return source !== undefined && upstream === undefined;
}

export function coversPath(source: string, path: string): boolean {
  return path === source || path.startsWith(source.endsWith('/') ? source : `${source}/`);
}

/** Directives in effect whether or not the target has the module or version a surrounding section asks for. */
export function unconditional(directives: readonly Directive[]): Directive[] {
  return directives.flatMap((directive) =>
    directive.block && ['ifmodule', 'ifversion', 'ifdefine'].includes(directive.key) ? unconditional(directive.block.children) : [directive]);
}

function isProxyPass(directive: Directive): boolean {
  return directive.key === 'proxypass' || directive.key === 'proxypassmatch';
}

/** The literal path of a location, or the regex it stands for. */
function locationPath(section: Directive): readonly [source: string | undefined, regex: string | undefined] {
  const value = section.args[0]?.value ?? '';
  if (isRegexSection(section)) return [undefined, value === '~' ? section.args[1]?.value ?? '' : value];
  return isGlob(value) ? [undefined, `^${globRegex(value)}$`] : [value, undefined];
}

function mapping(
  directive: Directive,
  source: string | undefined,
  regex: string | undefined,
  destination: string | undefined,
  scopes: readonly (readonly Directive[])[],
  target: 'nginx' | 'caddy'
): ProxyMapping {
  const covers = source === '/' ? TRUE : targetTest({ kind: 'path', pattern: regex ?? prefixRegex(source ?? '') }, target, () => undefined);
  const closed = { directive, covers, ...(source === undefined ? {} : { prefix: source }) };
  if (source === undefined || !PLAIN_PATH.test(source)) return closed;
  if (destination === '!') return { ...closed, source };
  const url = UPSTREAM_URL.exec(destination ?? '');
  if (!url) return closed;
  const [, scheme, name, port, path = ''] = url;
  // `/api/` to `/v2` makes Apache join `/v2` and `users`, which Caddy cannot do.
  if (target === 'caddy' && source.endsWith('/') && path && !path.endsWith('/')) return closed;
  const secure = scheme.toLowerCase() === 'https';
  const upstream: Upstream = {
    scheme: secure ? 'https' : 'http',
    authority: port ? `${name}:${port}` : name,
    host: port && port !== (secure ? '443' : '80') ? `${name}:${port}` : name,
    path,
    preserveHost: preserveHostDirectives(source, scopes).at(-1)?.args[0]?.value.toLowerCase() === 'on',
  };
  return { ...closed, source, upstream };
}

/** The ProxyPreserveHost directives that apply to a whole mapping; the last one wins. */
export function preserveHostDirectives(source: string, scopes: readonly (readonly Directive[])[]): Directive[] {
  const isPreserveHost = (directive: Directive): boolean => directive.key === 'proxypreservehost';
  const locations = scopes.flat().filter((section) => {
    const path = section.block && section.key === 'location' ? locationPath(section)[0] : undefined;
    return path !== undefined && coversPath(path, source);
  });
  return [...scopes.flat().filter(isPreserveHost), ...locations.flatMap((section) => unconditional(section.block!.children).filter(isPreserveHost))];
}
