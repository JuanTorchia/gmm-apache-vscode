import * as fs from 'fs';
import { checkCipherList, ciphersuitesNotInProfile, enabledCipherEntries } from '../../server/src/validation/tls/ciphers';
import { dhParamBitsFromName, dhParamBitsFromPem } from '../../server/src/validation/tls/dhparam';
import { getTlsProfile } from '../../server/src/validation/tls/profiles';
import { fixturePath } from '../helpers/lint';

describe('cipher strings', () => {
  it('keeps only the entries that enable ciphers', () => {
    expect(enabledCipherEntries('HIGH:!aNULL:-MD5:+RSA:@SECLEVEL=1, ECDHE+AESGCM  DEFAULT')).toEqual(['HIGH', 'ECDHE+AESGCM', 'DEFAULT']);
  });

  it('accepts the whole intermediate profile', () => {
    const profile = getTlsProfile('intermediate');
    expect(checkCipherList(profile.ciphers.join(':'), profile.ciphers)).toEqual({ weak: [], notInProfile: [] });
    expect(ciphersuitesNotInProfile(profile.ciphersuites.join(':'), profile.ciphersuites)).toEqual([]);
  });

  it('flags weak keywords and suites but not SHA-2 CBC or TLS 1.3 names', () => {
    const { weak, notInProfile } = checkCipherList('ALL:LOW:SHA1:ADH-AES128-SHA256:ECDHE-RSA-AES128-SHA256:TLS_AES_128_GCM_SHA256', ['X']);
    expect(weak.map((w) => w.cipher)).toEqual(['ALL', 'LOW', 'SHA1', 'ADH-AES128-SHA256']);
    expect(notInProfile).toEqual(['ECDHE-RSA-AES128-SHA256']);
  });
});

describe('DH parameters', () => {
  it('reads the prime size of PKCS#3 and X9.42 parameters', () => {
    expect(dhParamBitsFromPem(fs.readFileSync(fixturePath('tls/dh-weak.pem'), 'utf8'))).toBe(1024);
    expect(dhParamBitsFromPem(fs.readFileSync(fixturePath('tls/ffdhe2048.pem'), 'utf8'))).toBe(2048);
    expect(dhParamBitsFromPem(fs.readFileSync(fixturePath('tls/x942-2048.pem'), 'utf8'))).toBe(2048);
  });

  it('gives up on anything else', () => {
    expect(dhParamBitsFromPem('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')).toBeUndefined();
    expect(dhParamBitsFromPem('-----BEGIN DH PARAMETERS-----\nMAA=\n-----END DH PARAMETERS-----')).toBeUndefined();
    expect(dhParamBitsFromPem('-----BEGIN DH PARAMETERS-----\nBAA=\n-----END DH PARAMETERS-----')).toBeUndefined();
  });

  it('reads sizes from conventional file names', () => {
    expect(dhParamBitsFromName('/etc/ssl/dhparam1024.pem')).toBe(1024);
    expect(dhParamBitsFromName('dh-4096.pem')).toBe(4096);
    expect(dhParamBitsFromName('ffdhe2048.txt')).toBe(2048);
    expect(dhParamBitsFromName('ssl-dhparams.pem')).toBeUndefined();
  });
});
