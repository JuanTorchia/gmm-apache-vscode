const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { CADDY_IMAGE, HTTPD_IMAGE, NGINX_IMAGE } = require('./conversion-behavior.cjs');

const execFile = promisify(childProcess.execFile);
const PHP_IMAGE = 'php:8.4-fpm-alpine';

const HTTPD_MODULES = [
  'mpm_event', 'unixd', 'authz_core', 'authz_host', 'dir', 'mime', 'log_config', 'headers', 'alias', 'rewrite', 'cgid', 'ssl', 'slotmem_shm',
  'socache_shmcb', 'proxy', 'proxy_http', 'proxy_fcgi', 'proxy_wstunnel', 'proxy_balancer', 'lbmethod_byrequests',
];

/** In every script, and only in its source. */
const MARKER = 'SOURCE-ONLY-SECRET';
const PHP = `<?php /* ${MARKER} */ echo 'php ', $_SERVER['REQUEST_METHOD'], ' ', $_SERVER['SCRIPT_NAME'], ' ', $_SERVER['QUERY_STRING'], ' ', file_get_contents('php://input'), ' ', $_SERVER['HTTP_PROXY'] ?? 'no-proxy';`;
const CGI = `#!/bin/sh\n# ${MARKER}\nprintf 'Content-Type: text/plain\\n\\ncgi'\n`;
const FILES = {
  'index.html': 'index', 'a.txt': 'text', 'files/a.txt': 'files text', 'app/a.txt': 'app text', 'db.php': PHP, 'index.php': PHP, 'error.php': PHP,
  'dir/index.php': PHP, 'uploads/x.php': PHP, 'files/x.php': PHP, 'page.phtml': PHP, 'x.php.txt': PHP, 'run.cgi': CGI, 'cgi-bin/run': CGI, 'tool.pl': CGI,
};

const FPM = '<FilesMatch "\\.php$">\nSetHandler "proxy:fcgi://php:9000"\n</FilesMatch>';
const SCRIPTS = ['/db.php', '/DB.PHP', '/db%2ephp', '//db.php', '/dir/', '/dir/index.php', '/page.phtml', '/uploads/x.php', '/missing.php'];

/** `closed` lists the requests that are answered with 501 because their handler or upstream is not converted. */
const CASES = [
  {
    name: 'HTTPS upstream',
    config: 'SSLProxyEngine On\nProxyPass /secure https://api.vendor.test/\nProxyPass /port/ https://api.vendor.test:8443/base/\nProxyPass /plain http://api.vendor.test/\nProxyPass / http://api.vendor.test:8080/',
    requests: ['/secure/a?x=1', '/SECURE/a', '/secure', '/port/b%20c?x=1', '/plain/a', '/', '/x'],
  },
  {
    name: 'preserved host',
    config: 'SSLProxyEngine On\nProxyPreserveHost On\nProxyPass /secure https://api.vendor.test/\nProxyPass / http://api.vendor.test:8080/',
    // Apache also asks the TLS upstream for the preserved name, and the test certificate only covers the vendor's.
    apacheFails: ['/secure/a'],
    requests: ['/secure/a', '/x?y=1'],
  },
  {
    name: 'preserved host in a location',
    config: '<Location "/a">\nProxyPreserveHost On\n</Location>\nProxyPass /a http://api.vendor.test:3001/\nProxyPass / http://api.vendor.test:8080/',
    requests: ['/a/x', '/x'],
  },
  {
    name: 'upstream path',
    config: 'ProxyPass /v1/ http://api.vendor.test:3001/base/\nProxyPass /v2 http://api.vendor.test:3001/base',
    requests: ['/v1/', '/v1/a%20b?x=1', '/v2', '/v2?x=1', '/v2/a?x=1', '/v20'],
  },
  {
    name: 'unsupported upstreams',
    config: [
      '<Proxy "balancer://pool">\nBalancerMember http://api.vendor.test:3001\n</Proxy>',
      'ProxyPass /ws ws://api.vendor.test:3001/ws', 'ProxyPass /pool balancer://pool/pool', 'ProxyPassMatch ^/m\\d/(.*)$ http://api.vendor.test:3001/$1',
      'ProxyPass /app !', 'ProxyPass / http://api.vendor.test:8080/',
    ].join('\n'),
    requests: ['/ws', '/ws/a', '/%77s/a', '//ws/a', '/wsx', '/pool/a', '/m1/a', '/mx/a', '/app/a.txt', '/x'],
    closed: ['/ws', '/ws/a', '/%77s/a', '//ws/a', '/pool/a', '/m1/a'],
  },
  {
    name: 'first ProxyPass wins',
    config: 'ProxyPass /api http://api.vendor.test:8080/\nProxyPass /api/v2 ws://api.vendor.test:3001/\nProxyPass /api/v3 http://api.vendor.test:3001/',
    requests: ['/api/v1', '/api/v2/a', '/api/v3/a'],
  },
  {
    name: 'ProxyPass in a location',
    config: [
      'ProxyPass / http://api.vendor.test:8080/', '<Location "/loc">\nProxyPass http://api.vendor.test:3001/l\n</Location>',
      '<Location "/lws">\nProxyPass ws://api.vendor.test:3001/l\n</Location>', '<Location "/files">\nProxyPass !\n</Location>',
      '<LocationMatch "^/r\\d">\nProxyPass http://api.vendor.test:3001\n</LocationMatch>',
    ].join('\n'),
    requests: ['/loc', '/loc/a?x=1', '/lws/a', '/files/a.txt', '/r1', '/rx', '/x'],
    closed: ['/lws/a', '/r1'],
  },
  {
    name: 'sections beside a proxy',
    config: 'DirectoryIndex index.php\nProxyPass /app http://api.vendor.test:3001/\n<Location "/app/a.txt">\nHeader set X-A 1\n</Location>\n<FilesMatch "\\.(php|txt)$">\nHeader set X-A 1\n</FilesMatch>\n<Location "/app">\nDirectoryIndex a.txt\n</Location>',
    requests: ['/app/a.txt', '/app/', '/app/db.php', '/a.txt', '/db.php', '/dir/'],
    closed: ['/db.php', '/dir/'],
  },
  {
    name: 'sections below a proxied root',
    config: 'ProxyPass / http://api.vendor.test:8080/\n<Location "/">\nHeader set X-A 1\n</Location>\n<FilesMatch "\\.(php|txt)$">\nHeader set X-A 1\n</FilesMatch>\n<Location "/dir">\nHeader set X-A 1\n</Location>',
    requests: ['/a.txt', '/db.php', '/dir/index.php', '/'],
  },
  {
    name: 'redirects beside a proxy',
    config: 'ProxyPass /app http://api.vendor.test:3001/\nRedirect 301 /app/old https://new.test/\nRedirectMatch 302 ^/(app|v1)/(.*)$ https://new.test/$2\nRedirect 301 /db.php https://new.test/db',
    requests: ['/app/old', '/v1/a?x=1', '/db.php', '/a.txt'],
  },
  {
    name: 'proxy flag',
    config: 'RewriteEngine On\nRewriteCond %{HTTP:Upgrade} websocket [NC]\nRewriteRule ^/(.*)$ ws://api.vendor.test:3001/$1 [P,L]\nRewriteRule ^/p/(.*)$ http://api.vendor.test:3001/$1 [P]\nProxyPass / http://api.vendor.test:8080/',
    requests: ['/x', '/p/x', { uri: '/x', headers: { Upgrade: 'websocket' } }],
    closed: ['/p/x', '/x Upgrade'],
  },
  {
    name: 'proxy in the main server',
    requests: ['/main-ws/a', '/main/a', '/a.txt'],
    closed: ['/main-ws/a'],
    config: 'ProxyPass /main http://api.vendor.test:8080/',
  },
  {
    name: 'PHP-FPM',
    config: `DirectoryIndex index.php\n${FPM}\n<FilesMatch "\\.(php|txt)$">\nHeader set X-A 1\n</FilesMatch>\n<Location "/dir">\nHeader set X-A 1\n</Location>\nErrorDocument 404 /error.php`,
    requests: [...SCRIPTS, '/', '/db.php?x=1', '/a.txt', { uri: '/db.php', method: 'POST', body: 'x=1' }, { uri: '/db.php', headers: { Proxy: 'evil' } }, '/missing.txt'],
    closed: ['/page.phtml'],
    errorPage: ['/missing.txt', '/missing.php', '/DB.PHP'],
  },
  {
    name: 'PHP-FPM on a Unix socket with a front controller',
    config: '<IfModule !mod_php8.c>\n<IfModule proxy_fcgi_module>\n<FilesMatch ".+\\.ph(?:ar|p|tml)$">\nSetHandler "proxy:unix:/fpm/php.sock|fcgi://localhost"\n</FilesMatch>\n</IfModule>\n</IfModule>\nDirectoryIndex index.php\n<Directory "/configs/site">\nFallbackResource disabled\n</Directory>',
    requests: ['/', '/db.php?x=1', '/dir/', '/page.phtml', '/a.txt'],
  },
  {
    name: 'PHP-FPM beside a proxy and other handlers',
    config: `ProxyPass /app http://api.vendor.test:3001/\nProxyPass /ws ws://api.vendor.test:3001/\n${FPM}\n<Location "/uploads">\nSetHandler none\n</Location>\n<Directory "/configs/site/files">\n<FilesMatch "\\.php$">\nSetHandler default-handler\n</FilesMatch>\n</Directory>`,
    requests: ['/app/db.php', '/ws/db.php', '/db.php', '/uploads/x.php', '/files/x.php'],
    closed: ['/ws/db.php', '/uploads/x.php', '/files/x.php'],
  },
  {
    name: 'AddHandler for PHP-FPM',
    config: 'AddHandler "proxy:fcgi://php:9000" .php',
    requests: ['/db.php', '/x.php.txt', '/a.txt'],
    closed: ['/x.php.txt'],
  },
  {
    name: 'PHP through ProxyPassMatch',
    config: 'DirectoryIndex index.php\nProxyPassMatch ^/(.*\\.php(/.*)?)$ fcgi://php:9000/configs/site/$1',
    requests: ['/db.php', '/dir/', '/a.txt'],
    closed: ['/db.php', '/dir/'],
  },
  {
    name: 'PHP without a handler in the file',
    config: 'DirectoryIndex index.php index.html\nErrorDocument 404 /error.php',
    requests: [...SCRIPTS, '/', '/a.txt', '/nothing'],
    closed: [...SCRIPTS.filter((uri) => !/missing|DB/.test(uri)), '/'],
    errorPage: ['/missing.php', '/DB.PHP', '/nothing'],
  },
  {
    name: 'CGI',
    config: 'ScriptAlias /cgi-bin/ /configs/site/cgi-bin/\nAddHandler cgi-script .pl\n<Directory "/configs/site">\nOptions +ExecCGI\n</Directory>',
    requests: ['/cgi-bin/run', '/tool.pl', '/run.cgi', '/a.txt'],
    closed: ['/cgi-bin/run', '/tool.pl', '/run.cgi'],
  },
];

const HTACCESS = {
  name: '.htaccess front controller',
  config: 'DirectoryIndex index.php\nRedirect 301 /db.php https://new.test/db\nRewriteEngine On\nRewriteCond %{REQUEST_FILENAME} !-f\nRewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule . /index.php [L]',
  requests: ['/', '/post/1', '/db.php', '/dir/index.php', '/a.txt'],
  closed: ['/', '/post/1', '/dir/index.php'],
};

const BACKEND = `events {}
http {
  log_format none '';
  access_log off;
  server {
    listen 80; listen 3001; listen 8080;
    location / { return 200 "http $server_port $http_host $request_uri"; }
  }
  server {
    listen 443 ssl; listen 8443 ssl;
    ssl_certificate /configs/tls/cert.pem;
    ssl_certificate_key /configs/tls/key.pem;
    location / { return 200 "https $server_port $http_host $request_uri $ssl_server_name"; }
  }
}
`;

/**
 * Serve every case with Apache and both converted configs, next to real HTTP, TLS and PHP-FPM upstreams. A converted
 * config has to answer like Apache or with 501, and never with the source of a script.
 */
async function checkRoutes(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-routes-'));
  const name = path.basename(directory).toLowerCase();
  const containers = [];
  const start = async (suffix, image, args, command = []) => {
    containers.push(`${name}-${suffix}`);
    await execFile('docker', ['run', '-d', '--name', `${name}-${suffix}`, '--network', name, '-v', `${directory}:/configs:ro`, '-v', `${directory}/fpm:/fpm`, ...args, image, ...command]);
  };
  fs.chmodSync(directory, 0o755);
  try {
    for (const site of ['site', 'htaccess']) {
      for (const [file, content] of Object.entries(FILES)) {
        const absolute = path.join(directory, site, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, content);
        if (content === CGI) fs.chmodSync(absolute, 0o755);
      }
    }
    fs.writeFileSync(path.join(directory, 'htaccess', '.htaccess'), HTACCESS.config);
    fs.mkdirSync(path.join(directory, 'tls'));
    fs.mkdirSync(path.join(directory, 'fpm'));
    await execFile('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=api.vendor.test', '-addext', 'subjectAltName=DNS:api.vendor.test',
      '-keyout', path.join(directory, 'tls', 'key.pem'), '-out', path.join(directory, 'tls', 'cert.pem')]);
    fs.writeFileSync(path.join(directory, 'backend.conf'), BACKEND);
    fs.writeFileSync(path.join(directory, 'fpm.conf'), '[global]\nerror_log = /proc/self/fd/2\n[tcp]\nuser = www-data\nlisten = 9000\npm = static\npm.max_children = 4\nsecurity.limit_extensions = .php .phtml .txt\n[unix]\nuser = www-data\nlisten = /fpm/php.sock\nlisten.mode = 0666\npm = static\npm.max_children = 4\nsecurity.limit_extensions = .php .phtml\n');

    const cases = CASES.map((testCase, index) => ({ closed: [], ...testCase, host: `case${index}.test` }));
    const source = [
      'ProxyPass /main-ws ws://api.vendor.test:3001/\nProxyPass /main http://api.vendor.test:3001/',
      ...cases.map(({ host, config }) => `<VirtualHost *:80>\nServerName ${host}\nDocumentRoot /configs/site\n${config}\n</VirtualHost>`),
    ].join('\n');
    const httpd = [
      'ServerRoot /usr/local/apache2', 'ServerName localhost', 'Listen 80', ...HTTPD_MODULES.map((module) => `LoadModule ${module}_module modules/mod_${module}.so`),
      'ErrorLog /proc/self/fd/2', 'ScriptSock /tmp/cgid.sock', 'DirectoryIndex index.html', source,
      '<VirtualHost *:80>\nServerName htaccess.test\nDocumentRoot /configs/htaccess\n<Directory /configs/htaccess>\nAllowOverride All\n</Directory>\n</VirtualHost>', '',
    ].join('\n');
    const htaccess = (target) => convert(HTACCESS.config, target, 'file:///configs/htaccess/.htaccess');
    const nginx = `${convert(source, 'nginx').replace(/\n\}\n$/, '\n')}${htaccess('nginx').replace('server_name _;', 'server_name htaccess.test;').replace('/usr/share/nginx/html', '/configs/htaccess').replace(/^[^]*default_type.*\n/, '')}`;
    const caddy = `${convert(source, 'caddy')}${htaccess('caddy').replace('http://localhost {', 'http://htaccess.test {').replace('root * /srv', 'root * /configs/htaccess')}`;
    fs.writeFileSync(path.join(directory, 'httpd.conf'), httpd);
    fs.writeFileSync(path.join(directory, 'nginx.conf'), nginx);
    fs.writeFileSync(path.join(directory, 'Caddyfile'), caddy);

    await execFile('docker', ['network', 'create', name]);
    await Promise.all([
      start('backend', NGINX_IMAGE, ['--network-alias', 'api.vendor.test'], ['nginx', '-g', 'daemon off;', '-c', '/configs/backend.conf']),
      start('php', PHP_IMAGE, ['--network-alias', 'php'], ['php-fpm', '-F', '-y', '/configs/fpm.conf']),
    ]);
    const publish = ['-p', '127.0.0.1::80'];
    await Promise.all([
      start('apache', HTTPD_IMAGE, publish, ['httpd', '-D', 'FOREGROUND', '-f', '/configs/httpd.conf']),
      start('nginx', NGINX_IMAGE, publish, ['nginx', '-g', 'daemon off;', '-c', '/configs/nginx.conf']),
      start('caddy', CADDY_IMAGE, [...publish, '-e', 'SSL_CERT_FILE=/configs/tls/cert.pem'], ['caddy', 'run', '--config', '/configs/Caddyfile']),
    ]);

    const requests = [...cases, { ...HTACCESS, host: 'htaccess.test' }].flatMap((testCase) =>
      testCase.requests.map((request) => ({ method: 'GET', headers: {}, ...(typeof request === 'string' ? { uri: request } : request), testCase })));
    const [expected, ...actual] = await Promise.all(['apache', 'nginx', 'caddy'].map(async (server) => {
      const port = await publishedPort(`${name}-${server}`);
      return Promise.all(requests.map((request) => send(port, request)));
    }));
    const failures = [];
    ['nginx', 'caddy'].forEach((target, targetIndex) => requests.forEach((request, index) => {
      const problem = compare(request, expected[index], actual[targetIndex][index]);
      if (problem) failures.push(`${target} "${request.testCase.name}": ${label(request)} ${problem}\n  apache:    ${show(expected[index])}\n  converted: ${show(actual[targetIndex][index])}`);
    }));
    if (failures.length > 0) throw new Error(`Converted configs route requests differently:\n${failures.join('\n')}`);
    console.log(`Compared the route of ${requests.length} requests with Apache in the converted nginx and Caddy configs.`);
  } finally {
    if (containers.length > 0) await execFile('docker', ['rm', '-f', ...containers]).catch(() => undefined);
    await execFile('docker', ['network', 'rm', name]).catch(() => undefined);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function compare(request, apache, converted) {
  const { testCase, uri } = request;
  if (converted.body.includes(MARKER)) return 'shows source code';
  if (testCase.closed.includes(label(request))) return converted.status === 501 ? undefined : 'is not closed';
  // nginx leaves the status to a script that serves as error page, and Caddy keeps its own page.
  if (testCase.errorPage?.includes(uri)) return converted.status >= 400 || converted.body.startsWith('php GET /error.php') ? undefined : 'is not an error';
  if (testCase.apacheFails?.includes(uri)) return converted.status < 400 && converted.body.startsWith('https ') ? undefined : 'does not reach the TLS upstream';
  if (converted.status !== apache.status || converted.location !== apache.location) return 'gets another answer';
  return apache.status === 200 && upstreamPath(converted.body) !== upstreamPath(apache.body) ? 'gets another body' : undefined;
}

/** `ProxyPass /a http://host/` sends `//b` for `/a/b`; Caddy sends the same path with one slash. */
function upstreamPath(body) {
  return body.replace(/ \/{2,}/, ' /');
}

function label({ uri, method, headers }) {
  return [method === 'GET' ? '' : method, uri, ...Object.keys(headers)].filter(Boolean).join(' ');
}

function show({ status, location, body }) {
  return [status, location, body.slice(0, 160).replace(/\s+/g, ' ')].filter(Boolean).join(' ');
}

async function publishedPort(container) {
  const { stdout } = await execFile('docker', ['port', container, '80']).catch(async () => ({ stdout: '' }));
  const port = Number(/:(\d+)/.exec(stdout)?.[1]);
  for (let attempt = 0; port && attempt < 100; attempt += 1) {
    if (await send(port, { uri: '/', method: 'GET', headers: {}, testCase: { host: 'case0.test' } }).then(({ status }) => status < 500, () => false)) return port;
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  const logs = await execFile('docker', ['logs', '--tail', '20', container]);
  throw new Error(`${container} did not start:\n${logs.stderr}${logs.stdout}`);
}

function send(port, { uri, method, headers, body, testCase }) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: uri, method, agent: false, timeout: 15_000, headers: { Host: testCase.host, ...headers } }, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk) => { text += chunk; }).on('end', () => resolve({ status: response.statusCode, location: response.headers.location, body: text.trim() }));
    });
    request.on('timeout', () => request.destroy(new Error(`${testCase.host}${uri} timed out`))).on('error', reject).end(body);
  });
}

module.exports = { checkRoutes };
