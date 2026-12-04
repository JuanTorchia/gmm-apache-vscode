import { getCatalog } from '../../server/src/catalog/catalog';
import { provideHover } from '../../server/src/hover/hoverProvider';
import { parseApache } from '../../server/src/parser/parser';

const hoverText = (text: string, line: number, character: number, uri = 'file:///etc/apache2/apache2.conf'): string | undefined => {
  const hover = provideHover(parseApache(text, uri), getCatalog(), { line, character });
  return hover ? (hover.contents as { value: string }).value : undefined;
};

describe('hover', () => {
  it('shows syntax, summary, default, context, module link and docs', () => {
    const value = hoverText('<VirtualHost *:80>\n  DocumentRoot /var/www\n</VirtualHost>', 1, 4)!;
    expect(value).toContain('```apache\nDocumentRoot directory-path\n```');
    expect(value).toContain('**Default:** `DocumentRoot "/usr/local/apache/htdocs"`');
    expect(value).toContain('**Context:** server config, virtual host');
    expect(value).toContain('[core](https://httpd.apache.org/docs/2.4/mod/core.html#documentroot) · Core');
  });

  it('is case-insensitive and documents sections', () => {
    expect(hoverText('documentroot /var/www', 0, 3)).toContain('DocumentRoot directory-path');
    expect(hoverText('<Directory /var/www>\n</Directory>', 0, 3)).toContain('<Directory directory-path>');
  });

  it('shows the AllowOverride class in .htaccess files', () => {
    expect(hoverText('RewriteEngine On', 0, 3, 'file:///var/www/.htaccess')).toContain('**Override:** FileInfo (needed in AllowOverride for this .htaccess)');
  });

  it('documents mod_rewrite flags', () => {
    const value = hoverText('RewriteRule ^old$ /new [R=301,L]', 0, 25)!;
    expect(value).toContain('**[R=code]**');
    expect(value).toContain('external redirect');
    expect(hoverText('RewriteRule ^old$ /new [R=301,L]', 0, 31)).toContain('**[L]**');
    expect(hoverText('RewriteCond %{HTTPS} off [NC,OR]', 0, 29)).toContain('logical OR');
  });

  it('returns null on arguments and unknown directives', () => {
    expect(hoverText('KeepAlive On', 0, 11)).toBeUndefined();
    expect(hoverText('FooBar on', 0, 2)).toBeUndefined();
  });
});
