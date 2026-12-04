import { getCatalog, syntaxChoices } from '../../server/src/catalog/catalog';
import { allowedInContext, ContextResolver } from '../../server/src/catalog/context';
import { parseApache, walkDirectives } from '../../server/src/parser/parser';

describe('catalog', () => {
  const catalog = getCatalog();

  it('covers the directives of httpd and its official modules', () => {
    const names = [...catalog.all()].length;
    expect(names).toBeGreaterThan(700);
    for (const name of ['ServerName', 'RewriteRule', 'SSLProtocol', 'Header', 'ProxyPass', 'VirtualHost', 'IfModule', 'Require', 'H2Push', 'MDomain']) {
      expect(catalog.has(name)).toBe(true);
    }
  });

  it('looks names up without regard to case', () => {
    expect(catalog.get('documentroot')[0].name).toBe('DocumentRoot');
    expect(catalog.get('DOCUMENTROOT')).toHaveLength(1);
  });

  it('carries contexts, overrides, arity and flags', () => {
    const [rewrite] = catalog.get('RewriteEngine');
    expect(rewrite).toMatchObject({ module: 'mod_rewrite', contexts: ['server config', 'virtual host', 'directory', '.htaccess'], overrides: ['FileInfo'], flag: true, arity: { min: 1, max: 1 } });
    expect(catalog.get('AddType')[0].arity).toEqual({ min: 2 });
    expect(catalog.get('Options')[0].arity).toBeUndefined();
    expect(catalog.get('VirtualHost')[0].section).toBe(true);
  });

  it('extracts keyword choices from the documented syntax', () => {
    expect(syntaxChoices('ServerTokens Major|Minor|Min[imal]|Prod[uctOnly]|OS|Full', 'ServerTokens')).toEqual(['Major', 'Minor', 'Minimal', 'ProductOnly', 'OS', 'Full']);
    expect(syntaxChoices('TraceEnable [on|off|extended]', 'TraceEnable')).toEqual(['on', 'off', 'extended']);
    expect(syntaxChoices('DocumentRoot directory-path', 'DocumentRoot')).toBeUndefined();
    expect(syntaxChoices('LimitRequestBody bytes[B|K|M|G]', 'LimitRequestBody')).toBeUndefined();
    expect(catalog.get('KeepAlive')[0].choices).toEqual(['On', 'Off']);
  });

  it('knows official modules referenced by <IfModule>', () => {
    for (const reference of ['mod_rewrite.c', 'rewrite_module', '!mod_ssl.c', 'mod_status.c', 'mpm_event_module', 'headers_module']) {
      expect(catalog.isOfficialModule(reference)).toBe(true);
    }
    expect(catalog.isOfficialModule('mod_security2.c')).toBe(false);
  });
});

describe('contexts', () => {
  const catalog = getCatalog();
  const contextsOf = (text: string, uri = 'file:///etc/apache2/apache2.conf'): string[] => {
    const document = parseApache(text, uri);
    const resolver = new ContextResolver(catalog, document);
    return [...walkDirectives(document.directives)].filter((d) => !d.block).map((d) => `${d.name}:${resolver.contextOf(d).names.join('+') || '?'}`);
  };

  it('maps sections to the docs vocabulary and looks through conditionals', () => {
    const text = 'Listen 80\n<VirtualHost *:80>\nServerName a\n<IfModule mod_dir.c>\nDirectoryIndex index.html\n</IfModule>\n<Location />\nRequire all granted\n</Location>\n<Proxy "*">\nProxySet timeout=5\n</Proxy>\n</VirtualHost>';
    expect(contextsOf(text)).toEqual([
      'Listen:server config',
      'ServerName:virtual host',
      'DirectoryIndex:virtual host',
      'Require:directory',
      'ProxySet:directory+proxy section',
    ]);
  });

  it('treats files without server-only directives as fragments and .htaccess as .htaccess', () => {
    expect(contextsOf('SSLEngine on', 'file:///etc/apache2/conf-available/ssl.conf')).toEqual(['SSLEngine:?']);
    expect(contextsOf('<Files a>\nRequire all denied\n</Files>', 'file:///srv/.htaccess')).toEqual(['Require:.htaccess']);
  });

  it('skips <Macro> bodies and third-party sections', () => {
    const document = parseApache('<Macro VHost $name>\nServerName $name\n</Macro>\n<Perl>\nfoo\n</Perl>', 'u');
    const resolver = new ContextResolver(catalog, document);
    expect([...walkDirectives(document.directives)].filter((d) => !d.block).map((d) => resolver.contextOf(d).opaque)).toEqual([true, true]);
  });

  it('filters entries by context, accepting anything but .htaccess-only in fragments', () => {
    const entries = catalog.get('Listen');
    expect(allowedInContext(entries, { names: ['virtual host'], opaque: false })).toEqual([]);
    expect(allowedInContext(entries, { names: [], opaque: false })).toHaveLength(1);
  });
});
