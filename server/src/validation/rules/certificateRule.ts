import { X509Certificate } from 'crypto';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { chainProblem, commonName, daysLeft, sanCoversName, serverNameHosts, subjectAltNames, validToDate } from '../../certificates/analysis';
import { parsePrivateKey } from '../../certificates/certificateFile';
import { CertificateLoader } from '../../certificates/certificateLoader';
import { Directive, Token } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

/**
 * Inspects the certificates and keys a config references (inside the workspace
 * only, unless allowed): expiry, key match, served chain and server names.
 */
export const certificateRule: Rule = (context) => {
  const { options, paths, document } = context;
  if (!options.certificates.diagnostics || !paths) return [];
  const loader = new CertificateLoader(paths, options.certificates);
  const diagnostics: Diagnostic[] = [];
  const sections = [...walkDirectives(document.directives)].filter((d) => d.block);
  for (const group of [document.directives, ...sections.map((d) => d.block!.children)]) diagnostics.push(...checkPairs(context, loader, group));
  for (const vhost of sections.filter((d) => d.key === 'virtualhost')) diagnostics.push(...checkServerNames(loader, vhost));
  return diagnostics;
};

function single(directive: Directive): Token | undefined {
  return directive.args.length === 1 ? directive.args[0] : undefined;
}

/**
 * Apache pairs the n-th SSLCertificateFile of a scope with the n-th SSLCertificateKeyFile;
 * without a key file the key must be in the certificate file. SSLCertificateChainFile adds
 * intermediates to the chain it serves.
 */
function checkPairs(context: RuleContext, loader: CertificateLoader, group: readonly Directive[]): Diagnostic[] {
  const certificates = group.filter((d) => d.key === 'sslcertificatefile');
  const keys = group.filter((d) => d.key === 'sslcertificatekeyfile');
  const chainFile = group.find((d) => d.key === 'sslcertificatechainfile');
  const chainArg = chainFile && single(chainFile);
  const chainCertificates = chainArg ? (loader.certificates(chainArg.value)?.certificates ?? []) : [];
  const diagnostics: Diagnostic[] = [];
  if (chainArg) for (const extra of chainCertificates) diagnostics.push(...expiry(context, chainArg, extra, `Chain certificate "${commonName(extra)}"`));
  certificates.forEach((directive, index) => {
    const arg = single(directive);
    const loaded = arg && loader.certificates(arg.value);
    if (!arg || !loaded) return;
    const [leaf, ...rest] = loaded.certificates;
    diagnostics.push(...expiry(context, arg, leaf, 'Certificate'));
    for (const other of rest) diagnostics.push(...expiry(context, arg, other, `Chain certificate "${commonName(other)}"`));
    diagnostics.push(...chain(arg, [...loaded.certificates, ...chainCertificates], chainArg !== undefined));
    const keyArg = keys[index] && single(keys[index]);
    if (keyArg) diagnostics.push(...keyMatch(loader, keyArg, leaf));
    else if (keys.length === 0) diagnostics.push(...embeddedKeyMatch(loader, arg, leaf));
  });
  return diagnostics;
}

function expiry({ now, options }: RuleContext, arg: Token, certificate: X509Certificate, label: string): Diagnostic[] {
  const days = daysLeft(certificate, now);
  const expires = validToDate(certificate);
  const date = expires.toISOString().slice(0, 10);
  const who = `(${commonName(certificate)})`;
  if (expires.getTime() <= now.getTime()) {
    return [diagnostic(arg.range, `${label} expired on ${date} ${who}.`, Codes.certExpired, DiagnosticSeverity.Warning)];
  }
  if (days > options.certificates.expiryWarningDays) return [];
  const when = days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`;
  return [diagnostic(arg.range, `${label} expires ${when}, on ${date} ${who}.`, Codes.certExpiring, DiagnosticSeverity.Warning)];
}

function chain(arg: Token, certificates: readonly X509Certificate[], hasChainFile: boolean): Diagnostic[] {
  const problem = chainProblem(certificates);
  if (!problem) return [];
  if (problem.kind === 'order') {
    const expected = problem.expected.map((c) => `"${commonName(c)}"`).join(' → ');
    return [diagnostic(arg.range, `The certificates are out of order; Apache sends them as written. Expected: ${expected}.`, Codes.certChainOrder, DiagnosticSeverity.Information)];
  }
  return [
    diagnostic(
      arg.range,
      `The issuer "${problem.missingIssuer}" is not served${hasChainFile ? ' (neither in this file nor in SSLCertificateChainFile)' : ''}, so clients that do not already have the intermediate certificate cannot build the chain. Put the full chain in SSLCertificateFile (leaf first, then intermediates), e.g. fullchain.pem.`,
      Codes.certChainIncomplete,
      DiagnosticSeverity.Information
    ),
  ];
}

function keyMatch(loader: CertificateLoader, keyArg: Token, leaf: X509Certificate): Diagnostic[] {
  const key = loader.privateKey(keyArg.value);
  if (!key || key.kind === 'invalid') return [];
  if (key.kind === 'encrypted') {
    return [diagnostic(keyArg.range, 'The private key is encrypted, so it cannot be checked against the certificate.', Codes.certKeyUnverifiable, DiagnosticSeverity.Information)];
  }
  if (leaf.checkPrivateKey(key.key)) return [];
  return [diagnostic(keyArg.range, `This private key does not belong to the certificate "${commonName(leaf)}"; Apache fails to start with "Private key does not match the certificate".`, Codes.certKeyMismatch, DiagnosticSeverity.Error)];
}

/** Without SSLCertificateKeyFile the key is read from the certificate file itself. */
function embeddedKeyMatch(loader: CertificateLoader, arg: Token, leaf: X509Certificate): Diagnostic[] {
  const block = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/.exec(loader.text(arg.value) ?? '');
  if (!block) return [];
  const key = parsePrivateKey(block[0]);
  if (key.kind !== 'key' || leaf.checkPrivateKey(key.key)) return [];
  return [diagnostic(arg.range, `The private key in this file does not belong to the certificate "${commonName(leaf)}".`, Codes.certKeyMismatch, DiagnosticSeverity.Error)];
}

/** `ServerName` and `ServerAlias` entries of a virtual host that its certificates do not cover. */
function checkServerNames(loader: CertificateLoader, vhost: Directive): Diagnostic[] {
  const children = [...walkDirectives(vhost.block!.children)];
  const leaves = children
    .filter((d) => d.key === 'sslcertificatefile')
    .map((d) => single(d) && loader.certificates(single(d)!.value)?.certificates[0])
    .filter((c): c is X509Certificate => c !== undefined);
  if (leaves.length === 0) return [];
  const sans = leaves.map(subjectAltNames);
  const diagnostics: Diagnostic[] = [];
  for (const directive of vhost.block!.children.filter((d) => d.key === 'servername' || d.key === 'serveralias')) {
    for (const arg of directive.args) {
      const hosts = serverNameHosts(hostOf(arg.value));
      if (!hosts || hosts.every((host) => sans.some((san) => sanCoversName(san, host)))) continue;
      const names = sans.flatMap((san) => [...san.dns, ...san.ip]);
      diagnostics.push(
        diagnostic(
          arg.range,
          `"${arg.value}" is not in the certificate's subject alternative names (${names.length > 0 ? names.join(', ') : 'none'}); browsers will reject it.`,
          Codes.certNameMismatch,
          DiagnosticSeverity.Warning
        )
      );
    }
  }
  return diagnostics;
}

/** `https://www.example.com:443` → `www.example.com`. */
function hostOf(value: string): string {
  return value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/:\d+$/, '');
}
