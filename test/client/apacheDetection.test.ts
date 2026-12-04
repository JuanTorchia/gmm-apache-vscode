import { isDetectionCandidate, looksLikeApacheConfig } from '../../client/src/apacheDetection';

describe('Apache content detection', () => {
  it('recognizes Apache sections and directives', () => {
    expect(looksLikeApacheConfig('<VirtualHost *:80>\n    ServerName example.com\n</VirtualHost>\n')).toBe(true);
    expect(looksLikeApacheConfig('# comment\nRewriteEngine On\nRewriteRule ^ index.php [L]\n')).toBe(true);
  });

  it('does not take nginx or ini files for Apache', () => {
    expect(looksLikeApacheConfig('server {\n    listen 80;\n    server_name example.com;\n}\n')).toBe(false);
    expect(looksLikeApacheConfig('[section]\nkey = value\n')).toBe(false);
    expect(looksLikeApacheConfig('ServerName a\n')).toBe(false);
  });

  it('only switches files in shared folders from generic languages or nginx', () => {
    const doc = (languageId: string, fileName: string, uriScheme = 'file') => ({ languageId, fileName, uriScheme });
    expect(isDetectionCandidate(doc('nginx', '/etc/x/sites-available/default'))).toBe(true);
    expect(isDetectionCandidate(doc('plaintext', '/srv/conf.d/site.conf'))).toBe(true);
    expect(isDetectionCandidate(doc('plaintext', 'C:\\srv\\vhosts.d\\site'))).toBe(true);
    expect(isDetectionCandidate(doc('yaml', '/srv/conf.d/site.conf'))).toBe(false);
    expect(isDetectionCandidate(doc('plaintext', '/srv/notes.txt'))).toBe(false);
    expect(isDetectionCandidate(doc('plaintext', '/srv/conf.d/site.conf', 'untitled'))).toBe(false);
  });
});
