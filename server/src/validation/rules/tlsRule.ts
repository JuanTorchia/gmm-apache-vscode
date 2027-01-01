import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { Directive, Token } from '../../parser/ast';
import { startsComment, walkDirectives } from '../../parser/parser';
import { readReferencedFile } from '../../navigation/workspaceFiles';
import { checkCipherList, ciphersuitesNotInProfile } from '../tls/ciphers';
import { dhParamBitsFromName, dhParamBitsFromPem } from '../tls/dhparam';
import { getTlsProfile, GUIDELINE_VERSION, TlsProfile } from '../tls/profiles';
import { isLocalFileReference } from './missingCertificateRule';
import { Codes, diagnostic, QuickFix, Rule, RuleContext, withQuickFix } from './shared';

const DEPRECATED_PROTOCOLS = new Set(['SSLv2', 'SSLv3', 'TLSv1', 'TLSv1.1']);
/** What `all` enables in httpd 2.4 with a current OpenSSL (SSLv3 is compiled out). */
const ALL_PROTOCOLS = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
const PROTOCOL_NAMES = new Map(['SSLv2', 'SSLv3', 'TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'].map((name) => [name.toLowerCase(), name]));
const HSTS = 'strict-transport-security';
const MIN_DH_BITS = 2048;

/**
 * Server-side `SSL*` directives checked against the Mozilla Server Side TLS profile
 * selected in `apache.tls.profile` (docs/tls-lint.md). `SSLProxy*` directives
 * configure Apache as a client and are left alone.
 */
export const tlsRule: Rule = (context) => {
  const { tls } = context.options;
  if (!tls.enabled) return [];
  const checker = new TlsChecker(context, getTlsProfile(tls.profile));
  return checker.run().filter((d) => !tls.disabledRules.includes(String(d.code)));
};

class TlsChecker {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly profileLabel: string;

  constructor(
    private readonly context: RuleContext,
    private readonly profile: TlsProfile
  ) {
    this.profileLabel = `Mozilla ${profile.name} profile (guideline ${GUIDELINE_VERSION})`;
  }

  run(): Diagnostic[] {
    const { document, contexts } = this.context;
    for (const directive of walkDirectives(document.directives)) {
      if (contexts.contextOf(directive).opaque) continue;
      // `${VAR}` is only known when Apache starts.
      if (directive.args.some((arg) => arg.value.includes('${'))) continue;
      switch (directive.key) {
        case 'sslprotocol':
          this.checkProtocols(directive);
          break;
        case 'sslciphersuite':
          this.checkCiphers(directive);
          break;
        case 'sslhonorcipherorder':
          this.checkHonorCipherOrder(directive);
          break;
        case 'sslopensslconfcmd':
          this.checkConfCmd(directive);
          break;
        case 'sslsessionticketkeyfile':
          this.report(directive.nameToken.range, Codes.tlsSessionTickets, DiagnosticSeverity.Information,
            'SSLSessionTicketKeyFile keeps the same ticket key until the file is replaced by hand, which weakens forward secrecy. Remove it (Apache then rotates random keys on restart) or rotate the file regularly.');
          break;
        case 'sslcompression':
          if (/^on$/i.test(directive.args[0]?.value ?? '')) {
            this.report(directive.args[0].range, Codes.tlsCompression, DiagnosticSeverity.Warning,
              'TLS compression exposes secrets such as cookies to the CRIME attack. Use SSLCompression off (the default).', { title: 'Set SSLCompression off', range: directive.args[0].range, newText: 'off' });
          }
          break;
        case 'sslinsecurerenegotiation':
          if (/^on$/i.test(directive.args[0]?.value ?? '')) {
            this.report(directive.args[0].range, Codes.tlsInsecureRenegotiation, DiagnosticSeverity.Warning,
              'Insecure renegotiation lets an attacker prefix requests to a victim\'s TLS session (CVE-2009-3555). Use SSLInsecureRenegotiation off (the default).', { title: 'Set SSLInsecureRenegotiation off', range: directive.args[0].range, newText: 'off' });
          }
          break;
        case 'header':
          this.checkHstsMaxAge(directive);
          break;
        case 'virtualhost':
          this.checkHstsPresence(directive);
          break;
      }
    }
    return this.diagnostics;
  }

  /** Mirrors `ssl_cmd_protocol_parse`: a bare protocol replaces the set, `+`/`-` add and remove. */
  private checkProtocols(directive: Directive): void {
    if (directive.args.length === 0) return;
    let enabled = new Set<string>();
    for (const arg of directive.args) {
      const match = /^([+-]?)(.*)$/.exec(arg.value)!;
      const [, action, word] = match;
      const lower = word.toLowerCase();
      const names = lower === 'all' ? ALL_PROTOCOLS : PROTOCOL_NAMES.has(lower) ? [PROTOCOL_NAMES.get(lower)!] : undefined;
      if (!names) return;
      if (action === '-') names.forEach((name) => enabled.delete(name));
      else if (action === '+') names.forEach((name) => enabled.add(name));
      else enabled = new Set(names);
    }
    const range = spanOf(directive.args);
    const expected = ['-all', ...this.profile.protocols.map((p) => `+${p}`)].join(' ');
    const fix = { title: `Use the ${this.profile.name} profile protocols: ${expected}`, range, newText: expected };
    const weak = [...enabled].filter((name) => DEPRECATED_PROTOCOLS.has(name));
    if (weak.length > 0) {
      this.report(range, Codes.tlsWeakProtocol, DiagnosticSeverity.Warning,
        `This enables ${listOf(weak)}, deprecated by RFC 8996. The ${this.profileLabel} allows ${this.profile.protocols.join(' ')}: SSLProtocol ${expected}`, fix);
    }
    const outside = [...enabled].filter((name) => !DEPRECATED_PROTOCOLS.has(name) && !this.profile.protocols.includes(name));
    if (outside.length > 0) {
      this.report(range, Codes.tlsProtocolNotInProfile, DiagnosticSeverity.Information,
        `${listOf(outside)} ${outside.length > 1 ? 'are' : 'is'} not in the ${this.profileLabel}, which allows ${this.profile.protocols.join(' ')}.`, fix);
    }
  }

  /** `SSLCipherSuite [protocol] cipher-spec`: `SSL` (TLS ≤ 1.2, the default) or `TLSv1.3`. */
  private checkCiphers(directive: Directive): void {
    const { args } = directive;
    if (args.length === 0 || args.length > 2) return;
    const protocol = args.length === 2 ? args[0].value.toUpperCase() : 'SSL';
    const spec = args[args.length - 1];
    if (protocol === 'TLSV1.3') {
      this.checkCiphersuiteList(spec);
      return;
    }
    if (protocol !== 'SSL' || /^PROFILE=/i.test(spec.value)) return;
    const { weak, notInProfile } = checkCipherList(spec.value, this.profile.ciphers);
    if (weak.length > 0) {
      const details = weak.map(({ cipher, reason }) => `${cipher} (${reason})`).join(', ');
      this.report(spec.range, Codes.tlsWeakCipher, DiagnosticSeverity.Warning, `Weak ciphers enabled: ${details}.`);
    }
    if (notInProfile.length > 0) {
      this.report(spec.range, Codes.tlsCipherNotInProfile, DiagnosticSeverity.Information,
        `Not in the ${this.profileLabel}: ${notInProfile.join(', ')}. The profile uses ${this.profile.ciphers.join(':') || 'TLS 1.3 only'}.`);
    }
  }

  private checkCiphersuiteList(spec: Token): void {
    const outside = ciphersuitesNotInProfile(spec.value, this.profile.ciphersuites);
    if (outside.length === 0) return;
    this.report(spec.range, Codes.tlsCipherNotInProfile, DiagnosticSeverity.Information,
      `TLS 1.3 ciphersuites not in the ${this.profileLabel}: ${outside.join(', ')}. The profile uses ${this.profile.ciphersuites.join(':')}.`);
  }

  private checkHonorCipherOrder(directive: Directive): void {
    const [arg, next] = directive.args;
    if (!arg || (next && !startsComment(next))) return;
    const expected = this.profile.serverPreferredOrder ? 'on' : 'off';
    if (arg.value.toLowerCase() === expected) return;
    const reason = this.profile.serverPreferredOrder
      ? 'the server should choose the cipher'
      : 'every cipher it allows is strong, so the client picks the fastest one for its hardware';
    this.report(arg.range, Codes.tlsPreferServerCiphers, DiagnosticSeverity.Information,
      `The ${this.profileLabel} uses "SSLHonorCipherOrder ${expected}": ${reason}.`,
      { title: `Set SSLHonorCipherOrder ${expected}`, range: arg.range, newText: expected });
  }

  /** `SSLOpenSSLConfCmd DHParameters file` and `SSLOpenSSLConfCmd Ciphersuites list`. */
  private checkConfCmd(directive: Directive): void {
    if (directive.args.length !== 2) return;
    const [command, value] = directive.args;
    const name = command.value.toLowerCase();
    if (name === 'ciphersuites') this.checkCiphersuiteList(value);
    if (name !== 'dhparameters' || !isLocalFileReference(value.value)) return;
    const bits = this.dhParamBits(value.value);
    const minimum = this.profile.dhParamSize ?? MIN_DH_BITS;
    if (bits === undefined || bits >= minimum) return;
    this.report(value.range, Codes.tlsWeakDhparam, DiagnosticSeverity.Warning,
      `DH parameters of ${bits} bits are weak; use at least ${minimum} bits (Mozilla recommends the RFC 7919 ffdhe${minimum} group).`);
  }

  private dhParamBits(reference: string): number | undefined {
    const { paths } = this.context;
    const [file] = paths?.resolve(reference) ?? [];
    const text = file && paths ? readReferencedFile(file, paths.workspaceRoots) : undefined;
    return (text ? dhParamBitsFromPem(text) : undefined) ?? dhParamBitsFromName(reference);
  }

  private checkHstsMaxAge(directive: Directive): void {
    const value = hstsValue(directive);
    if (!value) return;
    const match = /max-age\s*=\s*"?(\d+)/i.exec(value.value);
    if (!match || Number(match[1]) >= this.profile.hstsMinAge) return;
    const start = value.text.search(/max-age\s*=\s*"?\d/i);
    const digits = /\d+/.exec(value.text.slice(start));
    const fix = start >= 0 && digits && value.range.start.line === value.range.end.line ? {
      title: `Set max-age=${this.profile.hstsMinAge}`,
      range: shift(value.range, start + digits.index, digits[0].length),
      newText: String(this.profile.hstsMinAge),
    } : undefined;
    this.report(value.range, Codes.tlsHstsShortMaxAge, DiagnosticSeverity.Information,
      `HSTS max-age=${match[1]} is below the ${this.profileLabel} minimum of ${this.profile.hstsMinAge} seconds (2 years).`, fix);
  }

  /** A `<VirtualHost>` with `SSLEngine on` and no Strict-Transport-Security header anywhere it would inherit from. */
  private checkHstsPresence(vhost: Directive): void {
    const inside = [...walkDirectives(vhost.block?.children ?? [])];
    if (!inside.some((d) => d.key === 'sslengine' && /^on$/i.test(d.args[0]?.value ?? ''))) return;
    if (inside.some((d) => d.key === 'include' || d.key === 'includeoptional' || isHstsHeader(d))) return;
    // A vhost that only redirects or refuses still answers HTTPS, but includes and server-level headers may add HSTS.
    const serverLevel = this.context.document.directives;
    if (serverLevel.some((d) => d.key === 'include' || d.key === 'includeoptional' || isHstsHeader(d))) return;
    this.report(vhost.nameToken.range, Codes.tlsHstsMissing, DiagnosticSeverity.Information,
      `This HTTPS virtual host sends no Strict-Transport-Security header. The ${this.profileLabel} recommends Header always set Strict-Transport-Security "max-age=${this.profile.hstsMinAge}"`);
  }

  private report(range: Range, code: string, severity: DiagnosticSeverity, message: string, fix?: QuickFix): void {
    const created = diagnostic(range, message, code, severity);
    this.diagnostics.push(fix ? withQuickFix(created, fix) : created);
  }
}

/** The value of `Header [always|onsuccess] set|add|append|merge|setifempty Strict-Transport-Security value`. */
function hstsValue(directive: Directive): Token | undefined {
  if (directive.key !== 'header') return undefined;
  const args = /^(?:always|onsuccess)$/i.test(directive.args[0]?.value ?? '') ? directive.args.slice(1) : directive.args;
  if (args.length < 3 || !/^(?:set|add|append|merge|setifempty)$/i.test(args[0].value)) return undefined;
  return args[1].value.toLowerCase() === HSTS ? args[2] : undefined;
}

function isHstsHeader(directive: Directive): boolean {
  return hstsValue(directive) !== undefined;
}

function spanOf(tokens: readonly Token[]): Range {
  return { start: tokens[0].range.start, end: tokens[tokens.length - 1].range.end };
}

/** A sub-range of a single-line token. */
function shift(range: Range, offset: number, length: number): Range {
  const character = range.start.character + offset;
  return { start: { line: range.start.line, character }, end: { line: range.start.line, character: character + length } };
}

function listOf(items: readonly string[]): string {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
