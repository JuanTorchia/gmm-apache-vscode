import * as fs from 'fs';
import * as path from 'path';
import { tokenize } from '../helpers/tokenize';

const ROOT = path.resolve(__dirname, '../..');
const grammar = JSON.parse(fs.readFileSync(path.join(ROOT, 'syntaxes/apache.tmLanguage.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function collect(node: unknown, key: string, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((child) => collect(child, key, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && typeof v === 'string') out.push(v);
      else collect(v, key, out);
    }
  }
  return out;
}

describe('TextMate grammar', () => {
  it('is registered for the apache language', () => {
    expect(grammar.scopeName).toBe('source.apacheconf');
    expect(manifest.contributes.grammars[0]).toMatchObject({ language: 'apache', scopeName: 'source.apacheconf' });
  });

  it('only includes repository rules that exist', () => {
    const keys = new Set(Object.keys(grammar.repository));
    for (const include of collect(grammar, 'include')) {
      if (include.startsWith('#')) expect(keys).toContain(include.slice(1));
    }
  });

  it('compiles every pattern as a JavaScript regular expression', () => {
    const patterns = [...collect(grammar, 'match'), ...collect(grammar, 'begin'), ...collect(grammar, 'end')];
    expect(patterns.length).toBeGreaterThan(10);
    for (const pattern of patterns) expect(() => new RegExp(pattern)).not.toThrow();
  });

  it('highlights directives, sections, variables, strings, flags and comments', () => {
    const scopes = collect(grammar, 'name');
    for (const scope of [
      'keyword.other.directive.apacheconf',
      'entity.name.tag.section.apacheconf',
      'variable.other.server.apacheconf',
      'string.quoted.double.apacheconf',
      'comment.line.number-sign.apacheconf',
      'constant.other.flags.rewrite.apacheconf',
    ]) {
      expect(scopes).toContain(scope);
    }
  });

  it('matches directive, section and comment lines', () => {
    expect(new RegExp(grammar.repository.directive.begin).exec('    ServerName example.com')![1]).toBe('ServerName');
    expect(new RegExp(grammar.repository['section-open'].begin).exec('<VirtualHost *:80>')![2]).toBe('VirtualHost');
    expect(new RegExp(grammar.repository['section-close'].match).exec('  </Directory>')![2]).toBe('Directory');
    expect(new RegExp(grammar.repository.rewrite.begin).test('rewriterule ^a$ b')).toBe(true);
    const comment = new RegExp(grammar.repository.comment.begin);
    expect(comment.test('  # comment')).toBe(true);
    expect(comment.test('ServerAdmin a # b')).toBe(false);
  });
});

describe('highlighting', () => {
  const DIRECTIVE = 'keyword.other.directive.apacheconf';
  const SINGLE = 'string.quoted.single.apacheconf';
  const DOUBLE = 'string.quoted.double.apacheconf';

  /** Texts on each line that carry the scope, joined. */
  const scoped = async (lines: string[], scope: string): Promise<string[]> =>
    (await tokenize(lines.join('\n'))).map((tokens) => tokens.filter((t) => t.scopes.includes(scope)).map((t) => t.text).join(''));

  it('continues a directive after a trailing backslash', async () => {
    const lines = ['LogFormat "%h" \\', '  combined \\', '  %{Referer}i', 'ServerName a.test'];
    expect(await scoped(lines, DIRECTIVE)).toEqual(['LogFormat', '', '', 'ServerName']);
    expect(await scoped(lines, 'constant.character.escape.line-continuation.apacheconf')).toEqual(['\\', '\\', '', '']);
  });

  it('continues RewriteRule and RewriteCond', async () => {
    const lines = ['RewriteRule ^/old/(.*)$ \\', '  /new/$1 [R=301,L]', 'rewriteengine on'];
    expect(await scoped(lines, 'constant.other.flags.rewrite.apacheconf')).toEqual(['', '[R=301,L]', '']);
    expect(await scoped(lines, DIRECTIVE)).toEqual(['', '', 'rewriteengine']);
  });

  it('continues strings', async () => {
    const lines = ['Header set Content-Security-Policy "default-src \\', "  'self'; img-src * \\", '  data:"', 'ServerName a.test'];
    expect(await scoped(lines, DOUBLE)).toEqual(['"default-src \\', lines[1], '  data:"', '']);
    expect(await scoped(["ErrorDocument 404 'not \\", "  found'", 'ServerName a.test'], SINGLE)).toEqual(["'not \\", "  found'", '']);
  });

  it('continues section tags and comments', async () => {
    const lines = ['<If "%{HTTP_HOST} == \'a\' \\', '     && true">', '  Require all denied', '</If>'];
    expect(await scoped(lines, DOUBLE)).toEqual(['"%{HTTP_HOST} == \'a\' \\', '     && true"', '', '']);
    expect(await scoped(lines, 'punctuation.definition.tag.end.apacheconf')).toEqual(['', '>', '', '>']);
    expect(await scoped(['# off \\', 'ServerName a.test', 'ServerName b.test'], 'comment.line.number-sign.apacheconf')).toEqual(['# off \\', 'ServerName a.test', '']);
  });

  it('does not continue after a backslash followed by whitespace', async () => {
    const lines = ['# off \\ ', 'ServerName a.test \\\t', 'RewriteRule ^a$ \\ ', 'Define a "open \\ ', '<If "true" \\ ', 'ServerName b.test'];
    expect(await scoped(lines, 'comment.line.number-sign.apacheconf')).toEqual(['# off \\ ', '', '', '', '', '']);
    expect(await scoped(lines, DIRECTIVE)).toEqual(['', 'ServerName', '', 'Define', '', 'ServerName']);
    expect(await scoped(lines, 'keyword.other.directive.rewrite.apacheconf')).toEqual(['', '', 'RewriteRule', '', '', '']);
    expect(await scoped(lines, 'constant.character.escape.line-continuation.apacheconf')).toEqual(['', '', '', '', '', '']);
  });

  it('keeps escaped quotes inside or outside a string', async () => {
    const lines = ["Header set X-A 'it\\'s fine' always", 'SetEnvIf Referer \\"x y', 'Header set X-B "a \\" b" always'];
    expect(await scoped(lines, SINGLE)).toEqual(["'it\\'s fine'", '', '']);
    expect(await scoped(lines, DOUBLE)).toEqual(['', '', '"a \\" b"']);
    expect(await scoped(lines, 'constant.character.escape.apacheconf')).toEqual(["\\'", '\\"', '\\"']);
  });

  it('ends an unclosed string and a continued directive at the end of the line', async () => {
    expect(await scoped(['Define a "open', 'Define b c \\', '', 'Define d e'], DIRECTIVE)).toEqual(['Define', 'Define', '', 'Define']);
  });
});

describe('file detection', () => {
  const language = manifest.contributes.languages[0];
  it('recognizes httpd.conf, apache2.conf, .htaccess and conf files under Apache folders', () => {
    expect(language.filenames).toEqual(expect.arrayContaining(['httpd.conf', 'apache2.conf', '.htaccess']));
    expect(language.filenamePatterns).toEqual(expect.arrayContaining(['**/apache2/**/*.conf', '**/httpd/**/*.conf', '*.htaccess']));
  });

  it('leaves shared folder names to content detection', () => {
    expect(language.filenamePatterns).not.toContain('**/sites-available/*');
    expect(language.filenamePatterns).not.toContain('**/conf.d/*.conf');
  });
});
