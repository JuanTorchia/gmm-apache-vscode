const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const readmePath = path.join(root, 'README.md');
const manifest = require(path.join(root, 'package.json'));
const properties = manifest.contributes?.configuration?.properties ?? {};
const start = '<!-- settings:start -->';
const end = '<!-- settings:end -->';
const value = (input) => `\`${JSON.stringify(input)}\``;
const cell = (input) => String(input).replace(/&/g, '&amp;').replace(/\\/g, '&#92;').replace(/\|/g, '&#124;').replace(/\r?\n/g, ' ');
const rows = Object.entries(properties).map(([name, definition]) => `| \`${name}\` | ${value(definition.default)} | ${cell(definition.markdownDescription ?? definition.description ?? '')} |`);
const generated = [start, '| Setting | Default | Description |', '| --- | --- | --- |', ...rows, end].join('\n');
const readme = fs.readFileSync(readmePath, 'utf8');
const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
if (!pattern.test(readme)) throw new Error('README settings markers are missing');
const next = readme.replace(pattern, generated);
if (process.argv.includes('--check')) {
  if (next !== readme) { console.error('README settings are stale; run npm run docs:settings.'); process.exit(1); }
} else fs.writeFileSync(readmePath, next);
