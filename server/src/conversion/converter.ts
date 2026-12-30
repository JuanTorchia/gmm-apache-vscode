import { Position } from 'vscode-languageserver-types';
import { ApacheDocument, Directive } from '../parser/ast';
import { directiveAt, walkDirectives } from '../parser/parser';
import { AccessPolicy, AccessStep, deniedBy, Denial, escapeRegex, globRegex, isGlob, matchesOrUnsure, NOT_IMPLEMENTED, replacesAddress, rewriteDenial, ScriptPolicy, sitePolicies } from './access';
import { and, bound, caddyExpression, Expr, FALSE, not, NginxTests, REWRITTEN } from './expression';
import { HeaderRule, headerRule, Inherited, inheritedDirectives, outsideVirtualHosts, sameHeader, voidHeaders, withoutModuleSections } from './inheritance';
import { closedRequests, coversPath, isException, preserveHostDirectives, proxiedRequests, ProxyMapping, proxyMappings, ProxyRoute, proxyRoutes, unconditional } from './proxy';
import { isRe2Compatible } from './re2';

// LSP command IDs intentionally differ from the VS Code UI command IDs.
export const CONVERT_TO_NGINX = 'apache.convertDocumentToNginx';
export const CONVERT_TO_CADDY = 'apache.convertDocumentToCaddy';

export interface ConversionRequest {
  readonly uri: string;
  readonly position?: Position;
}

export interface ConversionResult {
  readonly content: string;
  readonly language: 'nginx' | 'caddyfile';
  readonly title: string;
  readonly unitCount: number;
}

interface ConversionUnit {
  readonly section?: Directive;
  readonly directives: readonly Directive[];
}

interface Todo {
  readonly directive: Directive;
  readonly reason: string;
  readonly original: string;
}

interface Context {
  readonly text: string;
  readonly htaccess: boolean;
  readonly mapped: Set<Directive>;
  readonly todos: Todo[];
  readonly todoKeys: Set<string>;
  readonly unitIndex: number;
  readonly expires: { mime: string; seconds: number }[];
  readonly nginxTests: NginxTests;
  readonly addressReplaced: boolean;
  readonly inherited: Inherited;
  readonly port: number;
  /** The Header directives outside sections that no later one replaces. */
  readonly siteHeaders: readonly Directive[];
  /** The nginx locations already used by a section. */
  readonly locations: Map<string, Directive>;
  /** Access rules every request must pass, whatever location or route it ends up in. */
  access: AccessPolicy;
  scripts: ScriptPolicy;
  proxies: readonly ProxyMapping[];
  /** Requests a ProxyPass takes before Apache looks at redirects or files. */
  proxied: Expr;
  /** Requests of a ProxyPass that is not converted. */
  closed: Expr;
  /** Requests rejected by RewriteRules outside sections, in the order Caddy evaluates them. */
  readonly rewriteDenials: Denial[];
  ruleIndex: number;
  sectionIndex: number;
}

interface RewriteFlags {
  readonly last: boolean;
  readonly noCase: boolean;
  readonly queryStringAppend: boolean;
  readonly noEscape: boolean;
  readonly redirect?: number;
  readonly unsupported: readonly string[];
}

interface ServerMetadata {
  readonly names: string[];
  readonly port: number;
  readonly documentRoot?: string;
  readonly tls: boolean;
  readonly certificate?: string;
  readonly certificateKey?: string;
  readonly protocols: string[];
  readonly protocolDirective?: Directive;
}

interface SiteConversion {
  readonly context: Context;
  readonly body: string[];
  readonly httpPrelude: readonly string[];
  /** Wrap the finished body in its server or site block. */
  readonly wrap: (body: string) => string;
}

type Target = 'nginx' | 'caddy';

/** Not an HTTP status: nginx uses it, and the ones below it, to jump to a FastCGI location. */
const FASTCGI_CODE = 599;
const MODULE_CONDITION = 'module availability condition omitted';
const NOT_INHERITED = 'Apache only applies it to a <VirtualHost> with RewriteEngine On and RewriteOptions Inherit';
const RE2_REASON = 'regex uses lookaround, backreferences or other syntax RE2 does not support';
/** The request query with its leading `?`, or nothing when there is no query. */
const CADDY_QUERY = '{http.request.uri.prefixed_query}';
/** An escape, a bracket expression, a capturing group opener or a `^` anchor. */
const PATTERN_TOKEN = /\\[^]|\[\^?\]?(?:\\[^]|\[:\w+:\]|[^\]\\])*\]|\((?!\?)|\(\?P?<(?![=!])|\^/g;

/** Convert the .htaccess document, the VirtualHost under the cursor, or every VirtualHost in the file. */
export function convertApache(
  text: string,
  document: ApacheDocument,
  command: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY,
  position?: Position
): ConversionResult {
  const units = selectedUnits(document, position);
  if (units.length === 0) throw new Error('No .htaccess document or <VirtualHost> section was found.');
  const nginx = command === CONVERT_TO_NGINX;
  const conversions = units.map((unit, index) => nginx ? nginxServer(unit, text, document, index) : caddySite(unit, text, document, index));
  const shared = document.htaccess ? [] : sharedTodos(text, document, conversions.map(({ context }) => context));
  const sites = conversions.map(({ context, body, wrap }) => {
    appendTodos(body, context.todos.filter((item) => !shared.some((other) => isSameTodo(item, other))), nginx ? '    ' : '  ');
    return wrap(body.join('\n'));
  });
  const header = ['# Generated from Apache by Apache Config (GMM). Review every TODO before deployment.'];
  if (shared.length > 0) header.push('# TODO: review these Apache directives outside <VirtualHost>.', ...shared.map(todoLine));
  if (nginx) {
    const httpPrelude = conversions.flatMap((conversion) => conversion.httpPrelude);
    const beforeServers = httpPrelude.length > 0 ? `${httpPrelude.join('\n')}\n\n` : '';
    return {
      content: `${header.join('\n')}\nworker_processes 1;\nevents {}\nhttp {\n  include /etc/nginx/mime.types;\n  default_type application/octet-stream;\n\n${beforeServers}${sites.join('\n\n')}\n}\n`,
      language: 'nginx',
      title: 'Converted nginx configuration',
      unitCount: units.length,
    };
  }
  return {
    content: `${header.join('\n')}\n${sites.join('\n\n')}\n`,
    language: 'caddyfile',
    title: 'Converted Caddyfile',
    unitCount: units.length,
  };
}

/** What to review outside <VirtualHost> for every site: global directives no site uses, and those all of them report alike. */
function sharedTodos(text: string, document: ApacheDocument, contexts: readonly Context[]): Todo[] {
  const ports = contexts.map(({ port }) => port);
  return [...outsideVirtualHosts(document.directives)].flatMap((directive) => {
    if (directive.key === 'listen' && ports.includes(Number(directive.args[0]?.value))) return [];
    if (!contexts.some(({ mapped }) => mapped.has(directive))) return [{ directive, reason: 'not mapped', original: originalLine(text, directive) }];
    return contexts[0].todos.filter((item) => item.directive === directive && contexts.every(({ todos }) => todos.some((other) => isSameTodo(item, other))));
  });
}

function isSameTodo(a: Todo, b: Todo): boolean {
  return a.directive === b.directive && a.reason === b.reason;
}

function selectedUnits(document: ApacheDocument, position?: Position): ConversionUnit[] {
  if (document.htaccess) return [{ directives: document.directives }];
  const virtualHosts = [...walkDirectives(document.directives)].filter((directive) => directive.key === 'virtualhost' && directive.block);
  if (!position) return virtualHosts.map((section) => ({ section, directives: section.block!.children }));
  let current = directiveAt(document.directives, position.line, position.character);
  while (current && current.key !== 'virtualhost') current = current.parent;
  return current?.block ? [{ section: current, directives: current.block.children }] : virtualHosts.map((section) => ({ section, directives: section.block!.children }));
}

function createContext(text: string, document: ApacheDocument, unit: ConversionUnit, unitIndex: number): Context {
  const inherited = inheritedDirectives(document.htaccess ? [] : document.directives, unit.directives);
  const headers = [...inherited.settings, ...withoutModuleSections(unit.directives)].filter((directive) => directive.key === 'header');
  const replaced = voidHeaders(headers);
  return {
    text,
    htaccess: document.htaccess,
    mapped: new Set([...inherited.replaced, ...replaced]),
    todos: [],
    todoKeys: new Set(),
    unitIndex,
    expires: [],
    nginxTests: new NginxTests(`apache_${unitIndex + 1}`),
    addressReplaced: replacesAddress(document),
    inherited,
    port: sitePort(unit, inherited),
    siteHeaders: headers.filter((directive) => !replaced.includes(directive)),
    locations: new Map(),
    access: { chains: [], denials: [] },
    scripts: { fastCgi: [], scripts: FALSE, anyScript: FALSE },
    proxies: [],
    proxied: FALSE,
    closed: FALSE,
    rewriteDenials: [],
    ruleIndex: 0,
    sectionIndex: 0,
  };
}

function readPolicies(unit: ConversionUnit, document: ApacheDocument, metadata: ServerMetadata, context: Context, target: Target): void {
  const lists = unit.directives === document.directives ? [unit.directives] : [document.directives, unit.directives];
  context.proxies = proxyMappings(lists, target);
  context.proxied = proxiedRequests(context.proxies);
  context.closed = closedRequests(context.proxies);
  reportProxies(lists, context);
  const { access, scripts } = sitePolicies({
    document,
    directives: unit.directives,
    target,
    documentRoot: metadata.documentRoot,
    proxied: context.proxied,
    map: (directive) => context.mapped.add(directive),
    todo: (directive, reason) => todo(context, directive, reason),
  });
  context.access = access;
  context.scripts = scripts;
}

function reportProxies(lists: readonly (readonly Directive[])[], context: Context): void {
  const routes = proxyRoutes(context.proxies);
  const scopes = lists.map(unconditional);
  for (const proxy of context.proxies) {
    const { directive, source, upstream } = proxy;
    context.mapped.add(directive);
    if (source === undefined) todo(context, directive, 'ProxyPass is not converted; its requests are answered with 501 instead');
    else if (!routes.some((route) => route.mapping === proxy)) todo(context, directive, 'never used: an earlier ProxyPass covers this path');
    const options = directive.args.slice(isInsideSection(directive) ? 1 : 2);
    if (upstream && options.length > 0) todo(context, directive, 'ProxyPass options are not converted');
    if (upstream) preserveHostDirectives(source!, scopes).forEach((item) => context.mapped.add(item));
  }
}

/** Whether the target has to test a request before it picks a location. */
function hasAccessRules(context: Context): boolean {
  return context.access.denials.length > 0 || context.access.chains.length > 0 || context.closed !== FALSE || context.scripts.scripts !== FALSE;
}

function nginxServer(unit: ConversionUnit, text: string, document: ApacheDocument, index: number): SiteConversion {
  const { htaccess } = document;
  const context = createContext(text, document, unit, index);
  const metadata = metadataOf(unit, context);
  readPolicies(unit, document, metadata, context, 'nginx');
  const body: string[] = [];
  const prelude: string[] = [];
  body.push(`    listen ${metadata.port}${metadata.tls ? ' ssl' : ''};`);
  body.push(`    server_name ${metadata.names.length > 0 ? metadata.names.map(quoteNginx).join(' ') : '_'};`);
  body.push(`    root ${quoteNginx(metadata.documentRoot ?? '/usr/share/nginx/html')};`);
  if (!metadata.documentRoot) body.push('    # TODO: set the site document root.');
  if (metadata.certificate) body.push(`    ssl_certificate ${quoteNginx(metadata.certificate)};`);
  if (metadata.certificateKey) body.push(`    ssl_certificate_key ${quoteNginx(metadata.certificateKey)};`);
  if (metadata.protocols.length > 0) body.push(`    ssl_protocols ${metadata.protocols.join(' ')};`);
  const scope: string[] = [];
  emitSite(unit, context, 'nginx', scope, prelude, '    ');
  reportSeparateLocations(scope, context);
  proxyRoutes(context.proxies).forEach((route) => emitNginxProxy(route, scope, '    '));
  const { checks, login } = nginxAccess(context, '    ');
  const rewrites = scope.some((line) => line.includes(`set ${REWRITTEN} 1;`));
  if (scope.some((line) => line.includes(REWRITTEN))) body.push(`    set ${REWRITTEN} 0;`);
  // Apache checks .htaccess requests before redirects and VirtualHost requests after them. An internal rewrite
  // leaves <Location> looking at the original URL and <Files> at the new file, so both have to pass.
  if (rewrites || htaccess) body.push(...checks);
  const keepsLogin = rewrites && login.some((line) => line.includes('$apache_realm'));
  if (keepsLogin) body.push('    set $apache_first_realm $apache_realm;', '    set $apache_first_users $apache_users;');
  body.push(...scope);
  if (rewrites || !htaccess) body.push(...checks);
  if (keepsLogin) body.push('    if ($apache_first_realm != off) { set $apache_realm $apache_first_realm; set $apache_users $apache_first_users; }');
  body.push(...nginxHandlers(context, scope, '    '), ...login);
  prelude.push(...context.nginxTests.geo);
  if (context.expires.length > 0) {
    const variable = `$apache_expires_${context.unitIndex + 1}`;
    prelude.push(`  map $sent_http_content_type ${variable} {`);
    prelude.push('    default off;');
    context.expires.forEach(({ mime, seconds }) => prelude.push(`    ${quoteNginx(mime)} ${seconds}s;`));
    prelude.push('  }');
    body.push(`    expires ${variable};`);
  }
  addUnmappedTodos(unit, context);
  return {
    context,
    body,
    httpPrelude: prelude,
    wrap: (content) => `  # Source ${htaccess ? '.htaccess' : `<VirtualHost> ${index + 1}`}\n  server {\n${content}\n  }`,
  };
}

function caddySite(unit: ConversionUnit, text: string, document: ApacheDocument, index: number): SiteConversion {
  const { htaccess } = document;
  const context = createContext(text, document, unit, index);
  const metadata = metadataOf(unit, context);
  readPolicies(unit, document, metadata, context, 'caddy');
  const body: string[] = [];
  const unusedPrelude: string[] = [];
  body.push(`  root * ${quoteCaddy(metadata.documentRoot ?? '/srv')}`);
  if (!metadata.documentRoot) body.push('  # TODO: set the site document root.');
  if (metadata.tls) {
    const files = metadata.certificate && metadata.certificateKey ? ` ${quoteCaddy(metadata.certificate)} ${quoteCaddy(metadata.certificateKey)}` : '';
    const protocols = metadata.protocols.map(caddyProtocol).filter((protocol) => ['tls1.2', 'tls1.3'].includes(protocol)).sort();
    if (protocols.length < metadata.protocols.length && metadata.protocolDirective) {
      todo(context, metadata.protocolDirective, 'Caddy only supports TLS 1.2 and TLS 1.3');
    }
    if (protocols.length > 0) {
      body.push(`  tls${files} {`);
      body.push(`    protocols ${protocols.join(' ')}`);
      body.push('  }');
    } else if (files) body.push(`  tls${files}`);
  }
  if (Boolean(metadata.certificate) !== Boolean(metadata.certificateKey)) {
    const directive = [...unit.directives, ...context.inherited.all].find((candidate) => candidate.key === (metadata.certificate ? 'sslcertificatefile' : 'sslcertificatekeyfile'));
    if (directive) todo(context, directive, 'Caddy needs both certificate and key paths');
  }
  const scope: string[] = [];
  emitSite(unit, context, 'caddy', scope, unusedPrelude, '  ');
  proxyRoutes(context.proxies).forEach((route, order) => emitCaddyProxy(route, `apache_proxy_${order + 1}`, scope, '  '));
  scope.push('  file_server');
  if (hasAccessRules(context) || context.rewriteDenials.length > 0) body.push(...caddyRoute(scope, unit, context));
  else body.push(...scope);
  addUnmappedTodos(unit, context);
  const addresses = caddyAddresses(metadata, htaccess, index);
  return { context, body, httpPrelude: [], wrap: (content) => `${addresses.join(', ')} {\n${content}\n}` };
}

/** The server runs these before it picks a location, so no location can bypass them. */
function nginxAccess(context: Context, indent: string): { readonly checks: string[]; readonly login: string[] } {
  const output: string[] = [];
  const login: string[] = [];
  for (const chain of context.access.chains) {
    const [first] = chain;
    if (chain.length === 1 && !first.credentials) emitNginxDenial({ when: deniedBy(chain), status: 403 }, context, output, indent);
    else if (chain.length === 1 && first.when.kind === 'const' && first.login.kind === 'const') {
      emitNginxDenial({ when: first.denied, status: 403 }, context, output, indent);
      login.push(`${indent}auth_basic ${quoteNginx(first.credentials!.realm)};`, `${indent}auth_basic_user_file ${quoteNginx(first.credentials!.file)};`);
    } else {
      emitNginxChain(chain, context, output, indent);
      if (chain.some((step) => step.credentials)) login.push(`${indent}auth_basic $apache_realm;`, `${indent}auth_basic_user_file $apache_users;`);
    }
  }
  context.access.denials.forEach((denial) => emitNginxDenial(denial, context, output, indent));
  return { checks: output, login };
}

const SCRIPTS_CLOSED = '# TODO: other PHP and CGI requests are answered with 501; without a handler their source would be sent as text.';

/** Close the routes that are not converted and send scripts to their server, whatever location the request matches. */
function nginxHandlers(context: Context, scope: readonly string[], indent: string): string[] {
  const { fastCgi, scripts } = context.scripts;
  const output: string[] = [];
  emitNginxDenial({ when: context.closed, status: NOT_IMPLEMENTED }, context, output, indent);
  // Only a named location keeps the URI and the request body, and only an error code leads there from here.
  fastCgi.forEach(({ when }, index) => emitNginxDenial({ when, status: FASTCGI_CODE - index }, context, output, indent));
  if (scripts !== FALSE) output.push(`${indent}${SCRIPTS_CLOSED}`);
  emitNginxDenial({ when: scripts, status: NOT_IMPLEMENTED }, context, output, indent);
  if (fastCgi.length === 0) return output;
  output.push(`${indent}recursive_error_pages on;`);
  if (scope.some((line) => line.startsWith(`${indent}  `) && line.includes('add_header'))) {
    output.push(`${indent}# TODO: response headers set in a location do not reach the FastCGI responses below.`);
  }
  fastCgi.forEach(({ server }, index) => {
    const name = `@apache_fastcgi_${index + 1}`;
    output.push(
      `${indent}error_page ${FASTCGI_CODE - index} = ${name};`,
      `${indent}location ${name} {`,
      `${indent}  try_files $uri =404;`,
      `${indent}  include /etc/nginx/fastcgi_params;`,
      `${indent}  fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;`,
      `${indent}  fastcgi_param HTTP_PROXY "";`,
      `${indent}  fastcgi_pass ${quoteNginx(server)};`,
      `${indent}}`
    );
  });
  return output;
}

function caddyHandlers(context: Context, indent: string): string[] {
  const { fastCgi, scripts } = context.scripts;
  const output: string[] = [];
  fastCgi.forEach(({ when, server }, index) => {
    const name = `apache_fastcgi_${index + 1}`;
    output.push(
      `${indent}${caddyMatcher(when, name)}`,
      `${indent}route @${name} {`,
      `${indent}  @${name}_missing not file {path}`,
      `${indent}  error @${name}_missing 404`,
      `${indent}  reverse_proxy ${server.replace(/^unix:/, 'unix/')} {`,
      `${indent}    transport fastcgi {`,
      `${indent}      split .php`,
      `${indent}    }`,
      `${indent}  }`,
      `${indent}}`
    );
  });
  if (scripts !== FALSE) output.push(`${indent}${SCRIPTS_CLOSED}`);
  emitCaddyDenial({ when: scripts, status: NOT_IMPLEMENTED }, 'apache_scripts', output, indent);
  return output;
}

/** Work out the outcome section by section, as Apache merges them. */
function emitNginxChain(steps: readonly AccessStep[], context: Context, output: string[], indent: string): void {
  const tests = context.nginxTests;
  const file = steps.find((step) => step.credentials)?.credentials?.file;
  output.push(`${indent}set $apache_denied 0;`);
  if (file) output.push(`${indent}set $apache_realm off;`, `${indent}set $apache_users ${quoteNginx(file)};`);
  for (const { when, replaces, denied, login, credentials } of steps) {
    const applies = replaces ? when : and(when, denied);
    if (applies === FALSE) continue;
    const assignments = [`set $apache_denied ${replaces ? tests.value(denied, '1', '0', output, indent) : 1};`];
    if (file && replaces) {
      assignments.push(`set $apache_realm ${credentials ? tests.value(login, quoteNginx(credentials.realm), 'off', output, indent) : 'off'};`);
      if (credentials) assignments.push(`set $apache_users ${quoteNginx(credentials.file)};`);
    }
    if (applies.kind === 'const') output.push(...assignments.map((line) => `${indent}${line}`));
    else output.push(`${indent}if (${tests.condition(applies, output, indent)}) { ${assignments.join(' ')} }`);
  }
  output.push(`${indent}if ($apache_denied = 1) { return 403; }`);
}

function emitNginxDenial({ when, status }: Denial, context: Context, output: string[], indent: string): void {
  if (when.kind === 'const') {
    if (when.value) output.push(`${indent}return ${status};`);
    return;
  }
  for (const test of when.kind === 'or' ? when.items : [when]) {
    const condition = context.nginxTests.condition(test, output, indent);
    output.push(`${indent}if (${condition}) { return ${status}; }`);
  }
}

function emitCaddyDenial({ when, status }: Denial, name: string, output: string[], indent: string): void {
  if (when.kind === 'const') {
    if (when.value) output.push(`${indent}respond ${status}`);
    return;
  }
  output.push(`${indent}${caddyMatcher(when, name)}`, `${indent}respond @${name} ${status}`);
}

function caddyMatcher(when: Expr, name: string): string {
  return `@${name} ${when.kind === 'path' ? `path_regexp ${quoteCaddy(when.pattern)}` : `expression \`${caddyExpression(when)}\``}`;
}

/** Caddy sorts site directives and would run `handle` before `respond`; `route` keeps the order Apache works in. */
function caddyRoute(scope: readonly string[], unit: ConversionUnit, context: Context): string[] {
  const site: string[] = [];
  const rewrites: string[] = [];
  const rest: string[] = [];
  // `file_server` answers every request that reaches it.
  const fileServers: string[] = [];
  const sections: string[] = [];
  for (const chunk of topLevelBlocks(scope)) {
    const directive = chunk[0].trim().split(/\s/)[0];
    if (directive.startsWith('#') || ['header', 'handle_errors'].includes(directive)) site.push(...chunk);
    else if (directive.startsWith('@') || ['redir', 'rewrite', 'try_files', 'respond'].includes(directive)) rewrites.push(...chunk);
    else if (directive === 'route') sections.push(...chunk);
    else if (directive === 'file_server') fileServers.push(...chunk);
    else rest.push(...chunk);
  }
  const access: string[] = [];
  const denied = [...context.access.chains.map((chain): Denial => ({ when: deniedBy(chain), status: 403 })), ...context.access.denials];
  denied.forEach((denial, index) => emitCaddyDenial(denial, `apache_denied_${index + 1}`, access, '  '));
  const responses = access.filter((line) => line.startsWith('  respond'));
  const changesPath = rewrites.some((line) => /^ {2}(?:rewrite|try_files) /.test(line));
  // See nginxServer for the order.
  const route = context.htaccess || changesPath ? [...access, ...rewrites, ...(changesPath ? responses : [])] : [...rewrites, ...access];
  const indexes = [...withoutModuleSections(unit.directives), ...context.inherited.settings].filter((directive) => directive.key === 'directoryindex').flatMap((directive) => directive.args.map((arg) => arg.value));
  const denials = [...denied, ...context.rewriteDenials];
  if ([...denials.map(({ when }) => when), context.scripts.anyScript].some((when) => dependsOnIndex(when, indexes.length > 0 ? indexes : ['index.html', 'index.txt']))) {
    // file_server serves the index file under the directory's path, so the rules on file names have to see its own.
    route.push(
      '  @apache_index {',
      '    path */',
      `    file ${(indexes.length > 0 ? indexes : ['index.html', 'index.txt']).map((name) => quoteCaddy(`{path}/${name}`)).join(' ')}`,
      ...(context.proxied === FALSE ? [] : [`    expression \`${caddyExpression(not(bound(context.proxied, 'upper')))}\``]),
      '  }',
      '  route @apache_index {',
      '    rewrite * {file_match.relative}',
      ...denials.flatMap((denial, index) => {
        const check: string[] = [];
        emitCaddyDenial(denial, `apache_index_denied_${index + 1}`, check, '    ');
        return check;
      }),
      '  }'
    );
  }
  // Section headers also apply to scripts.
  route.push(...sections);
  // An index file can belong to a route that is not converted.
  emitCaddyDenial({ when: context.closed, status: NOT_IMPLEMENTED }, 'apache_closed', route, '  ');
  route.push(...caddyHandlers(context, '  '));
  return [...site, '  route {', ...[...route, ...rest, ...fileServers].map((line) => `  ${line}`), '  }'];
}

/** Split generated Caddyfile lines into the directives they start with. */
function topLevelBlocks(lines: readonly string[]): string[][] {
  const blocks: string[][] = [];
  for (const line of lines) {
    if (/^ {2}[^\s}]/.test(line)) blocks.push([line]);
    else blocks.at(-1)!.push(line);
  }
  return blocks;
}

/** Whether a directory request can pass a test its index file does not, or the other way round. */
function dependsOnIndex(expr: Expr, indexes: readonly string[]): boolean {
  if (expr.kind === 'not') return dependsOnIndex(expr.item, indexes);
  if (expr.kind === 'and' || expr.kind === 'or') return expr.items.some((item) => dependsOnIndex(item, indexes));
  if (expr.kind !== 'path') return false;
  if (expr.pattern.endsWith('(?:/|$)') && !indexes.some((index) => expr.pattern.includes(escapeRegex(index)))) return false;
  // Without another slash or a start anchor the pattern only sees the file name.
  const slashes = expr.pattern.replace(/\[\^\/[^\]]*\]/g, '');
  return slashes.slice(1).includes('/') || slashes.startsWith('^') || indexes.some((index) => matchesOrUnsure(expr.pattern, `/${index}`));
}

function metadataOf(unit: ConversionUnit, context: Context): ServerMetadata {
  if (unit.section) context.mapped.add(unit.section);
  const serverName = unit.directives.find((directive) => directive.key === 'servername');
  const aliases = unit.directives.filter((directive) => directive.key === 'serveralias');
  if (serverName) context.mapped.add(serverName);
  aliases.forEach((directive) => context.mapped.add(directive));
  const names = [serverName?.args[0]?.value, ...aliases.flatMap((directive) => directive.args.map((arg) => arg.value))]
    .filter((name): name is string => typeof name === 'string' && name.length > 0 && !name.includes('*'));
  // The site inherits what it does not set. The main server's certificate does not turn TLS on by itself.
  const inherited = (key: string): Directive | undefined => context.inherited.all.filter((directive) => directive.key === key).at(-1);
  const own = (key: string): Directive | undefined => unit.directives.find((directive) => directive.key === key);
  const setting = (key: string): Directive | undefined => {
    const directive = own(key) ?? inherited(key);
    if (directive) context.inherited.all.filter((item) => item.key === key).forEach((item) => context.mapped.add(item));
    if (directive) context.mapped.add(directive);
    return directive;
  };
  const documentRoot = setting('documentroot');
  const engineOn = setting('sslengine')?.args[0]?.value.toLowerCase() === 'on';
  const tls = context.port === 443 || engineOn || Boolean(own('sslcertificatefile') ?? own('sslcertificatekeyfile'));
  const [certificate, certificateKey, protocolDirective] = tls
    ? ['sslcertificatefile', 'sslcertificatekeyfile', 'sslprotocol'].map(setting)
    : [undefined, undefined, own('sslprotocol') && setting('sslprotocol')];
  return {
    names,
    port: context.port,
    documentRoot: documentRoot?.args[0]?.value,
    tls,
    certificate: certificate?.args[0]?.value,
    certificateKey: certificateKey?.args[0]?.value,
    protocols: apacheProtocols(protocolDirective),
    protocolDirective,
  };
}

function sitePort(unit: ConversionUnit, inherited: Inherited): number {
  const engine = unit.directives.find((directive) => directive.key === 'sslengine') ?? inherited.all.filter((directive) => directive.key === 'sslengine').at(-1);
  return virtualHostPort(unit.section) ?? (engine?.args[0]?.value.toLowerCase() === 'on' ? 443 : 80);
}

function virtualHostPort(section: Directive | undefined): number | undefined {
  for (const arg of section?.args ?? []) {
    const match = /:(\d+)$/.exec(arg.value);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function apacheProtocols(directive: Directive | undefined): string[] {
  if (!directive) return [];
  const enabled = new Set<string>();
  const disabled = new Set<string>();
  for (const arg of directive.args.map((token) => token.value)) {
    const value = arg.replace(/^[+-]/, '');
    if (arg.startsWith('-')) disabled.add(value.toLowerCase());
    else if (value.toLowerCase() !== 'all') enabled.add(value);
  }
  if (enabled.size === 0 && directive.args.length > 0) {
    ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'].forEach((protocol) => enabled.add(protocol));
  }
  return [...enabled].filter((protocol) => !disabled.has(protocol.toLowerCase()));
}

/** Emit a site with what it inherits, each part where the target gives it the precedence it has in Apache. */
function emitSite(unit: ConversionUnit, context: Context, target: Target, output: string[], prelude: string[], indent: string): void {
  const { settings, redirects, rewrites, rewritesFirst, notInherited } = context.inherited;
  const emit = (directives: readonly Directive[]): void => emitScope(directives, context, target, output, prelude, indent);
  context.inherited.moduleSections.forEach((section) => todo(context, section, MODULE_CONDITION));
  notInherited.forEach((directive) => todo(context, directive, NOT_INHERITED));
  if (rewritesFirst) emit(rewrites);
  // The last of two Caddy routes wins, and the first of two nginx regex locations.
  if (target === 'caddy') emit(settings);
  emit(unit.directives);
  if (target === 'nginx') emit(settings);
  if (!rewritesFirst) emit(rewrites);
  emit(redirects);
}

/** nginx handles a request in one location, so a global section that got its own keeps other settings from its requests. */
function reportSeparateLocations(scope: readonly string[], context: Context): void {
  if (context.locations.size < 2 && !scope.some((line) => line.trimStart().startsWith('try_files'))) return;
  const sections = context.inherited.settings.filter((section) => [...context.locations.values()].includes(section));
  sections.forEach((section) => todo(context, section, 'nginx uses a single location per request; merge it with the others that cover these paths'));
}

function emitScope(
  directives: readonly Directive[],
  context: Context,
  target: Target,
  output: string[],
  prelude: string[],
  indent: string
): void {
  let conditions: Directive[] = [];
  for (const directive of directives) {
    if (directive.key === 'rewritecond') {
      conditions.push(directive);
      continue;
    }
    if (directive.key === 'rewriterule') {
      emitRewrite(directive, conditions, context, target, output, indent);
      conditions = [];
      continue;
    }
    flushOrphanConditions(conditions, context);
    conditions = [];
    if (directive.block) emitSection(directive, context, target, output, prelude, indent);
    else emitDirective(directive, context, target, output, indent);
  }
  flushOrphanConditions(conditions, context);
}

function emitSection(
  section: Directive,
  context: Context,
  target: Target,
  output: string[],
  prelude: string[],
  indent: string
): void {
  if (section.key === 'ifmodule') {
    todo(context, section, MODULE_CONDITION);
    emitScope(section.block!.children, context, target, output, prelude, indent);
    return;
  }
  if (['files', 'filesmatch', 'location', 'locationmatch'].includes(section.key)) {
    const content: string[] = [];
    context.mapped.add(section);
    context.sectionIndex += 1;
    if (section.block!.children.every((child) => context.mapped.has(child))) return;
    const pattern = sectionRegex(section);
    if (target === 'caddy' && pattern !== undefined && !isRe2Compatible(pattern)) {
      todo(context, section, RE2_REASON);
      return;
    }
    const name = `apache_path_${context.sectionIndex}`;
    const pending = [...walkDirectives(section.block!.children)].filter((child) => !context.mapped.has(child));
    if (target === 'nginx') {
      emitScope(section.block!.children, context, target, content, prelude, `${indent}  `);
      if (content.every((line) => line.trimStart().startsWith('#'))) return;
      if (takesProxiedRequests(section, context)) {
        pending.forEach((child) => todo(context, child, `a location for <${section.name}> would take these requests away from ProxyPass`));
        return;
      }
      const matcher = nginxSectionMatcher(section);
      if (context.locations.has(matcher)) {
        pending.forEach((child) => todo(context, child, `another section already uses the nginx location of <${section.name}>`));
        return;
      }
      context.locations.set(matcher, section);
      output.push(`${indent}location ${matcher} {`, ...content, ...siteHeadersFor(section, content, context, `${indent}  `), `${indent}}`);
    } else {
      emitScope(section.block!.children, context, target, content, prelude, `${indent}  `);
      if (content.every((line) => line.trimStart().startsWith('#'))) return;
      output.push(`${indent}${caddySectionMatcher(section, name).definition}`, `${indent}route @${name} {`, ...content, `${indent}}`);
    }
    return;
  }
  if (!context.mapped.has(section)) todo(context, section, 'section has no exact target-server equivalent');
  for (const child of outsideVirtualHosts(section.block!.children)) {
    if (!context.mapped.has(child)) todo(context, child, `inside unsupported <${section.name}> section`);
  }
}

/** An add_header in a location drops those of the server, which Apache would keep. */
function siteHeadersFor(section: Directive, content: readonly string[], context: Context, indent: string): string[] {
  if (!content.some((line) => line.trimStart().startsWith('add_header'))) return [];
  const own = withoutModuleSections(section.block!.children).map(headerRule);
  return context.siteHeaders.flatMap((directive) => {
    const rule = headerRule(directive)!;
    const replaced = own.some((other) => other && !other.conditional && ['set', 'unset'].includes(other.action) && sameHeader(rule, other));
    return replaced || !isPlainSet(rule, 'nginx') ? [] : [nginxHeader(rule, indent)];
  });
}

/** Whether nginx would pick the location of a section for requests a ProxyPass takes. */
function takesProxiedRequests(section: Directive, context: Context): boolean {
  const path = section.args[0]?.value ?? '';
  const literal = section.key === 'location' && sectionRegex(section) === undefined;
  return context.proxies.some(({ source }) => source !== undefined && (literal ? coversPath(source, path) : source === '/'));
}

function emitDirective(
  directive: Directive,
  context: Context,
  target: Target,
  output: string[],
  indent: string
): void {
  switch (directive.key) {
    case 'rewriteengine':
      if (directive.args[0]?.value.toLowerCase() === 'on') context.mapped.add(directive);
      else todo(context, directive, 'disabled rewrite engine has no useful conversion');
      return;
    case 'rewriteoptions':
      if (directive.args.every((arg) => /^(?:ignore)?inherit(?:down)?(?:before)?$/i.test(arg.value)) && !context.htaccess && !isInsideSection(directive)) context.mapped.add(directive);
      return;
    case 'rewritebase':
      todo(context, directive, 'base-path resolution needs manual review');
      return;
    case 'redirect':
      emitRedirect(directive, context, target, output, indent, false);
      return;
    case 'redirectmatch':
      emitRedirect(directive, context, target, output, indent, true);
      return;
    case 'errordocument':
      emitErrorDocument(directive, context, target, output, indent);
      return;
    case 'header':
      emitHeader(directive, context, target, output, indent);
      return;
    case 'expiresactive':
      if (directive.args[0]?.value.toLowerCase() === 'on') context.mapped.add(directive);
      else todo(context, directive, 'disabled expiry processing has no useful conversion');
      return;
    case 'expiresbytype':
      emitExpires(directive, context, target);
      return;
    case 'directoryindex':
      emitDirectoryIndex(directive, context, target, output, indent);
      return;
    case 'options':
      emitOptions(directive, context, target, output, indent);
      return;
    case 'sslproxyengine':
      // The scheme of the upstream decides in both targets.
      if (directive.args[0]?.value.toLowerCase() === 'on') context.mapped.add(directive);
      return;
    case 'proxypassreverse':
      context.mapped.add(directive);
      output.push(`${indent}# ${target === 'nginx' ? 'proxy_pass' : 'reverse_proxy'} already rewrites upstream response headers.`);
      return;
    case 'servername':
    case 'serveralias':
    case 'documentroot':
    case 'sslengine':
    case 'sslcertificatefile':
    case 'sslcertificatekeyfile':
    case 'sslprotocol':
      return;
    default:
      return;
  }
}

function emitRedirect(directive: Directive, context: Context, target: Target, output: string[], indent: string, regex: boolean): void {
  const args = directive.args.map((arg) => arg.value);
  let status = 302;
  if (args[0] && redirectStatus(args[0]) !== undefined) status = redirectStatus(args.shift()!)!;
  if (args.length < 2 || context.mapped.has(directive)) return;
  const [source, destination] = args;
  const proxied = bound(context.proxied, 'upper');
  if (proxied.kind === 'const' && proxied.value) {
    todo(context, directive, 'never used: ProxyPass takes every request first');
    return;
  }
  if (target === 'caddy' && regex && !isRe2Compatible(source)) {
    todo(context, directive, RE2_REASON);
    return;
  }
  context.mapped.add(directive);
  // Apache appends the request query unless the target has its own.
  const keepsQuery = !destination.includes('?');
  if (target === 'nginx') {
    const pattern = regex ? source : redirectRegex(source);
    const targetValue = regex ? nginxReplacement(destination) : `${nginxReplacement(destination)}$1`;
    if (hasAccessRules(context) && !isInsideSection(directive)) {
      // A location would come after the tests that close scripts and routes.
      let subject = '$uri';
      if (proxied !== FALSE) {
        context.ruleIndex += 1;
        subject = `$apache_redirect_${context.unitIndex + 1}_${context.ruleIndex}`;
        const condition = context.nginxTests.condition(proxied, output, indent);
        output.push(`${indent}set ${subject} $uri;`, `${indent}if (${condition}) { set ${subject} ""; }`);
      }
      const tested = proxied !== FALSE && matchesOrUnsure(pattern, '') ? `(?=.)(?:${pattern})` : pattern;
      output.push(`${indent}if (${subject} ~ "${tested.replace(/(["\\])/g, '\\$1')}") {`);
    } else output.push(`${indent}location ~ ${quoteNginx(pattern)} {`);
    output.push(`${indent}  return ${status} ${quoteNginx(`${targetValue}${keepsQuery ? '$is_args$args' : ''}`)};`);
    output.push(`${indent}}`);
  } else {
    context.ruleIndex += 1;
    const name = `redirect_${context.unitIndex + 1}_${context.ruleIndex}`;
    const pattern = regex ? apachePathRegex(source, context.htaccess) : redirectRegex(source);
    if (proxied === FALSE) output.push(`${indent}@${name} path_regexp ${name} ${quoteCaddy(pattern)}`);
    else output.push(`${indent}@${name} {`, `${indent}  path_regexp ${name} ${quoteCaddy(pattern)}`, `${indent}  expression \`${caddyExpression(not(proxied))}\``, `${indent}}`);
    output.push(`${indent}redir @${name} ${quoteCaddy(`${regex ? caddyReplacement(destination, name) : `${caddyVariables(destination)}{re.${name}.1}`}${keepsQuery ? CADDY_QUERY : ''}`)} ${status}`);
  }
}

/** Redirect takes a path and those below it, but not longer names. */
function redirectRegex(source: string): string {
  return `^${escapeRegex(source)}${source.endsWith('/') ? '(.*)' : '((?:/.*)?)'}$`;
}

function redirectStatus(value: string): number | undefined {
  const aliases: Readonly<Record<string, number>> = { permanent: 301, temp: 302, seeother: 303, gone: 410 };
  const lower = value.toLowerCase();
  if (aliases[lower]) return aliases[lower];
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 300 && numeric <= 599 ? numeric : undefined;
}

function emitRewrite(
  rule: Directive,
  conditions: readonly Directive[],
  context: Context,
  target: Target,
  output: string[],
  indent: string
): void {
  if (rule.args.length < 2) {
    todo(context, rule, 'incomplete rewrite rule');
    conditions.forEach((condition) => todo(context, condition, 'condition belongs to an incomplete rewrite rule'));
    return;
  }
  if (context.mapped.has(rule)) return;
  const denial = rewriteDenial(rule, conditions, {
    target,
    htaccess: context.htaccess,
    section: false,
    addressReplaced: context.addressReplaced,
    todo: (directive, reason) => todo(context, directive, reason),
  });
  if (denial) {
    [rule, ...conditions].forEach((directive) => context.mapped.add(directive));
    context.rewriteDenials.push(denial);
    if (target === 'caddy') emitCaddyDenial(denial, `apache_forbidden_${context.rewriteDenials.length}`, output, indent);
    else emitNginxDenial(hasAccessRules(context) ? { ...denial, when: and(not({ kind: 'rewritten' }), denial.when) } : denial, context, output, indent);
    return;
  }
  const flags = rewriteFlags(rule.args[2]?.value);
  if (flags.unsupported.length > 0) {
    todo(context, rule, `unsupported RewriteRule flags: ${flags.unsupported.join(', ')}`);
    conditions.forEach((condition) => todo(context, condition, 'condition belongs to a partially unsupported rewrite rule'));
    return;
  }
  const unsupportedCondition = conditions.find((condition) => !isCommonCondition(condition));
  const replacement = rule.args[1].value;
  if (unsupportedCondition || /%\{(?!HTTP_HOST}|REQUEST_URI}|HTTPS}|QUERY_STRING})/i.test(replacement)) {
    conditions.forEach((condition) => todo(context, condition, 'condition is outside the documented conversion subset'));
    todo(context, rule, 'rewrite uses an unsupported condition or variable');
    return;
  }
  if (replacement === '-') {
    conditions.forEach((condition) => todo(context, condition, 'environment-only or no-op rewrite is not portable'));
    todo(context, rule, 'environment-only or no-op rewrite is not portable');
    return;
  }
  if (target === 'caddy' && [rule.args[0], ...conditions.map((condition) => condition.args[1])].some((pattern) => !isRe2Compatible(pattern.value))) {
    conditions.forEach((condition) => todo(context, condition, 'condition belongs to a rewrite rule that was not converted'));
    todo(context, rule, RE2_REASON);
    return;
  }
  const capturing = capturingCondition(conditions);
  const references = conditionReferences(replacement);
  const missingGroup = references.some((group) => !capturing || nameGroup(capturing.args[1].value, group, 'n') === undefined);
  const capturesPath = target === 'nginx' && references.length > 0 && capturing?.args[0].value.toUpperCase() === '%{REQUEST_URI}';
  if (missingGroup || capturesPath) {
    conditions.forEach((condition) => todo(context, condition, 'condition belongs to a rewrite rule that was not converted'));
    todo(context, rule, missingGroup ? '%N has no matching RewriteCond group' : '%N captures from %{REQUEST_URI} would be sent decoded by nginx');
    return;
  }
  const internal = rewriteRedirect(rule, flags) === undefined && flags.last;
  if (internal && hasAccessRules(context) && isInsideSection(rule) && !(target === 'nginx' && isFrontController(rule, conditions, flags))) {
    [...conditions, rule].forEach((directive) => todo(context, directive, 'an internal rewrite inside a section would skip the access rules of its target'));
    return;
  }
  context.mapped.add(rule);
  conditions.forEach((condition) => context.mapped.add(condition));
  if (isFrontController(rule, conditions, flags)) {
    emitFrontController(rule, conditions, target, output, indent);
    return;
  }
  context.ruleIndex += 1;
  const id = `rewrite_${context.unitIndex + 1}_${context.ruleIndex}`;
  if (target === 'nginx') emitNginxRewrite(rule, conditions, flags, output, indent, id, context);
  else emitCaddyRewrite(rule, conditions, flags, output, indent, id, context);
}

function emitNginxRewrite(
  rule: Directive,
  conditions: readonly Directive[],
  flags: RewriteFlags,
  output: string[],
  indent: string,
  id: string,
  context: Context
): void {
  const variable = `$apache_${id}`;
  const raw = rule.args[1].value;
  const capturing = capturingCondition(conditions);
  output.push(`${indent}set ${variable} 1;`);
  // `last` would also skip the access rules that follow, so a variable ends the rewriting instead.
  const guarded = hasAccessRules(context) && !isInsideSection(rule);
  if (guarded) output.push(`${indent}if (${REWRITTEN} = 1) { set ${variable} 0; }`);
  for (const condition of conditions) {
    const names = condition === capturing ? conditionReferences(raw).map((group) => [group, `apache_${id}_cond_${group}`] as const) : [];
    const inverse = nginxInverseCondition(condition, names);
    if (!inverse) {
      todo(context, condition, 'condition needs manual review');
      continue;
    }
    output.push(`${indent}if (${inverse}) { set ${variable} 0; }`);
  }
  let pattern = apachePathRegex(rule.args[0].value, context.htaccess);
  if (flags.noCase) pattern = `(?i)${pattern}`;
  const redirect = rewriteRedirect(rule, flags);
  const named = raw.replace(/%([0-9])(?=(\w?))/g, (_, group: string, next: string) =>
    next ? `\${apache_${id}_cond_${group}}` : `$apache_${id}_cond_${group}`);
  // `$request_uri` already carries the query, and `rewrite` would append it again.
  const sendsRequestUri = redirect !== undefined && /^[^?$]*%\{REQUEST_URI}$/i.test(raw);
  if (sendsRequestUri || (redirect !== undefined && ![301, 302].includes(redirect))) {
    if (!matchesEveryPath(rule.args[0].value)) output.push(`${indent}if ($uri !~ ${quoteNginx(pattern)}) { set ${variable} 0; }`);
    const query = sendsRequestUri || raw.includes('?') ? '' : '$is_args$args';
    const requestUri = sendsRequestUri ? '$request_uri' : nginxRequestPath(raw, id, output, indent);
    output.push(`${indent}if (${variable} = 1) { return ${redirect} ${quoteNginx(`${nginxReplacement(named, requestUri)}${query}`)}; }`);
    if (/\$\d/.test(raw)) todo(context, rule, 'verify regex back-references in the non-301/302 redirect');
  } else {
    const requestUri = redirect === undefined ? '$uri' : nginxRequestPath(raw, id, output, indent);
    // Apache replaces the query when the target has one; a trailing `?` stops nginx from appending the original.
    const suffix = redirect !== undefined && raw.includes('?') && !raw.endsWith('?') && !flags.queryStringAppend ? '?' : '';
    const action = redirect === 301 ? 'permanent' : redirect === 302 || !flags.last ? 'redirect' : 'last';
    const rewrite = `rewrite ${quoteNginx(pattern)} ${quoteNginx(`${nginxReplacement(named, requestUri)}${suffix}`)}`;
    if (guarded && action === 'last') {
      output.push(`${indent}if ($uri !~ ${quoteNginx(pattern)}) { set ${variable} 0; }`);
      output.push(`${indent}if (${variable} = 1) { ${rewrite}; set ${REWRITTEN} 1; }`);
    } else {
      output.push(`${indent}if (${variable} = 1) { ${rewrite} ${action}; }`);
    }
  }
  if (flags.queryStringAppend) output.push(`${indent}# QSA: nginx preserves and appends the original query string by default.`);
  if (flags.noEscape) todo(context, rule, 'NE has no exact nginx rewrite equivalent; verify redirect escaping');
}

/** The still-encoded request path without its query, captured only when the target uses it. */
function nginxRequestPath(replacement: string, id: string, output: string[], indent: string): string {
  const name = `apache_${id}_path`;
  if (/%\{REQUEST_URI}/i.test(replacement)) output.push(`${indent}if ($request_uri ~ "^(?<${name}>[^?]*)") { }`);
  return `$${name}`;
}

function isInsideSection(directive: Directive): boolean {
  for (let parent = directive.parent; parent; parent = parent.parent) {
    if (!['virtualhost', 'ifmodule'].includes(parent.key)) return true;
  }
  return false;
}

/** Apache redirects to an absolute URL even without the R flag. */
function rewriteRedirect(rule: Directive, flags: RewriteFlags): number | undefined {
  return flags.redirect ?? (/^https?:\/\//i.test(rule.args[1].value) ? 302 : undefined);
}

function matchesEveryPath(pattern: string): boolean {
  return isTrivialRewritePattern(pattern) || ['(.*)', '^(.*)$', '^(.*)'].includes(pattern);
}

function conditionReferences(replacement: string): number[] {
  return [...new Set([...replacement.matchAll(/%([0-9])/g)].map((match) => Number(match[1])))];
}

/** The condition %N refers to: the last one that matches a regex. Negated, file and string tests capture nothing. */
function capturingCondition(conditions: readonly Directive[]): Directive | undefined {
  return conditions.filter((condition) => !/^(?:!|=|-[fd]$)/.test(condition.args[1].value)).at(-1);
}

/** Turn capturing group `group` (0 is the whole match) into a named one, or return undefined when there is no such unnamed group. */
function nameGroup(pattern: string, group: number, name: string): string | undefined {
  if (group === 0) return `(?<${name}>${pattern})`;
  let count = 0;
  let found = false;
  const result = pattern.replace(PATTERN_TOKEN, (token) => {
    if (!token.startsWith('(')) return token;
    count += 1;
    if (count !== group || token !== '(') return token;
    found = true;
    return `(?<${name}>`;
  });
  return found ? result : undefined;
}

function emitCaddyRewrite(
  rule: Directive,
  conditions: readonly Directive[],
  flags: RewriteFlags,
  output: string[],
  indent: string,
  id: string,
  context: Context
): void {
  const pattern = `${flags.noCase ? '(?i)' : ''}${apachePathRegex(rule.args[0].value, context.htaccess)}`;
  const requestUriCondition = conditions.find((condition) => condition.args[0]?.value.toUpperCase() === '%{REQUEST_URI}');
  const canUseConditionPattern = Boolean(requestUriCondition) && isTrivialRewritePattern(rule.args[0].value) && !/\$[0-9]/.test(rule.args[1].value);
  output.push(`${indent}@${id} {`);
  if (!canUseConditionPattern) output.push(`${indent}  path_regexp ${id} ${quoteCaddy(pattern)}`);
  conditions.forEach((condition, index) => {
    if (condition === requestUriCondition && !canUseConditionPattern) {
      todo(context, condition, 'Caddy cannot combine two path regular expressions in one named matcher; verify the RewriteRule path');
      return;
    }
    output.push(...caddyCondition(condition, id, index, indent));
  });
  output.push(`${indent}}`);
  const capture = conditions.indexOf(capturingCondition(conditions)!);
  const replacement = caddyReplacement(rule.args[1].value, id, `${id}_condition_${capture}`);
  const redirect = rewriteRedirect(rule, flags);
  const query = /\?|%\{REQUEST_URI}/i.test(rule.args[1].value) ? '' : CADDY_QUERY;
  if (redirect) output.push(`${indent}redir @${id} ${quoteCaddy(`${replacement}${query}`)} ${redirect}`);
  else output.push(`${indent}rewrite @${id} ${quoteCaddy(replacement)}`);
  if (flags.queryStringAppend) output.push(`${indent}# QSA: Caddy keeps the request query unless the replacement supplies one.`);
  if (flags.noEscape) todo(context, rule, 'NE has no exact Caddy redirect equivalent; verify redirect escaping');
}

function isTrivialRewritePattern(pattern: string): boolean {
  return ['^', '.*', '^.*$', '.'].includes(pattern);
}

function rewriteFlags(raw: string | undefined): RewriteFlags {
  const values = raw?.replace(/^\[|\]$/g, '').split(',').filter(Boolean) ?? [];
  let redirect: number | undefined;
  const unsupported: string[] = [];
  for (const value of values) {
    const [name, parameter] = value.split('=', 2);
    const upper = name.toUpperCase();
    if (upper === 'R' || upper === 'REDIRECT') redirect = parameter ? Number(parameter) : 302;
    else if (!['L', 'LAST', 'NC', 'NOCASE', 'QSA', 'QSAPPEND', 'NE', 'NOESCAPE'].includes(upper)) unsupported.push(value);
  }
  return {
    last: values.some((value) => ['L', 'LAST'].includes(value.split('=', 1)[0].toUpperCase())),
    noCase: values.some((value) => ['NC', 'NOCASE'].includes(value.split('=', 1)[0].toUpperCase())),
    queryStringAppend: values.some((value) => ['QSA', 'QSAPPEND'].includes(value.split('=', 1)[0].toUpperCase())),
    noEscape: values.some((value) => ['NE', 'NOESCAPE'].includes(value.split('=', 1)[0].toUpperCase())),
    redirect: Number.isInteger(redirect) ? redirect : undefined,
    unsupported,
  };
}

function isCommonCondition(condition: Directive): boolean {
  if (condition.args.length < 2) return false;
  const rawFlags = condition.args[2]?.value.replace(/^\[|\]$/g, '').split(',').filter(Boolean) ?? [];
  if (rawFlags.some((flag) => !['NC', 'NOCASE'].includes(flag.toUpperCase()))) return false;
  const subject = condition.args[0].value.toUpperCase();
  const test = condition.args[1].value;
  if (subject === '%{REQUEST_FILENAME}') return /^!?-[fd]$/.test(test);
  return ['%{HTTP_HOST}', '%{HTTPS}', '%{REQUEST_URI}'].includes(subject);
}

function nginxInverseCondition(condition: Directive, names: readonly (readonly [number, string])[]): string | undefined {
  const [subjectToken, testToken, flagToken] = condition.args;
  if (!subjectToken || !testToken) return undefined;
  const subject = subjectToken.value.toUpperCase();
  const test = testToken.value;
  const noCase = flagToken?.value.toUpperCase().includes('NC') ?? false;
  if (subject === '%{REQUEST_FILENAME}') {
    const match = /^(!?)-([fd])$/.exec(test);
    if (!match) return undefined;
    const operator = match[1] === '!' ? `-${match[2]}` : `!-${match[2]}`;
    return `${operator} $request_filename`;
  }
  if (subject === '%{HTTPS}') {
    const wantsHttps = !['off', '!=on', '=off'].includes(test.toLowerCase());
    return wantsHttps ? '$scheme != https' : '$scheme = https';
  }
  const variable = subject === '%{HTTP_HOST}' ? '$host' : subject === '%{REQUEST_URI}' ? '$uri' : undefined;
  if (!variable) return undefined;
  const negated = test.startsWith('!');
  const exact = /^!?=/.test(test);
  const patternValue = test.replace(/^!/, '').replace(/^=/, '');
  const pattern = exact
    ? `^${escapeRegex(patternValue)}$`
    : names.reduce((value, [group, name]) => nameGroup(value, group, name) ?? value, patternValue);
  const operator = negated ? (noCase ? '~*' : '~') : (noCase ? '!~*' : '!~');
  return `${variable} ${operator} ${quoteNginx(pattern)}`;
}

function caddyCondition(condition: Directive, id: string, index: number, indent: string): string[] {
  const [subjectToken, testToken, flagToken] = condition.args;
  if (!subjectToken || !testToken) return [];
  const subject = subjectToken.value.toUpperCase();
  const test = testToken.value;
  const noCase = flagToken?.value.toUpperCase().includes('NC') ?? false;
  if (subject === '%{REQUEST_FILENAME}') {
    const match = /^(!?)-([fd])$/.exec(test);
    if (!match) return [];
    const candidate = match[2] === 'd' ? '{path}/' : '{path}';
    if (match[1] === '!') return [`${indent}  not file ${candidate}`];
    return [`${indent}  file ${candidate}`];
  }
  if (subject === '%{HTTPS}') {
    const wantsHttps = !['off', '!=on', '=off'].includes(test.toLowerCase());
    return [`${indent}  protocol ${wantsHttps ? 'https' : 'http'}`];
  }
  const exact = /^!?=/.test(test);
  const patternValue = test.replace(/^!/, '').replace(/^=/, '');
  const pattern = `${noCase ? '(?i)' : ''}${exact ? `^${escapeRegex(patternValue)}$` : patternValue}`;
  const negated = test.startsWith('!');
  const matcher = subject === '%{HTTP_HOST}'
    ? `header_regexp ${id}_condition_${index} Host ${quoteCaddy(pattern)}`
    : `path_regexp ${id}_condition_${index} ${quoteCaddy(pattern)}`;
  return negated ? [`${indent}  not {`, `${indent}    ${matcher}`, `${indent}  }`] : [`${indent}  ${matcher}`];
}

function isFrontController(rule: Directive, conditions: readonly Directive[], flags: RewriteFlags): boolean {
  if (flags.redirect || !/index\.php/i.test(rule.args[1]?.value ?? '')) return false;
  return conditions.some((condition) => condition.args[0]?.value.toUpperCase() === '%{REQUEST_FILENAME}' && condition.args[1]?.value === '!-f');
}

function emitFrontController(rule: Directive, conditions: readonly Directive[], target: Target, output: string[], indent: string): void {
  const hasDirectoryGuard = conditions.some((condition) => condition.args[1]?.value === '!-d');
  const raw = rule.args[1].value;
  const destination = raw.startsWith('/') ? raw : `/${raw}`;
  if (target === 'nginx') {
    const fallback = destination.replace(/\$1/g, '$uri');
    output.push(`${indent}try_files $uri${hasDirectoryGuard ? ' $uri/' : ''} ${quoteNginx(`${fallback}$is_args$args`)};`);
  } else {
    const fallback = destination.replace(/\$1/g, '{path}');
    output.push(`${indent}try_files {path}${hasDirectoryGuard ? ' {path}/' : ''} ${quoteCaddy(`${fallback}?{query}`)}`);
  }
}

function emitErrorDocument(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  const code = Number(directive.args[0]?.value);
  const destination = directive.args.slice(1).map((arg) => arg.value).join(' ');
  if (!Number.isInteger(code) || !destination) return;
  context.mapped.add(directive);
  if (target === 'nginx') {
    output.push(`${indent}error_page ${code} ${quoteNginx(destination)};`);
    if (context.scripts.fastCgi.length > 0 && destination.startsWith('/') && coversFile(context.scripts.anyScript, destination.replace(/\?.*/, ''))) {
      todo(context, directive, `nginx sends the status this script sets, so it has to set ${code} itself`);
    }
  } else if (destination.startsWith('/') && coversFile(context.scripts.anyScript, destination.replace(/\?.*/, ''))) {
    todo(context, directive, 'the error page is a script and Caddy would send its source');
  } else if (destination.startsWith('/')) {
    const name = `error_${code}_${context.ruleIndex += 1}`;
    output.push(`${indent}handle_errors {`);
    output.push(`${indent}  @${name} expression {err.status_code} == ${code}`);
    output.push(`${indent}  handle @${name} {`);
    output.push(`${indent}    rewrite * ${quoteCaddy(destination)}`);
    output.push(`${indent}    file_server`);
    output.push(`${indent}  }`);
    output.push(`${indent}}`);
  } else {
    todo(context, directive, 'Caddy error handler needs a file path; inline messages need manual conversion');
  }
}

/** Whether a path test may hold for a file. */
function coversFile(expr: Expr, path: string): boolean {
  if (expr.kind === 'path') return matchesOrUnsure(expr.pattern, path);
  if (expr.kind === 'or') return expr.items.some((item) => coversFile(item, path));
  if (expr.kind === 'and') return expr.items.every((item) => coversFile(item, path));
  return expr.kind !== 'not' || expr.item.kind !== 'path' || !matchesOrUnsure(expr.item.pattern, path);
}

function emitHeader(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  const rule = headerRule(directive);
  if (!rule || context.mapped.has(directive) || !['set', 'unset'].includes(rule.action)) return;
  const { action, name, value } = rule;
  if (rule.conditional || (target === 'nginx' && value.includes('$'))) {
    todo(context, directive, 'conditional or computed response header needs manual conversion');
    return;
  }
  if (target === 'nginx' && action === 'unset') {
    todo(context, directive, 'removing response headers needs the third-party nginx headers-more module');
    return;
  }
  context.mapped.add(directive);
  if (target === 'nginx') {
    output.push(nginxHeader(rule, indent));
    return;
  }
  // Apache sends a name from both of its header lists; Caddy has one, where a set replaces the other and an unset removes it.
  const twins = context.siteHeaders.filter((other) => {
    const twin = headerRule(other)!;
    return twin.always !== rule.always && twin.name.toLowerCase() === name.toLowerCase() && isPlainSet(twin, 'caddy');
  });
  if (twins.length > 0 && isInsideSection(directive)) todo(context, directive, 'Caddy would replace the header of the same name that Apache also sends');
  else if (action === 'unset') {
    if (twins.length === 0) output.push(`${indent}header -${quoteCaddy(name)}`);
  } else output.push(`${indent}header ${quoteCaddy(`${twins.some((twin) => context.mapped.has(twin)) ? '+' : ''}${name}`)} ${quoteCaddy(value.replaceAll('%%', '%'))}`);
}

function isPlainSet(rule: HeaderRule, target: Target): boolean {
  return rule.action === 'set' && !rule.conditional && !(target === 'nginx' && rule.value.includes('$'));
}

function nginxHeader({ name, value }: HeaderRule, indent: string): string {
  return `${indent}add_header ${quoteNginx(name)} ${quoteNginx(value.replaceAll('%%', '%'))} always;`;
}

function emitExpires(directive: Directive, context: Context, target: Target): void {
  const mime = directive.args[0]?.value;
  const duration = expirySeconds(directive.args.slice(1).map((arg) => arg.value).join(' '));
  if (!mime || duration === undefined) return;
  if (target === 'caddy') {
    todo(context, directive, 'Caddy core cannot select a response header by the response Content-Type');
    return;
  }
  context.mapped.add(directive);
  // nginx rejects a map with a repeated type; Apache uses the last one.
  const repeated = context.expires.findIndex((entry) => entry.mime.toLowerCase() === mime.toLowerCase());
  if (repeated >= 0) context.expires.splice(repeated, 1);
  context.expires.push({ mime, seconds: duration });
}

function expirySeconds(value: string): number | undefined {
  const normalized = value.toLowerCase().replace(/^access plus\s+|^modification plus\s+/, '');
  const match = /^(\d+)\s*(second|minute|hour|day|week|month|year)s?$/.exec(normalized);
  if (!match) return undefined;
  const factors: Readonly<Record<string, number>> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
  return Number(match[1]) * factors[match[2]];
}

function emitDirectoryIndex(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  if (directive.args.length === 0) return;
  if (target === 'caddy' && isInsideSection(directive)) {
    todo(context, directive, 'file_server in a section would answer before the routes that follow');
    return;
  }
  context.mapped.add(directive);
  if (target === 'nginx') output.push(`${indent}index ${directive.args.map((arg) => quoteNginx(arg.value)).join(' ')};`);
  else {
    output.push(`${indent}file_server {`);
    output.push(`${indent}  index ${directive.args.map((arg) => quoteCaddy(arg.value)).join(' ')}`);
    output.push(`${indent}}`);
  }
}

function emitOptions(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  const values = directive.args.map((arg) => arg.value.toLowerCase());
  if (values.includes('-indexes')) {
    context.mapped.add(directive);
    const line = target === 'nginx' ? `${indent}autoindex off;` : `${indent}# Options -Indexes: Caddy directory browsing is off by default.`;
    // nginx rejects a repeated autoindex.
    if (!output.includes(line)) output.push(line);
    const unsupported = directive.args.map((arg) => arg.value).filter((value) => value.toLowerCase() !== '-indexes');
    if (unsupported.length > 0) todo(context, directive, `other Options need review: ${unsupported.join(', ')}`);
  }
}

function emitNginxProxy({ path, mapping }: ProxyRoute, output: string[], indent: string): void {
  // `^~` keeps the regex locations of other sections from taking the request.
  const matcher = `${path === mapping.source && !path.endsWith('/') ? '=' : '^~'} ${quoteNginx(path)}`;
  if (isException(mapping)) {
    output.push(`${indent}location ${matcher} { }`);
    return;
  }
  const { scheme, authority, path: base, preserveHost } = mapping.upstream!;
  // Without a trailing slash Apache maps the path itself and everything below it, but not longer names.
  const uri = path === mapping.source ? (path.endsWith('/') ? base : base || '/') : `${base}/`;
  output.push(`${indent}location ${matcher} {`);
  if (preserveHost) output.push(`${indent}  proxy_set_header Host $http_host;`);
  output.push(`${indent}  proxy_set_header X-Forwarded-Host $http_host;`);
  output.push(`${indent}  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`);
  output.push(`${indent}  proxy_set_header X-Forwarded-Proto $scheme;`);
  if (scheme === 'https') {
    output.push(`${indent}  # TODO: nginx does not check this certificate until proxy_ssl_trusted_certificate and proxy_ssl_verify are set.`);
    output.push(`${indent}  proxy_ssl_server_name on;`);
  }
  output.push(`${indent}  proxy_pass ${quoteNginx(`${scheme}://${authority}${uri}`)};`);
  output.push(`${indent}}`);
}

function emitCaddyProxy({ path, mapping }: ProxyRoute, name: string, output: string[], indent: string): void {
  const below = path.endsWith('/');
  // A `path` matcher ignores case, which would skip access rules and take requests of other routes.
  if (path !== '/') output.push(`${indent}@${name} path_regexp ${quoteCaddy(`^${escapeRegex(path)}${below ? '' : '$'}`)}`);
  output.push(`${indent}handle${path === '/' ? '' : ` @${name}`} {`);
  if (isException(mapping)) {
    output.push(`${indent}  file_server`, `${indent}}`);
    return;
  }
  const { scheme, authority, host, path: base, preserveHost } = mapping.upstream!;
  const prefix = path.replace(/\/$/, '');
  const changes = prefix ? [`uri strip_prefix ${quoteCaddy(prefix)}`] : [];
  if (base && base !== '/') {
    // The stripped URI keeps its leading slash, which the base path of a source with a trailing slash already has.
    changes.push(`rewrite * ${quoteCaddy(below ? `${path === mapping.source ? base.replace(/\/$/, '') : base}{uri}` : base)}`);
  }
  // Caddy runs `rewrite` before `uri` unless a `route` keeps their order.
  if (changes.length > 1) output.push(`${indent}  route {`, ...changes.map((line) => `${indent}    ${line}`), `${indent}  }`);
  else output.push(...changes.map((line) => `${indent}  ${line}`));
  output.push(`${indent}  reverse_proxy ${quoteCaddy(`${scheme === 'https' ? 'https://' : ''}${authority}`)} {`);
  output.push(`${indent}    header_up Host ${quoteCaddy(preserveHost ? '{hostport}' : host)}`);
  output.push(`${indent}  }`, `${indent}}`);
}

/** The URL-path regex of a `*Match`, `~` or wildcard section, or undefined for a literal section. */
function sectionRegex(section: Directive): string | undefined {
  const tilde = section.args[0]?.value === '~';
  if (!tilde && !section.key.endsWith('match')) {
    const name = section.args[0]?.value ?? '';
    if (!isGlob(name)) return undefined;
    return section.key === 'files' ? `/${globRegex(name)}$` : `^${globRegex(name)}$`;
  }
  const pattern = section.args[tilde ? 1 : 0]?.value ?? '.*';
  // <Files> patterns match the file name alone, which starts after a slash in the URL path.
  return section.key.startsWith('files') ? pattern.replace(PATTERN_TOKEN, (token) => token === '^' ? '/' : token) : pattern;
}

function nginxSectionMatcher(section: Directive): string {
  const regex = sectionRegex(section);
  if (regex !== undefined) return `~ ${quoteNginx(regex)}`;
  const value = section.args[0]?.value ?? '.*';
  if (section.key.startsWith('location')) return value === '/' ? '/' : `^~ ${quoteNginx(value)}`;
  return `~ ${quoteNginx(`/${escapeRegex(value)}$`)}`;
}

function caddySectionMatcher(section: Directive, name: string): { definition: string } {
  const regex = sectionRegex(section);
  if (regex !== undefined) return { definition: `@${name} path_regexp ${name} ${quoteCaddy(regex)}` };
  const value = section.args[0]?.value ?? '.*';
  if (section.key.startsWith('location')) return { definition: `@${name} path ${quoteCaddy(value === '/' ? '/*' : `${value}*`)}` };
  return { definition: `@${name} path ${quoteCaddy(`*/${value}`)}` };
}

function flushOrphanConditions(conditions: readonly Directive[], context: Context): void {
  conditions.forEach((condition) => todo(context, condition, 'RewriteCond is not followed by a RewriteRule in this scope'));
}

function addUnmappedTodos(unit: ConversionUnit, context: Context): void {
  for (const directive of walkDirectives(unit.directives)) {
    if (!context.mapped.has(directive)) todo(context, directive, 'not mapped');
  }
}

function todo(context: Context, directive: Directive, reason: string): void {
  context.mapped.add(directive);
  const original = originalLine(context.text, directive);
  const key = `${directive.range.start.line}:${reason}:${original}`;
  if (context.todoKeys.has(key)) return;
  context.todoKeys.add(key);
  context.todos.push({ directive, reason, original });
}

function originalLine(text: string, directive: Directive): string {
  const range = directive.block?.openRange ?? directive.range;
  const lines = text.split(/\r?\n/).slice(range.start.line, range.end.line + 1);
  return lines.join(' ').trim().replace(/\s+/g, ' ');
}

function appendTodos(output: string[], todos: readonly Todo[], indent: string): void {
  if (todos.length === 0) return;
  output.push('', `${indent}# TODO: review Apache directives without an exact target-server equivalent.`);
  output.push(...todos.map((item) => `${indent}${todoLine(item)}`));
}

function todoLine({ reason, original }: Todo): string {
  return `# TODO (${reason}): ${original}`;
}

function apachePathRegex(pattern: string, htaccess: boolean): string {
  if (!htaccess || pattern.startsWith('^/')) return pattern;
  if (pattern.startsWith('^')) return `^/${pattern.slice(1)}`;
  return pattern.startsWith('/') ? pattern : `/${pattern}`;
}

function nginxReplacement(value: string, requestUri = '$request_uri'): string {
  let result = value
    .replace(/%\{HTTP_HOST}/gi, '$host')
    .replace(/%\{REQUEST_URI}/gi, () => requestUri)
    .replace(/%\{QUERY_STRING}/gi, '$args');
  if (!/^(?:https?:|\/|\$)/i.test(result)) result = `/${result}`;
  return result;
}

function caddyReplacement(value: string, regexName: string, conditionName = ''): string {
  let result = caddyVariables(value).replace(/\$([0-9])/g, `{re.${regexName}.$1}`).replace(/%([0-9])/g, `{re.${conditionName}.$1}`);
  if (!/^(?:https?:|\/|\{)/i.test(result)) result = `/${result}`;
  return result;
}

function caddyVariables(value: string): string {
  return value
    .replace(/%\{HTTP_HOST}/gi, '{host}')
    .replace(/%\{REQUEST_URI}/gi, value.includes('?') ? '{path}' : '{uri}')
    .replace(/%\{QUERY_STRING}/gi, '{query}');
}

function caddyProtocol(value: string): string {
  const lower = value.toLowerCase();
  return lower === 'tlsv1' ? 'tls1.0' : lower.replace(/^tlsv/, 'tls');
}

function caddyAddresses(metadata: ServerMetadata, htaccess: boolean, index: number): string[] {
  if (htaccess) return [`http://localhost${index === 0 ? '' : `:${8080 + index}`}`];
  const names = metadata.names.length > 0 ? metadata.names : ['localhost'];
  return names.map((name) => {
    if (metadata.tls) return metadata.port === 443 ? name : `https://${name}:${metadata.port}`;
    return metadata.port === 80 ? `http://${name}` : `http://${name}:${metadata.port}`;
  });
}

function quoteNginx(value: string): string {
  return /^[A-Za-z0-9_./:~*?=+${}-]+$/.test(value) ? value : `"${value.replace(/(["\\])/g, '\\$1')}"`;
}

function quoteCaddy(value: string): string {
  if (/^[A-Za-z0-9_./:~*?=+${}-]+$/.test(value)) return value;
  // Inside double quotes Caddy only unescapes \", so a doubled backslash would stay doubled.
  if (value.includes('\\') && !value.includes('`')) return `\`${value}\``;
  return `"${value.replaceAll('"', '\\"')}"`;
}
