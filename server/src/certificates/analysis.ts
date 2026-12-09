import { isIP } from 'net';
import { X509Certificate } from 'crypto';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Node 23.8 added the Date-valued X509Certificate validity properties, but the
 * minimum supported VS Code still runs extension processes on Node 22. Fall
 * back to the long-standing string properties so certificate inspection does
 * not crash the language server there.
 */
export function validFromDate(certificate: X509Certificate): Date {
  return usableDate(certificate.validFromDate) ?? new Date(certificate.validFrom);
}

export function validToDate(certificate: X509Certificate): Date {
  return usableDate(certificate.validToDate) ?? new Date(certificate.validTo);
}

function usableDate(value: Date | undefined): Date | undefined {
  return value && Number.isFinite(value.getTime()) ? value : undefined;
}

/** Whole days until the certificate expires; negative once it has. */
export function daysLeft(certificate: X509Certificate, now: Date): number {
  return Math.floor((validToDate(certificate).getTime() - now.getTime()) / DAY_MS);
}

/** One line per RDN joined with ", " (`CN=example.test, O=GMM`). */
export function formatName(name: string): string {
  return name.split('\n').filter(Boolean).join(', ');
}

export function commonName(certificate: X509Certificate): string {
  return /(?:^|\n)CN=([^\n]*)/.exec(certificate.subject)?.[1] ?? formatName(certificate.subject);
}

export interface SubjectAltNames {
  readonly dns: readonly string[];
  readonly ip: readonly string[];
}

export function subjectAltNames(certificate: X509Certificate): SubjectAltNames {
  const dns: string[] = [];
  const ip: string[] = [];
  for (const entry of splitSan(certificate.subjectAltName ?? '')) {
    const match = /^(DNS|IP Address):(.*)$/.exec(entry);
    if (match?.[1] === 'DNS') dns.push(unquote(match[2]).toLowerCase());
    else if (match?.[1] === 'IP Address') ip.push(unquote(match[2]));
  }
  return { dns, ip };
}

// Node quotes entries that contain ", " or other special characters.
function splitSan(value: string): string[] {
  const entries: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && quoted) {
      current += ch + (value[++i] ?? '');
      continue;
    }
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) {
      entries.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim()) entries.push(current.trim());
  return entries;
}

function unquote(value: string): string {
  return value.startsWith('"') ? (JSON.parse(value) as string) : value;
}

/** True when a host name (or IP) is covered by the SANs, with single-label wildcards. */
export function sanCovers(sans: SubjectAltNames, host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (isIP(name)) return sans.ip.includes(name);
  return sans.dns.some((san) => {
    if (san === name) return true;
    if (!san.startsWith('*.')) return false;
    const dot = name.indexOf('.');
    return dot > 0 && name.slice(dot) === san.slice(1);
  });
}

/**
 * Host names a `ServerName` or `ServerAlias` value must be valid for, or undefined when
 * it is not a literal name (`_`, regex, trailing wildcard, variables).
 */
export function serverNameHosts(value: string): string[] | undefined {
  if (value === '' || value === '_' || value.startsWith('~') || /[$?]/.test(value) || value.endsWith('*')) return undefined;
  if (value === 'localhost' || !value.includes('.')) return undefined;
  if (value.startsWith('.')) return [value.slice(1), `*${value}`];
  return [value];
}

/** True when a wildcard server name such as `*.example.com` is covered by an identical wildcard SAN. */
export function sanCoversName(sans: SubjectAltNames, name: string): boolean {
  return name.startsWith('*.') ? sans.dns.includes(name.toLowerCase()) : sanCovers(sans, name);
}

export type ChainProblem =
  | { readonly kind: 'order'; readonly expected: readonly X509Certificate[] }
  | { readonly kind: 'incomplete'; readonly missingIssuer: string };

// checkIssued() also requires keyCertSign, which self-signed server certificates usually lack.
function isSelfSigned(certificate: X509Certificate): boolean {
  return certificate.issuer === certificate.subject && certificate.verify(certificate.publicKey);
}

function issued(issuer: X509Certificate, subject: X509Certificate): boolean {
  return subject.checkIssued(issuer) && subject.verify(issuer.publicKey);
}

/**
 * Checks a served chain: the leaf first, then each certificate followed by its
 * issuer. A file with only a leaf that is not self-signed lacks the intermediate.
 */
export function chainProblem(certificates: readonly X509Certificate[]): ChainProblem | undefined {
  if (certificates.length === 0) return undefined;
  const inOrder = certificates.slice(1).every((issuer, index) => issued(issuer, certificates[index]));
  if (inOrder) {
    const last = certificates[certificates.length - 1];
    if (certificates.length === 1 && !isSelfSigned(last) && !last.ca) {
      return { kind: 'incomplete', missingIssuer: formatName(last.issuer) };
    }
    return undefined;
  }
  // The leaf is the certificate that issued none of the others.
  const leaf = certificates.find((candidate) => !certificates.some((other) => other !== candidate && issued(candidate, other)));
  const expected: X509Certificate[] = [];
  for (let current = leaf; current && !expected.includes(current); ) {
    expected.push(current);
    const subject: X509Certificate = current;
    current = certificates.find((candidate) => candidate !== subject && issued(candidate, subject));
  }
  if (expected.length === certificates.length) return { kind: 'order', expected };
  return { kind: 'incomplete', missingIssuer: formatName(certificates[0].issuer) };
}
