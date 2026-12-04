import { createPublicKey, generateKeyPairSync, KeyObject, sign } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Test certificates are built at run time so no private key is ever committed.
// A tiny DER encoder is enough for the X.509 v3 fields the extension reads.

function der(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  const length = body.length < 0x80 ? Buffer.from([body.length]) : lengthBytes(body.length);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

function lengthBytes(length: number): Buffer {
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const sequence = (...content: Buffer[]): Buffer => der(0x30, ...content);
const set = (...content: Buffer[]): Buffer => der(0x31, ...content);
const integer = (value: number): Buffer => der(0x02, Buffer.from([value]));
const utf8 = (text: string): Buffer => der(0x0c, Buffer.from(text, 'utf8'));
const bitString = (bytes: Buffer): Buffer => der(0x03, Buffer.from([0]), bytes);
const explicit = (n: number, content: Buffer): Buffer => der(0xa0 + n, content);

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [a * 40 + b];
  for (const part of rest) {
    const chunk = [part % 128];
    for (let n = Math.floor(part / 128); n > 0; n = Math.floor(n / 128)) chunk.unshift(0x80 | n % 128);
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

function time(date: Date): Buffer {
  const iso = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return date.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(`${iso.slice(2)}Z`)) : der(0x18, Buffer.from(`${iso}Z`));
}

function name(commonName: string): Buffer {
  return sequence(set(sequence(oid('2.5.4.3'), utf8(commonName))), set(sequence(oid('2.5.4.10'), utf8('GMM Test'))));
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(oid(id), ...(critical ? [der(0x01, Buffer.from([0xff]))] : []), der(0x04, value));
}

function subjectAltName(names: readonly string[]): Buffer {
  return sequence(
    ...names.map((entry) =>
      /^\d+\.\d+\.\d+\.\d+$/.test(entry) ? der(0x87, Buffer.from(entry.split('.').map(Number))) : der(0x82, Buffer.from(entry))
    )
  );
}

export interface TestCertificateSpec {
  readonly commonName: string;
  readonly key: KeyObject;
  readonly issuer?: { readonly commonName: string; readonly key: KeyObject };
  readonly notBefore: string;
  readonly notAfter: string;
  readonly ca?: boolean;
  readonly sans?: readonly string[];
}

/** A PEM certificate signed with SHA-256 by the issuer's key (or its own). */
export function createCertificate(spec: TestCertificateSpec): string {
  const issuer = spec.issuer ?? { commonName: spec.commonName, key: spec.key };
  const ec = issuer.key.asymmetricKeyType === 'ec';
  const algorithm = ec ? sequence(oid('1.2.840.10045.4.3.2')) : sequence(oid('1.2.840.113549.1.1.11'), der(0x05));
  const extensions = [
    extension('2.5.29.19', true, spec.ca ? sequence(der(0x01, Buffer.from([0xff]))) : sequence()),
    ...(spec.ca ? [extension('2.5.29.15', true, der(0x03, Buffer.from([1, 0x06])))] : []),
    ...(spec.sans ? [extension('2.5.29.17', false, subjectAltName(spec.sans))] : []),
  ];
  const publicKey = createPublicKey(spec.key).export({ type: 'spki', format: 'der' });
  const tbs = sequence(
    explicit(0, integer(2)),
    integer(Math.floor(Math.random() * 100) + 1),
    algorithm,
    name(issuer.commonName),
    sequence(time(new Date(spec.notBefore)), time(new Date(spec.notAfter))),
    name(spec.commonName),
    publicKey,
    explicit(3, sequence(...extensions))
  );
  const signature = sign('sha256', tbs, issuer.key);
  const certificate = sequence(tbs, algorithm, bitString(signature));
  const base64 = certificate.toString('base64').replace(/.{64}/g, '$&\n').replace(/\n$/, '');
  return `-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----\n`;
}

const ecKey = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
const pem = (key: KeyObject): string => key.export({ type: 'pkcs8', format: 'pem' }).toString();

/**
 * Writes a throwaway PKI to a new temporary folder (to be used as the workspace):
 * root → intermediate → leaf for example.test, valid 2026-01-01..2027-01-01.
 */
export function writeTestPki(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apache-pki-'));
  const root = { commonName: 'GMM Test Root CA', key: ecKey() };
  const intermediate = { commonName: 'GMM Test Intermediate CA', key: ecKey() };
  const leafKey = ecKey();
  const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const intermediatePem = createCertificate({ ...intermediate, issuer: root, ca: true, notBefore: '2026-01-01', notAfter: '2125-01-01' });
  const leafPem = createCertificate({
    commonName: 'example.test',
    key: leafKey,
    issuer: intermediate,
    notBefore: '2026-01-01',
    notAfter: '2027-01-01',
    sans: ['example.test', 'www.example.test', '*.api.example.test', '192.0.2.10'],
  });
  const files: Record<string, string> = {
    'leaf.pem': leafPem,
    'fullchain.pem': leafPem + intermediatePem,
    'reversed.pem': intermediatePem + leafPem,
    'expired-selfsigned.pem': createCertificate({ commonName: 'legacy.example.test', key: rsaKey, notBefore: '2020-01-01', notAfter: '2021-01-01' }),
    'leaf.key': pem(leafKey),
    'other.key': pem(ecKey()),
    'rsa.key': pem(rsaKey),
    'encrypted.key': leafKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'test' }).toString(),
    'leaf-with-key.pem': leafPem + intermediatePem + pem(leafKey),
    'leaf-with-other-key.pem': leafPem + intermediatePem + pem(ecKey()),
    'intermediate.pem': intermediatePem,
    'site.conf': '<VirtualHost *:443>\n    SSLEngine on\n    SSLCertificateFile fullchain.pem\n</VirtualHost>\n',
  };
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), content);
  return dir;
}
