const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { CADDY_IMAGE, HTTPD_IMAGE, NGINX_IMAGE } = require('./conversion-behavior.cjs');

const execFile = promisify(childProcess.execFile);
const HTTPD_MODULES = ['mpm_event', 'unixd', 'authz_core', 'dir', 'mime', 'headers', 'alias', 'rewrite', 'expires', 'proxy', 'proxy_http'];
const FILES = ['index.html', 'home.html', 'a.txt', 'nf.html', 'nf2.html', 'private/a.txt', 'shared/a.txt', 'own/a.txt'];

/**
 * Directives outside <VirtualHost> and the sites that inherit them. `X-A-*` headers use `always` and are compared in
 * every response; `X-P-*` headers only in a 200, since the targets also send them with errors and redirects.
 */
const SOURCES = [
  {
    name: 'settings',
    global: `
DocumentRoot /configs/site
DirectoryIndex home.html
ErrorDocument 404 /nf.html
<IfModule mod_headers.c>
  Header always set X-A-Global "a b"
  Header always set X-A-Both global
</IfModule>
Header set X-P-Both global
Header set X-P-Lists plain
Header always set X-P-Lists always
Redirect permanent /old /global
Redirect 301 /older /longer
Redirect gone /gone
RewriteEngine On
RewriteRule ^/rule$ /global-rule [R=302,L]
ExpiresActive On
ExpiresByType text/plain "access plus 1 hour"
Options -Indexes
<Location /private>
  Require all denied
</Location>
<Location /shared>
  Header set X-P-Section global
  Header set X-P-Both section
</Location>
ProxyPass /up http://backend:8080/`,
    sites: [
      '',
      `DirectoryIndex index.html
ErrorDocument 404 /nf2.html
Header always set X-A-Both site
Header set X-P-Both site
Redirect 302 /old /site
ExpiresByType text/plain "access plus 2 hours"
Options -Indexes
<Location /own>
  Header set X-P-Own site
</Location>`,
      'RewriteOptions Inherit\nRewriteRule ^/rule$ /site-rule [R=302,L]\nRedirect 302 /old/deep /deep',
      'RewriteOptions InheritBefore\nRewriteRule ^/rule$ /site-rule [R=302,L]',
    ],
    requests: ['/', '/a.txt', '/nothing', '/old', '/old/deep/x?q=1', '/older', '/gone', '/rule', '/private/a.txt', '/shared/a.txt', '/own/a.txt', '/up/x'],
  },
  {
    name: 'rules for every site',
    global: 'DocumentRoot /configs/site\nRewriteEngine On\nRewriteOptions InheritDown\nRewriteRule ^/secret - [F]\nRewriteRule ^/rule$ /global-rule [R=302,L]',
    sites: ['', 'RewriteEngine On', 'RewriteOptions IgnoreInherit', 'RewriteEngine Off'],
    requests: ['/a.txt', '/secret', '/rule'],
  },
];

const UPSTREAM = 'server { listen 8080; location / { return 200 "upstream $request_uri"; } }';

/** Serve the global directives with Apache and both converted configs, and compare status, headers and body. */
async function checkGlobals(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-globals-'));
  const name = path.basename(directory).toLowerCase();
  const containers = [];
  fs.chmodSync(directory, 0o755);
  try {
    for (const file of FILES) {
      const absolute = path.join(directory, 'site', file);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, file);
    }
    fs.writeFileSync(path.join(directory, 'upstream.conf'), `events {}\npid /tmp/upstream.pid;\nhttp { ${UPSTREAM} }\n`);
    await execFile('docker', ['network', 'create', name]);
    containers.push(`${name}-backend`);
    await execFile('docker', ['run', '-d', '--name', `${name}-backend`, '--network', name, '--network-alias', 'backend', '-v', `${directory}:/configs:ro`, NGINX_IMAGE, 'nginx', '-g', 'daemon off;', '-c', '/configs/upstream.conf']);
    const results = await Promise.all(SOURCES.flatMap((source, index) => {
      const text = `${source.global}\n${source.sites.map((site, order) => `<VirtualHost *:80>\nServerName site${order}.test\n${site}\n</VirtualHost>`).join('\n')}\n`;
      const configs = {
        httpd: ['ServerRoot /usr/local/apache2', 'ServerName localhost', 'Listen 80', ...HTTPD_MODULES.map((module) => `LoadModule ${module}_module modules/mod_${module}.so`), 'ErrorLog /proc/self/fd/2', text].join('\n'),
        nginx: convert(text, 'nginx'),
        caddy: convert(text, 'caddy'),
      };
      const commands = {
        httpd: [HTTPD_IMAGE, 'httpd', '-D', 'FOREGROUND', '-f'],
        nginx: [NGINX_IMAGE, 'nginx', '-g', 'daemon off;', '-c'],
        caddy: [CADDY_IMAGE, 'caddy', 'run', '--adapter', 'caddyfile', '--config'],
      };
      return [Promise.all(Object.entries(commands).map(async ([server, [image, ...command]]) => {
        const container = `${name}-${index}-${server}`;
        fs.writeFileSync(path.join(directory, container), configs[server]);
        containers.push(container);
        await execFile('docker', ['run', '-d', '--name', container, '--network', name, '-v', `${directory}:/configs:ro`, '-p', '127.0.0.1::80', image, ...command, `/configs/${container}`]);
        const port = await publishedPort(container);
        return Promise.all(source.sites.flatMap((_, site) => source.requests.map((uri) => send(port, `site${site}.test`, uri))));
      }))];
    }));
    const failures = [];
    let compared = 0;
    results.forEach(([apache, ...targets], index) => targets.forEach((responses, target) => responses.forEach((response, request) => {
      compared += 1;
      const [expected, actual] = [apache[request], response].map((item) => summarize(item, target === 0));
      if (expected === actual) return;
      const { name: source, requests } = SOURCES[index];
      failures.push(`${['nginx', 'caddy'][target]} "${source}" site${Math.floor(request / requests.length)} ${requests[request % requests.length]}\n  apache:    ${expected}\n  converted: ${actual}`);
    })));
    if (failures.length > 0) throw new Error(`Converted configs lose directives outside <VirtualHost>:\n${failures.join('\n')}`);
    console.log(`Compared ${compared} responses that depend on directives outside <VirtualHost> with Apache.`);
  } finally {
    if (containers.length > 0) await execFile('docker', ['rm', '-f', ...containers]).catch(() => undefined);
    await execFile('docker', ['network', 'rm', name]).catch(() => undefined);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Caddy cannot set an expiry by content type, so only nginx is compared for it. */
function summarize({ status, headers, body }, expiry) {
  const names = Object.keys(headers).filter((name) => name.startsWith('x-a-') || (status === 200 && name.startsWith('x-p-'))).sort();
  return JSON.stringify([
    status,
    headers.location?.[0].replace(/^http:\/\/site\d\.test/, ''),
    names.map((name) => [name, ...[...headers[name]].sort()]),
    expiry && status === 200 ? headers['cache-control'] : undefined,
    status === 200 || body.startsWith('nf') ? body.replace(/ \/{2,}/, ' /') : '',
  ]);
}

async function publishedPort(container) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const { stdout } = await execFile('docker', ['port', container, '80']).catch(() => ({ stdout: '' }));
    const port = Number(/:(\d+)/.exec(stdout)?.[1]);
    if (port && await send(port, 'site0.test', '/').then(() => true, () => false)) return port;
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  const logs = await execFile('docker', ['logs', '--tail', '20', container]);
  throw new Error(`${container} did not start:\n${logs.stderr}${logs.stdout}`);
}

function send(port, host, uri) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: uri, agent: false, timeout: 5_000, headers: { Host: host } }, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk) => { body += chunk; }).on('end', () => resolve({ status: response.statusCode, headers: response.headersDistinct, body: body.trim() }));
    });
    request.on('timeout', () => request.destroy(new Error(`${host}${uri} timed out`))).on('error', reject);
  });
}

module.exports = { checkGlobals };
