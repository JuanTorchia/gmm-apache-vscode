import { getCatalog } from '../../server/src/catalog/catalog';
import { enclosingSection, provideCompletions } from '../../server/src/completion/completionProvider';
import { isContinued } from '../../server/src/parser/lines';
import { parseApache } from '../../server/src/parser/parser';

/** Completes at the `|` marker. */
function complete(textWithCursor: string, uri = 'file:///etc/apache2/apache2.conf') {
  const offset = textWithCursor.indexOf('|');
  const text = textWithCursor.replace('|', '');
  const before = text.slice(0, offset).split('\n');
  const position = { line: before.length - 1, character: before[before.length - 1]!.length };
  return provideCompletions(parseApache(text, uri), getCatalog(), position, before[before.length - 1]!);
}

const labels = (items: { label: string }[]): string[] => items.map((item) => item.label);

describe('directive completion', () => {
  it('offers only directives valid in the enclosing section', () => {
    const inVhost = labels(complete('Listen 80\n<VirtualHost *:80>\n  |\n</VirtualHost>'));
    expect(inVhost).toEqual(expect.arrayContaining(['ServerName', 'DocumentRoot', '<Directory>', 'RewriteRule']));
    expect(inVhost).not.toContain('Listen');
    expect(inVhost).not.toContain('<VirtualHost>');

    const inDirectory = labels(complete('Listen 80\n<Directory /x>\n  |\n</Directory>'));
    expect(inDirectory).toEqual(expect.arrayContaining(['Require', 'AllowOverride', 'Options']));
    expect(inDirectory).not.toContain('ServerName');
  });

  it('offers only .htaccess directives in .htaccess files', () => {
    const items = labels(complete('|', 'file:///var/www/.htaccess'));
    expect(items).toEqual(expect.arrayContaining(['RewriteEngine', 'Header', '<IfModule>', '<Files>']));
    expect(items).not.toContain('Listen');
    expect(items).not.toContain('<Directory>');
  });

  it('inserts sections as snippets and closes the open one after </', () => {
    const section = complete('Listen 80\n<|').find((item) => item.label === '<VirtualHost>')!;
    expect(section.insertText).toBe('VirtualHost $1>\n\t$0\n</VirtualHost>');
    expect(labels(complete('Listen 80\n<Directory /x>\n  </|'))).toEqual(['</Directory>']);
    expect(complete('Listen 80\n<Directory /x>\n  </|')[0]!.insertText).toBe('/Directory>');
  });

  it('inserts On/Off choices for flags', () => {
    expect(complete('Keep|').find((item) => item.label === 'KeepAlive')!.insertText).toBe('KeepAlive ${1|On,Off|}');
  });
});

describe('value completion', () => {
  it('offers keyword values', () => {
    expect(labels(complete('ServerTokens |'))).toEqual(['Major', 'Minor', 'Minimal', 'ProductOnly', 'OS', 'Full']);
    expect(labels(complete('Listen 80\n<Directory /x>\nOptions |\n</Directory>'))).toEqual(expect.arrayContaining(['-Indexes', '+FollowSymLinks', 'None']));
    expect(labels(complete('Listen 80\n<Directory /x>\nAllowOverride |\n</Directory>'))).toEqual(expect.arrayContaining(['FileInfo', 'AuthConfig']));
    expect(labels(complete('Listen 80\n<Directory /x>\nRequire |\n</Directory>'))).toEqual(expect.arrayContaining(['all granted', 'ip']));
  });

  it('offers mod_rewrite flags inside brackets only', () => {
    expect(labels(complete('RewriteRule ^a$ /b [R=301,|'))).toEqual(expect.arrayContaining(['L', 'QSA', 'END']));
    expect(labels(complete('RewriteCond %{HTTPS} off [|'))).toEqual(['NC', 'OR', 'NV']);
    expect(complete('RewriteRule ^a$ /b |')).toEqual([]);
    expect(complete('RewriteRule ^a$ /b [S|').find((item) => item.label === 'S')!.insertText).toBe('S=');
  });

  it('joins continuation lines when finding the directive', () => {
    const text = 'Listen 80\nRewriteRule ^a$ \\\n  /b [|';
    const offset = text.indexOf('|');
    const clean = text.replace('|', '');
    const items = provideCompletions(parseApache(clean, 'file:///a/apache2.conf'), getCatalog(), { line: 2, character: 6 }, clean.slice(clean.indexOf('RewriteRule'), offset));
    expect(labels(items)).toContain('L');
  });

  it('starts a new directive after a backslash followed by whitespace', () => {
    const text = 'Listen 80\nServerName a \\ \nRewr';
    const items = provideCompletions(parseApache(text, 'file:///a/apache2.conf'), getCatalog(), { line: 2, character: 4 }, 'Rewr');
    expect(labels(items)).toContain('RewriteRule');
    expect(['a \\', 'a \\\r', 'a \\ ', 'a \\\t\r', 'a'].map(isContinued)).toEqual([true, true, false, false, false]);
  });
});

describe('enclosing section', () => {
  it('finds the innermost section around a position', () => {
    const document = parseApache('<VirtualHost *:80>\n<Directory /x>\n\n</Directory>\n</VirtualHost>', 'u');
    expect(enclosingSection(document.directives, { line: 2, character: 0 })?.name).toBe('Directory');
    expect(enclosingSection(document.directives, { line: 4, character: 0 })?.name).toBe('VirtualHost');
    expect(enclosingSection(document.directives, { line: 0, character: 3 })).toBeUndefined();
  });
});
