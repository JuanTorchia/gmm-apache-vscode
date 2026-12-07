const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CONVERT_TO_CADDY, CONVERT_TO_NGINX, convertApache } = require('../server/out/conversion/converter.js');
const { parseApache } = require('../server/out/parser/parser.js');

const ROOT = path.join(__dirname, '..');
const HTACCESS = path.join(ROOT, 'test', 'fixtures', 'htaccess');
const NGINX_IMAGE = 'nginx:1.29-alpine';
const CADDY_IMAGE = 'caddy:2.11.9'; // Matches the catalog currently shipped by gmm-caddy-vscode.

function main() {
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
      runDocker(NGINX_IMAGE, ['nginx', '-t', '-c', `/configs/${nginxFile}`], temporary, `${name}: nginx -t`);
      runDocker(CADDY_IMAGE, ['caddy', 'adapt', '--config', `/configs/${caddyFile}`, '--adapter', 'caddyfile'], temporary, `${name}: caddy adapt`);
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`Validated nginx and Caddy output for ${converted} .htaccess corpus files.`);
}

function runDocker(image, command, directory, label) {
  const result = childProcess.spawnSync(
    'docker',
    ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, image, ...command],
    { encoding: 'utf8' },
  );
  if (result.error) throw new Error(`${label}: could not run Docker: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label} failed:\n${result.stderr || result.stdout}`);
}

main();
