import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_LINT_OPTIONS } from '../../server/src/validation/rules/shared';
import { codes, describe_, FIXTURES, lintFixture } from '../helpers/lint';

function filesUnder(relative: string): string[] {
  return fs.readdirSync(path.join(FIXTURES, relative), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(FIXTURES, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

/**
 * Every file here is accepted by Apache httpd:
 * - stock/debian, stock/ubuntu, stock/rhel: /etc/apache2 of debian:stable and ubuntu:24.04 (apache2 with
 *   ssl, rewrite and headers enabled) and /etc/httpd of rockylinux:9 (httpd, mod_ssl); `apachectl -t` passes.
 * - stock/httpd: conf/ of the official httpd:2.4 image.
 * - htaccess/*: WordPress, Laravel, CodeIgniter 4, Symfony apache-pack and h5bp server-configs-apache,
 *   each served with "AllowOverride All" by httpd:2.4 (200, nothing in the error log).
 * - kitchen-sink.conf: passes `httpd -t` on httpd:2.4.
 * See docs/development.md for the containers that check them. The linter must stay silent on them
 * (TLS lint aside, which reports the distributions' TLS defaults on purpose).
 */
const VALID = [...filesUnder('stock'), ...filesUnder('htaccess'), 'kitchen-sink.conf'].filter((file) => file !== 'stock/httpd/extra/httpd-default.conf');

describe('real-world configs produce no diagnostics', () => {
  it('covers the stock configs of three distributions and five frameworks', () => {
    expect(VALID.length).toBeGreaterThan(250);
  });

  it.each(VALID)('%s', (fixture) => {
    expect(describe_(lintFixture(fixture, { missingCertificates: false, tls: { ...DEFAULT_LINT_OPTIONS.tls, enabled: false } }))).toEqual([]);
  });
});

describe('stock configs and the opt-in lints', () => {
  it('reports the explicit ServerTokens Full of the upstream httpd-default.conf', () => {
    expect(codes(lintFixture('stock/httpd/extra/httpd-default.conf', { missingCertificates: false }))).toEqual(['sec-server-tokens']);
  });

  it('reports the TLS defaults of the distributions against the Mozilla profile', () => {
    expect(codes(lintFixture('stock/debian/mods-available/ssl.conf'))).toEqual(['tls-cipher-not-in-profile']);
    expect(codes(lintFixture('stock/debian/sites-available/default-ssl.conf', { missingCertificates: false }))).toEqual(['tls-hsts-missing']);
    expect(codes(lintFixture('stock/httpd/extra/httpd-ssl.conf', { missingCertificates: false }))).toEqual([
      'tls-weak-cipher',
      'tls-cipher-not-in-profile',
      'tls-prefer-server-ciphers',
      'tls-weak-protocol',
      'tls-hsts-missing',
    ]);
  });
});
