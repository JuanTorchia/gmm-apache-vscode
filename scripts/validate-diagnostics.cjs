#!/usr/bin/env node
// Runs `httpd -t` over test/helpers/trailing-comments.cjs, and over every On/Off directive
// of the catalog followed by a comment, and compares the verdict with the diagnostics.
// Needs Docker.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HTTPD_IMAGE } = require('./conversion-behavior.cjs');
const CASES = require('../test/helpers/trailing-comments.cjs');
const { getCatalog } = require('../server/out/catalog/catalog.js');
const { parseApache } = require('../server/out/parser/parser.js');
const { validate } = require('../server/out/validation/validator.js');
const { DEFAULT_LINT_OPTIONS } = require('../server/out/validation/rules/shared.js');

/** Every module that loads next to the others without extra configuration or libraries. */
const PREPARE = `cd /usr/local/apache2
sed -i -E 's/^#(LoadModule )/\\1/; /mod_(mpm_|cgi|heart|lbmethod_heartbeat|example|case_filter|bucketeer|echo|optional|data|dialup|privileges|systemd|suexec)/d' conf/httpd.conf
{ echo 'LoadModule mpm_event_module modules/mod_mpm_event.so'; cat conf/httpd.conf; echo 'ServerName localhost'; } > /tmp/base.conf`;

function httpdVerdicts(configs) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-apache-diagnostics-'));
  try {
    fs.chmodSync(directory, 0o755);
    configs.forEach((config, index) => fs.writeFileSync(path.join(directory, `${index}.conf`), `${config}\n`));
    const script = `${PREPARE}\ni=0; while [ $i -lt ${configs.length} ]; do echo "@@"; cat /tmp/base.conf /configs/$i.conf > /tmp/test.conf; httpd -t -f /tmp/test.conf 2>&1; i=$((i+1)); done`;
    const output = childProcess.execFileSync('docker', ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, HTTPD_IMAGE, 'sh', '-c', script], { encoding: 'utf8' });
    return output.split('@@\n').slice(1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const loads = (output) => output.includes('Syntax OK');
const problems = [];

const flags = [...getCatalog().all()].flat().filter((entry) => entry.flag && !entry.section);
const place = (entry, line) => (entry.contexts.includes('directory') ? `<Directory "/srv">\n${line}\n</Directory>` : line);
const plain = flags.map((entry) => place(entry, `${entry.name} On`));
const commented = flags.map((entry) => place(entry, `${entry.name} On # note`));

const verdicts = httpdVerdicts([...CASES.map(({ config }) => config), ...plain, ...commented]);
CASES.forEach(({ name, config, error }, index) => {
  const output = verdicts[index];
  if (error ? loads(output) || !output.includes(error) : !loads(output)) problems.push(`${name}: httpd -t should ${error ? `print "${error}"` : 'accept it'}, but printed:\n${output}`);
  const errors = validate(parseApache(config, 'untitled:case.conf'), getCatalog(), DEFAULT_LINT_OPTIONS).filter(({ severity }) => severity === 1);
  if (error ? errors.length === 0 : errors.length > 0) problems.push(`${name}: reported ${errors.map(({ message }) => message).join(' ') || 'nothing'}`);
});
let checked = 0;
flags.forEach((entry, index) => {
  // Modules missing from the image, or directives that need others, fail without a comment too.
  if (!loads(verdicts[CASES.length + index])) return;
  checked++;
  const output = verdicts[CASES.length + flags.length + index];
  if (!loads(output)) problems.push(`${entry.name}: httpd -t rejects a comment after On:\n${output}`);
});
if (checked < flags.length / 2) problems.push(`Only ${checked} of ${flags.length} On/Off directives loaded.`);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Diagnostics agree with httpd -t in ${CASES.length} configs, and ${checked} of ${flags.length} On/Off directives accept a comment (the rest do not load in ${HTTPD_IMAGE}).`);
