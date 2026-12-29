import { isIP } from 'node:net';
import { ApacheDocument, Directive } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { and, bound, Expr, FALSE, forCaddy, isExact, not, or, Subject, TRUE, UNKNOWN } from './expression';

export interface Denial {
  readonly when: Expr;
  readonly status: number;
}

export interface Credentials {
  readonly realm: string;
  readonly file: string;
}

/** The access rules of one section, for the requests it covers. */
export interface AccessStep {
  readonly when: Expr;
  /** Whether the step replaces the outcome of the previous ones or can only deny more requests. */
  readonly replaces: boolean;
  readonly denied: Expr;
  /** Requests that are not denied but need a valid password. */
  readonly login: Expr;
  readonly credentials?: Credentials;
}

/** Requests a FastCGI server answers. */
export interface FastCgiHandler {
  readonly when: Expr;
  /** `unix:/path` or `host:port`. */
  readonly server: string;
}

/** What runs scripts. A target without the handler would send their source instead. */
export interface ScriptPolicy {
  readonly fastCgi: readonly FastCgiHandler[];
  /** Every request a script may answer, including those of `fastCgi`. */
  readonly scripts: Expr;
  /** The same requests, including those a ProxyPass takes. */
  readonly anyScript: Expr;
}

/** Who may request what, as tests the target can run before it picks a location. */
export interface AccessPolicy {
  /** Sections in merge order, for `Require` and for `Order`/`Allow`/`Deny`: a request has to pass both. */
  readonly chains: readonly (readonly AccessStep[])[];
  /** Restrictions no later section lifts. */
  readonly denials: readonly Denial[];
}

export interface AccessRequest {
  readonly document: ApacheDocument;
  /** The directives of the .htaccess file or <VirtualHost>. */
  readonly directives: readonly Directive[];
  readonly target: 'nginx' | 'caddy';
  readonly documentRoot?: string;
  /** Requests a converted ProxyPass takes, which Apache never maps to a directory. */
  readonly proxied: Expr;
  readonly map: (directive: Directive) => void;
  readonly todo: (directive: Directive, reason: string) => void;
}

export interface RewriteContext {
  readonly target: 'nginx' | 'caddy';
  readonly htaccess: boolean;
  /** Set inside a section, where the pattern is relative to a directory. */
  readonly section: boolean;
  /** mod_remoteip is in use, so the target does not see the address Apache tests. */
  readonly addressReplaced: boolean;
  readonly todo: (directive: Directive, reason: string) => void;
}

/** Apache merges sections in this order; a later one replaces the access rules of an earlier one. */
enum Phase { Directory, DirectoryMatch, Files, Location, If }

interface Scope {
  readonly when: Expr;
  readonly phase: Phase;
  readonly depth: number;
  /** Set where Apache may skip the rules, or merges them in a way that is not converted: they can only restrict. */
  readonly restrictOnly: boolean;
  /** Set inside a section, where a RewriteRule pattern is relative to a directory. */
  readonly section: boolean;
  readonly lists: readonly (readonly Directive[])[];
}

/** `scripts` are the requests a handler may run; `files` the ones it runs for sure. */
interface HandlerRule {
  readonly scope: Scope;
  /** SetHandler wins over the handlers chosen by file extension. */
  readonly forced: boolean;
  readonly scripts: Expr;
  readonly files: Expr;
  readonly server?: string;
  /** Set for a rule that turns a handler off. */
  readonly off?: boolean;
}

interface Rule {
  readonly scope: Scope;
  readonly denied: Expr;
  readonly login: Expr;
  readonly credentials?: Credentials;
}

/** Outcome of an authorization directive; when neither holds, Apache ignores it. */
interface Outcome {
  readonly granted: Expr;
  readonly rejected: Expr;
}

const REQUIRE_KEYS = ['require', 'requireall', 'requireany', 'requirenone'];
const COMPAT_KEYS = ['order', 'allow', 'deny'];
const LOADED_MODULES = ['access_compat', 'auth_basic', 'authn_core', 'authn_file', 'authz_core', 'authz_host', 'authz_user', 'rewrite', 'version'];
const DENIED = 'access is denied instead';
const CLOSED = 'its requests are answered with 501 instead';
/** PHP and CGI sources by file name, since another file may hold their handler. */
const SCRIPT_FILE: Expr = { kind: 'path', pattern: '\\.(?:[Pp][Hh](?:[Pp][0-9Ss]?|[Tt][Mm][Ll]|[Aa][Rr])|[Ff]?[Cc][Gg][Ii])$' };
const EXEC_CGI_FILE: Expr = { kind: 'path', pattern: '\\.(?:cgi|fcgi|pl|py|rb|sh)$' };
const CADDY_LOGIN = 'Caddy basic_auth needs inline bcrypt/argon2 hashes; an Apache password file cannot be referenced';
/** Requests with some valid user; only the target can check the password. */
const LOGIN: Expr = { kind: 'text', subject: 'user', pattern: '' };

/** The requests a chain denies, as one test. */
export function deniedBy(steps: readonly AccessStep[]): Expr {
  return steps.reduce<Expr>(
    (denied, step) => or(and(step.when, step.denied), step.replaces ? and(not(step.when), denied) : denied),
    FALSE
  );
}

export function sitePolicies(request: AccessRequest): { readonly access: AccessPolicy; readonly scripts: ScriptPolicy } {
  const collector = new AccessCollector(request);
  return { access: collector.policy(), scripts: collector.scriptPolicy() };
}

/**
 * The requests a RewriteRule with an F, G or 4xx/5xx R flag rejects, or undefined for any other rule. The P and H flags
 * hand a request to an upstream or handler that is not converted, so it is rejected with 501.
 */
export function rewriteDenial(
  rule: Directive,
  conditions: readonly Directive[],
  context: RewriteContext
): Denial | undefined {
  const status = denialStatus(rule);
  if (status === undefined) return undefined;
  const test = (directive: Directive, value: Extract<Expr, { kind: 'path' | 'text' }>): Expr => targetTest(value, context.target, () => context.todo(directive, RE2_DENIED));
  const groups: Expr[][] = [[]];
  conditions.forEach((condition) => {
    groups.at(-1)!.push(conditionTest(condition, context, test));
    if (!flagsOf(condition.args[2]?.value).some((flag) => /^(?:OR|ornext)$/i.test(flag))) groups.push([]);
  });
  const conditionsMet = and(...groups.filter((group) => group.length > 0).map((group) => or(...group)));
  if (status === NOT_IMPLEMENTED) context.todo(rule, `proxy or handler flag is not converted; ${CLOSED}`);
  return { when: bound(and(rulePattern(rule, context, test), conditionsMet), 'upper'), status };
}

export const NOT_IMPLEMENTED = 501;
const RE2_DENIED = `regex uses lookaround, backreferences or other syntax RE2 does not support; ${DENIED}`;

export function targetTest(value: Extract<Expr, { kind: 'path' | 'text' }>, target: 'nginx' | 'caddy', inexact: () => void): Expr {
  if (target === 'nginx') return value;
  const test = forCaddy(value);
  if (test !== value) inexact();
  return test;
}

function denialStatus(rule: Directive): number | undefined {
  for (const flag of flagsOf(rule.args[2]?.value)) {
    if (/^(?:F|forbidden)$/i.test(flag)) return 403;
    if (/^(?:G|gone)$/i.test(flag)) return 410;
    const status = /^(?:R|redirect)=([45]\d\d)$/i.exec(flag);
    if (status) return Number(status[1]);
    if (/^(?:P|proxy)$|^(?:H|handler)=|^(?:T|type)=application\/x-httpd-/i.test(flag)) return NOT_IMPLEMENTED;
  }
  return undefined;
}

function flagsOf(raw: string | undefined): string[] {
  return raw?.replace(/^\[|\]$/g, '').split(',').map((flag) => flag.trim()).filter(Boolean) ?? [];
}

type TestFactory = (directive: Directive, value: Extract<Expr, { kind: 'path' | 'text' }>) => Expr;

function rulePattern(
  rule: Directive,
  context: RewriteContext,
  test: TestFactory
): Expr {
  const raw = rule.args[0].value;
  const negated = raw.startsWith('!');
  let pattern = raw.replace(/^!/, '');
  if (['', '^', '.*', '^.*$', '(.*)', '^(.*)$'].includes(pattern)) return negated ? FALSE : TRUE;
  if (context.htaccess || context.section) {
    // Apache matches the path without the directory, so without a leading slash.
    if (negated && (context.section || !pattern.startsWith('^') || hasTopLevelAlternative(pattern))) {
      context.todo(rule, `negated pattern is relative to a directory; ${DENIED}`);
      return TRUE;
    }
    pattern = replaceAnchors(pattern, context.section ? '(?:^|/)' : '^/');
  }
  const noCase = flagsOf(rule.args[2]?.value).some((flag) => /^(?:NC|nocase)$/i.test(flag));
  const path = test(rule, { kind: 'path', pattern: `${noCase ? '(?i)' : ''}${pattern}` });
  return negated ? not(path) : path;
}

function conditionTest(condition: Directive, context: RewriteContext, test: TestFactory): Expr {
  const unknown = (): Expr => {
    context.todo(condition, `condition is not converted; ${DENIED} whether it holds or not`);
    return UNKNOWN;
  };
  const subject = condition.args[0]?.value.toUpperCase();
  const raw = condition.args[1]?.value;
  if (!subject || raw === undefined) return unknown();
  const flags = flagsOf(condition.args[2]?.value);
  if (flags.some((flag) => !/^(?:NC|nocase|OR|ornext)$/i.test(flag))) return unknown();
  const negate = raw.startsWith('!') ? not : (expr: Expr): Expr => expr;
  const operand = raw.replace(/^!/, '');
  if (/^%\{(?:REQUEST_FILENAME|SCRIPT_FILENAME)}$/.test(subject) && /^-[df]$/.test(operand)) {
    return context.target === 'nginx' ? negate({ kind: 'file', test: operand === '-d' ? 'd' : 'f' }) : unknown();
  }
  if (/^(?:-|[<>])/.test(operand) || operand.includes('%{')) return unknown();
  const pattern = `${flags.some((flag) => /^(?:NC|nocase)$/i.test(flag)) ? '(?i)' : ''}${operand.startsWith('=') ? `^${escapeRegex(operand.slice(1))}$` : operand}`;
  if (subject === '%{HTTPS}') {
    const matches = (value: string): Expr => new RegExp(pattern.replace('(?i)', '')).test(value) ? TRUE : FALSE;
    if (!/^[\w^$=|()]*$/.test(operand)) return unknown();
    const https: Expr = { kind: 'text', subject: 'scheme', pattern: '^https$' };
    return negate(or(and(https, matches('on')), and(not(https), matches('off'))));
  }
  if (subject === '%{REQUEST_URI}') return negate(test(condition, { kind: 'path', pattern }));
  if (subject === '%{REMOTE_ADDR}') {
    const address = /^(?:=|\^)(.*?)\$?$/.exec(operand)?.[1].replaceAll('\\.', '.') ?? '';
    const whole = operand.startsWith('=') || operand.endsWith('$');
    return isIP(address) && whole && !context.addressReplaced ? negate({ kind: 'ip', ranges: [address] }) : unknown();
  }
  const subjects: Readonly<Record<string, Subject>> = {
    '%{HTTP_HOST}': 'host',
    '%{HTTP_USER_AGENT}': 'header:User-Agent',
    '%{HTTP_REFERER}': 'header:Referer',
    '%{HTTP_COOKIE}': 'header:Cookie',
    '%{REQUEST_METHOD}': 'method',
    '%{REQUEST_SCHEME}': 'scheme',
    '%{QUERY_STRING}': 'query',
  };
  const header = /^%\{HTTP:([\w-]+)}$/.exec(condition.args[0].value)?.[1];
  const known = header ? `header:${header}` as const : subjects[subject];
  return known ? negate(test(condition, { kind: 'text', subject: known, pattern })) : unknown();
}

class AccessCollector {
  private readonly rules: { readonly authorization: Rule[]; readonly compat: Rule[] } = { authorization: [], compat: [] };
  private readonly denials: Denial[] = [];
  private readonly handlers: HandlerRule[] = [];
  private readonly addressReplaced: boolean;

  constructor(private readonly request: AccessRequest) {
    this.addressReplaced = replacesAddress(request.document);
  }

  policy(): AccessPolicy {
    const root: Scope = { when: TRUE, phase: Phase.Directory, depth: 0, restrictOnly: false, section: false, lists: [] };
    if (this.request.directives !== this.request.document.directives) {
      // Sections outside the <VirtualHost> apply to it too, before its own.
      this.collect(this.request.document.directives, root, true);
    }
    this.collect(this.request.directives, root, false);
    const chains = [this.rules.authorization, this.rules.compat].map((rules) => {
      const steps = [...rules]
        .sort((a, b) => a.scope.phase - b.scope.phase || a.scope.depth - b.scope.depth)
        .map(({ scope, denied, login, credentials }): AccessStep =>
          ({ when: bound(scope.when, 'upper'), replaces: !scope.restrictOnly && isExact(scope.when), denied, login, credentials }));
      // Everything is allowed until a step says otherwise.
      const first = steps.findIndex((step) => step.when !== FALSE && (step.denied !== FALSE || step.login !== FALSE));
      return first < 0 ? [] : steps.slice(first).filter((step) => step.when !== FALSE);
    });
    return { chains: chains.filter((chain) => chain.length > 0), denials: this.denials.filter((denial) => denial.when !== FALSE) };
  }

  /** Call after `policy`, which reads the directives. */
  scriptPolicy(): ScriptPolicy {
    const files = not(this.request.proxied);
    const rules = [...this.handlers].sort((a, b) => Number(a.forced) - Number(b.forced) || a.scope.phase - b.scope.phase || a.scope.depth - b.scope.depth);
    const servers = new Map<string, Expr>();
    rules.forEach(({ files: own, server }, index) => {
      if (!server) return;
      const later = rules.slice(index + 1).map((rule) => not(rule.server ? rule.files : rule.scripts));
      servers.set(server, or(servers.get(server) ?? FALSE, bound(and(own, files, ...later), 'lower')));
    });
    const anyScript = bound(or(SCRIPT_FILE, ...rules.filter((rule) => !rule.off).map((rule) => rule.scripts)), 'upper');
    return {
      fastCgi: [...servers].map(([server, when]) => ({ server, when })).filter(({ when }) => when !== FALSE),
      scripts: bound(and(anyScript, files), 'upper'),
      anyScript,
    };
  }

  /** `global` directives are read for their access rules only: the conversion reports the site, not the whole file. */
  private collect(all: readonly Directive[], outer: Scope, global: boolean): void {
    const directives = flatten(all);
    const scope: Scope = { ...outer, lists: [directives, ...outer.lists] };
    const merging = directives.find((directive) => directive.key === 'authmerging' && directive.args[0]?.value.toLowerCase() !== 'off');
    if (merging) this.request.todo(merging, 'merged access rules can only add restrictions');
    const requires = directives.filter((directive) => REQUIRE_KEYS.includes(directive.key));
    const compat = directives.filter((directive) => COMPAT_KEYS.includes(directive.key));
    const own: Scope = merging ? { ...scope, restrictOnly: true } : scope;
    if (requires.length > 0) this.addAuthorization(requires, own);
    if (compat.length > 0) this.addCompat(compat, own);
    let conditions: Directive[] = [];
    for (const directive of directives) {
      if (directive.key === 'rewritecond') {
        conditions.push(directive);
        continue;
      }
      if (directive.key === 'rewriterule' && scope.section) this.addRewrite(directive, conditions, scope);
      conditions = [];
      if (directive.block) this.collectSection(directive, scope, requires.length + compat.length > 0, global);
      else this.addSingle(directive, scope, global);
    }
  }

  private collectSection(section: Directive, scope: Scope, hasOwnRules: boolean, global: boolean): void {
    const children = section.block!.children;
    const enter = (when: Expr, phase: Phase, depth = 0): void =>
      this.collect(children, { ...scope, when: and(scope.when, when), phase, depth, section: true }, global);
    switch (section.key) {
      case 'virtualhost':
      case 'requireall':
      case 'requireany':
      case 'requirenone':
        return;
      case 'ifmodule':
      case 'ifversion':
      case 'ifdefine':
        this.collect(children, { ...scope, restrictOnly: true }, global);
        return;
      case 'limit':
      case 'limitexcept': {
        const methods = section.args.map((arg) => arg.value).filter((method) => /^[A-Za-z]+$/.test(method));
        if (methods.includes('GET')) methods.push('HEAD');
        const listed = methodTest(methods);
        // Rules beside the section stay in force, and Apache combines both; only the stricter reading is safe.
        const restrictOnly = scope.restrictOnly || hasOwnRules;
        this.collect(children, { ...scope, when: and(scope.when, section.key === 'limit' ? listed : not(listed)), restrictOnly }, global);
        this.request.map(section);
        return;
      }
      case 'directory':
      case 'directorymatch': {
        const directory = this.directoryTest(section);
        if (directory === FALSE) return;
        enter(and(directory, not(this.request.proxied)), isRegexSection(section) ? Phase.DirectoryMatch : Phase.Directory, section.args[0]?.value.split('/').filter(Boolean).length ?? 0);
        break;
      }
      case 'files':
      case 'filesmatch':
        enter(this.fileTest(section), Phase.Files);
        break;
      case 'location':
      case 'locationmatch':
        enter(this.locationTest(section), Phase.Location);
        break;
      case 'proxy':
      case 'proxymatch':
        enter(section.args[0]?.value === '*' ? this.request.proxied : { kind: 'between', lower: FALSE, upper: this.request.proxied }, Phase.Directory);
        break;
      case 'if':
      case 'elseif':
      case 'else':
        if (this.restricts(children)) this.request.todo(section, 'condition is not converted; its access rules apply to every request');
        enter(UNKNOWN, Phase.If);
        break;
      default:
        if (this.restricts(children)) this.request.todo(section, 'section is not converted; its access rules apply to every request');
        this.collect(children, { ...scope, restrictOnly: true, section: true }, global);
        return;
    }
    if ([...walkDirectives(children)].every((child) => isAccessDirective(child))) this.request.map(section);
  }

  private restricts(directives: readonly Directive[]): boolean {
    return [...walkDirectives(directives)].some((directive) => isAccessDirective(directive));
  }

  private addSingle(directive: Directive, scope: Scope, global: boolean): void {
    const values = directive.args.map((arg) => arg.value);
    const deny = (when: Expr, status: number): void => {
      this.request.map(directive);
      this.denials.push({ when: bound(and(scope.when, when), 'upper'), status });
    };
    switch (directive.key) {
      case 'allowmethods':
        if (values.length > 0 && !['reset'].includes(values[0].toLowerCase())) {
          deny(not(methodTest(values.includes('GET') ? [...values, 'HEAD'] : values)), 405);
        }
        return;
      case 'satisfy':
        if (values[0]?.toLowerCase() === 'any') this.request.todo(directive, 'the converted config requires every access rule instead of any of them');
        else this.request.map(directive);
        return;
      case 'sslrequiressl':
        deny(not({ kind: 'text', subject: 'scheme', pattern: '^https$' }), 403);
        return;
      case 'sslverifyclient':
        if (values[0]?.toLowerCase() !== 'require') return;
        deny(TRUE, 403);
        this.request.todo(directive, `client certificates are not converted; ${DENIED}`);
        return;
      case 'sslrequire':
        deny(TRUE, 403);
        this.request.todo(directive, `expression is not converted; ${DENIED}`);
        return;
      case 'redirect':
      case 'redirectmatch': {
        const status = values[0]?.toLowerCase() === 'gone' ? 410 : Number(values[0]);
        if (!(status >= 400 && status <= 599)) return;
        const source = values[1];
        if (source === undefined && !scope.section) return;
        const path = source === undefined ? TRUE
          : directive.key === 'redirect' ? this.pathTest(directive, prefixRegex(source))
            : this.pathTest(directive, source);
        deny(path, status);
        return;
      }
      case 'sethandler': {
        const off = /^(?:none|default-handler)$/i.test(values[0] ?? '');
        this.addHandler(directive, scope, { forced: true, scripts: TRUE, files: scope.phase === Phase.Files ? TRUE : FALSE, off });
        return;
      }
      case 'addhandler':
        this.addHandler(directive, scope, { forced: false, scripts: extensionTest(values.slice(1), true), files: extensionTest(values.slice(1), false) });
        return;
      case 'removehandler':
      case 'removetype':
        this.handlers.push({ scope, forced: false, scripts: and(scope.when, extensionTest(values, true)), files: FALSE, off: true });
        return;
      case 'addtype':
      case 'forcetype':
        if (/^application\/x-httpd-/i.test(values[0] ?? '')) {
          this.addHandler(directive, scope, { forced: false, scripts: directive.key === 'addtype' ? extensionTest(values.slice(1), true) : TRUE, files: FALSE });
        }
        return;
      case 'options':
        if (values.some((value) => /^\+?ExecCGI$/i.test(value))) this.addHandler(directive, scope, { forced: false, scripts: EXEC_CGI_FILE, files: FALSE });
        return;
      case 'scriptalias':
      case 'wsgiscriptalias':
        this.addHandler(directive, scope, { forced: false, scripts: values.length < 2 ? TRUE : values[0] === '/' ? TRUE : this.pathTest(directive, prefixRegex(values[0])), files: FALSE });
        return;
      case 'scriptaliasmatch':
      case 'wsgiscriptaliasmatch':
        this.addHandler(directive, scope, { forced: false, scripts: this.pathTest(directive, values[0] ?? ''), files: FALSE });
        return;
      case 'jkmount':
        this.addHandler(directive, scope, { forced: false, scripts: values.length < 2 ? TRUE : this.pathTest(directive, `^${values[0].split('*').map(escapeRegex).join('.*')}$`), files: FALSE });
        return;
      case 'authtype':
      case 'authname':
      case 'authuserfile':
      case 'authbasicprovider':
        // A site without a Require does not ask for a password in Apache either.
        if (!global && this.request.target === 'caddy' && directive.key !== 'authbasicprovider') this.request.todo(directive, CADDY_LOGIN);
        return;
      default:
    }
  }

  private addHandler(directive: Directive, scope: Scope, rule: Pick<HandlerRule, 'forced' | 'scripts' | 'files' | 'off'>): void {
    const files = and(scope.when, rule.files);
    const server = bound(files, 'lower') === FALSE ? undefined : fastCgiServer(directive.args[0]?.value ?? '');
    this.handlers.push({ ...rule, scope, scripts: and(scope.when, rule.scripts), files, ...(server ? { server } : {}) });
    if (server) this.request.map(directive);
    else if (!rule.off) this.request.todo(directive, `handler is not converted; ${CLOSED}`);
  }

  private addRewrite(rule: Directive, conditions: readonly Directive[], scope: Scope): void {
    if (rule.args.length < 2) return;
    const denial = rewriteDenial(rule, conditions, {
      target: this.request.target, htaccess: false, section: true, addressReplaced: this.addressReplaced, todo: this.request.todo,
    });
    if (!denial) return;
    this.denials.push({ when: bound(and(scope.when, denial.when), 'upper'), status: denial.status });
    [rule, ...conditions].forEach(this.request.map);
  }

  private addAuthorization(requires: readonly Directive[], scope: Scope): void {
    const { granted } = anyOf(requires.map((directive) => this.outcome(directive)));
    const anonymous = bound(withLogin(granted, FALSE), 'lower');
    const users = requires.flatMap((directive) => [directive, ...walkDirectives(directive.block?.children ?? [])]).filter(isLogin);
    const credentials = users.length > 0 ? this.credentials(scope) : undefined;
    const loggedIn = credentials ? bound(withLogin(granted, TRUE), 'lower') : anonymous;
    if (users.length > 0 && !credentials) {
      users.forEach((directive) => this.request.todo(directive, this.request.target === 'caddy' ? `${CADDY_LOGIN}; ${DENIED}` : `basic auth needs AuthType Basic and AuthUserFile; ${DENIED}`));
    }
    this.rules.authorization.push({
      scope,
      denied: not(loggedIn),
      login: credentials ? not(anonymous) : FALSE,
      ...(credentials ? { credentials } : {}),
    });
  }

  private outcome(directive: Directive): Outcome {
    this.request.map(directive);
    if (directive.block) {
      const children = flatten(directive.block.children).map((child) => REQUIRE_KEYS.includes(child.key) ? this.outcome(child) : this.unknown(child));
      if (directive.key === 'requireany') return anyOf(children);
      if (directive.key === 'requirenone') return { granted: FALSE, rejected: or(...children.map((child) => child.granted)) };
      const rejected = or(...children.map((child) => child.rejected));
      return { granted: and(not(rejected), or(...children.map((child) => child.granted))), rejected };
    }
    const values = directive.args.map((arg) => arg.value);
    const negated = values[0]?.toLowerCase() === 'not';
    const granted = this.provider(directive, negated ? values.slice(1) : values);
    // A rejected test does not grant access once negated; Apache only ignores it.
    return negated ? { granted: FALSE, rejected: granted } : { granted, rejected: not(granted) };
  }

  private unknown(directive: Directive): Outcome {
    this.request.todo(directive, `authorization is not converted; ${DENIED}`);
    return { granted: UNKNOWN, rejected: UNKNOWN };
  }

  private provider(directive: Directive, [name = '', ...values]: readonly string[]): Expr {
    switch (name.toLowerCase()) {
      case 'all':
        if (/^(?:granted|denied)$/i.test(values[0] ?? '')) return values[0].toLowerCase() === 'granted' ? TRUE : FALSE;
        break;
      case 'ip': return this.addressTest(directive, values);
      case 'local': return this.addressTest(directive, ['127.0.0.0/8', '::1']);
      case 'method': return methodTest(values.includes('GET') ? [...values, 'HEAD'] : values);
      case 'ssl': return { kind: 'text', subject: 'scheme', pattern: '^https$' };
      case 'valid-user': return LOGIN;
      // The empty name lets a request without credentials reach the password prompt.
      case 'user': return { kind: 'text', subject: 'user', pattern: `^(?:${values.map(escapeRegex).join('|')})?$` };
      default:
    }
    return this.unknown(directive).granted;
  }

  private addressTest(directive: Directive, values: readonly string[]): Expr {
    const ranges = values.map(addressRange);
    if (ranges.length > 0 && !this.addressReplaced && ranges.every((range) => range !== undefined)) return { kind: 'ip', ranges };
    this.request.todo(directive, this.addressReplaced
      ? `mod_remoteip replaces the client address; ${DENIED}`
      : `only addresses and networks are converted; ${DENIED}`);
    return UNKNOWN;
  }

  private addCompat(directives: readonly Directive[], scope: Scope): void {
    directives.forEach(this.request.map);
    const order = directives.filter((directive) => directive.key === 'order').at(-1)?.args.map((arg) => arg.value.toLowerCase()).join('') ?? 'deny,allow';
    const listed = (key: string): Expr => or(...directives.filter((directive) => directive.key === key).map((directive) => {
      const values = directive.args.map((arg) => arg.value).filter((value, index) => index > 0 || value.toLowerCase() !== 'from');
      return values.some((value) => value.toLowerCase() === 'all') ? TRUE : this.addressTest(directive, values);
    }));
    const granted = order === 'deny,allow' ? or(not(listed('deny')), listed('allow')) : and(listed('allow'), not(listed('deny')));
    this.rules.compat.push({ scope, denied: bound(not(granted), 'upper'), login: FALSE });
  }

  /** The password file in force, looked up from the innermost section outwards and then in the rest of the site. */
  private credentials(scope: Scope): Credentials | undefined {
    if (this.request.target === 'caddy' || scope.restrictOnly || !isExact(scope.when)) return undefined;
    const lists = [...scope.lists, [...walkDirectives(this.request.directives)]];
    const find = (key: string): Directive | undefined => {
      for (const list of lists) {
        const found = list.filter((directive) => directive.key === key).at(-1);
        if (found) return found;
      }
      return undefined;
    };
    const [type, name, file, provider] = ['authtype', 'authname', 'authuserfile', 'authbasicprovider'].map(find);
    if (type?.args[0]?.value.toLowerCase() !== 'basic' || !file?.args[0]) return undefined;
    if (provider && provider.args.some((arg) => arg.value.toLowerCase() !== 'file')) return undefined;
    [type, name, file, provider].forEach((directive) => directive && this.request.map(directive));
    const realm = name?.args.map((arg) => arg.value).join(' ') ?? 'Restricted';
    return { realm: realm.toLowerCase() === 'off' ? 'Restricted' : realm, file: file.args[0].value };
  }

  private pathTest(directive: Directive, pattern: string): Expr {
    return targetTest({ kind: 'path', pattern }, this.request.target, () => this.request.todo(directive, RE2_DENIED));
  }

  private locationTest(section: Directive): Expr {
    const value = section.args[0]?.value ?? '';
    if (isRegexSection(section)) {
      const pattern = value === '~' ? section.args[1]?.value ?? '' : value;
      return this.pathTest(section, pattern);
    }
    if (!value.startsWith('/')) {
      this.request.todo(section, `section argument is not a URL path; ${DENIED}`);
      return UNKNOWN;
    }
    if (value === '/') return TRUE;
    return this.pathTest(section, isGlob(value) ? `^${globRegex(value)}$` : prefixRegex(value));
  }

  private fileTest(section: Directive): Expr {
    const value = section.args[0]?.value ?? '';
    if (!isRegexSection(section)) return this.pathTest(section, `/${globRegex(value)}$`);
    const { regex, exact } = fileNameRegex(value === '~' ? section.args[1]?.value ?? '' : value);
    const test = this.pathTest(section, regex);
    return exact ? test : { kind: 'between', lower: FALSE, upper: test };
  }

  /** The URL paths of a file system directory; FALSE when it lies outside the document root. */
  private directoryTest(section: Directive): Expr {
    const unknown = (reason: string): Expr => {
      if (!this.restricts(section.block!.children)) return UNKNOWN;
      this.request.todo(section, `${reason}; its access rules apply to every request`);
      return UNKNOWN;
    };
    const root = this.request.documentRoot?.replace(/\/+$/, '');
    if (this.request.document.htaccess || root === undefined) return unknown('the document root is not known');
    const value = section.args[0]?.value ?? '';
    if (isRegexSection(section)) {
      const pattern = value === '~' ? section.args[1]?.value ?? '' : value;
      const relative = belowRoot(pattern, root);
      return relative === undefined ? unknown('regex is not relative to the document root') : this.pathTest(section, relative);
    }
    const names = value.split('/').filter(Boolean);
    const rootNames = root.split('/').filter(Boolean);
    const inside = rootNames.slice(0, names.length).every((name, index) => name === names[index] || new RegExp(`^${globRegex(names[index])}$`).test(name));
    if (!inside) return `${value}${root}`.includes('${') || !value.startsWith('/') ? unknown('directory cannot be compared with the document root') : FALSE;
    const below = names.slice(rootNames.length);
    return below.length === 0 ? TRUE : this.pathTest(section, `^/${below.map(globRegex).join('/')}(?:/|$)`);
  }
}

/** The server of a `proxy:fcgi://host:port` or `proxy:unix:/path|fcgi://host` handler. */
function fastCgiServer(handler: string): string | undefined {
  const socket = /^proxy:(unix:\/[\w./@:+-]+)\|fcgi:\/\/[\w.-]+(?::\d+)?\/?$/i.exec(handler)?.[1];
  if (socket) return socket;
  const address = /^proxy:fcgi:\/\/(\[[\da-f:.]+\]|[\w.-]+)(?::(\d+))?\/?$/i.exec(handler);
  return address ? `${address[1]}:${address[2] ?? 8000}` : undefined;
}

/** Files with one of these extensions: Apache looks at every extension in a name, so `x.php.txt` has two. */
function extensionTest(extensions: readonly string[], anywhere: boolean): Expr {
  if (extensions.length === 0) return FALSE;
  const names = extensions.map((extension) => escapeRegex(extension.replace(/^\./, '')).replace(/[a-z]/gi, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`));
  return { kind: 'path', pattern: `\\.(?:${names.join('|')})${anywhere ? '(?:\\.[^/]*)?' : ''}$` };
}

export function replacesAddress(document: ApacheDocument): boolean {
  return [...walkDirectives(document.directives)].some((directive) => ['remoteipheader', 'remoteipproxyprotocol'].includes(directive.key));
}

function anyOf(outcomes: readonly Outcome[]): Outcome {
  const granted = or(...outcomes.map((outcome) => outcome.granted));
  return { granted, rejected: and(not(granted), or(...outcomes.map((outcome) => outcome.rejected))) };
}

/** Without credentials nobody is logged in; with them any user is, and named users are checked by name. */
function withLogin(expr: Expr, loggedIn: Expr): Expr {
  if (expr.kind === 'text' && expr.subject === 'user') return loggedIn === TRUE && expr.pattern !== '' ? expr : loggedIn;
  if (expr.kind === 'not') return not(withLogin(expr.item, loggedIn));
  if (expr.kind === 'and') return and(...expr.items.map((item) => withLogin(item, loggedIn)));
  if (expr.kind === 'or') return or(...expr.items.map((item) => withLogin(item, loggedIn)));
  return expr;
}

function isLogin(directive: Directive): boolean {
  return directive.key === 'require' && directive.args.slice(0, 2).some((arg) => /^(?:valid-user|user)$/i.test(arg.value));
}

function isAccessDirective(directive: Directive): boolean {
  return [...REQUIRE_KEYS, ...COMPAT_KEYS, 'limit', 'limitexcept', 'satisfy'].includes(directive.key);
}

/** Splice in the content of <IfModule> for modules every Apache 2.4 with access rules has. */
function flatten(directives: readonly Directive[]): Directive[] {
  return directives.flatMap((directive) => {
    const module = directive.args[0]?.value.toLowerCase().replace(/^mod_|\.c$|_module$/g, '') ?? '';
    return directive.key === 'ifmodule' && directive.block && LOADED_MODULES.includes(module) ? flatten(directive.block.children) : [directive];
  });
}

export function isRegexSection(section: Directive): boolean {
  return section.key.endsWith('match') || section.args[0]?.value === '~';
}

function methodTest(methods: readonly string[]): Expr {
  return { kind: 'text', subject: 'method', pattern: `^(?:${[...new Set(methods)].map(escapeRegex).join('|')})$` };
}

/** Apache's `10`, `10.1`, `10.0.0.0/255.0.0.0` and CIDR notations as CIDR, or undefined for anything else. */
function addressRange(value: string): string | undefined {
  const [address, mask, ...rest] = value.split('/');
  if (rest.length > 0) return undefined;
  if (address.includes(':')) {
    if (isIP(address) !== 6) return undefined;
    return mask === undefined ? address : /^\d+$/.test(mask) && Number(mask) <= 128 ? value : undefined;
  }
  const octets = address.replace(/\.$/, '').split('.');
  const full = [...octets, '0', '0', '0'].slice(0, 4).join('.');
  if (octets.length > 4 || isIP(full) !== 4) return undefined;
  if (mask === undefined) return octets.length === 4 ? full : `${full}/${octets.length * 8}`;
  if (/^\d+$/.test(mask)) return Number(mask) <= 32 ? `${full}/${mask}` : undefined;
  if (isIP(mask) !== 4) return undefined;
  const bits = mask.split('.').map((octet) => Number(octet).toString(2).padStart(8, '0')).join('');
  return /^1*0*$/.test(bits) ? `${full}/${bits.replaceAll('0', '').length}` : undefined;
}

/** The paths a literal URL prefix covers: itself and everything below it, but not longer names. */
export function prefixRegex(path: string): string {
  return path.endsWith('/') ? `^${escapeRegex(path)}` : `^${escapeRegex(path)}(?:/|$)`;
}

/** Turn a regex over file system paths into one over URL paths, or undefined when it may match inside the root itself. */
function belowRoot(pattern: string, root: string): string | undefined {
  // A dot file or directory can only match in the URL when the root has none.
  if (/^\\?\/\\\./.test(pattern) && !root.includes('/.') && !hasTopLevelAlternative(pattern)) return pattern;
  if (hasTopLevelAlternative(pattern)) return undefined;
  const prefix = [root, escapeRegex(root)].map((text) => `^${text}`).find((text) => pattern.startsWith(text));
  const rest = prefix && pattern.slice(prefix.length);
  return rest?.startsWith('/') && !/^\/[*+?{]/.test(rest) ? `^${rest}` : undefined;
}

/** An escape, a bracket expression, a parenthesis, an alternative, an anchor or a dot. */
const NAME_TOKEN = /\\[^]|\[\^?\]?(?:\\[^]|\[:\w+:\]|[^\]\\])*\]|[()|^.]/g;

function hasTopLevelAlternative(pattern: string): boolean {
  let depth = 0;
  for (const [token] of pattern.matchAll(NAME_TOKEN)) {
    if (token === '(') depth += 1;
    else if (token === ')') depth -= 1;
    else if (token === '|' && depth === 0) return true;
  }
  return false;
}

function replaceAnchors(pattern: string, anchor: string): string {
  return pattern.replace(NAME_TOKEN, (token, offset: number) => token === '^' && !/^\^\\?\//.test(pattern.slice(offset)) ? anchor : token);
}

/** Turn a regex over a file name into one over the URL path that cannot match a directory name instead. */
function fileNameRegex(pattern: string): { readonly regex: string; readonly exact: boolean } {
  let exact = true;
  const regex = pattern.replace(NAME_TOKEN, (token) => {
    if (token === '^') return '/';
    if (token === '.') return '[^/]';
    if (/^\\[DSW]$/.test(token)) return `[^/${token.toLowerCase()}]`;
    if (token.startsWith('[^')) return `[^/${token.slice(2)}`;
    if (/^\\[HNRVX]$/.test(token) || (token.startsWith('[') && matchesOrUnsure(`^${token}$`, '/'))) exact = false;
    return token;
  });
  const alternatives = hasTopLevelAlternative(pattern);
  if (/(?:^|[^\\])\$$/.test(pattern) && !alternatives) return { regex, exact };
  return { regex: `${alternatives ? `(?:${regex})` : regex}[^/]*$`, exact };
}

export function matchesOrUnsure(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return true;
  }
}

export function isGlob(value: string): boolean {
  return /[*?[]/.test(value);
}

/** Apache's shell wildcards, which never match a slash. */
export function globRegex(glob: string): string {
  return glob.replace(/\[([!^]?)([^\]]+)\]|[^]/g, (token, negation: string | undefined, characters: string | undefined) => {
    if (characters) return `[${negation ? '^/' : ''}${characters}]`;
    if (token === '*') return '[^/]*';
    return token === '?' ? '[^/]' : escapeRegex(token);
  });
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
