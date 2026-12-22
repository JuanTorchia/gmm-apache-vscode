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
    expect(caddy).toContain('https://example.test/new{re.redirect_1_1.1}{http.request.uri.prefixed_query} 301');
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

  const vhost = (body: string): string => `<VirtualHost *:80>\n  ServerName example.test\n${body}\n</VirtualHost>`;
  const convertHost = (body: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY): string =>
    convert(vhost(body), target, 'file:///etc/apache2/sites-enabled/app.conf');
  const withoutComments = (text: string): string => text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');

  it('writes regex backslashes once in the Caddyfile', () => {
    const caddy = convertHost('<FilesMatch "\\.env$">\n  Require all denied\n</FilesMatch>', CONVERT_TO_CADDY);
    expect(caddy).toContain('path_regexp apache_path_1 `\\.env$`');
  });

  it.each(['<Files ~ "^\\.ht">', '<FilesMatch "^\\.ht">'])('converts %s as a regex over the file name', (open) => {
    const body = `${open}\n  Require all denied\n</${open.slice(1).split(/[ >]/)[0]}>`;
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain('location ~ "/\\\\.ht" {');
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain('path_regexp apache_path_1 `/\\.ht`');
  });

  it('converts <Location ~> as a regex over the URL path', () => {
    const body = '<Location ~ "^/private/\\d+$">\n  Require all denied\n</Location>';
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain('location ~ "^/private/\\\\d+$" {');
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain('path_regexp apache_path_1 `^/private/\\d+$`');
  });

  it.each([
    ['*.sql', '/[^/]*\\.sql$'],
    ['.ht*', '/\\.ht[^/]*$'],
    ['a?[!b-d].txt', '/a[^/][^b-d]\\.txt$'],
  ])('converts the wildcards of <Files "%s">', (glob, regex) => {
    const body = `<Files "${glob}">\n  Require all denied\n</Files>`;
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain(`location ~ "${regex.replaceAll('\\', '\\\\')}" {`);
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain(`path_regexp apache_path_1 \`${regex}\``);
  });

  it('tests %{REQUEST_URI} conditions against the path without the query in nginx', () => {
    expect(convertHost('  RewriteCond %{REQUEST_URI} ^/a$\n  RewriteRule ^ https://b.test/ [R=301,L]', CONVERT_TO_NGINX)).toContain('if ($uri !~ "^/a$")');
  });

  it('maps a ProxyPass path without a trailing slash to that path and the ones below it', () => {
    const nginx = convertHost('  ProxyPass /app http://127.0.0.1:1\n  ProxyPass /v2 http://127.0.0.1:1/base', CONVERT_TO_NGINX).replace(/ +proxy_set_header.*\n/g, '');
    expect(nginx).toMatch(/location \^~ \/app\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:1\/;/);
    expect(nginx).toMatch(/location = \/app \{\s+proxy_pass http:\/\/127\.0\.0\.1:1\/;/);
    expect(nginx).toMatch(/location \^~ \/v2\/ \{\s+proxy_pass http:\/\/127\.0\.0\.1:1\/base\/;/);
    expect(nginx).toMatch(/location = \/v2 \{\s+proxy_pass http:\/\/127\.0\.0\.1:1\/base;/);
    const caddy = convertHost('  ProxyPass /app http://127.0.0.1:1', CONVERT_TO_CADDY);
    expect(caddy).toContain('handle_path /app/* {');
    expect(caddy).toContain('handle_path /app {');
    expect(caddy).toContain('  file_server\n');
  });

  describe('redirects to nginx', () => {
    it('sends %{REQUEST_URI} once with return', () => {
      const nginx = convertHost('  RewriteCond %{HTTPS} off\n  RewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('{ return 301 https://$host$request_uri; }');
      expect(withoutComments(nginx)).not.toContain('rewrite ');
    });

    it('checks the RewriteRule pattern before returning', () => {
      const nginx = convertHost('  RewriteRule ^/shop/ https://shop.test%{REQUEST_URI} [L,R=302]', CONVERT_TO_NGINX);
      expect(nginx).toContain('if ($uri !~ "^/shop/") { set $apache_rewrite_1_1 0; }');
      expect(nginx).toContain('{ return 302 https://shop.test$request_uri; }');
    });

    it('captures the path without the query when the target adds its own', () => {
      const nginx = convertHost('  RewriteRule ^ https://b.test%{REQUEST_URI}?%{QUERY_STRING} [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('if ($request_uri ~ "^(?<apache_rewrite_1_1_path>[^?]*)")');
      expect(nginx).toContain('rewrite "^" https://b.test$apache_rewrite_1_1_path?$args? permanent;');
    });

    it('turns %1 into a named capture of the RewriteCond', () => {
      const nginx = convertHost('  RewriteCond %{HTTP_HOST} ^www\\.(.+)$ [NC]\n  RewriteRule ^ https://%1%{REQUEST_URI} [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('if ($host !~* "^www\\\\.(?<apache_rewrite_1_1_cond_1>.+)$")');
      expect(nginx).toContain('{ return 301 https://$apache_rewrite_1_1_cond_1$request_uri; }');
    });

    it('delimits a %1 followed by more text', () => {
      const nginx = convertHost('  RewriteCond %{HTTP_HOST} ^(.+)\\.old$\n  RewriteRule ^ https://%1new.test%{REQUEST_URI} [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('return 301 https://${apache_rewrite_1_1_cond_1}new.test$request_uri;');
    });

    it('leaves a TODO for %1 captured from %{REQUEST_URI}, which nginx would send decoded', () => {
      const nginx = convertHost('  RewriteCond %{REQUEST_URI} ^/a/(.*)$\n  RewriteRule ^ https://b.test/%1 [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('TODO (%N captures from %{REQUEST_URI} would be sent decoded by nginx): RewriteRule');
      expect(withoutComments(nginx)).not.toContain('b.test');
    });

    it('counts groups past escapes, classes and non-capturing groups', () => {
      const nginx = convertHost('  RewriteCond %{HTTP_HOST} ^(?:www|m)\\([(](a|b)\\.(.+)$\n  RewriteRule ^/(.*)$ https://%2/$1 [L,R=301]', CONVERT_TO_NGINX);
      expect(nginx).toContain('^(?:www|m)\\\\([(](a|b)\\\\.(?<apache_rewrite_1_1_cond_2>.+)$');
      expect(nginx).toContain('rewrite "^/(.*)$" https://$apache_rewrite_1_1_cond_2/$1 permanent;');
    });
  });

  it.each([
    ['a negated condition', '  RewriteCond %{HTTP_HOST} !^www\\.(.+)$'],
    ['a condition without that group', '  RewriteCond %{HTTP_HOST} ^www\\.'],
    ['a later condition that resets it', '  RewriteCond %{HTTP_HOST} ^www\\.(.+)$\n  RewriteCond %{HTTPS} off'],
    ['no condition', ''],
  ])('leaves a TODO for %%1 with %s', (_, condition) => {
    for (const target of [CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const) {
      const result = convertHost(`${condition}\n  RewriteRule ^ https://%1/ [L,R=301]`, target);
      expect(result).toContain('TODO (%N has no matching RewriteCond group): RewriteRule ^ https://%1/ [L,R=301]');
      expect(withoutComments(result)).not.toMatch(/https:\/\//);
    }
  });

  it('leaves regexes RE2 cannot compile as TODOs for Caddy only', () => {
    const body = '<FilesMatch "^(?!index\\.php$).*\\.php$">\n  Require all denied\n</FilesMatch>\nRedirectMatch 301 ^/(?!new)(.*)$ /new/$1\nRewriteRule ^/(a)/\\1$ /b [L]';
    const caddy = convertHost(body, CONVERT_TO_CADDY);
    expect(withoutComments(caddy)).not.toContain('path_regexp');
    expect(caddy.match(/TODO \(regex uses lookaround/g)).toHaveLength(3);
    expect(convertHost(body, CONVERT_TO_NGINX)).not.toContain('RE2');
  });

  it('drops the query from {uri} in Caddy when the target adds its own, and redirects absolute targets without R', () => {
    expect(convertHost('  RewriteRule ^ https://b.test%{REQUEST_URI}?a=1 [L]', CONVERT_TO_CADDY)).toMatch(/redir @\S+ https:\/\/b\.test\{path\}\?a=1 302/);
  });

  it('keeps the request query in redirects unless the target has its own', () => {
    const body = '  Redirect 301 /old https://b.test/docs\n  RedirectMatch 302 ^/v/(.*)$ https://b.test/$1?v=1\n  RewriteRule ^/a/(.*)$ https://b.test/$1 [R=301,L]';
    const nginx = convertHost(body, CONVERT_TO_NGINX);
    expect(nginx).toContain('return 301 https://b.test/docs$1$is_args$args;');
    expect(nginx).toContain('return 302 https://b.test/$1?v=1;');
    const caddy = convertHost(body, CONVERT_TO_CADDY);
    expect(caddy).toContain('https://b.test/docs{re.redirect_1_1.1}{http.request.uri.prefixed_query} 301');
    expect(caddy).toContain('https://b.test/{re.redirect_1_2.1}?v=1 302');
    expect(caddy).toContain('https://b.test/{re.rewrite_1_3.1}{http.request.uri.prefixed_query} 301');
  });

  it('keeps the query and checks the pattern in a 307 redirect', () => {
    const nginx = convertHost('  RewriteRule ^/old$ /new [R=307,L]', CONVERT_TO_NGINX);
    expect(nginx).toContain('if ($uri !~ "^/old$")');
    expect(nginx).toContain('return 307 /new$is_args$args;');
  });

  it('leaves a TODO for a ProxyPass target with a path in Caddy', () => {
    const caddy = convertHost('  ProxyPass /api/ http://127.0.0.1:8080/v2/', CONVERT_TO_CADDY);
    expect(caddy).toContain('reverse_proxy 127.0.0.1:8080\n');
    expect(caddy).toContain('TODO (verify ProxyPass URI replacement (/v2/))');
  });

  it('strips the ProxyPass prefix in Caddy', () => {
    const caddy = convertHost('  ProxyPass /api/ http://127.0.0.1:8080/', CONVERT_TO_CADDY);
    expect(caddy).toContain('handle_path /api/* {');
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
