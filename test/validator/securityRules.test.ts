import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { DEFAULT_LINT_OPTIONS, LintOptions, SECURITY_RULE_IDS, SecurityLintOptions } from '../../server/src/validation/rules/shared';
import { codes, describe_, lint } from '../helpers/lint';

const quiet: Partial<LintOptions> = { missingCertificates: false, tls: { ...DEFAULT_LINT_OPTIONS.tls, enabled: false } };
const main = (text: string, options: Partial<LintOptions> = {}): ReturnType<typeof lint> => lint(`Listen 80\n${text}`, { ...quiet, ...options }, '/etc/apache2/apache2.conf', undefined, []);
const security = (overrides: Partial<SecurityLintOptions>): Partial<LintOptions> => ({ security: { ...DEFAULT_LINT_OPTIONS.security, ...overrides } });

describe('directory listings', () => {
  it('reports Indexes in virtual hosts, <Location> and .htaccess files', () => {
    const [d] = main('<VirtualHost *:80>\n<Directory /srv/app>\nOptions +FollowSymLinks +Indexes\n</Directory>\n</VirtualHost>');
    expect(d).toMatchObject({ code: 'sec-options-indexes', severity: DiagnosticSeverity.Information });
    expect(d.range.start).toEqual({ line: 3, character: 24 });
    expect(codes(main('<Location /files>\nOptions All\n</Location>'))).toEqual(['sec-options-indexes']);
    expect(codes(lint('Options Indexes', quiet, '/var/www/.htaccess', undefined, []))).toEqual(['sec-options-indexes']);
  });

  it('leaves server-level <Directory> defaults and -Indexes alone', () => {
    expect(main('<Directory /var/www/>\nOptions Indexes FollowSymLinks\n</Directory>')).toEqual([]);
    expect(main('<VirtualHost *:80>\nOptions -Indexes\n</VirtualHost>')).toEqual([]);
  });
});

describe('version disclosure and TRACE', () => {
  it('reports ServerTokens Full and TraceEnable On', () => {
    expect(codes(main('ServerTokens Full\nTraceEnable extended'))).toEqual(['sec-server-tokens', 'sec-trace-enable']);
    expect(main('ServerTokens OS\nTraceEnable Off\nServerSignature On')).toEqual([]);
  });

  it('reports ServerSignature EMail, and On only together with ServerTokens Full', () => {
    expect(codes(main('ServerSignature EMail'))).toEqual(['sec-server-signature']);
    expect(codes(main('ServerTokens Full\nServerSignature On'))).toEqual(['sec-server-tokens', 'sec-server-signature']);
  });
});

describe('access control', () => {
  it('reports <Directory /> open to everyone', () => {
    const [d] = main('<Directory />\n  Require all granted\n</Directory>');
    expect(d).toMatchObject({ code: 'sec-root-directory-granted', severity: DiagnosticSeverity.Warning });
    expect(codes(main('<Directory />\n  Order allow,deny\n  Allow from all\n</Directory>'))).toEqual(['sec-root-directory-granted']);
    expect(main('<Directory />\n  AllowOverride None\n  Require all denied\n</Directory>')).toEqual([]);
  });

  it('reports an open forward proxy', () => {
    expect(codes(main('ProxyRequests On'))).toEqual(['sec-open-proxy']);
    expect(main('ProxyRequests On\n<Proxy "*">\n  Require ip 10.0.0.0/8\n</Proxy>')).toEqual([]);
    expect(main('ProxyRequests Off')).toEqual([]);
  });

  it('reports server-status open to everyone', () => {
    const [d] = main('<Location /server-status>\n  SetHandler server-status\n  Require all granted\n</Location>');
    expect(d).toMatchObject({ code: 'sec-status-public', severity: DiagnosticSeverity.Warning });
    expect(main('<Location /server-status>\n  SetHandler server-status\n  Require local\n</Location>')).toEqual([]);
  });
});

describe('switches', () => {
  it('can be disabled as a whole, per rule and per line', () => {
    expect(main('ServerTokens Full', security({ enabled: false }))).toEqual([]);
    expect(main('ServerTokens Full', security({ disabledRules: ['sec-server-tokens'] }))).toEqual([]);
    expect(describe_(main('# gmm-lint-disable-next-line sec-server-tokens\nServerTokens Full'))).toEqual([]);
  });

  it('lists every rule id', () => {
    expect(SECURITY_RULE_IDS).toEqual([
      'sec-options-indexes',
      'sec-server-tokens',
      'sec-server-signature',
      'sec-trace-enable',
      'sec-root-directory-granted',
      'sec-open-proxy',
      'sec-status-public',
    ]);
  });
});
