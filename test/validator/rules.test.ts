import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { codes, describe_, lint } from '../helpers/lint';

const MAIN = '/etc/apache2/apache2.conf';
const HTACCESS = '/var/www/html/.htaccess';
const quiet = { missingCertificates: false };
const main = (text: string, options = {}): ReturnType<typeof lint> => lint(`Listen 80\n${text}`, { ...quiet, ...options }, MAIN, undefined, []);
const htaccess = (text: string, options = {}): ReturnType<typeof lint> => lint(text, { ...quiet, ...options }, HTACCESS, undefined, []);

describe('directive checks', () => {
  it('accepts a valid configuration', () => {
    const text = '<VirtualHost *:80>\n  ServerName example.com\n  DocumentRoot /var/www\n  <Directory /var/www>\n    AllowOverride FileInfo AuthConfig\n    Require all granted\n  </Directory>\n</VirtualHost>';
    expect(describe_(main(text))).toEqual([]);
  });

  it('reports unknown directives as warnings, but not third-party ones', () => {
    const [d] = main('ServerSignatur On');
    expect(d).toMatchObject({ code: 'unknown-directive', severity: DiagnosticSeverity.Warning });
    expect(main('php_value upload_max_filesize 64M\nWSGIDaemonProcess app\nSecRuleEngine On\nPassengerEnabled on')).toEqual([]);
    expect(main('<IfModule mod_qux.c>\n  QuxEnable on\n</IfModule>')).toEqual([]);
    expect(main('FooBar on', { ignoredDirectives: ['foobar'] })).toEqual([]);
    expect(main('FooBar on', { unknownDirectives: false })).toEqual([]);
  });

  it('accepts the pre-2.3.2 mod_fcgid names that Virtualmin still generates and hints the new name', () => {
    const text = '<VirtualHost *:80>\n  FCGIWrapper /home/u/fcgi-bin/php8.2.fcgi .php\n  IPCCommTimeout 9999\n  MaxRequestsPerProcess 500\n  IdleTimeout 300\n  PHP_Fix_Pathinfo_Enable 1\n</VirtualHost>';
    const found = main(text);
    expect(found.map((d) => d.severity)).toEqual(Array(5).fill(DiagnosticSeverity.Hint));
    expect(found[0]).toMatchObject({ code: 'fcgid-legacy-name' });
    expect(found[0].message).toBe('FCGIWrapper is the old mod_fcgid name of FcgidWrapper. Both work; FcgidWrapper is the documented one.');
    expect(found[1].message).toContain('FcgidIOTimeout');
    expect(main(text, { ignoredDirectives: ['fcgiwrapper', 'ipccommtimeout', 'maxrequestsperprocess', 'idletimeout', 'php_fix_pathinfo_enable'] })).toEqual([]);
  });

  it('reports directives outside their context', () => {
    const [d] = main('<VirtualHost *:80>\n  Listen 8080\n</VirtualHost>');
    expect(d).toMatchObject({ code: 'not-allowed-here', severity: DiagnosticSeverity.Error });
    expect(d.message).toBe('Listen is not allowed here (inside <VirtualHost>). Allowed in: server config.');
    expect(codes(main('<Directory /a>\n  ServerName x\n</Directory>'))).toEqual(['not-allowed-here']);
    expect(codes(main('<Directory /a>\n  <Directory /a/b>\n  </Directory>\n</Directory>'))).toEqual(['not-allowed-here']);
    expect(codes(main('<VirtualHost *:80>\n<VirtualHost *:81>\n</VirtualHost>\n</VirtualHost>'))).toEqual(['not-allowed-here']);
  });

  it('looks through <IfModule> and keeps the context of the enclosing section', () => {
    expect(codes(main('<VirtualHost *:80>\n<IfModule mod_ssl.c>\n  Listen 443\n</IfModule>\n</VirtualHost>'))).toEqual(['not-allowed-here']);
    expect(main('<IfModule mod_ssl.c>\n  Listen 443\n</IfModule>')).toEqual([]);
  });

  it('only allows AllowOverride in a plain <Directory>', () => {
    const [d] = main('<Location /x>\n  AllowOverride None\n</Location>');
    expect(d).toMatchObject({ severity: DiagnosticSeverity.Warning });
    expect(d.message).toBe('Useless use of AllowOverride: it only works in a <Directory> section without a regular expression, not inside <Location>, so Apache ignores it.');
    expect(codes(main('<Directory ~ "^/var">\n  AllowOverride None\n</Directory>'))).toEqual(['not-allowed-here']);
    expect(codes(main('<DirectoryMatch "^/var">\n  AllowOverride None\n</DirectoryMatch>'))).toEqual(['not-allowed-here']);
  });

  it('reports sections written as directives and the reverse', () => {
    expect(codes(main('VirtualHost *:80'))).toEqual(['section-syntax']);
    expect(codes(main('<ServerName example.com>\n</ServerName>'))).toEqual(['section-syntax']);
  });

  it('checks argument counts from the httpd command tables', () => {
    const [d] = main('DocumentRoot /a /b');
    expect(d.message).toBe('DocumentRoot takes exactly 1 argument, got 2. Syntax: DocumentRoot directory-path');
    expect(codes(main('LoadModule rewrite_module'))).toEqual(['argument-count']);
    expect(main('DocumentRoot ${DOCROOT} extra')).toEqual([]);
  });

  it('explains that Apache has no trailing comments', () => {
    expect(main('ServerAdmin admin@example.com # webmaster')[0].message).toContain('Apache has no trailing comments');
  });

  it('checks On/Off flags', () => {
    expect(main('KeepAlive maybe')[0]).toMatchObject({ code: 'invalid-flag-value', message: 'KeepAlive must be On or Off.' });
    expect(main('KeepAlive ON\nKeepAlive off')).toEqual([]);
  });

  it('accepts any context at the top level of an included fragment', () => {
    expect(lint('SSLEngine on\nDocumentRoot /srv\nRequire all granted', quiet, '/etc/apache2/conf-available/x.conf', undefined, [])).toEqual([]);
  });
});

describe('.htaccess', () => {
  it('only accepts directives with the .htaccess context, also inside sections', () => {
    const diagnostics = htaccess('Listen 80\n<Files x>\n  ServerName a\n</Files>\nRewriteEngine On');
    expect(describe_(diagnostics)).toEqual([
      '1:1 [not-allowed-here] Listen is not allowed in .htaccess files. Allowed in: server config.',
      '3:3 [not-allowed-here] ServerName is not allowed in .htaccess files. Allowed in: server config, virtual host.',
    ]);
  });

  it('checks the AllowOverride classes granted to .htaccess files', () => {
    const text = 'AuthType Basic\nRewriteEngine On\nOptions -Indexes';
    expect(htaccess(text)).toEqual([]);
    const diagnostics = htaccess(text, { allowOverride: ['AuthConfig'] });
    expect(codes(diagnostics)).toEqual(['override-not-allowed', 'override-not-allowed']);
    expect(diagnostics[0].message).toBe('RewriteEngine needs "AllowOverride FileInfo", but "apache.htaccess.allowOverride" only grants AuthConfig. Apache answers 500 Internal Server Error for this .htaccess.');
    expect(htaccess(text, { allowOverride: ['None'] })).toEqual([]);
  });
});

describe('structure', () => {
  it('reports unclosed and mismatched sections', () => {
    expect(codes(main('<VirtualHost *:80>\nServerName a'))).toEqual(['syntax']);
    expect(codes(main('</IfModule>'))).toEqual(['syntax']);
  });

  it('skips files that are not Apache configs', () => {
    expect(lint('server {\n  listen 80;\n  server_name a;\n  root /srv;\n}\n', quiet, '/etc/nginx/sites-available/a.conf', undefined, [])).toEqual([]);
  });

  it('silences a line with gmm-lint-disable-next-line', () => {
    expect(main('# gmm-lint-disable-next-line unknown-directive\nFooBar on')).toEqual([]);
    expect(codes(main('# gmm-lint-disable-next-line syntax\nFooBar on'))).toEqual(['unknown-directive']);
  });
});
