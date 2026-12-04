import { createPrivateKey, KeyObject, X509Certificate } from 'crypto';

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

/** Every certificate in a PEM file, in file order. Empty when there is none or it cannot be parsed. */
export function parseCertificates(text: string): X509Certificate[] {
  const certificates: X509Certificate[] = [];
  for (const [pem] of text.matchAll(PEM_CERTIFICATE)) {
    try {
      certificates.push(new X509Certificate(pem));
    } catch {
      return [];
    }
  }
  return certificates;
}

export type PrivateKeyInfo =
  | { readonly kind: 'key'; readonly key: KeyObject; readonly description: string }
  | { readonly kind: 'encrypted' }
  | { readonly kind: 'invalid' };

/**
 * Loads a PEM private key without ever exposing its material: callers only get
 * the KeyObject (for `checkPrivateKey`) and a description such as "EC P-256".
 */
export function parsePrivateKey(text: string): PrivateKeyInfo {
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,ENCRYPTED/.test(text)) return { kind: 'encrypted' };
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return { kind: 'invalid' };
  try {
    const key = createPrivateKey({ key: text, format: 'pem' });
    return { kind: 'key', key, description: describeKey(key) };
  } catch {
    return { kind: 'invalid' };
  }
}

export function describeKey(key: KeyObject): string {
  const type = key.asymmetricKeyType ?? 'unknown';
  const details = key.asymmetricKeyDetails;
  if (details?.modulusLength) return `${type.toUpperCase()} ${details.modulusLength}-bit`;
  if (details?.namedCurve) return `${type.toUpperCase()} ${curveName(details.namedCurve)}`;
  return type.toUpperCase();
}

function curveName(curve: string): string {
  return { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' }[curve] ?? curve;
}
