import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { DEFAULT_CERTIFICATE_OPTIONS } from '../../server/src/certificates/options';
import { DEFAULT_LINT_OPTIONS, LintOptions } from '../../server/src/validation/rules/shared';
import { writeTestPki } from '../helpers/certificates';
import { codes, describe_, fixturePath, lint, NOW } from '../helpers/lint';

let pki: string;
let CONF: string;
beforeAll(() => {
  pki = writeTestPki();
  CONF = path.join(pki, 'site.conf');
});
afterAll(() => fs.rmSync(pki, { recursive: true, force: true }));
const inPki = (text: string, options: Partial<LintOptions>, now: Date = NOW): ReturnType<typeof lint> =>
  lint(text, options, CONF, now, [pki, fixturePath('certs')]);
const certOptions = (overrides: Partial<typeof DEFAULT_CERTIFICATE_OPTIONS>): Partial<LintOptions> => ({
  missingCertificates: false,
  tls: { ...DEFAULT_LINT_OPTIONS.tls, enabled: false },
  certificates: { ...DEFAULT_CERTIFICATE_OPTIONS, ...overrides },
});
const quiet = certOptions({});
const vhost = (body: string): string => `<VirtualHost *:443>\nSSLEngine on\n${body}\n</VirtualHost>\n`;
const lintSite = (body: string, options: Partial<LintOptions> = quiet, now?: Date): ReturnType<typeof lint> => inPki(vhost(body), options, now);

describe('valid certificate pairs', () => {
  it('reports nothing for a full chain, its key and covered names', () => {
    const body = 'ServerName example.test\nServerAlias www.example.test v1.api.example.test 192.0.2.10 *.example.*\nSSLCertificateFile fullchain.pem\nSSLCertificateKeyFile leaf.key';
    expect(describe_(lintSite(body))).toEqual([]);
  });

  it('accepts a chain served from SSLCertificateChainFile', () => {
    expect(describe_(lintSite('SSLCertificateFile leaf.pem\nSSLCertificateChainFile intermediate.pem\nSSLCertificateKeyFile leaf.key'))).toEqual([]);
  });

  it('checks a key stored in the certificate file', () => {
    expect(lintSite('SSLCertificateFile leaf-with-key.pem')).toEqual([]);
    expect(codes(lintSite('SSLCertificateFile leaf-with-other-key.pem'))).toEqual(['cert-key-mismatch']);
  });
});

describe('expiry', () => {
  it('warns when the certificate expires within the configured days', () => {
    const [d] = lintSite('SSLCertificateFile fullchain.pem', quiet, new Date('2026-12-03T00:00:00Z'));
    expect(d).toMatchObject({ code: 'cert-expiring', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toBe('Certificate expires in 29 days, on 2027-01-01 (example.test).');
    expect(lintSite('SSLCertificateFile fullchain.pem', certOptions({ expiryWarningDays: 10 }), new Date('2026-12-03T00:00:00Z'))).toEqual([]);
  });

  it('reports expired certificates, also in the chain file', () => {
    const [d] = lintSite('SSLCertificateFile expired-selfsigned.pem');
    expect(d).toMatchObject({ code: 'cert-expired', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toBe('Certificate expired on 2021-01-01 (legacy.example.test).');
    expect(codes(lintSite('SSLCertificateFile leaf.pem\nSSLCertificateChainFile intermediate.pem', quiet, new Date('2126-01-01T00:00:00Z')))).toEqual(['cert-expired', 'cert-expired']);
  });
});

describe('private keys', () => {
  it('reports a key that does not match its certificate', () => {
    const [d] = lintSite('SSLCertificateFile fullchain.pem\nSSLCertificateKeyFile other.key');
    expect(d).toMatchObject({ code: 'cert-key-mismatch', severity: DiagnosticSeverity.Error });
    expect(d!.message).toBe('This private key does not belong to the certificate "example.test"; Apache fails to start with "Private key does not match the certificate".');
    expect(d!.range.start.line).toBe(3);
  });

  it('pairs certificates and keys by position, like Apache', () => {
    const body = 'SSLCertificateFile expired-selfsigned.pem\nSSLCertificateFile fullchain.pem\nSSLCertificateKeyFile rsa.key\nSSLCertificateKeyFile leaf.key';
    expect(codes(lintSite(body))).toEqual(['cert-expired']);
  });

  it('cannot verify an encrypted key and never shows key material', () => {
    expect(lintSite('SSLCertificateFile fullchain.pem\nSSLCertificateKeyFile encrypted.key')[0]).toMatchObject({ code: 'cert-key-unverifiable' });
    const key = fs.readFileSync(path.join(pki, 'other.key'), 'utf8').split('\n')[1];
    const messages = lintSite('SSLCertificateFile fullchain.pem\nSSLCertificateKeyFile other.key').map((d) => (typeof d.message === 'string' ? d.message : d.message.value));
    expect(messages.join('\n')).not.toContain(key.slice(0, 16));
  });
});

describe('server names', () => {
  it('reports ServerName and ServerAlias entries outside the SANs', () => {
    const diagnostics = lintSite('ServerName https://example.test:443\nServerAlias shop.example.test a.b.api.example.test\nSSLCertificateFile fullchain.pem');
    expect(codes(diagnostics)).toEqual(['cert-name-mismatch', 'cert-name-mismatch']);
    expect(diagnostics[0].message).toBe(
      '"shop.example.test" is not in the certificate\'s subject alternative names (example.test, www.example.test, *.api.example.test, 192.0.2.10); browsers will reject it.'
    );
  });
});

describe('served chain', () => {
  it('reports a leaf without its intermediate and a chain out of order', () => {
    expect(lintSite('SSLCertificateFile leaf.pem')[0]).toMatchObject({ code: 'cert-chain-incomplete', severity: DiagnosticSeverity.Information });
    const [d] = lintSite('SSLCertificateFile reversed.pem');
    expect(d).toMatchObject({ code: 'cert-chain-order' });
    expect(d!.message).toContain('Expected: "example.test" → "GMM Test Intermediate CA".');
  });

  it('accepts self-signed certificates and does not check CA bundles', () => {
    expect(lintSite(`SSLCertificateFile ${fixturePath('certs/ssl/example.pem')}`)).toEqual([]);
    expect(lintSite('SSLCACertificateFile leaf.pem')).toEqual([]);
  });
});

describe('workspace boundary and switches', () => {
  it('stays silent for files outside the workspace unless allowed', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'apache-certs-'));
    try {
      const file = path.join(outside, 'expired.pem');
      fs.copyFileSync(path.join(pki, 'expired-selfsigned.pem'), file);
      expect(lintSite(`SSLCertificateFile ${file}`)).toEqual([]);
      expect(codes(lintSite(`SSLCertificateFile ${file}`, certOptions({ allowOutsideWorkspace: true })))).toEqual(['cert-expired']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('turns off with apache.certificates.diagnostics and ignores untitled documents', () => {
    expect(lintSite('SSLCertificateFile expired-selfsigned.pem', certOptions({ diagnostics: false }))).toEqual([]);
    expect(lint(vhost('SSLCertificateFile expired-selfsigned.pem'), quiet)).toEqual([]);
  });

  it('honors gmm-lint-disable-next-line comments', () => {
    expect(lintSite('# gmm-lint-disable-next-line cert-expired\nSSLCertificateFile expired-selfsigned.pem')).toEqual([]);
  });

  it('ignores files that are not certificates or keys', () => {
    expect(lintSite('SSLCertificateFile site.conf\nSSLCertificateKeyFile site.conf')).toEqual([]);
  });
});
