const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { CADDY_IMAGE, HTTPD_IMAGE, NGINX_IMAGE, START_UPSTREAM, UPSTREAM } = require('./conversion-behavior.cjs');

const execFile = promisify(childProcess.execFile);

const HTTPD_MODULES = [
  'mpm_event', 'unixd', 'authn_core', 'authn_file', 'authz_core', 'authz_host', 'authz_user', 'auth_basic', 'access_compat', 'allowmethods',
  'dir', 'mime', 'log_config', 'headers', 'alias', 'rewrite', 'proxy', 'proxy_http', 'setenvif', 'version',
];

/** Sends the numbered request files in batches from inside the container and prints one status line for each. */
const CLIENT = `
request() { (cat "/configs/requests/$1"; sleep "$2") | nc 127.0.0.1 80 2>/dev/null | head -n 1 > "/tmp/status-$1"; }
for try in $(seq 50); do request 0 0.1; [ -s /tmp/status-0 ] && break; sleep 0.1; done
[ -s /tmp/status-0 ] || { cat /tmp/log >&2; exit 1; }
total=$(ls /configs/requests | wc -l)
index=0
pids=
while [ $index -lt $total ]; do
  request $index 0.4 & pids="$pids $!"
  index=$((index + 1))
  if [ $((index % 40)) = 0 ]; then wait $pids; pids=; fi
done
# Without arguments 'wait' would wait for the server too.
[ -z "$pids" ] || wait $pids
index=0
while [ $index -lt $total ]; do
  # The upstream's nc has a tiny accept queue, so a proxied request may need another try.
  # Caddy answers 499 when it notices that nc closed its side first.
  case "$(cat /tmp/status-$index)" in ''|*' 499 '*) request $index 2 ;; esac
  echo "$(cat /tmp/status-$index)"
  index=$((index + 1))
done
cat /tmp/log >&2
`;

const FILES = [
  'index.html', 's.txt', 'x.bak', '.env', '.htpasswd', '.git/config', 'a.php', 'index.php', 'priv-x/s.txt', 'private/s.txt', 'private/index.html',
  'private/open/s.txt', 'sub/x.bak', 'sub/s.txt', 'public/s.txt', 'public/x.bak', 'public/secret.txt', 'api/s.txt', 'files/public/secret.txt',
];

const PATHS = [
  '/', '/s.txt', '/x.bak', '/.env', '/.htpasswd', '/.git/config', '/a.php', '/index.php', '/priv-x/s.txt', '/private', '/private/', '/private/s.txt',
  '//private/s.txt', '/%70rivate/s.txt', '/public/../private/s.txt', '/PRIVATE/s.txt', '/private/open/s.txt', '/sub/x.bak', '/sub/s.txt',
  '/public/s.txt', '/public/x.bak', '/public/secret.txt', '/files/public/secret.txt', '/api/s.txt', '/API/s.txt', '/api/private/s.txt',
];

const deny = 'Require all denied';
const LOGIN = 'AuthType Basic\nAuthName "Private area"\nAuthUserFile /configs/users';
const BOB = { headers: ['Authorization: Basic Ym9iOnNlY3JldA=='] };
const AL = { headers: ['Authorization: Basic YWw6c2VjcmV0'] };

/**
 * No converted config may answer a request Apache rejects. `loose` names the targets that may also reject
 * requests Apache answers, because they cannot express a restriction and deny instead; every other case must agree.
 */
const CASES = [
  { name: 'location denied beside a file regex', config: `<Location "/">\n${deny}\n</Location>\n<FilesMatch "\\.txt$">\nHeader set X-A 1\n</FilesMatch>` },
  { name: 'subtree denied beside a file regex', config: `<Location "/private">\n${deny}\n</Location>\n<FilesMatch "\\.txt$">\nHeader set X-A 1\n</FilesMatch>` },
  { name: 'file denied below another location', config: `<Files "x.bak">\n${deny}\n</Files>\n<Location "/sub">\nHeader set X-A 1\n</Location>` },
  { name: 'wildcard location', config: `<Location "/priv*">\n${deny}\n</Location>\n<Location "/public/*.txt">\n${deny}\n</Location>` },
  { name: 'location with a trailing slash', config: `<Location "/private/">\n${deny}\n</Location>\n<Files ~ "^\\.">\n${deny}\n</Files>` },
  { name: 'address denied', config: '<Location "/private">\nRequire ip 10.0.0.0/8 192.168 172.16.0.0/255.240.0.0 2001:db8::/32\n</Location>' },
  { name: 'address allowed', config: '<Location "/private">\nRequire ip 127\n</Location>\n<Location "/sub">\nRequire local\n</Location>' },
  { name: 'host name', loose: ['nginx', 'caddy'], config: '<Location "/private">\nRequire host example.org\n</Location>' },
  { name: 'replaced client address', loose: ['nginx', 'caddy'], modules: ['remoteip'], config: 'RemoteIPHeader X-Forwarded-For\n<Location "/private">\nRequire ip 127.0.0.1\n</Location>', variants: [{ headers: ['X-Forwarded-For: 203.0.113.9'] }] },
  { name: 'directory', config: `<Directory "/configs/site/private">\n${deny}\n</Directory>` },
  { name: 'directory opened again', config: `<Directory "/">\n${deny}\n</Directory>\n<Directory "/configs/site/public">\nRequire all granted\n</Directory>\n<Directory "/configs/site/p*/open">\nRequire all granted\n</Directory>` },
  { name: 'directory outside the site', config: `<Directory "/srv/other">\n${deny}\n</Directory>` },
  { name: 'directory regex', config: `<DirectoryMatch "^/configs/site/priv">\n${deny}\n</DirectoryMatch>\n<DirectoryMatch "/\\.git">\n${deny}\n</DirectoryMatch>` },
  { name: 'directory regex outside the subset', loose: ['nginx', 'caddy'], config: `<DirectoryMatch "(site|www)/private">\n${deny}\n</DirectoryMatch>` },
  { name: 'files in a directory', config: `<Directory "/configs/site/public">\n<FilesMatch "^s.*\\.txt$">\n${deny}\n</FilesMatch>\n</Directory>` },
  { name: 'file opened by name, not by directory', config: `<Directory "/configs/site">\n${deny}\n</Directory>\n<FilesMatch "public">\nRequire all granted\n</FilesMatch>\n<Files "s.txt">\nRequire all granted\n</Files>` },
  { name: 'file regexes', config: `<FilesMatch "^\\.(env|ht)">\n${deny}\n</FilesMatch>\n<FilesMatch "bak$|^secret">\n${deny}\n</FilesMatch>` },
  { name: 'file regex with lookahead', loose: ['caddy'], config: `<FilesMatch "^(?!index\\.php$).*\\.php$">\n${deny}\n</FilesMatch>` },
  { name: 'backslash and space before a rule', config: `<Files ".env">\n# secrets \\ \n${deny}\n</Files>` },
  { name: 'continued file regex', config: `<FilesMatch "\\.(env|\\\nbak)$">\n${deny}\n</FilesMatch>` },
  { name: 'index file', config: `<Files "index.html">\n${deny}\n</Files>` },
  { name: 'index file of a location', config: `<Location "/private/index.html">\n${deny}\n</Location>` },
  { name: 'location opens a denied file', config: `<Location "/public">\nRequire all granted\n</Location>\n<Files "x.bak">\n${deny}\n</Files>\n<LocationMatch "^/(sub|priv)">\n${deny}\n</LocationMatch>\n<Location "/private/open">\nRequire all granted\n</Location>` },
  { name: 'require all', config: '<Location "/private">\n<RequireAll>\nRequire all granted\nRequire not ip 127.0.0.0/8\n</RequireAll>\n</Location>\n<Location "/public">\n<RequireAll>\nRequire all granted\nRequire not ip 10.0.0.0/8\n</RequireAll>\n</Location>' },
  { name: 'nested containers', config: '<Location "/private">\n<RequireAll>\n<RequireAny>\nRequire ip 127.0.0.1\nRequire ip 10.0.0.1\n</RequireAny>\n<RequireNone>\nRequire method POST\n</RequireNone>\n</RequireAll>\n</Location>', variants: [{ method: 'POST' }] },
  { name: 'unsupported provider in a container', loose: ['nginx', 'caddy'], config: '<Location "/private">\n<RequireAll>\nRequire all granted\nRequire not env blocked\n</RequireAll>\n</Location>\nSetEnvIf Request_URI "s.txt" blocked' },
  { name: 'limit except', config: `<Location "/private">\n<LimitExcept GET>\n${deny}\n</LimitExcept>\n</Location>\n<Location "/public">\n<Limit POST PUT>\n${deny}\n</Limit>\n</Location>`, variants: [{ method: 'POST' }, { method: 'HEAD' }] },
  { name: 'limit beside other rules', loose: ['nginx', 'caddy'], config: `<Location "/private">\n${deny}\n<Limit GET>\nRequire all granted\n</Limit>\n</Location>`, variants: [{ method: 'POST' }] },
  { name: 'allowed methods', config: '<Location "/">\nAllowMethods GET\n</Location>', variants: [{ method: 'POST' }] },
  { name: 'condition', loose: ['nginx', 'caddy'], config: `<If "%{HTTP_HOST} =~ /test/">\n${deny}\n</If>` },
  { name: 'condition in a location', loose: ['nginx', 'caddy'], config: `<Location "/private">\n<If "%{REQUEST_METHOD} == 'GET'">\n${deny}\n</If>\n<Else>\nRequire all granted\n</Else>\n</Location>` },
  { name: 'order deny', config: '<Location "/private">\nOrder deny,allow\nDeny from all\n</Location>\n<Location "/sub">\nOrder allow,deny\nAllow from 10.0.0.0/8\n</Location>\n<Location "/public">\nOrder deny,allow\nDeny from all\nAllow from 127.0.0.1\n</Location>' },
  { name: 'order and require', config: `<Location "/">\nOrder allow,deny\nDeny from all\n</Location>\n<Location "/public">\nRequire all granted\n</Location>\n<Location "/private/open">\nOrder allow,deny\nAllow from all\n</Location>` },
  { name: 'deny by environment', loose: ['nginx', 'caddy'], config: 'SetEnvIf Request_URI "s.txt" blocked\n<Location "/private">\nOrder allow,deny\nAllow from all\nDeny from env=blocked\n</Location>' },
  { name: 'any rule is enough', loose: ['nginx', 'caddy'], config: `<Location "/private">\nSatisfy any\nOrder deny,allow\nDeny from all\nAllow from 127.0.0.1\n${deny}\n</Location>` },
  { name: 'merged rules', loose: ['nginx', 'caddy'], config: `<Location "/private">\n${deny}\n</Location>\n<Location "/private/open">\nAuthMerging And\nRequire all granted\n</Location>` },
  { name: 'both access modules', config: `<Location "/private">\n<IfModule mod_authz_core.c>\n${deny}\n</IfModule>\n<IfModule !mod_authz_core.c>\nOrder allow,deny\nDeny from all\n</IfModule>\n</Location>` },
  { name: 'unknown module', loose: ['nginx', 'caddy'], config: `<IfModule mod_missing.c>\n<Location "/private">\n${deny}\n</Location>\n</IfModule>` },
  { name: 'login', loose: ['caddy'], config: `<Location "/">\n${LOGIN}\nRequire valid-user\n</Location>\n<FilesMatch "\\.txt$">\nHeader set X-A 1\n</FilesMatch>\n<Location "/public">\nRequire all granted\n</Location>`, variants: [BOB] },
  { name: 'login of a rewritten path', loose: ['nginx', 'caddy'], config: `RewriteEngine On\nRewriteRule ^/private/s\\.txt$ /public/s.txt [L]\nRewriteRule ^/s\\.txt$ /private/s.txt [L]\n<Location "/private">\n${LOGIN}\nRequire valid-user\n</Location>\n<Location "/sub">\n${deny}\n</Location>`, variants: [BOB] },
  { name: 'login of one user', loose: ['caddy'], config: `<Location "/private">\n${LOGIN}\nRequire user bob\n</Location>`, variants: [BOB, AL] },
  { name: 'login or address', loose: ['caddy'], config: `<Location "/private">\n${LOGIN}\nRequire valid-user\nRequire ip 127.0.0.1\n</Location>\n<Location "/sub">\n${LOGIN}\nRequire valid-user\nRequire ip 10.0.0.1\n</Location>`, variants: [BOB] },
  { name: 'login of a group', loose: ['nginx', 'caddy'], modules: ['authz_groupfile'], config: `<Location "/private">\n${LOGIN}\nAuthGroupFile /configs/groups\nRequire group staff\n</Location>`, variants: [BOB, AL] },
  { name: 'denied redirect', config: 'Redirect 403 /priv\nRedirect 404 /private\nRedirectMatch 403 \\.bak$\nRedirect gone /sub/s.txt\n<Location "/private/open">\nHeader set X-A 1\n</Location>' },
  { name: 'redirect of a denied path', config: `Redirect 301 /private https://new.test/\n<Location "/private">\n${deny}\n</Location>\n<Location "/sub">\n${deny}\n</Location>` },
  { name: 'forbidden rewrite', config: 'RewriteEngine On\nRewriteRule "(^|/)\\.git" - [F]\nRewriteRule ^/x\\.bak$ - [G]\nRewriteCond %{HTTP_USER_AGENT} ^$ [OR]\nRewriteCond %{HTTP_USER_AGENT} BadBot [NC]\nRewriteRule ^/public - [F,L]\nRewriteCond %{REQUEST_METHOD} !^(GET|HEAD)$\nRewriteRule ^ - [R=405,L]\n<Location "/sub">\nHeader set X-A 1\n</Location>', variants: [{ headers: ['User-Agent: badbot/1'] }, { headers: ['User-Agent: ok'] }, { method: 'POST' }] },
  { name: 'forbidden rewrite with an unknown condition', loose: ['nginx', 'caddy'], config: 'RewriteEngine On\nRewriteCond %{ENV:x} !y\nRewriteCond %{TIME_YEAR} >2000\nRewriteRule ^/private - [F]' },
  { name: 'forbidden rewrite in a directory', config: '<Directory "/configs/site">\nRewriteEngine On\nRewriteRule ^private/ - [F]\nRewriteRule \\.bak$ - [F]\n</Directory>' },
  { name: 'rewrite to a denied path', loose: ['nginx', 'caddy'], config: `RewriteEngine On\nRewriteRule ^/s\\.txt$ /private/s.txt [L]\nRewriteRule ^/private/open/ /public/s.txt [L]\nRewriteRule ^/public/ - [F]\n<Location "/private">\n${deny}\n</Location>` },
  { name: 'proxied paths', config: `ProxyPass /api/private !\nProxyPass /api http://127.0.0.1:9000\n<Directory "/configs/site">\n${deny}\n</Directory>\n<Files "x.bak">\nRequire all granted\n</Files>` },
  { name: 'denied proxy', config: `ProxyPass /api http://127.0.0.1:9000\n<Location "/api">\n${deny}\n</Location>` },
  { name: 'denied path below a proxy', config: `ProxyPass / http://127.0.0.1:9000/\n<Location "/private">\n${deny}\n</Location>\n<Location "/sub">\nRequire ip 10.0.0.1\n</Location>` },
  { name: 'proxy section', config: `ProxyPass /api http://127.0.0.1:9000\n<Proxy "*">\n${deny}\n</Proxy>` },
];

const HTACCESS = {
  name: '.htaccess',
  loose: [],
  config: `<Files "x.bak">\n${deny}\n</Files>\n<FilesMatch "^\\.">\nOrder allow,deny\nDeny from all\n</FilesMatch>\nRewriteEngine On\nRewriteRule ^private/ - [F]\nRewriteRule (^|/)secret\\.txt$ - [F]\nRewriteRule ^x\\.bak$ s.txt [L]\nRewriteRule ^sub/s\\.txt$ x.bak [L]`,
};

/** Serve every case with Apache and both converted configs, and fail when a converted config is more permissive. */
async function checkAccess(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-access-'));
  fs.chmodSync(directory, 0o755); // The nginx workers read the site as another user.
  try {
    for (const site of ['site', 'htaccess']) {
      for (const file of FILES) {
        const absolute = path.join(directory, site, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, file);
      }
    }
    fs.writeFileSync(path.join(directory, 'htaccess', '.htaccess'), HTACCESS.config);
    fs.writeFileSync(path.join(directory, 'users'), ['bob', 'al'].map((user) => `${user}:{SHA}5en6G6MezRroT3XKqkdPOmY/BfQ=\n`).join(''));
    fs.writeFileSync(path.join(directory, 'groups'), 'staff: bob\n');
    fs.writeFileSync(path.join(directory, 'upstream.sh'), UPSTREAM);
    const cases = CASES.map((testCase, index) => ({ loose: [], ...testCase, host: `case${index}.test` }));
    const hosts = cases.map(({ host, config }) => `<VirtualHost *:80>\nServerName ${host}\nDocumentRoot /configs/site\n${config}\n</VirtualHost>\n`);
    const modules = new Set([...HTTPD_MODULES, ...cases.flatMap((testCase) => testCase.modules ?? [])]);
    const httpd = [
      'ServerRoot /usr/local/apache2',
      'ServerName localhost',
      'Listen 80',
      ...[...modules].map((name) => `LoadModule ${name}_module modules/mod_${name}.so`),
      'ErrorLog /proc/self/fd/2',
      'DirectoryIndex index.html',
      ...hosts,
      '<VirtualHost *:80>\nServerName htaccess.test\nDocumentRoot /configs/htaccess\n<Directory /configs/htaccess>\nAllowOverride All\n</Directory>\n</VirtualHost>',
    ].join('\n');
    // Each host is converted on its own: mod_remoteip in one of them must not affect the others.
    const convertAll = (target) => hosts.map((host) => convert(host, target));
    const htaccess = (target) => convert(HTACCESS.config, target, 'file:///configs/htaccess/.htaccess');
    const nginx = `events {}\nhttp {\n${[...convertAll('nginx'), htaccess('nginx').replace('server_name _;', 'server_name htaccess.test;').replace('/usr/share/nginx/html', '/configs/htaccess')]
      .map((text, index) => text.slice(text.indexOf('default_type')).replace(/^.*\n/, '').replace(/\n\}\n$/, '\n').replaceAll('$apache_1_', `$apache_h${index}_`)).join('\n')}\n}\n`;
    const caddy = [...convertAll('caddy'), htaccess('caddy').replace('http://localhost {', 'http://htaccess.test {').replace('root * /srv', 'root * /configs/htaccess')].join('\n');
    const requests = [...cases, { ...HTACCESS, host: 'htaccess.test' }].flatMap((testCase) =>
      [{}, ...(testCase.variants ?? [])].flatMap((variant) => PATHS.map((uri) => ({ ...variant, uri, host: testCase.host, testCase }))));

    fs.mkdirSync(path.join(directory, 'requests'));
    requests.forEach(({ method = 'GET', uri, host, headers = [] }, index) =>
      fs.writeFileSync(path.join(directory, 'requests', String(index)), [`${method} ${uri} HTTP/1.1`, `Host: ${host}`, 'Connection: close', ...headers, '', ''].join('\r\n')));
    fs.writeFileSync(path.join(directory, 'client.sh'), CLIENT);

    const [expected, ...actual] = await Promise.all([
      serve(directory, 'httpd.conf', httpd, HTTPD_IMAGE, `${START_UPSTREAM} httpd -D FOREGROUND -f /configs/httpd.conf`, requests.length),
      serve(directory, 'nginx.conf', nginx, NGINX_IMAGE, `${START_UPSTREAM} nginx -g 'daemon off;' -c /configs/nginx.conf`, requests.length),
      serve(directory, 'Caddyfile', caddy, CADDY_IMAGE, `${START_UPSTREAM} caddy run --config /configs/Caddyfile`, requests.length),
    ]);
    const failures = [];
    ['nginx', 'caddy'].forEach((target, targetIndex) => requests.forEach(({ testCase, method = 'GET', uri, headers = [] }, index) => {
      const [apache, converted] = [expected[index], actual[targetIndex][index]];
      // This Apache has no PHP and sends the source; the converted configs keep it closed.
      const closedScript = converted === 501 && uri.endsWith('.php');
      const problem = apache >= 400 && converted < 400 ? 'opens' : apache < 400 && converted >= 400 && ![404, 405].includes(converted) && !closedScript && !testCase.loose.includes(target) ? 'blocks' : undefined;
      if (problem) failures.push(`${target} ${problem} "${testCase.name}": ${method} ${uri} ${headers.join(', ')} (Apache ${apache}, converted ${converted})`);
    }));
    if (failures.length > 0) throw new Error(`Converted configs change who has access:\n${failures.join('\n')}`);
    console.log(`Compared access to ${requests.length} requests with Apache in the converted nginx and Caddy configs.`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Run one server without network access and return the status of every request, in order. */
async function serve(directory, file, config, image, command, count) {
  fs.writeFileSync(path.join(directory, file), config);
  const { stdout, stderr } = await execFile('docker', [
    'run', '--rm', '--init', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'timeout', image, '120',
    'sh', '-c', `(${command}) >/tmp/log 2>&1 &\n. /configs/client.sh`,
  ], { maxBuffer: 64 * 1024 * 1024 });
  const statuses = stdout.trimEnd().split('\n').map((line) => Number(/^HTTP\/1\.1 (\d{3})/.exec(line)?.[1]));
  if (statuses.length !== count || statuses.some(Number.isNaN)) throw new Error(`${image} did not answer every request:\n${stderr.slice(-4000)}`);
  return statuses;
}

module.exports = { checkAccess };
