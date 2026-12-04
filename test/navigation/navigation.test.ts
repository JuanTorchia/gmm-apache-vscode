import * as path from 'path';
import { pathToFileURL } from 'url';
import { provideCertificateLenses, OPEN_IN_CERTVIEW_COMMAND } from '../../server/src/codelens/certificateLens';
import { provideDefinition } from '../../server/src/navigation/definitionProvider';
import { provideDocumentLinks } from '../../server/src/navigation/documentLinkProvider';
import { createPathResolver, globToRegExp, PathResolver, uriToPath } from '../../server/src/navigation/pathResolver';
import { parseApache } from '../../server/src/parser/parser';
import { fixturePath, readFixture } from '../helpers/lint';

const WS = fixturePath('workspace');
const DEBIAN = path.join(WS, 'etc/apache2');
const RHEL = path.join(WS, 'etc/httpd');
const rel = (file: string): string => path.relative(WS, file).split(path.sep).join('/');

describe('path resolution', () => {
  const resolver = new PathResolver(path.join(DEBIAN, 'sites-enabled/app.conf'), [WS]);

  it('resolves relative paths against the ServerRoot', () => {
    expect(resolver.prefixDirectory()).toBe(DEBIAN);
    expect(resolver.resolve('ports.conf').map(rel)).toEqual(['etc/apache2/ports.conf']);
    const rhel = new PathResolver(path.join(RHEL, 'conf.d/autoindex.conf'), [WS]);
    expect(rhel.prefixDirectory()).toBe(RHEL);
    expect(new PathResolver(path.join(RHEL, 'conf/httpd.conf'), [WS]).resolve('conf.d/*.conf').map(rel)).toEqual(['etc/httpd/conf.d/autoindex.conf']);
  });

  it('expands wildcards in sorted order and reads every file of a directory', () => {
    expect(resolver.resolve('conf-enabled/*.conf').map(rel)).toEqual(['etc/apache2/conf-enabled/charset.conf', 'etc/apache2/conf-enabled/security.conf']);
    expect(resolver.resolve('conf-enabled/[s]*.conf').map(rel)).toEqual(['etc/apache2/conf-enabled/security.conf']);
    expect(resolver.resolve('sites-enabled/').map(rel)).toEqual(['etc/apache2/sites-enabled/app.conf']);
  });

  it('maps absolute production paths into the workspace', () => {
    expect(resolver.resolve('/etc/apache2/sites-enabled/*.conf').map(rel)).toEqual(['etc/apache2/sites-enabled/app.conf']);
    expect(resolver.resolve('/etc/apache2/conf-enabled/security.conf').map(rel)).toEqual(['etc/apache2/conf-enabled/security.conf']);
  });

  it('prefers the workspace copy over the same path on this machine', () => {
    const posix = (p: string): string => p.replace(/^[a-zA-Z]:/, '').replace(/\\/g, '/');
    const files = ['/etc/apache2/apache2.conf', '/etc/apache2/conf.d/live.conf', '/ws/apache2.conf', '/ws/conf.d/copy.conf'];
    const dirs: Record<string, string[]> = { '/': ['etc', 'ws'], '/etc': ['apache2'], '/etc/apache2': ['conf.d'], '/etc/apache2/conf.d': ['live.conf'], '/ws': ['conf.d'], '/ws/conf.d': ['copy.conf'] };
    const fakeFs = {
      isFile: (p: string) => files.includes(posix(p)),
      isDirectory: (p: string) => posix(p) in dirs,
      list: (p: string) => dirs[posix(p)] ?? [],
    };
    const copy = new PathResolver(path.resolve('/ws/apache2.conf'), [path.resolve('/ws')], fakeFs);
    expect(copy.resolve('/etc/apache2/conf.d/*.conf').map(posix)).toEqual(['/ws/conf.d/copy.conf']);
    const live = new PathResolver(path.resolve('/etc/apache2/apache2.conf'), [], fakeFs);
    expect(live.resolve('/etc/apache2/conf.d/*.conf').map(posix)).toEqual(['/etc/apache2/conf.d/live.conf']);
  });

  it('returns nothing for missing files and bare masks', () => {
    expect(resolver.resolve('missing/*.conf')).toEqual([]);
    expect(resolver.resolve('/nowhere/file.conf')).toEqual([]);
    expect(new PathResolver(path.join(WS, 'x.conf'), [WS]).resolve('/opt/*.conf')).toEqual([]);
  });

  it('converts globs and URIs', () => {
    expect(globToRegExp('*.c[!x]nf').test('a.conf')).toBe(true);
    expect(globToRegExp('a?.conf').test('ab.conf')).toBe(true);
    expect(uriToPath('untitled:1')).toBeUndefined();
    expect(createPathResolver('untitled:1', [])).toBeUndefined();
  });
});

describe('go to definition', () => {
  const file = path.join(DEBIAN, 'apache2.conf');
  const doc = parseApache(readFixture('workspace/etc/apache2/apache2.conf'), pathToFileURL(file).toString());
  const paths = new PathResolver(file, [WS]);

  it('opens every file an Include or IncludeOptional matches', () => {
    expect(provideDefinition(doc, { line: 1, character: 10 }, paths).map((t) => rel(uriToPath(t.uri)!))).toEqual(['etc/apache2/ports.conf']);
    expect(provideDefinition(doc, { line: 2, character: 20 }, paths).map((t) => rel(uriToPath(t.uri)!))).toEqual([
      'etc/apache2/conf-enabled/charset.conf',
      'etc/apache2/conf-enabled/security.conf',
    ]);
  });

  it('returns nothing on directive names, other directives and ${VAR} paths', () => {
    expect(provideDefinition(doc, { line: 1, character: 2 }, paths)).toEqual([]);
    expect(provideDefinition(doc, { line: 0, character: 14 }, paths)).toEqual([]);
    expect(provideDefinition(parseApache('Include ${APACHE_CONFDIR}/x.conf', 'u'), { line: 0, character: 12 }, paths)).toEqual([]);
  });
});

describe('document links and CertView lenses', () => {
  const file = fixturePath('certs/site.conf');
  const doc = parseApache(readFixture('certs/site.conf'), pathToFileURL(file).toString());
  const paths = new PathResolver(file, [fixturePath('.')]);

  it('links certificates and single-file includes', () => {
    expect(provideDocumentLinks(doc, paths).map((l) => path.basename(uriToPath(l.target!)!))).toEqual(['example.pem']);
    const main = parseApache(readFixture('workspace/etc/apache2/apache2.conf'), 'u');
    const includeLinks = provideDocumentLinks(main, new PathResolver(path.join(DEBIAN, 'apache2.conf'), [WS]));
    expect(includeLinks.map((l) => path.basename(uriToPath(l.target!)!))).toEqual(['ports.conf', 'app.conf']);
    expect(provideDocumentLinks(doc, undefined)).toEqual([]);
  });

  it('offers Open in CertView for existing certificates only', () => {
    const lenses = provideCertificateLenses(doc, paths);
    expect(lenses).toHaveLength(1);
    expect(lenses[0]!.command).toMatchObject({ command: OPEN_IN_CERTVIEW_COMMAND, title: '$(shield) Open in CertView' });
    expect(path.basename(uriToPath(lenses[0]!.command!.arguments![0] as string)!)).toBe('example.pem');
    const missing = parseApache('SSLCertificateFile /none.pem\nSSLCertificateFile ${CERT}', pathToFileURL(file).toString());
    expect(provideCertificateLenses(missing, paths)).toEqual([]);
    expect(provideCertificateLenses(doc, undefined)).toEqual([]);
  });
});
