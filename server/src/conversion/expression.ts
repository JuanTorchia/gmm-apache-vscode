import { isRe2Compatible, widenRegex } from './re2';

/** What a request looks like to a `text` test, named after its Caddy placeholder and nginx variable. */
export type Subject = 'host' | 'method' | 'query' | 'scheme' | 'user' | `header:${string}`;

/**
 * A test on the request. `between` stands for one the target cannot express: only its bounds are known,
 * `lower` holds for no request the real test rejects and `upper` for every request it accepts.
 */
export type Expr =
  | { readonly kind: 'const'; readonly value: boolean }
  | { readonly kind: 'between'; readonly lower: Expr; readonly upper: Expr }
  | { readonly kind: 'path'; readonly pattern: string }
  | { readonly kind: 'text'; readonly subject: Subject; readonly pattern: string }
  | { readonly kind: 'ip'; readonly ranges: readonly string[] }
  | { readonly kind: 'file'; readonly test: 'd' | 'f' }
  | { readonly kind: 'rewritten' }
  | { readonly kind: 'not'; readonly item: Expr }
  | { readonly kind: 'and' | 'or'; readonly items: readonly Expr[] };

/** nginx variable set to 1 once a RewriteRule with the L flag changed the URI, which ends Apache's rewriting. */
export const REWRITTEN = '$apache_rewritten';

export const TRUE: Expr = { kind: 'const', value: true };
export const FALSE: Expr = { kind: 'const', value: false };
export const UNKNOWN: Expr = { kind: 'between', lower: FALSE, upper: TRUE };

export function not(item: Expr): Expr {
  if (item.kind === 'const') return item.value ? FALSE : TRUE;
  if (item.kind === 'not') return item.item;
  if (item.kind === 'between') return { kind: 'between', lower: not(item.upper), upper: not(item.lower) };
  if (item.kind === 'and' || item.kind === 'or') return combine(item.kind === 'and' ? 'or' : 'and', item.items.map(not));
  return { kind: 'not', item };
}

export function and(...items: readonly Expr[]): Expr {
  return combine('and', items);
}

export function or(...items: readonly Expr[]): Expr {
  return combine('or', items);
}

function combine(kind: 'and' | 'or', items: readonly Expr[]): Expr {
  const absorbing = kind === 'or';
  const kept = new Map<string, Expr>();
  for (const item of items.flatMap((candidate) => candidate.kind === kind ? candidate.items : [candidate])) {
    if (item.kind === 'const') {
      if (item.value === absorbing) return item;
    } else {
      kept.set(JSON.stringify(item), item);
    }
  }
  const rest = [...kept.values()];
  if (rest.length === 0) return absorbing ? FALSE : TRUE;
  // Two unknown tests look alike without being the same one, so only exact ones cancel out.
  const contradicted = (item: Expr): boolean => isExact(item) && kept.has(JSON.stringify(not(item)));
  if (rest.some(contradicted)) return absorbing ? TRUE : FALSE;
  // `a && (!a || b)` is `a && b`, and `a || (!a && b)` is `a || b`.
  const reduced = rest.map((item) => {
    if (item.kind !== 'and' && item.kind !== 'or') return item;
    const members = item.items.filter((member) => !contradicted(member));
    return members.length === item.items.length ? item : combine(item.kind, members);
  });
  if (reduced.some((item, index) => item !== rest[index])) return combine(kind, reduced);
  return rest.length === 1 ? rest[0] : { kind, items: rest };
}

/** Replace every inexact test so the result accepts at least (`upper`) or at most (`lower`) what `expr` accepts. */
export function bound(expr: Expr, side: 'lower' | 'upper'): Expr {
  switch (expr.kind) {
    case 'between': return bound(expr[side], side);
    case 'and': return and(...expr.items.map((item) => bound(item, side)));
    case 'or': return or(...expr.items.map((item) => bound(item, side)));
    default: return expr;
  }
}

export function isExact(expr: Expr): boolean {
  if (expr.kind === 'between') return false;
  if (expr.kind === 'not') return isExact(expr.item);
  return expr.kind === 'and' || expr.kind === 'or' ? expr.items.every(isExact) : true;
}

/** Limit a regex test to what Caddy can run: RE2 syntax without text Caddy would read as a placeholder. */
export function forCaddy(test: Extract<Expr, { kind: 'path' | 'text' }>): Expr {
  const safe = (pattern: string): boolean => isRe2Compatible(pattern) && !/`|\{[A-Za-z]/.test(pattern);
  if (safe(test.pattern)) return test;
  const widened = widenRegex(test.pattern);
  return { kind: 'between', lower: FALSE, upper: widened !== undefined && safe(widened) ? { ...test, pattern: widened } : TRUE };
}

/** Render an exact expression in the CEL dialect of Caddy's `expression` matcher. */
export function caddyExpression(expr: Expr): string {
  switch (expr.kind) {
    case 'const': return String(expr.value);
    case 'path': return `path_regexp(${JSON.stringify(expr.pattern)})`;
    case 'text': return `${caddyPlaceholder(expr.subject)}.matches(${JSON.stringify(expr.pattern)})`;
    case 'ip': return `remote_ip(${expr.ranges.map((range) => JSON.stringify(range)).join(', ')})`;
    case 'not': return `!${caddyOperand(expr.item)}`;
    case 'and': return expr.items.map(caddyOperand).join(' && ');
    case 'or': return expr.items.map(caddyOperand).join(' || ');
    default: throw new Error(`Caddy cannot test ${expr.kind}.`);
  }
}

function caddyOperand(expr: Expr): string {
  const text = caddyExpression(expr);
  return expr.kind === 'and' || expr.kind === 'or' ? `(${text})` : text;
}

function caddyPlaceholder(subject: Subject): string {
  if (subject.startsWith('header:')) return `{http.request.header.${subject.slice(7)}}`;
  return subject === 'query' ? '{http.request.uri.query}' : `{http.request.${subject}}`;
}

/** Writes nginx `if` conditions, with the variables and `geo` blocks a compound test needs. */
export class NginxTests {
  readonly geo: string[] = [];
  private readonly addresses = new Map<string, string>();
  private count = 0;

  constructor(private readonly prefix: string) {}

  /** Return the text for `if (...)`, adding to `output` the statements that must run before it. */
  condition(expr: Expr, output: string[], indent: string): string {
    return this.test(expr, true, output, indent);
  }

  private test(expr: Expr, positive: boolean, output: string[], indent: string): string {
    switch (expr.kind) {
      case 'not': return this.test(expr.item, !positive, output, indent);
      case 'path': return `$uri ${positive ? '~' : '!~'} ${quote(expr.pattern)}`;
      case 'text': return `${nginxVariable(expr.subject)} ${positive ? '~' : '!~'} ${quote(expr.pattern)}`;
      case 'file': return `${positive ? '' : '!'}-${expr.test} $request_filename`;
      case 'rewritten': return `${REWRITTEN} = ${positive ? 1 : 0}`;
      case 'ip': {
        const key = expr.ranges.join(' ');
        const variable = this.addresses.get(key) ?? this.variable('ip');
        if (!this.addresses.has(key)) this.geo.push(`  geo ${variable} {`, '    default 0;', ...expr.ranges.map((range) => `    ${range} 1;`), '  }');
        this.addresses.set(key, variable);
        return `${variable} = ${positive ? 1 : 0}`;
      }
      case 'and':
      case 'or': {
        const every = expr.kind === 'and';
        const tests = expr.items.map((item) => this.test(item, !every, output, indent));
        const variable = this.variable('test');
        output.push(`${indent}set ${variable} ${every ? 1 : 0};`);
        tests.forEach((test) => output.push(`${indent}if (${test}) { set ${variable} ${every ? 0 : 1}; }`));
        return `${variable} = ${positive ? 1 : 0}`;
      }
      default: throw new Error(`nginx cannot test ${expr.kind}.`);
    }
  }

  /** Return a variable that holds `yes` or `no` depending on the test, or the value itself when it is known. */
  value(expr: Expr, yes: string, no: string, output: string[], indent: string): string {
    if (expr.kind === 'const') return expr.value ? yes : no;
    const condition = this.condition(expr, output, indent);
    const variable = this.variable('value');
    output.push(`${indent}set ${variable} ${no};`, `${indent}if (${condition}) { set ${variable} ${yes}; }`);
    return variable;
  }

  private variable(name: string): string {
    this.count += 1;
    return `$${this.prefix}_${name}_${this.count}`;
  }
}

function nginxVariable(subject: Subject): string {
  if (subject.startsWith('header:')) return `$http_${subject.slice(7).toLowerCase().replaceAll('-', '_')}`;
  const variables: Readonly<Record<string, string>> = { host: '$host', method: '$request_method', query: '$args', scheme: '$scheme', user: '$remote_user' };
  return variables[subject];
}

function quote(value: string): string {
  return `"${value.replace(/(["\\])/g, '\\$1')}"`;
}
