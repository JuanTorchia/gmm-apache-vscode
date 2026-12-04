import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { CertificateLoader } from '../../server/src/certificates/certificateLoader';
import { DEFAULT_CERTIFICATE_OPTIONS } from '../../server/src/certificates/options';
import { provideCertificateLenses } from '../../server/src/codelens/certificateLens';
import { provideCertificateHover } from '../../server/src/hover/certificateHover';
import { PathResolver } from '../../server/src/navigation/pathResolver';
import { parseApache } from '../../server/src/parser/parser';
import { createCertificate, writeTestPki } from '../helpers/certificates';
import { generateKeyPairSync } from 'crypto';
import { NOW } from '../helpers/lint';

let pki: string;
let CONF: string;
let loader: CertificateLoader;
beforeAll(() => {
  pki = writeTestPki();
  CONF = path.join(pki, 'site.conf');
  loader = new CertificateLoader(new PathResolver(CONF, [pki]), DEFAULT_CERTIFICATE_OPTIONS);
});
afterAll(() => fs.rmSync(pki, { recursive: true, force: true }));

/** Hover over the argument of the given line (0-based) of `text`. */
const hoverAt = (text: string, line: number): string | undefined => {
  const document = parseApache(text, pathToFileURL(CONF).toString());
  const character = text.split('\n')[line].lastIndexOf(' ') + 2;
  const hover = provideCertificateHover(document, { line, character }, loader, NOW);
  return hover ? (hover.contents as { value: string }).value : undefined;
};

describe('certificate hover', () => {
  it('summarizes the served certificate and its chain', () => {
    const value = hoverAt('SSLCertificateFile fullchain.pem', 0)!;
    expect(value).toContain('**Certificate** `fullchain.pem` · 2 certificates');
    expect(value).toContain('| Subject | CN=example.test, O=GMM Test |');
    expect(value).toContain('| SAN | DNS:example.test, DNS:www.example.test, DNS:\\*.api.example.test, IP:192.0.2.10 |');
    expect(value).toContain('| Issuer | CN=GMM Test Intermediate CA, O=GMM Test |');
    expect(value).toContain('| Expires | 2027-01-01 (214 days left) |');
    expect(value).toContain('| Key | EC P-256 |');
    expect(value).toContain('**Chain:** example.test → GMM Test Intermediate CA');
    expect(value).toMatch(/\[Open in CertView\]\(command:apache\.openInCertView\?%5B%22file%3A.*fullchain\.pem%22%5D\)/);
  });

  it('escapes certificate fields so they cannot inject links into the trusted hover', () => {
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    const evil = '[x](command:workbench.action.terminal.new) <img> # `y`';
    fs.writeFileSync(path.join(pki, 'evil.pem'), createCertificate({ commonName: evil, key, notBefore: '2026-01-01', notAfter: '2027-01-01', sans: ['a.test'] }));
    const value = hoverAt('SSLCertificateFile evil.pem', 0)!;
    expect(value).toContain('| Subject | CN=\\[x\\]\\(command:workbench.action.terminal.new\\) ');
    expect(value).toContain('\\# \\`y\\`, O=GMM Test |');
    expect(value).not.toContain('](command:workbench');
  });

  it('flags expired certificates', () => {
    expect(hoverAt('SSLCertificateFile expired-selfsigned.pem', 0)).toContain('**expired 1977 days ago**');
  });

  it('describes keys and whether they match, never their content', () => {
    const text = 'SSLCertificateFile fullchain.pem\nSSLCertificateKeyFile leaf.key\nSSLCertificateKeyFile other.key\nSSLCertificateKeyFile encrypted.key';
    expect(hoverAt(text, 1)).toBe('**Private key** · EC P-256 · matches "example.test"');
    expect(hoverAt(text, 2)).toBe('**Private key** · EC P-256');
    expect(hoverAt('SSLCertificateFile fullchain.pem\nSSLCertificateKeyFile other.key', 1)).toBe('**Private key** · EC P-256 · **does not match "example.test"**');
    expect(hoverAt(text, 3)).toBe('**Private key** · encrypted (cannot be checked against the certificate)');
    expect(hoverAt('SSLCertificateKeyFile rsa.key', 0)).toBe('**Private key** · RSA 2048-bit');
    const material = fs.readFileSync(path.join(pki, 'leaf.key'), 'utf8').split('\n')[1].slice(0, 16);
    expect(hoverAt(text, 1)).not.toContain(material);
  });

  it('returns null outside file arguments and for unreadable files', () => {
    expect(hoverAt('SSLCertificateFile missing.pem', 0)).toBeUndefined();
    expect(hoverAt('SSLCertificateKeyFile site.conf', 0)).toBeUndefined();
    expect(hoverAt('DocumentRoot fullchain.pem', 0)).toBeUndefined();
    const document = parseApache('SSLCertificateFile fullchain.pem', 'u');
    expect(provideCertificateHover(document, { line: 0, character: 2 }, loader)).toBeNull();
  });
});

describe('certificate CodeLens', () => {
  const lensTitles = (text: string, now = NOW): string[] =>
    provideCertificateLenses(parseApache(text, 'u'), new PathResolver(CONF, [pki]), loader, now).map((lens) => lens.command!.title);

  it('adds the expiry of served certificates', () => {
    expect(lensTitles('SSLCertificateFile fullchain.pem\nSSLCACertificateFile fullchain.pem')).toEqual([
      '$(shield) Open in CertView · expires in 214 days',
      '$(shield) Open in CertView',
    ]);
    expect(lensTitles('SSLCertificateFile expired-selfsigned.pem')).toEqual(['$(shield) Open in CertView · expired']);
    expect(lensTitles('SSLCertificateFile fullchain.pem', new Date('2026-12-31T00:00:00Z'))).toEqual(['$(shield) Open in CertView · expires in 1 day']);
    expect(lensTitles('SSLCertificateFile fullchain.pem', new Date('2026-12-31T12:00:00Z'))).toEqual(['$(shield) Open in CertView · expires today']);
  });
});
