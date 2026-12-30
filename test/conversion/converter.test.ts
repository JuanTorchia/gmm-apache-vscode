import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONVERT_TO_CADDY, CONVERT_TO_NGINX, convertApache } from '../../server/src/conversion/converter';
import { parseApache } from '../../server/src/parser/parser';

const HTACCESS = path.join(__dirname, '..', 'fixtures', 'htaccess');

function convert(text: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY, uri = 'file:///site/.htaccess', line?: number): string {
  return convertApache(text, parseApache(text, uri), target, line === undefined ? undefined : { line, character: 2 }).content;
}

describe('Apache config converter', () => {
  it.each([CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const)('keeps denying after a comment that ends in a backslash and a space (%s)', (target) => {
    const section = (comment: string): string => `<Files ".env">\n${comment}Require all denied\n</Files>\n`;
    expect(convert(section('# secrets \\ \n'), target)).toBe(convert(section(''), target));
    expect(convert(section(''), target)).toMatch(/403|deny all/);
  });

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
    expect(caddy).toContain('path_regexp `\\.env$`');
  });

  it.each(['<Files ~ "^\\.ht">', '<FilesMatch "^\\.ht">'])('converts %s as a regex over the file name', (open) => {
    const body = `${open}\n  Require all denied\n</${open.slice(1).split(/[ >]/)[0]}>`;
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain('if ($uri ~ "/\\\\.ht[^/]*$") { return 403; }');
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain('path_regexp `/\\.ht[^/]*$`');
  });

  it('converts <Location ~> as a regex over the URL path', () => {
    const body = '<Location ~ "^/private/\\d+$">\n  Require all denied\n</Location>';
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain('if ($uri ~ "^/private/\\\\d+$") { return 403; }');
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain('path_regexp `^/private/\\d+$`');
  });

  it.each([
    ['*.sql', '/[^/]*\\.sql$'],
    ['.ht*', '/\\.ht[^/]*$'],
    ['a?[!b-d].txt', '/a[^/][^/b-d]\\.txt$'],
  ])('converts the wildcards of <Files "%s">', (glob, regex) => {
    const body = `<Files "${glob}">\n  Require all denied\n</Files>`;
    expect(convertHost(body, CONVERT_TO_NGINX)).toContain(`if ($uri ~ "${regex.replaceAll('\\', '\\\\')}") { return 403; }`);
    expect(convertHost(body, CONVERT_TO_CADDY)).toContain(`path_regexp \`${regex}\``);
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
    expect(caddy).toContain('path_regexp "^/app/"\n');
    expect(caddy).toContain('path_regexp "^/app$"\n');
    expect(caddy.match(/uri strip_prefix \/app\n/g)).toHaveLength(2);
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
    expect(withoutComments(caddy).match(/path_regexp.*/g)).toEqual(['path_regexp `/[^/]*\\.php$`', expect.stringContaining('[Pp][Hh]')]);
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

  it('replaces the ProxyPass prefix with the path of the target in Caddy', () => {
    const caddy = convertHost('  ProxyPass /api/ http://127.0.0.1:8080/v2/', CONVERT_TO_CADDY);
    expect(caddy).toMatch(/uri strip_prefix \/api\s+rewrite \* \/v2\{uri}\s+}\s+reverse_proxy 127\.0\.0\.1:8080 \{/);
  });

  describe('routes and scripts', () => {
    const TARGETS = [CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const;
    const code = (body: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY): string => withoutComments(convertHost(body, target));

    it('keeps TLS to an HTTPS upstream', () => {
      const body = 'SSLProxyEngine On\nProxyPass / https://api.vendor.test/';
      expect(code(body, CONVERT_TO_NGINX)).toMatch(/proxy_ssl_server_name on;\s+proxy_pass https:\/\/api\.vendor\.test\/;/);
      expect(code(body, CONVERT_TO_CADDY)).toContain('reverse_proxy https://api.vendor.test {');
    });

    it('sends the upstream its own host unless ProxyPreserveHost is on', () => {
      const body = 'ProxyPass /a http://a.test:80/\nProxyPass /b https://b.test:8443/';
      expect(code(body, CONVERT_TO_NGINX)).not.toContain('proxy_set_header Host');
      expect(code(body, CONVERT_TO_CADDY)).toMatch(/header_up Host a\.test\n[^]*header_up Host b\.test:8443\n/);
      expect(code(`ProxyPreserveHost On\n${body}`, CONVERT_TO_NGINX).match(/proxy_set_header Host \$http_host;/g)).toHaveLength(4);
      expect(code(`ProxyPreserveHost On\n${body}`, CONVERT_TO_CADDY).match(/header_up Host \{hostport}/g)).toHaveLength(4);
    });

    it.each([
      ['ws://', 'ProxyPass /x ws://127.0.0.1:1/'],
      ['balancer://', 'ProxyPass /x balancer://pool/'],
      ['a Unix socket', 'ProxyPass /x unix:/run/x.sock|http://localhost/'],
      ['a variable', 'ProxyPass /x http://${BACKEND}/'],
      ['ProxyPassMatch', 'ProxyPassMatch ^/x(.*)$ http://127.0.0.1:1$1'],
      ['a location', '<Location "/x">\nProxyPass ws://127.0.0.1:1/\n</Location>'],
      ['a module condition', '<IfModule mod_proxy_wstunnel.c>\nProxyPass /x ws://127.0.0.1:1/\n</IfModule>'],
      ['the P flag', 'RewriteRule ^/x http://127.0.0.1:1/ [P,L]'],
    ])('closes a route with %s instead of leaving it to another upstream', (_, body) => {
      const source = `${body}\nProxyPass / http://127.0.0.1:2/`;
      expect(code(source, CONVERT_TO_NGINX)).toMatch(/if \(\$uri ~ "\^\/x.*\) \{ return 501; }/);
      expect(code(source, CONVERT_TO_CADDY)).toMatch(/path_regexp \S*\^\/x[^]*respond @\S+ 501/);
      for (const target of TARGETS) expect(convertHost(source, target)).toMatch(/# TODO \([^\n]*501/);
    });

    it('applies a ProxyPass of the main server before those of the VirtualHost', () => {
      const source = `ProxyPass /x ws://127.0.0.1:1/\n${vhost('ProxyPass /x http://127.0.0.1:2/')}`;
      const nginx = withoutComments(convert(source, CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf'));
      expect(nginx).toContain('if ($uri ~ "^/x(?:/|$)") { return 501; }');
      expect(convert(source, CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf')).toContain('never used: an earlier ProxyPass covers this path');
    });

    it('keeps the locations of sections from taking proxied requests', () => {
      const nginx = convertHost('ProxyPass / http://127.0.0.1:1/\n<Location "/">\nHeader set X-A 1\n</Location>\n<FilesMatch "\\.php$">\nHeader set X-A 1\n</FilesMatch>', CONVERT_TO_NGINX);
      expect(withoutComments(nginx).match(/location .*/g)).toEqual(['location ^~ / {']);
      expect(nginx).toContain('would take these requests away from ProxyPass): Header set X-A 1');
    });

    it.each([
      ['unix:/run/php/fpm.sock|fcgi://localhost', 'unix:/run/php/fpm.sock', 'unix//run/php/fpm.sock'],
      ['fcgi://php:9000', 'php:9000', 'php:9000'],
      ['fcgi://localhost', 'localhost:8000', 'localhost:8000'],
    ])('sends PHP to the FastCGI server of proxy:%s', (handler, nginxServer, caddyServer) => {
      const body = `<FilesMatch "\\.php$">\nSetHandler "proxy:${handler}"\n</FilesMatch>`;
      const nginx = code(body, CONVERT_TO_NGINX);
      expect(nginx).toContain('if ($uri ~ "\\\\.php$") { return 599; }');
      expect(nginx).toContain(`fastcgi_pass ${nginxServer};`);
      expect(nginx.indexOf('return 599')).toBeLessThan(nginx.indexOf('return 501'));
      const caddy = code(body, CONVERT_TO_CADDY);
      expect(caddy).toMatch(/reverse_proxy \S+ \{\s+transport fastcgi/);
      expect(caddy).toContain(`reverse_proxy ${caddyServer} {`);
      expect(caddy.indexOf('transport fastcgi')).toBeLessThan(caddy.indexOf('respond @apache_scripts 501'));
    });

    it('does not run scripts where a later section turns the handler off', () => {
      const body = '<FilesMatch "\\.php$">\nSetHandler "proxy:fcgi://php:9000"\n</FilesMatch>\n<Location "/uploads">\nSetHandler none\n</Location>';
      expect(code(body, CONVERT_TO_CADDY)).toContain('@apache_fastcgi_1 expression `path_regexp("\\\\.php$") && !path_regexp("^/uploads(?:/|$)")`');
    });

    it.each([
      ['no handler', '', '/a.php'],
      ['mod_php', 'AddType application/x-httpd-php .html', '/a.html'],
      ['a second extension', 'AddHandler php-script .php', '/a.php.txt'],
      ['CGI', 'AddHandler cgi-script .pl', '/a.pl'],
      ['ScriptAlias', 'ScriptAlias /cgi-bin/ /srv/cgi/', '/cgi-bin/run'],
      ['an unknown handler server', '<FilesMatch "\\.php$">\nSetHandler "proxy:fcgi://${PHP}"\n</FilesMatch>', '/a.php'],
    ])('answers scripts with 501 with %s', (_, body, path) => {
      const patterns = [...code(body, CONVERT_TO_NGINX).matchAll(/if \(\$uri ~ "(.*)"\) \{ return 501; }/g)].map((match) => new RegExp(match[1].replaceAll('\\\\', '\\')));
      expect(patterns.some((pattern) => pattern.test(path))).toBe(true);
      expect(patterns.some((pattern) => pattern.test('/a.css'))).toBe(false);
      expect(code(body, CONVERT_TO_CADDY)).toContain('respond @apache_scripts 501');
    });

    it('does not serve a script as the Caddy error page', () => {
      const caddy = convertHost('ErrorDocument 404 /error.php', CONVERT_TO_CADDY);
      expect(caddy).not.toContain('handle_errors');
      expect(caddy).toContain('TODO (the error page is a script and Caddy would send its source)');
    });
  });

  describe('access rules', () => {
    const DENY = 'Require all denied';
    const code = (body: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY): string =>
      withoutComments(convertHost(`  DocumentRoot /srv/www\n${body}`, target));

    it('checks access before nginx picks a location', () => {
      const nginx = code(`<Location "/">\n${DENY}\n</Location>\n<FilesMatch "\\.txt$">\nHeader set X-A 1\n</FilesMatch>`, CONVERT_TO_NGINX);
      expect(nginx).toMatch(/^ {4}return 403;$/m);
      expect(nginx).not.toContain('location /');
    });

    it('checks access before a Caddy handle sends the request upstream', () => {
      const caddy = code(`ProxyPass /api http://127.0.0.1:1\n<Location "/api">\n${DENY}\n</Location>`, CONVERT_TO_CADDY);
      const order = ['route {', 'respond @apache_denied_1 403', 'handle @apache_proxy_1 {', 'file_server'].map((line) => caddy.indexOf(line));
      expect(order.every((index) => index > 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('expands the wildcards of a <Location>', () => {
      const body = `<Location "/priv*">\n${DENY}\n</Location>`;
      expect(code(body, CONVERT_TO_NGINX)).toContain('if ($uri ~ "^/priv[^/]*$") { return 403; }');
      expect(code(body, CONVERT_TO_CADDY)).toContain('path_regexp "^/priv[^/]*$"');
    });

    it('converts Require ip in its short and netmask notations', () => {
      const body = '<Location "/a">\nRequire ip 10 192.168.0.0/255.255.0.0 2001:db8::/32\n</Location>';
      const nginx = code(body, CONVERT_TO_NGINX);
      expect(nginx).toMatch(/geo \$apache_1_ip_1 \{\s+default 0;\s+10\.0\.0\.0\/8 1;\s+192\.168\.0\.0\/16 1;\s+2001:db8::\/32 1;/);
      expect(nginx).toContain('if ($apache_1_ip_1 = 1) { set $apache_1_test_2 0; }');
      expect(code(body, CONVERT_TO_CADDY)).toContain('!remote_ip("10.0.0.0/8", "192.168.0.0/16", "2001:db8::/32")');
    });

    it('maps directories below the document root to URLs, in the order Apache merges them', () => {
      const body = `<Directory "/srv/www/open">\nRequire all granted\n</Directory>\n<Directory "/">\n${DENY}\n</Directory>`;
      const nginx = code(body, CONVERT_TO_NGINX);
      expect(nginx.indexOf('set $apache_denied 1;')).toBeLessThan(nginx.indexOf('if ($uri ~ "^/open(?:/|$)") { set $apache_denied 0; }'));
      expect(code(body, CONVERT_TO_CADDY)).toContain('expression `!path_regexp("^/open(?:/|$)")`');
    });

    it('applies the sections outside the VirtualHost', () => {
      const source = `<FilesMatch "^\\.ht">\n${DENY}\n</FilesMatch>\n${vhost('  DocumentRoot /srv/www')}`;
      expect(convert(source, CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf')).toContain('{ return 403; }');
    });

    it.each([
      ['a condition', `<If "%{HTTP_HOST} == 'a'">\n${DENY}\n</If>`],
      ['a host name', '<Location "/">\nRequire host example.org\n</Location>'],
      ['a negated unknown provider', '<Location "/">\n<RequireAll>\nRequire all granted\nRequire not env blocked\n</RequireAll>\n</Location>'],
      ['a denied environment', '<Location "/">\nOrder allow,deny\nAllow from all\nDeny from env=blocked\n</Location>'],
      ['a replaced client address', 'RemoteIPHeader X-Forwarded-For\n<Location "/">\nRequire ip 10.0.0.1\n</Location>'],
      ['a login without a password file', '<Location "/">\nRequire valid-user\n</Location>'],
      ['a client certificate', 'SSLVerifyClient require'],
      ['a regex that is not relative to the document root', `<DirectoryMatch "(a|b)/c">\n${DENY}\n</DirectoryMatch>`],
      ['an unknown RewriteCond', 'RewriteCond %{ENV:x} y\nRewriteRule ^ - [F]'],
    ])('denies access and leaves a TODO for %s', (_, body) => {
      expect(code(body, CONVERT_TO_NGINX)).toMatch(/^ {4}(?:if \(\$apache_rewritten = 0\) \{ )?return 403;/m);
      expect(code(body, CONVERT_TO_CADDY)).toMatch(/^ {4}respond 403$/m);
      for (const target of [CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const) expect(convertHost(body, target)).toContain('# TODO (');
    });

    it('denies what a lookahead in a Caddy regex would have let through', () => {
      const caddy = convertHost(`<LocationMatch "/\\.(?!well-known)">\n${DENY}\n</LocationMatch>`, CONVERT_TO_CADDY);
      expect(caddy).toContain('path_regexp `/\\.`');
      expect(caddy).toContain('RE2 does not support; access is denied instead)');
    });

    it('asks for a password wherever the location is, and only there', () => {
      const body = '<Location "/">\nAuthType Basic\nAuthName "A b"\nAuthUserFile /etc/users\nRequire valid-user\n</Location>\n<Location "/open">\nRequire all granted\n</Location>';
      const nginx = code(body, CONVERT_TO_NGINX);
      expect(nginx).toContain('set $apache_realm "A b";');
      expect(nginx).toContain('if ($uri ~ "^/open(?:/|$)") { set $apache_denied 0; set $apache_realm off; }');
      expect(nginx).toContain('auth_basic $apache_realm;');
      expect(code(body, CONVERT_TO_CADDY)).toContain('respond @apache_denied_1 403');
    });

    it('converts RewriteRule [F] with its conditions', () => {
      const body = 'RewriteCond %{HTTP_USER_AGENT} ^$ [OR]\nRewriteCond %{HTTP_USER_AGENT} bad [NC]\nRewriteRule \\.git - [F]';
      const nginx = code(body, CONVERT_TO_NGINX);
      expect(nginx).toContain('if ($http_user_agent ~ "(?i)bad")');
      expect(nginx).toContain('{ return 403; }');
      expect(code(body, CONVERT_TO_CADDY)).toContain('{http.request.header.User-Agent}.matches("(?i)bad")');
    });

    it('checks the target of an internal rewrite', () => {
      const nginx = code(`RewriteRule ^/a$ /private/a [L]\n<Files "a">\n${DENY}\n</Files>`, CONVERT_TO_NGINX);
      expect(nginx).toContain('rewrite "^/a$" /private/a; set $apache_rewritten 1; }');
      expect(nginx.lastIndexOf('{ return 403; }')).toBeGreaterThan(nginx.indexOf('$apache_rewritten 1;'));
    });

    it.each([
      ['<Files "index.html">', true],
      ['<FilesMatch "\\.php$">', false],
      ['<Location "/docs/index.html">', true],
      ['<LocationMatch "^/docs/.*html$">', true],
      ['<Location "/docs">', false],
    ])('checks the index file Caddy serves for a directory when %s may cover it', (open, checked) => {
      const body = `${open}\n${DENY}\n</${open.slice(1).split(' ')[0]}>`;
      expect(code(body, CONVERT_TO_CADDY).includes('@apache_index')).toBe(checked);
    });

    it('leaves a site without restrictions as it was', () => {
      const body = '<Directory "/srv/www">\nRequire all granted\n</Directory>\nProxyPass /api http://127.0.0.1:1';
      expect(code(body, CONVERT_TO_NGINX)).not.toMatch(/403|apache_denied/);
      expect(code(body, CONVERT_TO_CADDY)).not.toMatch(/apache_denied|403/);
    });
  });

  describe('directives outside <VirtualHost>', () => {
    const TARGETS = [CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const;
    const convertAll = (global: string, body: string, target: typeof CONVERT_TO_NGINX | typeof CONVERT_TO_CADDY): string =>
      convert(`${global}\n${vhost(body)}`, target, 'file:///etc/apache2/apache2.conf');
    const code = (...args: Parameters<typeof convertAll>): string => withoutComments(convertAll(...args));

    it.each(TARGETS)('converts what the site inherits (%s)', (target) => {
      const result = code('DocumentRoot /srv/main\nHeader always set X-Frame-Options "DENY"\nRedirect permanent /old /new\nErrorDocument 404 /nf.html\nDirectoryIndex home.html', '', target);
      for (const part of ['/srv/main', 'X-Frame-Options DENY', '301', '/nf.html', 'index home.html']) expect(result).toContain(part);
    });

    it.each(TARGETS)('reports every global directive that is not converted, once (%s)', (target) => {
      const global = 'Listen 80\nServerAdmin a@example.test\nRequestHeader unset Proxy\nHeader append Vary Accept\nInclude conf.d/*.conf\n<Directory /srv>\nAllowOverride None\n</Directory>\n<IfDefine X>\nTimeout 5\n</IfDefine>\n<IfModule mod_ssl.c>';
      const result = convert(`${global}\n${vhost('')}\n${vhost('')}\n</IfModule>`, target, 'file:///etc/apache2/apache2.conf');
      for (const line of ['ServerAdmin', 'RequestHeader', 'Header append', 'Include', '<Directory', 'AllowOverride', '<IfDefine', 'Timeout', '<IfModule']) {
        expect(result.match(new RegExp(`# TODO \\([^)]*\\): ${line}`, 'g'))).toHaveLength(1);
      }
      expect(result).not.toMatch(/TODO.*(?:Listen|ServerName|VirtualHost \*)/);
    });

    it.each(TARGETS)('lets the site replace what it sets itself (%s)', (target) => {
      const settings = (value: string): string => `Header set X-A ${value}\nErrorDocument 404 /${value}.html\nDirectoryIndex ${value}.html\nDocumentRoot /srv/${value}\nOptions -Indexes`;
      const result = convertAll(settings('global'), settings('site'), target);
      expect(result).not.toContain('global');
      expect(result).toContain('X-A site');
      expect(result.match(/autoindex off;/g) ?? []).toHaveLength(target === CONVERT_TO_NGINX ? 1 : 0);
    });

    it.each(TARGETS)('tries the redirects of the site first (%s)', (target) => {
      const result = code('Redirect 301 /a /global', 'Redirect 302 /a /site', target);
      expect(result.indexOf('/site')).toBeLessThan(result.indexOf('/global'));
    });

    it.each(TARGETS)('only converts global rewrite rules the site inherits (%s)', (target) => {
      const global = 'RewriteEngine On\nRewriteRule ^/a$ /global [R=302,L]';
      expect(code(global, 'RewriteEngine On', target)).not.toContain('/global');
      expect(convertAll(global, 'RewriteEngine On', target)).toContain('RewriteOptions Inherit): RewriteRule ^/a$ /global [R=302,L]');
      expect(code(global, 'RewriteOptions Inherit', target)).toContain('/global');
      expect(code(`RewriteOptions InheritDown\n${global}`, 'RewriteOptions IgnoreInherit', target)).not.toContain('/global');
      expect(code(`RewriteOptions InheritDown\n${global}`, '', target)).not.toContain('/global');
    });

    it('keeps a TODO that only concerns one site in that site', () => {
      const source = `Redirect 301 /a /b\n${vhost('ProxyPass / http://127.0.0.1:1/')}\n${vhost('')}`;
      const nginx = convert(source, CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf');
      expect(nginx.indexOf('never used: ProxyPass takes every request first')).toBeGreaterThan(nginx.indexOf('# Source <VirtualHost> 1'));
      expect(nginx.match(/return 301 \/b/g)).toHaveLength(1);
    });

    it('keeps the headers of the server in an nginx location that adds its own', () => {
      const nginx = code('Header always set X-A 1\nHeader set X-B 1', '<Location "/x">\nHeader set X-B 2\n</Location>', CONVERT_TO_NGINX);
      expect(nginx).toMatch(/location \^~ \/x \{\s+add_header X-B 2 always;\s+add_header X-A 1 always;\s+\}/);
    });

    it('does not repeat an nginx location', () => {
      const section = '<Location "/x">\nHeader set X-A 1\n</Location>';
      const nginx = convertAll(section, section, CONVERT_TO_NGINX);
      expect(nginx.match(/location \^~ \/x/g)).toHaveLength(1);
      expect(nginx).toContain('another section already uses the nginx location of <Location>): Header set X-A 1');
    });

    it('sends a header from both Apache lists in Caddy', () => {
      const caddy = code('Header always set X-A 1', 'Header set X-A 2\nHeader unset X-B\nHeader always set X-B 3', CONVERT_TO_CADDY);
      expect(caddy).toMatch(/header X-A 1\n[^]*header \+X-A 2\n/);
      expect(caddy).not.toContain('-X-B');
    });

    it('uses the global TLS settings in TLS sites only', () => {
      const global = 'SSLProtocol all -SSLv3\nSSLCertificateFile /c.pem\nSSLCertificateKeyFile /k.pem';
      const tls = `${global}\n<VirtualHost *:443>\nServerName a.test\nSSLEngine on\n</VirtualHost>`;
      const caddy = convert(tls, CONVERT_TO_CADDY, 'file:///etc/apache2/apache2.conf');
      expect(caddy).toMatch(/tls \/c\.pem \/k\.pem \{\s+protocols tls1\.2 tls1\.3\s/);
      expect(caddy).toContain('TODO (Caddy only supports TLS 1.2 and TLS 1.3): SSLProtocol all -SSLv3');
      expect(convert(tls, CONVERT_TO_NGINX, 'file:///etc/apache2/apache2.conf')).toContain('ssl_certificate /c.pem;');
      expect(code(global, '', CONVERT_TO_NGINX)).not.toContain('ssl');
    });
  });

  it.each([CONVERT_TO_NGINX, CONVERT_TO_CADDY] as const)('leaves computed header values as TODOs (%s)', (target) => {
    const result = convertHost('Header always set X-A "%{UNIQUE_ID}e"\nHeader set X-B "50%%"', target);
    expect(withoutComments(result)).not.toContain('X-A');
    expect(result).toContain('computed response header needs manual conversion): Header always set X-A');
    expect(result).toMatch(/X-B "?50%"?/);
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
