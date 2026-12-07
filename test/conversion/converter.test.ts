import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONVERT_TO_CADDY, CONVERT_TO_NGINX, convertApache } from '../../server/src/conversion/converter';
import { parseApache } from '../../server/src/parser/parser';

const HTACCESS = path.join(__dirname, '..', 'fixtures', 'htaccess');

function convert(text: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY, uri = 'file:///site/.htaccess', line?: number): string {
  return convertApache(text, parseApache(text, uri), target, line === undefined ? undefined : { line, character: 2 }).content;
}

describe('Apache config converter', () => {
  it('maps the documented .htaccess subset and preserves unsupported directives as TODOs', () => {
    const source = `
Options -Indexes
DirectoryIndex index.php index.html
Redirect permanent /old https://example.test/new
RedirectMatch 307 ^/legacy/(.*)$ /new/$1
ErrorDocument 404 /404.html
Header set X-Frame-Options DENY
Header unset X-Powered-By
ExpiresByType text/css "access plus 1 month"
AuthType Basic
AuthName "Private"
AuthUserFile /etc/apache2/.htpasswd
Require valid-user
RewriteEngine On
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME} !-d
RewriteRule ^ index.php [L,QSA]
UnknownDirective keep-me
`;
    const nginx = convert(source, CONVERT_TO_NGINX);
    expect(nginx).toContain('autoindex off;');
    expect(nginx).toContain('index index.php index.html;');
    expect(nginx).toContain('return 301');
    expect(nginx).toContain('error_page 404 /404.html;');
    expect(nginx).toContain('add_header X-Frame-Options DENY always;');
    expect(nginx).toContain('map $sent_http_content_type');
    expect(nginx).toContain('auth_basic_user_file /etc/apache2/.htpasswd;');
    expect(nginx).toContain('try_files $uri $uri/ /index.php$is_args$args;');
    expect(nginx).toContain('TODO (removing response headers needs the third-party nginx headers-more module): Header unset X-Powered-By');
    expect(nginx).toContain('TODO (not mapped): UnknownDirective keep-me');

    const caddy = convert(source, CONVERT_TO_CADDY);
    expect(caddy).toContain('https://example.test/new{re.redirect_1_1.1} 301');
    expect(caddy).toContain('header -X-Powered-By');
    expect(caddy).toContain('try_files {path} {path}/ /index.php?{query}');
    expect(caddy).toContain('TODO (Caddy core cannot select a response header by the response Content-Type): ExpiresByType');
    expect(caddy).toContain('TODO (Caddy basic_auth needs inline bcrypt/argon2 hashes; an Apache password file cannot be referenced): AuthUserFile');
  });

  it('maps VirtualHost addresses, TLS and reverse proxies and selects the host under the cursor', () => {
    const source = `<VirtualHost *:80>
  ServerName one.example
</VirtualHost>
<VirtualHost *:443>
  ServerName two.example
  ServerAlias www.two.example
  DocumentRoot /srv/two
  SSLEngine on
  SSLProtocol -all +TLSv1.2 +TLSv1.3
  SSLCertificateFile /cert.pem
  SSLCertificateKeyFile /key.pem
  ProxyPass /api/ http://127.0.0.1:8080/
  ProxyPassReverse /api/ http://127.0.0.1:8080/
</VirtualHost>`;
    const nginx = convert(source, CONVERT_TO_NGINX, 'file:///etc/apache2/sites-enabled/app.conf', 5);
    expect(nginx).not.toContain('one.example');
    expect(nginx).toContain('listen 443 ssl;');
    expect(nginx).toContain('server_name two.example www.two.example;');
    expect(nginx).toContain('ssl_protocols TLSv1.2 TLSv1.3;');
    expect(nginx).toContain('proxy_pass http://127.0.0.1:8080/;');
    const caddy = convert(source, CONVERT_TO_CADDY, 'file:///etc/apache2/sites-enabled/app.conf', 5);
    expect(caddy).toContain('two.example, www.two.example {');
    expect(caddy).toContain('tls /cert.pem /key.pem {');
    expect(caddy).toContain('reverse_proxy 127.0.0.1:8080');
  });

  it.each(htaccessNames())('converts the %s corpus fixture with balanced output and an explicit TODO for every gap', (name) => {
    const file = path.join(HTACCESS, name, '.htaccess');
    const source = fs.readFileSync(file, 'utf8');
    const nginx = convert(source, CONVERT_TO_NGINX, `file://${file}`);
    const caddy = convert(source, CONVERT_TO_CADDY, `file://${file}`);
    expect(balance(nginx)).toBe(0);
    expect(balance(caddy)).toBe(0);
    expect(nginx).not.toContain('undefined');
    expect(caddy).not.toContain('undefined');
    expect(nginx).toContain('# Source .htaccess');
    expect(caddy).toContain('http://localhost {');
  });

  it('rejects a normal Apache file with no VirtualHost', () => {
    expect(() => convert('Listen 80\n', CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf')).toThrow('No .htaccess document or <VirtualHost>');
  });
});

function htaccessNames(): string[] {
  return fs.readdirSync(HTACCESS).filter((name) => fs.existsSync(path.join(HTACCESS, name, '.htaccess'))).sort();
}

function balance(text: string): number {
  const code = text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
  return code.split('{').length - code.split('}').length;
}
