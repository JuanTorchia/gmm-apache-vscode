const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NGINX_IMAGE = 'nginx:1.31-alpine';
const CADDY_IMAGE = 'caddy:2.11.9'; // Matches the catalog currently shipped by gmm-caddy-vscode.
const HTTPD_IMAGE = 'httpd:2.4-alpine';

/** Answers every request with the URI the upstream received, so a lost or extra prefix shows up in the body. */
const UPSTREAM = 'read -r method uri version; printf "HTTP/1.1 200 OK\\r\\nContent-Length: ${#uri}\\r\\nConnection: close\\r\\n\\r\\n%s" "$uri"';
const START_UPSTREAM = 'nc -lk -p 9000 -e sh /configs/upstream.sh &';

const HTTPD_MODULES = [
  'mpm_event', 'unixd', 'authz_core', 'authz_host', 'dir', 'mime', 'log_config', 'headers', 'alias', 'rewrite', 'proxy', 'proxy_http',
];

const CASES = [
  {
    name: 'deny',
    config: `
  <Files ~ "^\\.ht">
    Require all denied
  </Files>
  <FilesMatch "\\.(env|sql)$">
    Require all denied
  </FilesMatch>
  <Location ~ "^/private/\\d+">
    Require all denied
  </Location>`,
    requests: ['/', '/.htpasswd', '/x.env', '/private/12', '/private/a.txt', '/xenv'],
  },
  {
    name: 'redirect to HTTPS',
    config: `
  RewriteEngine On
  RewriteCond %{HTTPS} off
  RewriteRule ^(.*)$ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]`,
    requests: ['/', '/a/b?x=1', '/b%20c?x=1'],
  },
  {
    name: 'redirect www to the bare host',
    alias: true,
    config: `
  RewriteEngine On
  RewriteCond %{HTTP_HOST} ^www\\.(.+)$ [NC]
  RewriteRule ^ https://%1%{REQUEST_URI} [L,R=301]`,
    requests: ['/', '/a/b?x=1'],
  },
  {
    name: 'redirect with groups of the condition and the rule',
    alias: true,
    config: `
  RewriteEngine On
  RewriteCond %{HTTP_HOST} ^(www)\\.(.+)$
  RewriteRule ^/(.*)$ https://%2/$1 [L,R=301]`,
    requests: ['/a/b', '/a/b?x=1'],
  },
  {
    name: 'redirect one path',
    config: `
  RewriteEngine On
  RewriteRule ^/shop/ https://shop.test%{REQUEST_URI} [L,R=302]
  RewriteRule ^/q/ https://q.test%{REQUEST_URI}?a=1 [L,R=301]
  RewriteRule ^/moved$ /new [L,R=307]
  Redirect 301 /old https://new.test/docs
  RedirectMatch 302 ^/v\\d+/(.*)$ https://new.test/$1`,
    requests: ['/', '/shop/a?x=1', '/q/a?x=1', '/q/b%20c', '/moved', '/moved?x=1', '/old/a', '/old/a?x=1', '/v1/a', '/v1/a?x=1'],
  },
  {
    name: 'deny with file name wildcards',
    config: `
  <Files "*.sql">
    Require all denied
  </Files>
  <Files ".ht*">
    Require all denied
  </Files>
  <Files "secret?.txt">
    Require all denied
  </Files>`,
    requests: ['/dump.sql', '/private/dump.sql', '/.htpasswd', '/secret1.txt', '/secret.txt', '/xsql', '/private/a.txt'],
  },
  {
    name: 'conditions on the path',
    config: `
  RewriteEngine On
  RewriteCond %{REQUEST_URI} ^/exact$
  RewriteRule ^ https://new.test/exact [L,R=301]
  RewriteCond %{REQUEST_URI} "!^/(index\\.html|b c|xenv)?$"
  RewriteRule ^ https://new.test/other [L,R=302]`,
    requests: ['/exact', '/exact?x=1', '/', '/?x=1', '/xenv?x=1', '/b%20c?x=1', '/other?x=1'],
  },
  {
    name: 'ProxyPass without a trailing slash',
    config: '\n  ProxyPass /app http://127.0.0.1:9000',
    requests: ['/app/users?id=1', '/app/b%20c', '/app', '/app?x=1', '/application'],
  },
  {
    name: 'ProxyPass at the root',
    config: '\n  ProxyPass / http://127.0.0.1:9000/',
    requests: ['/', '/users?id=1'],
  },
  {
    name: 'ProxyPass',
    config: '\n  ProxyPass /api/ http://127.0.0.1:9000/',
    requests: ['/api/users?id=1', '/api/'],
  },
];

/** Serve the cases with Apache and with both converted configs, and compare status, Location and body. */
function checkBehavior(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-behavior-'));
  fs.chmodSync(directory, 0o755); // The nginx workers read the site as another user.
  const failures = [];
  let compared = 0;
  try {
    for (const file of ['index.html', '.htpasswd', 'x.env', 'xenv', 'dump.sql', 'private/dump.sql', 'secret1.txt', 'secret.txt', 'private/12', 'private/a.txt']) {
      const absolute = path.join(directory, 'site', file);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, file);
    }
    fs.writeFileSync(path.join(directory, 'upstream.sh'), UPSTREAM);
    const cases = CASES.map((testCase, index) => ({ ...testCase, host: `${testCase.alias ? 'www.' : ''}case${index}.test` }));
    const virtualHosts = cases.map(({ host, config }) =>
      `<VirtualHost *:80>\n  ServerName ${host}\n  DocumentRoot /configs/site${config}\n</VirtualHost>\n`).join('');
    const httpd = [
      'ServerRoot /usr/local/apache2',
      'ServerName localhost',
      'Listen 80',
      ...HTTPD_MODULES.map((name) => `LoadModule ${name}_module modules/mod_${name}.so`),
      'ErrorLog /proc/self/fd/2',
      'DirectoryIndex index.html',
      '<Directory /configs/site>\n  Require all granted\n</Directory>',
      virtualHosts,
    ].join('\n');
    const expected = serve(directory, 'httpd.conf', httpd, HTTPD_IMAGE, `${START_UPSTREAM} httpd -D FOREGROUND -f /configs/httpd.conf`, cases);
    const targets = {
      nginx: ['nginx.conf', NGINX_IMAGE, `${START_UPSTREAM} nginx -g 'daemon off;' -c /configs/nginx.conf`],
      caddy: ['Caddyfile', CADDY_IMAGE, `${START_UPSTREAM} caddy run --config /configs/Caddyfile`],
    };
    for (const [target, [file, image, command]] of Object.entries(targets)) {
      const actual = serve(directory, file, convert(virtualHosts, target), image, command, cases);
      for (const [key, response] of Object.entries(actual)) {
        compared += 1;
        if (response !== expected[key]) failures.push(`${target} ${key}\n  apache:    ${expected[key]}\n  converted: ${response}`);
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  if (failures.length > 0) throw new Error(`Converted configs behave differently:\n${failures.join('\n')}`);
  console.log(`Compared ${compared} live responses of converted configs with Apache.`);
}

/** Run one server without network access and return `{ "<host><path>": "status location body" }`. */
function serve(directory, file, config, image, command, cases) {
  fs.writeFileSync(path.join(directory, file), config);
  const requests = cases.flatMap(({ host, requests: paths }) => paths.map((uri) => ({ host, uri })));
  const send = ({ host, uri }) => `printf '%s\\r\\n' 'GET ${uri} HTTP/1.1' 'Host: ${host}' 'Connection: close' ''`;
  const script = [
    `(${command}) >/tmp/log 2>&1 &`,
    // Ready once the first case answers.
    `for i in $(seq 50); do ${send(requests[0])} | nc 127.0.0.1 80 2>/dev/null | grep -q '^HTTP/' && break; sleep 0.2; done`,
    // Proxies drop a request when the client closes its side early, so hold it open. The staggered start and the long
    // hold leave room for the upstream's `nc`, whose tiny accept queue makes concurrent connections retry after 1 s.
    ...requests.map((request, index) => `(${send(request)}; sleep 5) | nc 127.0.0.1 80 >/tmp/response-${index} &\npids="$pids $!"; sleep 0.05`),
    'wait $pids',
    ...requests.map((_, index) => `cat /tmp/response-${index}; echo; echo ---end---`),
    'cat /tmp/log >&2',
  ].join('\n');
  const result = childProcess.spawnSync(
    'docker',
    ['run', '--rm', '--init', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'timeout', image, '60', 'sh', '-c', script],
    { encoding: 'utf8' },
  );
  if (result.error) throw new Error(`${image}: could not run Docker: ${result.error.message}`);
  const responses = result.stdout.replaceAll('\r', '').split('\n---end---\n').slice(0, requests.length);
  if (responses.length !== requests.length || responses.some((response) => !response.startsWith('HTTP/'))) {
    throw new Error(`${image} did not answer every request:\n${result.stderr}\n${result.stdout}`);
  }
  return Object.fromEntries(responses.map((response, index) => [`${requests[index].host}${requests[index].uri}`, summarize(response, requests[index].host)]));
}

function summarize(response, host) {
  const [head, ...rest] = response.split('\n\n');
  const status = head.split(' ')[1];
  const location = /^location: (.*)$/im.exec(head)?.[1];
  // Error and redirect pages are each server's own HTML; only a 200 body carries the handler's answer.
  const body = status === '200' ? rest.join('\n\n').trim() : '';
  return [status, location && (URL.canParse(location, `http://${host}`) ? new URL(location, `http://${host}`).href : location), body].filter(Boolean).join(' ');
}

module.exports = { CADDY_IMAGE, HTTPD_IMAGE, NGINX_IMAGE, START_UPSTREAM, UPSTREAM, checkBehavior };
