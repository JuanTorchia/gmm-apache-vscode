import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { provideQuickFixes } from '../../server/src/codeactions/quickFixProvider';
import { readReferencedFile } from '../../server/src/navigation/workspaceFiles';
import { DEFAULT_LINT_OPTIONS, LintOptions, QuickFix, TLS_RULE_IDS, TlsLintOptions } from '../../server/src/validation/rules/shared';
import { codes, describe_, fixturePath, lint, lintFixture } from '../helpers/lint';

const MAIN = '/etc/apache2/apache2.conf';
const tls = (overrides: Partial<TlsLintOptions>): Partial<LintOptions> => ({ missingCertificates: false, tls: { ...DEFAULT_LINT_OPTIONS.tls, ...overrides } });
const intermediate = tls({});
const modern = tls({ profile: 'modern' });
const HSTS = 'Header always set Strict-Transport-Security "max-age=63072000"';
const server = (text: string, options: Partial<LintOptions> = intermediate): Diagnostic[] => lint(`Listen 443\n${text}`, options, MAIN, undefined, []);
const vhost = (body: string, options: Partial<LintOptions> = intermediate): Diagnostic[] => server(`<VirtualHost *:443>\nSSLEngine on\n${HSTS}\n${body}\n</VirtualHost>`, options);

describe('Mozilla generator output is clean under its own profile', () => {
  it.each([
    ['mozilla/intermediate.conf', 'intermediate'],
    ['mozilla/modern.conf', 'modern'],
  ] as const)('%s', (fixture, profile) => {
    expect(describe_(lintFixture(fixture, tls({ profile })))).toEqual([]);
  });

  it('flags only the protocols of an intermediate config under modern', () => {
    expect(codes(lintFixture('mozilla/intermediate.conf', modern))).toEqual(['tls-protocol-not-in-profile']);
  });
});

describe('protocols', () => {
  it('computes the enabled set like mod_ssl and offers the profile as a fix', () => {
    const [d] = vhost('SSLProtocol all -SSLv3');
    expect(d).toMatchObject({ code: 'tls-weak-protocol', severity: DiagnosticSeverity.Warning });
    expect(d.message).toBe('This enables TLSv1 and TLSv1.1, deprecated by RFC 8996. The Mozilla intermediate profile (guideline 6.0) allows TLSv1.2 TLSv1.3: SSLProtocol -all +TLSv1.2 +TLSv1.3');
    const fix = d.data as QuickFix;
    expect(fix.newText).toBe('-all +TLSv1.2 +TLSv1.3');
    expect(fix.range).toEqual({ start: { line: 4, character: 12 }, end: { line: 4, character: 22 } });
    expect(vhost('SSLProtocol all -TLSv1 -TLSv1.1')).toEqual([]);
    expect(vhost('SSLProtocol TLSv1.2 +TLSv1.3')).toEqual([]);
    expect(codes(vhost('SSLProtocol -all +TLSv1.2 TLSv1'))).toEqual(['tls-weak-protocol']);
  });

  it('reports protocols outside the profile as information', () => {
    const diagnostics = vhost('SSLProtocol -all +TLSv1.2 +TLSv1.3', modern);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: 'tls-protocol-not-in-profile', severity: DiagnosticSeverity.Information });
    expect((diagnostics[0].data as QuickFix).newText).toBe('-all +TLSv1.3');
  });

  it('leaves SSLProxyProtocol alone', () => {
    expect(vhost('SSLProxyProtocol all')).toEqual([]);
  });
});

describe('ciphers', () => {
  it('names weak ciphers and lists the rest as outside the profile', () => {
    const diagnostics = vhost('SSLCipherSuite HIGH:MEDIUM:!MD5:!RC4:!3DES');
    expect(codes(diagnostics)).toEqual(['tls-weak-cipher', 'tls-cipher-not-in-profile']);
    expect(diagnostics[0].message).toBe('Weak ciphers enabled: MEDIUM (includes RC4 and SEED suites).');
  });

  it('checks TLS 1.3 ciphersuites', () => {
    expect(codes(vhost('SSLCipherSuite TLSv1.3 TLS_AES_128_CCM_SHA256'))).toEqual(['tls-cipher-not-in-profile']);
    expect(vhost('SSLCipherSuite TLSv1.3 TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384')).toEqual([]);
    expect(codes(vhost('SSLOpenSSLConfCmd Ciphersuites TLS_AES_128_CCM_8_SHA256'))).toEqual(['tls-cipher-not-in-profile']);
  });

  it('suggests the client cipher order of the profile', () => {
    const [d] = vhost('SSLHonorCipherOrder on');
    expect(d).toMatchObject({ code: 'tls-prefer-server-ciphers', severity: DiagnosticSeverity.Information });
    expect((d.data as QuickFix).newText).toBe('off');
  });
});

describe('HSTS', () => {
  it('reports an SSL virtual host without Strict-Transport-Security', () => {
    const [d] = server('<VirtualHost *:443>\nSSLEngine on\n</VirtualHost>');
    expect(d).toMatchObject({ code: 'tls-hsts-missing', severity: DiagnosticSeverity.Information });
    expect(d.range.start).toEqual({ line: 1, character: 0 });
  });

  it('accepts HSTS in the vhost or at server level, and ignores plain HTTP and includes', () => {
    expect(server(`${HSTS}\n<VirtualHost *:443>\nSSLEngine on\n</VirtualHost>`)).toEqual([]);
    expect(server('<VirtualHost *:443>\nSSLEngine on\n<IfModule mod_headers.c>\nHeader set Strict-Transport-Security "max-age=63072000; includeSubDomains"\n</IfModule>\n</VirtualHost>')).toEqual([]);
    expect(server('<VirtualHost *:80>\nServerName a\n</VirtualHost>')).toEqual([]);
    expect(server('<VirtualHost *:443>\nSSLEngine on\nInclude conf/hsts.conf\n</VirtualHost>')).toEqual([]);
  });

  it('reports a short max-age with a fix for the number', () => {
    const diagnostics = server('<VirtualHost *:443>\nSSLEngine on\nHeader always set Strict-Transport-Security "max-age=31536000; includeSubDomains"\n</VirtualHost>');
    expect(codes(diagnostics)).toEqual(['tls-hsts-short-max-age']);
    const fix = diagnostics[0].data as QuickFix;
    expect(fix).toMatchObject({ newText: '63072000', range: { start: { line: 3, character: 53 }, end: { line: 3, character: 61 } } });
  });
});

describe('other TLS settings', () => {
  it('reports compression, insecure renegotiation and static ticket keys', () => {
    expect(codes(vhost('SSLCompression on\nSSLInsecureRenegotiation on\nSSLSessionTicketKeyFile /etc/apache2/ticket.key'))).toEqual([
      'tls-compression',
      'tls-insecure-renegotiation',
      'tls-session-tickets',
    ]);
    expect(vhost('SSLCompression off\nSSLInsecureRenegotiation off\nSSLSessionTickets off')).toEqual([]);
  });
});

describe('DH parameters', () => {
  const lintAt = (body: string): Diagnostic[] => lint(`<VirtualHost *:443>\nSSLEngine on\n${HSTS}\n${body}\n</VirtualHost>`, intermediate, fixturePath('tls/apache2.conf'));

  it('reads the size from a PEM file in the workspace or from its name', () => {
    const [d] = lintAt('SSLOpenSSLConfCmd DHParameters dh-weak.pem');
    expect(d).toMatchObject({ code: 'tls-weak-dhparam', severity: DiagnosticSeverity.Warning });
    expect(d.message).toContain('1024 bits');
    expect(lintAt('SSLOpenSSLConfCmd DHParameters ffdhe2048.pem')).toEqual([]);
    expect(codes(lintAt('SSLOpenSSLConfCmd DHParameters "/etc/ssl/dhparam1024.pem"'))).toEqual(['tls-weak-dhparam']);
  });

  it('never reads files outside the workspace', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'apache-tls-'));
    try {
      const file = path.join(outside, 'dh.pem');
      fs.copyFileSync(fixturePath('tls/dh-weak.pem'), file);
      expect(readReferencedFile(file, [fixturePath('tls')])).toBeUndefined();
      expect(readReferencedFile(file, [outside])).toContain('DH PARAMETERS');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('switches and suppression', () => {
  it('turns the whole lint or single rules off', () => {
    expect(vhost('SSLProtocol all', tls({ enabled: false }))).toEqual([]);
    expect(vhost('SSLProtocol all', tls({ disabledRules: ['tls-weak-protocol'] }))).toEqual([]);
  });

  it('honors disable-next-line comments, also for continued lines', () => {
    expect(vhost('# gmm-lint-disable-next-line tls-weak-protocol\nSSLProtocol all')).toEqual([]);
    expect(vhost('# gmm-lint-disable-next-line\nSSLProtocol \\\n  all')).toEqual([]);
  });

  it('skips ${VAR} values', () => {
    expect(vhost('SSLProtocol ${PROTOCOLS}')).toEqual([]);
  });

  it('lists every rule ID', () => {
    expect(TLS_RULE_IDS).toEqual([
      'tls-weak-protocol',
      'tls-protocol-not-in-profile',
      'tls-weak-cipher',
      'tls-cipher-not-in-profile',
      'tls-hsts-missing',
      'tls-hsts-short-max-age',
      'tls-prefer-server-ciphers',
      'tls-weak-dhparam',
      'tls-session-tickets',
      'tls-compression',
      'tls-insecure-renegotiation',
    ]);
  });
});

describe('quick fixes', () => {
  it('turns diagnostic data into workspace edits', () => {
    const diagnostics = vhost('SSLProtocol TLSv1 +TLSv1.2').filter((d) => d.data !== undefined);
    const [action] = provideQuickFixes('file:///a.conf', diagnostics);
    expect(action).toMatchObject({ title: 'Use the intermediate profile protocols: -all +TLSv1.2 +TLSv1.3', kind: 'quickfix', isPreferred: true });
    expect(provideQuickFixes('file:///a.conf', [{ ...diagnostics[0], source: 'other' }])).toEqual([]);
  });
});
