import { Position } from 'vscode-languageserver-types';
import { ApacheDocument, Directive } from '../parser/ast';
import { directiveAt, walkDirectives } from '../parser/parser';
import { AccessPolicy, accessPolicy, AccessStep, deniedBy, Denial, escapeRegex, globRegex, isGlob, matchesOrUnsure, prefixRegex, replacesAddress, rewriteDenial } from './access';
import { and, caddyExpression, Expr, FALSE, not, NginxTests, or, REWRITTEN } from './expression';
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
  /** Access rules every request must pass, whatever location or route it ends up in. */
  access: AccessPolicy;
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
}

interface NginxConversion {
  readonly server: string;
  readonly httpPrelude: readonly string[];
}

type Target = 'nginx' | 'caddy';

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
  if (command === CONVERT_TO_NGINX) {
    const conversions = units.map((unit, index) => nginxServer(unit, text, document, index));
    const httpPrelude = conversions.flatMap((conversion) => conversion.httpPrelude);
    const beforeServers = httpPrelude.length > 0 ? `${httpPrelude.join('\n')}\n\n` : '';
    return {
      content: `# Generated from Apache by Apache Config (GMM). Review every TODO before deployment.\nworker_processes 1;\nevents {}\nhttp {\n  include /etc/nginx/mime.types;\n  default_type application/octet-stream;\n\n${beforeServers}${conversions.map((conversion) => conversion.server).join('\n\n')}\n}\n`,
      language: 'nginx',
      title: 'Converted nginx configuration',
      unitCount: units.length,
    };
  }
  const sites = units.map((unit, index) => caddySite(unit, text, document, index));
  return {
    content: `# Generated from Apache by Apache Config (GMM). Review every TODO before deployment.\n${sites.join('\n\n')}\n`,
    language: 'caddyfile',
    title: 'Converted Caddyfile',
    unitCount: units.length,
  };
}

function selectedUnits(document: ApacheDocument, position?: Position): ConversionUnit[] {
  if (document.htaccess) return [{ directives: document.directives }];
  const virtualHosts = [...walkDirectives(document.directives)].filter((directive) => directive.key === 'virtualhost' && directive.block);
  if (!position) return virtualHosts.map((section) => ({ section, directives: section.block!.children }));
  let current = directiveAt(document.directives, position.line, position.character);
  while (current && current.key !== 'virtualhost') current = current.parent;
  return current?.block ? [{ section: current, directives: current.block.children }] : virtualHosts.map((section) => ({ section, directives: section.block!.children }));
}

function createContext(text: string, document: ApacheDocument, unitIndex: number): Context {
  return {
    text,
    htaccess: document.htaccess,
    mapped: new Set(),
    todos: [],
    todoKeys: new Set(),
    unitIndex,
    expires: [],
    nginxTests: new NginxTests(`apache_${unitIndex + 1}`),
    addressReplaced: replacesAddress(document),
    access: { chains: [], denials: [] },
    rewriteDenials: [],
    ruleIndex: 0,
    sectionIndex: 0,
  };
}

function readAccess(unit: ConversionUnit, document: ApacheDocument, metadata: ServerMetadata, context: Context, target: Target): void {
  const documentRoot = metadata.documentRoot ?? document.directives.find((directive) => directive.key === 'documentroot')?.args[0]?.value;
  context.access = accessPolicy({
    document,
    directives: unit.directives,
    target,
    documentRoot,
    proxied: proxiedRequests(unit),
    map: (directive) => context.mapped.add(directive),
    todo: (directive, reason) => todo(context, directive, reason),
  });
}

function hasAccessRules(context: Context): boolean {
  return context.access.denials.length > 0 || context.access.chains.length > 0;
}

function nginxServer(unit: ConversionUnit, text: string, document: ApacheDocument, index: number): NginxConversion {
  const { htaccess } = document;
  const context = createContext(text, document, index);
  const metadata = metadataOf(unit, context);
  readAccess(unit, document, metadata, context, 'nginx');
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
  emitScope(unit.directives, context, 'nginx', scope, prelude, '    ');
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
  body.push(...login);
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
  appendTodos(body, context, '    ');
  return {
    server: `  # Source ${htaccess ? '.htaccess' : `<VirtualHost> ${index + 1}`}\n  server {\n${body.join('\n')}\n  }`,
    httpPrelude: prelude,
  };
}

function caddySite(unit: ConversionUnit, text: string, document: ApacheDocument, index: number): string {
  const { htaccess } = document;
  const context = createContext(text, document, index);
  const metadata = metadataOf(unit, context);
  readAccess(unit, document, metadata, context, 'caddy');
  const body: string[] = [];
  const unusedPrelude: string[] = [];
  body.push(`  root * ${quoteCaddy(metadata.documentRoot ?? '/srv')}`);
  if (!metadata.documentRoot) body.push('  # TODO: set the site document root.');
  if (metadata.certificate && metadata.certificateKey) {
    if (metadata.protocols.length > 0) {
      body.push(`  tls ${quoteCaddy(metadata.certificate)} ${quoteCaddy(metadata.certificateKey)} {`);
      body.push(`    protocols ${metadata.protocols.map(caddyProtocol).join(' ')}`);
      body.push('  }');
    } else {
      body.push(`  tls ${quoteCaddy(metadata.certificate)} ${quoteCaddy(metadata.certificateKey)}`);
    }
  } else if (metadata.certificate || metadata.certificateKey) {
    const directive = unit.directives.find((candidate) => candidate.key === (metadata.certificate ? 'sslcertificatefile' : 'sslcertificatekeyfile'));
    if (directive) todo(context, directive, 'Caddy needs both certificate and key paths');
  }
  const scope: string[] = [];
  emitScope(unit.directives, context, 'caddy', scope, unusedPrelude, '  ');
  scope.push('  file_server');
  if (hasAccessRules(context) || context.rewriteDenials.length > 0) body.push(...caddyRoute(scope, unit, context));
  else body.push(...scope);
  addUnmappedTodos(unit, context);
  appendTodos(body, context, '  ');
  const addresses = caddyAddresses(metadata, htaccess, index);
  return `${addresses.join(', ')} {\n${body.join('\n')}\n}`;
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
  const matcher = when.kind === 'path' ? `path_regexp ${quoteCaddy(when.pattern)}` : `expression \`${caddyExpression(when)}\``;
  output.push(`${indent}@${name} ${matcher}`, `${indent}respond @${name} ${status}`);
}

/** Caddy sorts site directives and would run `handle` before `respond`; `route` keeps the order Apache works in. */
function caddyRoute(scope: readonly string[], unit: ConversionUnit, context: Context): string[] {
  const site: string[] = [];
  const rewrites: string[] = [];
  const rest: string[] = [];
  for (const chunk of topLevelBlocks(scope)) {
    const directive = chunk[0].trim().split(/\s/)[0];
    if (directive.startsWith('#') || ['header', 'handle_errors'].includes(directive)) site.push(...chunk);
    else if (directive.startsWith('@') || ['redir', 'rewrite', 'try_files', 'respond'].includes(directive)) rewrites.push(...chunk);
    else rest.push(...chunk);
  }
  const access: string[] = [];
  const denied = [...context.access.chains.map((chain): Denial => ({ when: deniedBy(chain), status: 403 })), ...context.access.denials];
  denied.forEach((denial, index) => emitCaddyDenial(denial, `apache_denied_${index + 1}`, access, '  '));
  const responses = access.filter((line) => line.startsWith('  respond'));
  const changesPath = rewrites.some((line) => /^ {2}(?:rewrite|try_files) /.test(line));
  // See nginxServer for the order.
  const route = context.htaccess || changesPath ? [...access, ...rewrites, ...(changesPath ? responses : [])] : [...rewrites, ...access];
  const indexes = unit.directives.filter((directive) => directive.key === 'directoryindex').flatMap((directive) => directive.args.map((arg) => arg.value));
  const denials = [...denied, ...context.rewriteDenials];
  if (denials.some(({ when }) => dependsOnIndex(when, indexes.length > 0 ? indexes : ['index.html', 'index.txt']))) {
    // file_server serves the index file under the directory's path, so the rules on file names have to see its own.
    route.push(
      '  @apache_index {',
      '    path */',
      `    file ${(indexes.length > 0 ? indexes : ['index.html', 'index.txt']).map((name) => quoteCaddy(`{path}/${name}`)).join(' ')}`,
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
  return [...site, '  route {', ...[...route, ...rest].map((line) => `  ${line}`), '  }'];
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
  const documentRoot = unit.directives.find((directive) => directive.key === 'documentroot');
  if (documentRoot) context.mapped.add(documentRoot);
  const sslEngine = unit.directives.find((directive) => directive.key === 'sslengine');
  if (sslEngine) context.mapped.add(sslEngine);
  const certificate = unit.directives.find((directive) => directive.key === 'sslcertificatefile');
  const certificateKey = unit.directives.find((directive) => directive.key === 'sslcertificatekeyfile');
  if (certificate) context.mapped.add(certificate);
  if (certificateKey) context.mapped.add(certificateKey);
  const protocolDirective = unit.directives.find((directive) => directive.key === 'sslprotocol');
  if (protocolDirective) context.mapped.add(protocolDirective);
  const port = virtualHostPort(unit.section) ?? (sslEngine?.args[0]?.value.toLowerCase() === 'on' ? 443 : 80);
  const tls = port === 443 || sslEngine?.args[0]?.value.toLowerCase() === 'on' || Boolean(certificate || certificateKey);
  return {
    names,
    port,
    documentRoot: documentRoot?.args[0]?.value,
    tls,
    certificate: certificate?.args[0]?.value,
    certificateKey: certificateKey?.args[0]?.value,
    protocols: apacheProtocols(protocolDirective),
  };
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
    todo(context, section, 'module availability condition omitted');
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
    if (target === 'nginx') {
      emitScope(section.block!.children, context, target, content, prelude, `${indent}  `);
      if (content.length === 0) return;
      output.push(`${indent}location ${nginxSectionMatcher(section)} {`, ...content, `${indent}}`);
    } else {
      emitScope(section.block!.children, context, target, content, prelude, `${indent}  `);
      if (content.length === 0) return;
      output.push(`${indent}${caddySectionMatcher(section, name).definition}`, `${indent}route @${name} {`, ...content, `${indent}}`);
    }
    return;
  }
  if (!context.mapped.has(section)) todo(context, section, 'section has no exact target-server equivalent');
  for (const child of walkDirectives(section.block!.children)) {
    if (!context.mapped.has(child)) todo(context, child, `inside unsupported <${section.name}> section`);
  }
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
    case 'proxypass':
      emitProxyPass(directive, context, target, output, indent);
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
  if (target === 'caddy' && regex && !isRe2Compatible(source)) {
    todo(context, directive, RE2_REASON);
    return;
  }
  context.mapped.add(directive);
  // Apache appends the request query unless the target has its own.
  const keepsQuery = !destination.includes('?');
  if (target === 'nginx') {
    const pattern = regex ? source : `^${escapeRegex(source)}(.*)$`;
    const targetValue = regex ? nginxReplacement(destination) : `${nginxReplacement(destination)}$1`;
    // Apache redirects before it checks access, except in .htaccess.
    const early = hasAccessRules(context) && !context.htaccess && directive.parent?.key === 'virtualhost';
    output.push(early ? `${indent}if ($uri ~ "${pattern.replace(/(["\\])/g, '\\$1')}") {` : `${indent}location ~ ${quoteNginx(pattern)} {`);
    output.push(`${indent}  return ${status} ${quoteNginx(`${targetValue}${keepsQuery ? '$is_args$args' : ''}`)};`);
    output.push(`${indent}}`);
  } else {
    context.ruleIndex += 1;
    const name = `redirect_${context.unitIndex + 1}_${context.ruleIndex}`;
    const pattern = regex ? apachePathRegex(source, context.htaccess) : `^${escapeRegex(source)}(.*)$`;
    output.push(`${indent}@${name} path_regexp ${name} ${quoteCaddy(pattern)}`);
    output.push(`${indent}redir @${name} ${quoteCaddy(`${regex ? caddyReplacement(destination, name) : `${caddyVariables(destination)}{re.${name}.1}`}${keepsQuery ? CADDY_QUERY : ''}`)} ${status}`);
  }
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

function emitHeader(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  const [actionToken, nameToken, ...valueTokens] = directive.args;
  if (!actionToken || !nameToken) return;
  const action = actionToken.value.toLowerCase();
  const value = valueTokens.map((token) => token.value).join(' ');
  if (!['set', 'unset'].includes(action)) return;
  if (valueTokens.some((token) => /^env=|^expr=/i.test(token.value))) {
    todo(context, directive, 'conditional response header needs manual conversion');
    return;
  }
  if (target === 'nginx' && action === 'unset') {
    todo(context, directive, 'removing response headers needs the third-party nginx headers-more module');
    return;
  }
  context.mapped.add(directive);
  if (target === 'nginx') output.push(`${indent}add_header ${quoteNginx(nameToken.value)} ${quoteNginx(value)} always;`);
  else if (action === 'unset') output.push(`${indent}header -${quoteCaddy(nameToken.value)}`);
  else output.push(`${indent}header ${quoteCaddy(nameToken.value)} ${quoteCaddy(value)}`);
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
    output.push(target === 'nginx' ? `${indent}autoindex off;` : `${indent}# Options -Indexes: Caddy directory browsing is off by default.`);
    const unsupported = directive.args.map((arg) => arg.value).filter((value) => value.toLowerCase() !== '-indexes');
    if (unsupported.length > 0) todo(context, directive, `other Options need review: ${unsupported.join(', ')}`);
  }
}

function isConvertedProxyPass(directive: Directive): boolean {
  return directive.key === 'proxypass' && Boolean(directive.args[0]?.value) && /^https?:\/\//i.test(directive.args[1]?.value ?? '');
}

function proxiedRequests(unit: ConversionUnit): Expr {
  let proxied: Expr = FALSE;
  // The first ProxyPass that covers a path wins.
  for (const directive of [...walkDirectives(unit.directives)].reverse()) {
    const covered: Expr = { kind: 'path', pattern: prefixRegex(directive.args[0]?.value ?? '') };
    if (isConvertedProxyPass(directive)) proxied = or(covered, proxied);
    else if (isProxyException(directive)) proxied = and(not(covered), proxied);
  }
  return proxied;
}

function isProxyException(directive: Directive): boolean {
  return directive.key === 'proxypass' && directive.args[1]?.value === '!' && directive.args[0].value.startsWith('/');
}

/** `ProxyPass /path !` keeps a path away from the upstream; the site's own files answer it. */
function emitProxyException(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  context.mapped.add(directive);
  const path = directive.args[0].value;
  const paths = path.endsWith('/') ? [path] : [`${path}/`, path];
  for (const covered of paths) {
    const below = covered.endsWith('/');
    if (target === 'nginx') output.push(`${indent}location ${below ? '^~' : '='} ${quoteNginx(covered)} { }`);
    else output.push(`${indent}handle ${quoteCaddy(below ? `${covered}*` : covered)} {`, `${indent}  file_server`, `${indent}}`);
  }
}

function emitProxyPass(directive: Directive, context: Context, target: Target, output: string[], indent: string): void {
  if (isProxyException(directive)) emitProxyException(directive, context, target, output, indent);
  if (!isConvertedProxyPass(directive)) return;
  const source = directive.args[0].value;
  const destination = directive.args[1].value;
  context.mapped.add(directive);
  const path = /^https?:\/\/[^/]*(\/.*)?$/i.exec(destination)?.[1];
  // Without a trailing slash Apache maps the path itself and everything below it, but not longer names.
  const exact = source.endsWith('/') ? undefined : source;
  if (target === 'nginx') {
    const routes = exact === undefined
      ? [[source === '/' ? '/' : `^~ ${quoteNginx(source)}`, destination]]
      : [[`^~ ${quoteNginx(`${source}/`)}`, `${destination}/`], [`= ${quoteNginx(exact)}`, path ? destination : `${destination}/`]];
    for (const [matcher, upstream] of routes) {
      output.push(`${indent}location ${matcher} {`);
      output.push(`${indent}  proxy_set_header Host $host;`);
      output.push(`${indent}  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`);
      output.push(`${indent}  proxy_set_header X-Forwarded-Proto $scheme;`);
      output.push(`${indent}  proxy_pass ${quoteNginx(upstream)};`);
      output.push(`${indent}}`);
    }
  } else {
    if (path && path !== '/') todo(context, directive, `verify ProxyPass URI replacement (${path})`);
    const routes = source === '/' ? ['handle'] : exact === undefined
      ? [`handle_path ${quoteCaddy(`${source}*`)}`]
      : [`handle_path ${quoteCaddy(`${source}/*`)}`, `handle_path ${quoteCaddy(exact)}`];
    for (const route of routes) {
      output.push(`${indent}${route} {`);
      output.push(`${indent}  reverse_proxy ${quoteCaddy(caddyUpstream(destination))}`);
      output.push(`${indent}}`);
    }
  }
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
  context.todos.push({ reason, original });
}

function originalLine(text: string, directive: Directive): string {
  const range = directive.block?.openRange ?? directive.range;
  const lines = text.split(/\r?\n/).slice(range.start.line, range.end.line + 1);
  return lines.join(' ').trim().replace(/\s+/g, ' ');
}

function appendTodos(output: string[], context: Context, indent: string): void {
  if (context.todos.length === 0) return;
  output.push('', `${indent}# TODO: review Apache directives without an exact target-server equivalent.`);
  for (const item of context.todos) output.push(`${indent}# TODO (${item.reason}): ${item.original}`);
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

function caddyUpstream(value: string): string {
  return value.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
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
