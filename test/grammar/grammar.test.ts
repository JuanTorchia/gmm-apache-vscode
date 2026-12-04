import * as fs from 'fs';
import * as path from 'path';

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
    const comment = new RegExp(grammar.repository.comment.match);
    expect(comment.test('  # comment')).toBe(true);
    expect(comment.test('ServerAdmin a # b')).toBe(false);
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
