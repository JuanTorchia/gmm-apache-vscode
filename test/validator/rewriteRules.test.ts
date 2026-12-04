import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { regexError } from '../../server/src/rewrite/regex';
import { splitFlags } from '../../server/src/rewrite/flags';
import { codes, describe_, lint } from '../helpers/lint';

const quiet = { missingCertificates: false };
const vhost = (body: string): ReturnType<typeof lint> => lint(`<VirtualHost *:80>\nRewriteEngine On\n${body}\n</VirtualHost>`, quiet, '/etc/apache2/sites-available/a.conf', undefined, []);
const htaccess = (body: string): ReturnType<typeof lint> => lint(`RewriteEngine On\n${body}`, quiet, '/var/www/.htaccess', undefined, []);

describe('RewriteRule and RewriteCond', () => {
  it('accepts common rules', () => {
    const body = [
      'RewriteCond %{HTTPS} off [NC]',
      'RewriteCond %{HTTP_HOST} ^(?:www\\.)?(.+)$ [NC,OR]',
      'RewriteCond %{REQUEST_FILENAME} !-f',
      'RewriteCond %{REQUEST_FILENAME} -d',
      'RewriteCond %{QUERY_STRING} =""',
      'RewriteCond expr "%{HTTP_HOST} == \'a\'"',
      'RewriteCond %{TIME_HOUR} -lt12',
      'RewriteRule ^/?(.*)$ https://%1/$1 [R=301,L,NE,QSA,E=X:1,CO=a:b:.c,B,BNP,END]',
      'RewriteRule "^/old path$" "/new path" [redirect=permanent,last]',
      'RewriteRule ^ - [F]',
    ].join('\n');
    expect(describe_(vhost(body))).toEqual([]);
  });

  it('reports unknown flags, bad delimiters and invalid status codes like apachectl -t', () => {
    const diagnostics = vhost('RewriteRule ^a$ /b [L,X]\nRewriteRule ^a$ /b L\nRewriteRule ^a$ /b [R=999]\nRewriteCond %{HTTPS} off [NC,L]\nRewriteRule ^ - [BNE]');
    expect(describe_(diagnostics)).toEqual([
      "3:23 [rewrite-flag] RewriteRule: unknown flag 'X'. Known flags: B, BCTLS, BNE, BNP, C, CO, DPI, E, END, F, G, H, L, N, NC, NE, NS, P, PT, QSA, QSD, QSL, R, S, T, UnsafeAllow3F, UnsafePrefixStat, UNC.",
      '4:20 [rewrite-flag] RewriteRule: bad flag delimiters. Flags are written in square brackets, e.g. [L] or [R=301,L].',
      "5:21 [rewrite-flag] RewriteRule: invalid HTTP response code '999' for flag 'R'.",
      "6:30 [rewrite-flag] RewriteCond: unknown flag 'L'. Known flags: NC, OR, NV.",
      "7:18 [rewrite-flag] RewriteRule: flag 'BNE' wants a list of characters (i.e. [BNE=...]).",
    ]);
  });

  it('reports bad argument lines', () => {
    expect(codes(vhost('RewriteRule ^a$'))).toEqual(['argument-count']);
    expect(vhost('RewriteRule ^a b c [L] x')[0].message).toContain('Quote arguments that contain spaces');
  });

  it('reports patterns that do not compile', () => {
    const [d] = vhost('RewriteRule ^(a$ /b');
    expect(d).toMatchObject({ code: 'rewrite-regex', severity: DiagnosticSeverity.Error });
    expect(d.message).toBe('RewriteRule: cannot compile regular expression: Unterminated group.');
    expect(codes(vhost('RewriteCond %{HTTP_HOST} *bad\nRewriteRule ^ -'))).toEqual(['rewrite-regex']);
  });

  it('leaves PCRE-only syntax and condition tests alone', () => {
    expect(regexError('(?i)^a$')).toBeUndefined();
    expect(regexError('^a++$')).toBeUndefined();
    expect(regexError('\\Aabc\\z')).toBeUndefined();
    expect(regexError('[z-a]')).toBeDefined();
    expect(vhost('RewriteCond %{REQUEST_URI} <abc\nRewriteCond %{X} >=5\nRewriteRule ^ -')).toEqual([]);
  });

  it('warns about ^/ patterns in per-directory context only', () => {
    const [d] = htaccess('RewriteRule ^/old$ /new [L]');
    expect(d).toMatchObject({ code: 'rewrite-leading-slash', severity: DiagnosticSeverity.Warning });
    expect(htaccess('RewriteRule ^/?old$ /new [L]')).toEqual([]);
    expect(vhost('RewriteRule ^/old$ /new [L]')).toEqual([]);
    expect(codes(vhost('<Directory /var/www>\nRewriteRule ^/old$ /new\n</Directory>'))).toEqual(['rewrite-leading-slash']);
  });

  it('warns about conditions that no rule follows', () => {
    expect(codes(htaccess('RewriteCond %{HTTPS} off'))).toEqual(['rewrite-dangling-cond']);
    expect(htaccess('<IfModule mod_rewrite.c>\nRewriteCond %{HTTPS} off\n</IfModule>\nRewriteRule ^ - [F]')).toEqual([]);
    expect(vhost('RewriteCond %{HTTPS} off\nInclude other.conf')).toEqual([]);
  });

  it('splits flags with their offsets', () => {
    expect(splitFlags('[R=301, L]')).toEqual([
      { key: 'R', value: '301', offset: 1, length: 5 },
      { key: 'L', offset: 8, length: 1 },
    ]);
    expect(splitFlags('L')).toBeUndefined();
  });
});
