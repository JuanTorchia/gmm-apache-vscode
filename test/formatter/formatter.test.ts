import * as fs from 'fs';
import * as path from 'path';
import { formatEdits, formatText } from '../../server/src/formatting/formatter';
import { FIXTURES } from '../helpers/lint';

const SPACES = { tabSize: 4, insertSpaces: true };

function allFixtures(dir = FIXTURES): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return allFixtures(full);
    return entry.name.endsWith('.pem') ? [] : [full];
  });
}

const squash = (text: string): string => text.replace(/\s+/g, '');

describe('formatter safety on every fixture', () => {
  it.each(allFixtures().map((file) => [path.relative(FIXTURES, file), file]))('%s', (_name, file) => {
    const original = fs.readFileSync(file, 'utf8');
    for (const options of [SPACES, { tabSize: 2, insertSpaces: true }, { tabSize: 4, insertSpaces: false }]) {
      const formatted = formatText(original, options);
      expect(formatted.split('\n')).toHaveLength(original.split('\n').length);
      expect(squash(formatted)).toBe(squash(original));
      expect(formatText(formatted, options)).toBe(formatted);
    }
  });
});

describe('formatter', () => {
  it('indents by section depth and trims trailing whitespace', () => {
    const input = '<VirtualHost *:80>\nServerName a   \n      <Directory /x>\nRequire all granted\n</Directory>\n</VirtualHost>\n';
    expect(formatText(input, SPACES)).toBe('<VirtualHost *:80>\n    ServerName a\n    <Directory /x>\n        Require all granted\n    </Directory>\n</VirtualHost>\n');
  });

  it('keeps blank lines and comment text, aligning comments', () => {
    const input = '<IfModule a>\n\n#   note   here\n      Listen 80\n\n\n</IfModule>\n';
    expect(formatText(input, SPACES)).toBe('<IfModule a>\n\n    #   note   here\n    Listen 80\n\n\n</IfModule>\n');
  });

  it('leaves continuation lines untouched', () => {
    const input = '<VirtualHost *:80>\nRewriteRule ^a$ \\\n      /b \\\n  [L]\n</VirtualHost>';
    expect(formatText(input, SPACES)).toBe('<VirtualHost *:80>\n    RewriteRule ^a$ \\\n      /b \\\n  [L]\n</VirtualHost>');
  });

  it('keeps whitespace after a trailing backslash, which would become a continuation without it', () => {
    const input = '<Files .env>\n# secrets \\  \nRequire all denied\n#   crlf \\\t\r\nListen 80   \n</Files>\n';
    expect(formatText(input, SPACES)).toBe('<Files .env>\n    # secrets \\  \n    Require all denied\n    #   crlf \\\t\r\n    Listen 80\n</Files>\n');
  });

  it('never goes negative on stray closing tags and uses tabs when asked', () => {
    expect(formatText('</Directory>\n  Listen 80', SPACES)).toBe('</Directory>\nListen 80');
    expect(formatText('<Files a>\nRequire all denied\n</Files>', { tabSize: 4, insertSpaces: false })).toBe('<Files a>\n\tRequire all denied\n</Files>');
  });

  it('preserves CRLF line endings', () => {
    expect(formatText('<Files a>\r\nRequire all denied\r\n</Files>\r\n', SPACES)).toBe('<Files a>\r\n    Require all denied\r\n</Files>\r\n');
  });

  it('returns one edit per changed line, never removing lines', () => {
    const edits = formatEdits('<Files a>\nRequire all denied\n    Header set X 1\n</Files>', SPACES);
    expect(edits).toEqual([{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 18 } }, newText: '    Require all denied' }]);
  });
});
