const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CADDY_IMAGE, NGINX_IMAGE, checkBehavior } = require('./conversion-behavior.cjs');
const { checkAccess } = require('./conversion-access.cjs');
const { checkRoutes } = require('./conversion-routes.cjs');
const { checkGlobals } = require('./conversion-globals.cjs');
const { CONVERT_TO_CADDY, CONVERT_TO_NGINX, convertApache } = require('../server/out/conversion/converter.js');
const { parseApache } = require('../server/out/parser/parser.js');

const ROOT = path.join(__dirname, '..');
const HTACCESS = path.join(ROOT, 'test', 'fixtures', 'htaccess');

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-converter-'));
  let converted = 0;
  try {
    for (const name of fs.readdirSync(HTACCESS).sort()) {
      const sourceFile = path.join(HTACCESS, name, '.htaccess');
      if (!fs.existsSync(sourceFile)) continue;
      const text = fs.readFileSync(sourceFile, 'utf8');
      const document = parseApache(text, `file://${sourceFile}`);
      converted += 1;
      const stem = String(converted).padStart(2, '0');
      const nginxFile = `${stem}.nginx.conf`;
      const caddyFile = `${stem}.Caddyfile`;
      fs.writeFileSync(path.join(temporary, nginxFile), convertApache(text, document, CONVERT_TO_NGINX).content, { mode: 0o600 });
      fs.writeFileSync(path.join(temporary, caddyFile), convertApache(text, document, CONVERT_TO_CADDY).content, { mode: 0o600 });
      console.log(`${stem}: ${name}`);
    }
    // One container per server checks every file: starting containers dominates the run time.
    runDocker(NGINX_IMAGE, 'for file in /configs/*.nginx.conf; do nginx -t -c "$file" || exit 1; done', temporary, 'nginx -t');
    runDocker(CADDY_IMAGE, 'for file in /configs/*.Caddyfile; do echo "$file" >&2; caddy validate --config "$file" --adapter caddyfile || exit 1; done', temporary, 'caddy validate');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`Validated nginx and Caddy output for ${converted} .htaccess corpus files.`);
  const convert = (text, target, uri = 'file:///etc/apache2/sites-enabled/app.conf') =>
    convertApache(text, parseApache(text, uri), target === 'nginx' ? CONVERT_TO_NGINX : CONVERT_TO_CADDY).content;
  checkBehavior(convert);
  await Promise.all([checkAccess(convert), checkRoutes(convert), checkGlobals(convert)]);
}

function runDocker(image, command, directory, label) {
  const result = childProcess.spawnSync(
    'docker',
    ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'sh', image, '-c', command],
    { encoding: 'utf8' },
  );
  if (result.error) throw new Error(`${label}: could not run Docker: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label} failed:\n${result.stderr || result.stdout}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
