import * as path from 'path';
import { X509Certificate } from 'crypto';
import { pathToFileURL } from 'url';
import { Hover, MarkupKind, Position } from 'vscode-languageserver-types';
import { commonName, daysLeft, formatName, validFromDate, validToDate } from '../certificates/analysis';
import { describeKey } from '../certificates/certificateFile';
import { CertificateLoader } from '../certificates/certificateLoader';
import { OPEN_IN_CERTVIEW_COMMAND } from '../codelens/certificateLens';
import { Directive, ApacheDocument } from '../parser/ast';
import { contains, directiveAt } from '../parser/parser';
import { CERTIFICATE_FILE_DIRECTIVES } from '../validation/rules/missingCertificateRule';

/**
 * Summary of the certificate or key file under the cursor: subject, SANs,
 * issuer, validity and chain. Key files only show their type and whether they
 * match the paired certificate — never their content.
 */
export function provideCertificateHover(
  document: ApacheDocument,
  position: Position,
  loader: CertificateLoader,
  now: Date = new Date()
): Hover | null {
  const directive = directiveAt(document.directives, position.line, position.character);
  const arg = directive?.args.length === 1 ? directive.args[0] : undefined;
  if (!directive || !arg || !CERTIFICATE_FILE_DIRECTIVES.has(directive.key)) return null;
  if (!contains(arg.range, position.line, position.character)) return null;
  const value = directive.key === 'sslcertificatekeyfile' ? keyHover(document, directive, loader) : certificateHover(arg.value, loader, now);
  return value ? { contents: { kind: MarkupKind.Markdown, value }, range: arg.range } : null;
}

function certificateHover(reference: string, loader: CertificateLoader, now: Date): string | undefined {
  const loaded = loader.certificates(reference);
  if (!loaded) return undefined;
  const [first, ...rest] = loaded.certificates;
  const count = loaded.certificates.length;
  const lines = [`**Certificate** \`${path.basename(loaded.file).replace(/`/g, '')}\`${count > 1 ? ` · ${count} certificates` : ''}`, '', ...summary(first, now)];
  if (rest.length > 0) lines.push('', `**Chain:** ${loaded.certificates.map((c) => escape(commonName(c))).join(' → ')}`);
  const args = encodeURIComponent(JSON.stringify([pathToFileURL(loaded.file).toString()]));
  lines.push('', `[Open in CertView](command:${OPEN_IN_CERTVIEW_COMMAND}?${args})`);
  return lines.join('\n');
}

function summary(certificate: X509Certificate, now: Date): string[] {
  const days = daysLeft(certificate, now);
  const expires = validToDate(certificate);
  const expired = expires.getTime() <= now.getTime();
  const remaining = expired ? `**expired ${-days} day${-days === 1 ? '' : 's'} ago**` : `${days} day${days === 1 ? '' : 's'} left`;
  const sans = (certificate.subjectAltName ?? '').replace(/IP Address:/g, 'IP:');
  return [
    '| | |',
    '| --- | --- |',
    `| Subject | ${escape(formatName(certificate.subject))} |`,
    `| SAN | ${sans ? escape(sans) : '—'} |`,
    `| Issuer | ${escape(formatName(certificate.issuer))} |`,
    `| Valid from | ${day(validFromDate(certificate))} |`,
    `| Expires | ${day(expires)} (${remaining}) |`,
    `| Key | ${describeKey(certificate.publicKey)} |`,
  ];
}

function keyHover(document: ApacheDocument, keyDirective: Directive, loader: CertificateLoader): string | undefined {
  const key = loader.privateKey(keyDirective.args[0].value);
  if (!key || key.kind === 'invalid') return undefined;
  if (key.kind === 'encrypted') return '**Private key** · encrypted (cannot be checked against the certificate)';
  const certificate = pairedCertificate(document, keyDirective, loader);
  const match = certificate === undefined ? '' : certificate.checkPrivateKey(key.key) ? ` · matches "${escape(commonName(certificate))}"` : ` · **does not match "${escape(commonName(certificate))}"**`;
  return `**Private key** · ${key.description}${match}`;
}

/** Apache pairs the n-th SSLCertificateKeyFile of a scope with the n-th SSLCertificateFile. */
function pairedCertificate(document: ApacheDocument, keyDirective: Directive, loader: CertificateLoader): X509Certificate | undefined {
  const siblings = keyDirective.parent?.block?.children ?? document.directives;
  const index = siblings.filter((d) => d.key === keyDirective.key).indexOf(keyDirective);
  const certificate = siblings.filter((d) => d.key === 'sslcertificatefile')[index];
  return certificate?.args.length === 1 ? loader.certificates(certificate.args[0].value)?.certificates[0] : undefined;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Certificate fields are attacker-controlled text inside trusted markdown: escape every markdown character. */
function escape(text: string): string {
  return text.replace(/[\\`*_{}[\]()<>#+!|~&-]/g, '\\$&').replace(/\r?\n/g, ' ');
}
