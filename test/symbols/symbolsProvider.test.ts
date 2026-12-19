import { FoldingRangeKind, SymbolKind } from 'vscode-languageserver-types';
import { provideFoldingRanges } from '../../server/src/folding/foldingProvider';
import { parseApache } from '../../server/src/parser/parser';
import { provideSymbols } from '../../server/src/symbols/symbolsProvider';

const VHOSTS = [
  '<VirtualHost *:80>',
  '    ServerName example.com',
  '    ServerAlias www.example.com',
  '    DocumentRoot /var/www/example',
  '    <Directory /var/www/example>',
  '        Require all granted',
  '    </Directory>',
  '</VirtualHost>',
  '# one',
  '# two',
  '<VirtualHost *:443>',
  '    SSLEngine on',
  '</VirtualHost>',
].join('\n');

describe('document symbols', () => {
  it('lists virtual hosts by ServerName with aliases, root and TLS', () => {
    const [http, https] = provideSymbols(parseApache(VHOSTS, 'u'));
    expect(http).toMatchObject({ name: 'example.com (*:80)', detail: 'alias www.example.com · /var/www/example', kind: SymbolKind.Class });
    expect(http.children!.map((s) => s.name)).toEqual(['<Directory /var/www/example>']);
    expect(https).toMatchObject({ name: '<VirtualHost *:443>', detail: 'TLS' });
  });

  it('labels other sections', () => {
    const [module] = provideSymbols(parseApache('<IfModule mod_ssl.c>\n<Location "/a b">\n</Location>\n</IfModule>', 'u'));
    expect(module).toMatchObject({ name: '<IfModule mod_ssl.c>', kind: SymbolKind.Namespace });
    expect(module.children![0]).toMatchObject({ name: '<Location "/a b">', kind: SymbolKind.Method });
  });
});

describe('folding', () => {
  it('folds sections and comment runs', () => {
    expect(provideFoldingRanges(parseApache(VHOSTS, 'u'))).toEqual([
      { startLine: 0, endLine: 6 },
      { startLine: 4, endLine: 5 },
      { startLine: 10, endLine: 11 },
      { startLine: 8, endLine: 9, kind: FoldingRangeKind.Comment },
    ]);
  });

  it('folds nested # region / # endregion markers next to sections', () => {
    const text = [
      '# region virtual hosts',
      '<VirtualHost *:80>',
      '    #region inner',
      '    ServerName example.com',
      '    # endregion',
      '</VirtualHost>',
      '#endregion',
      '# endregion stray',
      '# region unclosed',
    ].join('\n');
    expect(provideFoldingRanges(parseApache(text, 'u'))).toEqual(
      expect.arrayContaining([
        { startLine: 1, endLine: 4 },
        { startLine: 2, endLine: 4, kind: FoldingRangeKind.Region },
        { startLine: 0, endLine: 6, kind: FoldingRangeKind.Region },
      ]),
    );
    expect(provideFoldingRanges(parseApache(text, 'u')).filter((r) => r.kind === FoldingRangeKind.Region)).toHaveLength(2);
  });
});
