import { directiveAt, isHtaccessUri, parseApache, walkDirectives } from '../../server/src/parser/parser';
import { splitLines } from '../../server/src/parser/lines';

const words = (text: string): string[][] => splitLines(text).map((line) => (line.comment ? [`#${line.text}`] : line.words.map((word) => word.value)));

describe('line splitting', () => {
  it('splits words on whitespace and groups quoted text', () => {
    expect(words(`Header set X "a b" 'c d' e"f"`)).toEqual([['Header', 'set', 'X', 'a b', 'c d', 'e"f"']]);
  });

  it('resolves escaped quotes inside quotes only', () => {
    expect(words(String.raw`ErrorDocument 404 "say \"hi\"" a\b`)).toEqual([['ErrorDocument', '404', 'say "hi"', String.raw`a\b`]]);
  });

  it('treats # as a comment only at the start of a line', () => {
    expect(words('  # comment\nServerAdmin a@b # not a comment')).toEqual([['## comment'], ['ServerAdmin', 'a@b', '#', 'not', 'a', 'comment']]);
  });

  it('joins lines continued with a backslash and keeps source positions', () => {
    const [line] = splitLines('RewriteRule ^a$ \\\n    /b [L]\nNext x');
    expect(line.words.map((w) => w.value)).toEqual(['RewriteRule', '^a$', '/b', '[L]']);
    expect(line.words[2].range).toEqual({ start: { line: 1, character: 4 }, end: { line: 1, character: 6 } });
    expect(line.firstLine).toBe(0);
    expect(line.lastLine).toBe(1);
  });

  it('does not continue after a backslash followed by whitespace', () => {
    expect(words('# note \\  \nRequire all denied')).toEqual([['## note \\'], ['Require', 'all', 'denied']]);
    expect(words('Require all denied \\\t\r\nListen 80')).toEqual([['Require', 'all', 'denied', '\\'], ['Listen', '80']]);
  });

  it('joins continued lines without adding a space', () => {
    expect(words('Require all de\\\nnied')).toEqual([['Require', 'all', 'denied']]);
    expect(words('<FilesMatch "\\.(env|\\\r\nbak)$">')).toEqual([['<FilesMatch', '\\.(env|bak)$', '>']]);
  });

  it('handles CRLF line endings', () => {
    expect(words('Listen 80\r\nListen 443\r\n')).toEqual([['Listen', '80'], ['Listen', '443']]);
  });
});

describe('parser', () => {
  it('builds nested sections and strips the closing >', () => {
    const doc = parseApache('<VirtualHost *:80>\n  <Directory "/var/www">\n    Require all granted\n  </Directory>\n</VirtualHost>\n', 'u');
    expect(doc.errors).toEqual([]);
    const [vhost] = doc.directives;
    expect(vhost).toMatchObject({ name: 'VirtualHost', key: 'virtualhost' });
    expect(vhost.args.map((a) => a.value)).toEqual(['*:80']);
    const directory = vhost.block!.children[0];
    expect(directory.args.map((a) => a.value)).toEqual(['/var/www']);
    expect(directory.block!.children[0].parent).toBe(directory);
    expect([...walkDirectives(doc.directives)].map((d) => d.name)).toEqual(['VirtualHost', 'Directory', 'Require']);
    expect(vhost.range.end).toEqual({ line: 4, character: 14 });
  });

  it('parses sections without arguments and expressions with >', () => {
    const doc = parseApache(`<If "%{REQUEST_URI} -strmatch '/a>b'">\n</If>\n<Else>\n</Else>`, 'u');
    expect(doc.errors).toEqual([]);
    expect(doc.directives[0].args[0].value).toBe("%{REQUEST_URI} -strmatch '/a>b'");
    expect(doc.directives[1]).toMatchObject({ name: 'Else', args: [] });
  });

  it('matches closing tags without regard to case', () => {
    expect(parseApache('<ifmodule mod_ssl.c>\n</IfModule>', 'u').errors).toEqual([]);
  });

  it('reports unclosed, stray and mismatched sections', () => {
    expect(parseApache('<VirtualHost *:80>\nServerName a\n', 'u').errors.map((e) => e.message)).toEqual(['<VirtualHost> was not closed: missing </VirtualHost>.']);
    expect(parseApache('</Directory>', 'u').errors.map((e) => e.message)).toEqual(['</Directory> without matching <Directory> section.']);
    expect(parseApache('<VirtualHost *:80>\n</Directory>\n</VirtualHost>', 'u').errors.map((e) => e.message)).toEqual(['Expected </VirtualHost> but saw </Directory>.']);
    const nested = parseApache('<VirtualHost *:80>\n<Directory /a>\n</VirtualHost>', 'u');
    expect(nested.errors.map((e) => e.message)).toEqual(['Expected </Directory> but saw </VirtualHost>.', '<Directory> was not closed: missing </Directory>.']);
  });

  it('reports a section tag without > and an unterminated quote', () => {
    expect(parseApache('<Directory /var/www\n</Directory>', 'u').errors.map((e) => e.message)).toEqual(["<Directory> directive missing closing '>'."]);
    expect(parseApache('ServerName "example.com', 'u').errors.map((e) => e.message)).toEqual(['Unterminated quoted string: the closing quote is missing.']);
  });

  it('finds the innermost directive at a position', () => {
    const doc = parseApache('<Location />\n  SetHandler none\n</Location>', 'u');
    expect(directiveAt(doc.directives, 1, 4)?.name).toBe('SetHandler');
    expect(directiveAt(doc.directives, 0, 3)?.name).toBe('Location');
  });

  it('recognizes .htaccess files', () => {
    expect(isHtaccessUri('file:///var/www/.htaccess')).toBe(true);
    expect(isHtaccessUri('file:///srv/site.htaccess')).toBe(true);
    expect(isHtaccessUri('file:///etc/apache2/apache2.conf')).toBe(false);
    expect(parseApache('', 'file:///x/.htaccess').htaccess).toBe(true);
  });
});
