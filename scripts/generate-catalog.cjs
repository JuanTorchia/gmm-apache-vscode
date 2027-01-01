#!/usr/bin/env node
// Regenerates server/src/data/directives.json from the official Apache httpd 2.4
// documentation (https://httpd.apache.org/docs/2.4/mod/quickreference.html and
// every module page it links to). Argument counts come from the command tables
// (AP_INIT_TAKE1, AP_INIT_FLAG, …) of the pinned httpd release, the same tables
// `apachectl -t` enforces. Run with `npm run catalog:generate`.
//
//   --cache <dir>   keep downloaded pages in <dir> and reuse them on later runs
//   --check         fail if the generated catalog differs from the committed one

const fs = require('node:fs');
const path = require('node:path');
const xss = require('xss');

const DOCS_BASE = 'https://httpd.apache.org/docs/2.4/mod/';
const HTTPD_TAG = '2.4.71';
const SOURCE_TREE = `https://api.github.com/repos/apache/httpd/git/trees/${HTTPD_TAG}?recursive=1`;
const SOURCE_RAW = `https://raw.githubusercontent.com/apache/httpd/${HTTPD_TAG}/`;
const OUTPUT = path.resolve(__dirname, '..', 'server', 'src', 'data', 'directives.json');
const MAX_DESCRIPTION_CHARS = 1400;

function parseArgs(argv) {
  const args = { cache: undefined, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cache') args.cache = argv[++i];
    else if (argv[i] === '--check') args.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

async function fetchText(url, cacheDir) {
  const cacheFile = cacheDir ? path.join(cacheDir, url.replace(/^https:\/\//, '').replace(/[\\/?=&]/g, '__')) : undefined;
  if (cacheFile && fs.existsSync(cacheFile)) return fs.readFileSync(cacheFile, 'utf8');
  const response = await fetch(url, { headers: { 'User-Agent': 'gmm-apache-vscode catalog generator' } });
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  const body = await response.text();
  if (cacheFile) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, body);
  }
  return body;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', para: '¶' };
const STRIP_HTML = { whiteList: {}, stripIgnoreTag: true, stripIgnoreTagBody: ['script', 'style'] };

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return String.fromCodePoint(code);
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function stripHtml(html) {
  return xss(html, STRIP_HTML);
}

function htmlToText(html) {
  return decodeEntities(stripHtml(html.replace(/<br\s*\/?>/gi, '\n'))).replace(/\s+/g, ' ').trim();
}

/** Converts a fragment of httpd doc HTML into compact Markdown. */
function htmlToMarkdown(html, pageUrl) {
  // Code blocks are set aside first: their `<Directory>` lines must survive the tag stripping below.
  const code = [];
  const keep = (body) => {
    code.push(`\`\`\`apache\n${decodeEntities(stripHtml(body)).replace(/^\n+|\s+$/g, '')}\n\`\`\``);
    return `\n\n@@CODE${code.length - 1}@@\n\n`;
  };
  let text = html
    .replace(/<div class="example">(?:<h3>[\s\S]*?<\/h3>)?<pre[^>]*>([\s\S]*?)<\/pre>\s*<\/div>/gi, (_, body) => keep(body))
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, body) => keep(body))
    .replace(/<div class="(?:note|warning)">\s*<h3>([\s\S]*?)<\/h3>/gi, (_, title) => `\n\n**${htmlToText(title)}:** `)
    .replace(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const absolute = new URL(decodeEntities(href), pageUrl);
      const text = stripHtml(label);
      return absolute.protocol === 'http:' || absolute.protocol === 'https:' ? `[${text}](${absolute.toString()})` : text;
    })
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, inline) => `\`${stripHtml(inline)}\``)
    .replace(/<li>/gi, '\n- ')
    .replace(/<\/p>|<p>|<\/div>|<div[^>]*>|<dt>|<\/dd>/gi, '\n\n');
  text = decodeEntities(stripHtml(text));
  const blocks = [];
  for (const block of text.split(/\n{2,}/)) {
    const placeholder = /^@@CODE(\d+)@@$/.exec(block.trim());
    const trimmed = placeholder
      ? code[Number(placeholder[1])]
      : block.replace(/[ \t]*\n[ \t]*/g, ' ').replace(/ - /g, '\n- ').replace(/ {2,}/g, ' ').trim();
    if (trimmed) blocks.push(trimmed);
  }
  let result = '';
  for (const block of blocks) {
    if (result.length + block.length > MAX_DESCRIPTION_CHARS && result.length > 0) break;
    result += (result ? '\n\n' : '') + block;
  }
  return result;
}

function cell(tableHtml, header) {
  const match = new RegExp(`<th><a href="directive-dict\\.html#${header}">${header}:</a></th>\\s*<td>([\\s\\S]*?)</td>`, 'i').exec(tableHtml);
  return match ? match[1] : undefined;
}

/** Extracts every directive section from a module page. */
function parseModulePage(html, page) {
  const pageUrl = DOCS_BASE + page;
  const directives = [];
  const heading = /<div class="directive-section"><h2 id="([^"]+)"><span id="[^"]*">([\s\S]*?)<\/span> Directive[\s\S]*?<\/h2>\s*<table class="directive">([\s\S]*?)<\/table>/g;
  const matches = [...html.matchAll(heading)];
  matches.forEach((match, index) => {
    const [, anchor, titleHtml, tableHtml] = match;
    const title = htmlToText(titleHtml);
    const section = title.startsWith('<');
    const name = title.replace(/^</, '').replace(/>$/, '');
    const bodyStart = match.index + match[0].length;
    const nextStart = matches[index + 1]?.index ?? html.length;
    const bodyHtml = html.slice(bodyStart, nextStart).split(/<div class="top">|<div class="bottomlang">|<div id="footer">/)[0];

    const syntax = htmlToText(cell(tableHtml, 'Syntax') ?? '');
    const defaultText = htmlToText(cell(tableHtml, 'Default') ?? '');
    const contexts = htmlToText(cell(tableHtml, 'Context') ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const override = htmlToText(cell(tableHtml, 'Override') ?? '');
    const modules = htmlToText(cell(tableHtml, 'Module') ?? '');
    const compatibility = htmlToText(cell(tableHtml, 'Compatibility') ?? '');
    const entry = {
      name,
      module: modules || page.replace(/\.html$/, ''),
      summary: htmlToText(cell(tableHtml, 'Description') ?? ''),
      syntax,
      contexts,
      status: htmlToText(cell(tableHtml, 'Status') ?? ''),
      url: `${pageUrl}#${anchor}`,
      description: htmlToMarkdown(bodyHtml, pageUrl),
    };
    if (section) entry.section = true;
    if (defaultText && defaultText !== 'None') entry.default = defaultText;
    if (override && override !== 'None' && contexts.includes('.htaccess')) entry.override = override;
    if (compatibility) entry.compatibility = compatibility;
    directives.push(entry);
  });
  return directives;
}

// apr's command table macros: name → [min, max] argument count.
const ARITY = {
  NO_ARGS: [0, 0],
  FLAG: [1, 1],
  TAKE1: [1, 1],
  TAKE2: [2, 2],
  TAKE3: [3, 3],
  TAKE12: [1, 2],
  TAKE13: [1, 3],
  TAKE23: [2, 3],
  TAKE123: [1, 3],
  ITERATE: [1, null],
  ITERATE2: [2, null],
};

/** Splits the arguments of the macro call that starts at `open` (the index of its "("), honoring parentheses and strings. */
function macroArguments(source, open) {
  const args = [];
  let depth = 0;
  let current = '';
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"') {
      const end = source.indexOf('"', i + 1);
      let close = end;
      while (close > 0 && source[close - 1] === '\\') close = source.indexOf('"', close + 1);
      current += source.slice(i, close + 1);
      i = close;
      continue;
    }
    if (ch === '(') {
      depth++;
      if (depth === 1) continue;
    }
    if (ch === ')') {
      depth--;
      if (depth === 0) {
        args.push(current.trim());
        return args;
      }
    }
    if (ch === ',' && depth === 1) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  return args;
}

const SSL_SCOPES = { SRV: 'RSRC_CONF', ALL: 'RSRC_CONF|OR_AUTHCFG', PXY: 'RSRC_CONF|PROXY_CONF' };

/**
 * Command table entries of the httpd sources: `AP_INIT_<KIND>("Name", func, data, MASK, …)` and
 * mod_ssl's `SSL_CMD_<SCOPE>(Name, …)` wrappers, as name → { kind, mask }.
 */
function parseCommandTables(source) {
  const commands = new Map();
  for (const match of source.matchAll(/AP_INIT_([A-Z0-9_]+)\s*\(\s*"/g)) {
    if (match[1].startsWith('#')) continue;
    const [name, , , mask] = macroArguments(source, match.index + match[0].lastIndexOf('('));
    commands.set(name.replace(/^"|"$/g, ''), { kind: match[1], mask: (mask ?? '').replace(/\s+/g, '') });
  }
  for (const match of source.matchAll(/SSL_CMD_(SRV|ALL|PXY|DIR)\s*\(\s*\w/g)) {
    const args = macroArguments(source, match.index + match[0].indexOf('('));
    const scope = match[1];
    const [name, kind, mask] = scope === 'DIR' ? [args[0], args[2], `OR_${args[1]}`] : [args[0], args[1], SSL_SCOPES[scope]];
    commands.set(`SSL${name}`, { kind, mask });
  }
  return commands;
}

/**
 * Contexts the command table accepts beyond what the docs list. `OR_*` directives are
 * accepted at server level, in virtual hosts and in sections (the docs sometimes list
 * fewer, e.g. RemoveType); per-handler restrictions such as GLOBAL_ONLY are only in
 * the docs, so nothing else is widened.
 */
function sourceContexts(mask) {
  return /\bOR_(?!NONE\b)[A-Z]+/.test(mask) ? ['server config', 'virtual host', 'directory'] : [];
}

async function loadArity(cacheDir) {
  const tree = JSON.parse(await fetchText(SOURCE_TREE, cacheDir));
  const files = tree.tree
    .map((entry) => entry.path)
    .filter((file) => /^(?:modules|server|os)\/.*\.c$/.test(file) && !/\/test\//.test(file))
    .sort();
  const commands = new Map();
  const conflicts = new Set();
  for (const file of files) {
    const source = await fetchText(SOURCE_RAW + file, cacheDir);
    for (const [name, command] of parseCommandTables(source)) {
      const key = name.toLowerCase();
      const known = commands.get(key);
      if (known && (known.kind !== command.kind || known.mask !== command.mask)) conflicts.add(key);
      commands.set(key, command);
    }
  }
  for (const key of conflicts) commands.delete(key);
  return commands;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const index = await fetchText(DOCS_BASE + 'quickreference.html', args.cache);
  const pages = [...new Set([...index.matchAll(/<a href="([a-z0-9_]+\.html)#[a-z0-9_]+">/g)].map((match) => match[1]))].sort();
  const commands = await loadArity(args.cache);

  const directives = [];
  for (const page of pages) {
    const html = await fetchText(DOCS_BASE + page, args.cache);
    for (const entry of parseModulePage(html, page)) {
      const command = commands.get(entry.name.toLowerCase());
      const kind = command?.kind;
      if (!entry.section && kind && ARITY[kind]) {
        const [min, max] = ARITY[kind];
        entry.args = max === null ? { min } : { min, max };
        if (kind === 'FLAG') entry.flag = true;
      }
      const extra = command && !entry.section ? sourceContexts(command.mask).filter((name) => !entry.contexts.includes(name)) : [];
      if (extra.length > 0) entry.alsoAccepted = extra;
      directives.push(entry);
    }
  }
  directives.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.module.localeCompare(b.module));

  const catalog = {
    source: DOCS_BASE + 'quickreference.html',
    arguments: `httpd ${HTTPD_TAG} command tables`,
    httpdVersion: HTTPD_TAG,
    generator: 'scripts/generate-catalog.cjs',
    directives,
  };
  const output = JSON.stringify(catalog, null, 1) + '\n';

  if (args.check) {
    const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : '';
    if (current !== output) {
      console.error('server/src/data/directives.json is out of date. Run `npm run catalog:generate`.');
      process.exit(1);
    }
    console.log('Directive catalog is up to date.');
    return;
  }
  fs.writeFileSync(OUTPUT, output);
  const names = new Set(directives.map((directive) => directive.name.toLowerCase()));
  console.log(`Wrote ${directives.length} entries (${names.size} directive names, ${pages.length} module pages) to ${path.relative(process.cwd(), OUTPUT)}.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { parseModulePage, htmlToMarkdown, parseCommandTables, sourceContexts };
