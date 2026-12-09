import { X509Certificate } from 'crypto';
import * as fs from 'fs';
import { chainProblem, daysLeft, sanCovers, serverNameHosts, subjectAltNames, validFromDate, validToDate } from '../../server/src/certificates/analysis';
import { parseCertificates, parsePrivateKey } from '../../server/src/certificates/certificateFile';
import * as path from 'path';
import { writeTestPki } from '../helpers/certificates';

let pki: string;
beforeAll(() => (pki = writeTestPki()));
afterAll(() => fs.rmSync(pki, { recursive: true, force: true }));
const read = (name: string): string => fs.readFileSync(path.join(pki, name), 'utf8');

describe('certificate analysis', () => {
  it('reads validity dates on the Node 22 runtime bundled by minimum VS Code', () => {
    const certificate = {
      validFromDate: new Date(Number.NaN),
      validToDate: new Date(Number.NaN),
      validFrom: 'Jan  1 00:00:00 2026 GMT',
      validTo: 'Jan  1 00:00:00 2027 GMT',
    } as unknown as X509Certificate;

    expect(validFromDate(certificate).toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(validToDate(certificate).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(daysLeft(certificate, new Date('2026-12-31T00:00:00Z'))).toBe(1);
  });

  it('parses SANs, including quoted entries', () => {
    const sans = subjectAltNames({ subjectAltName: 'DNS:A.example.test, DNS:"we, ird.test", IP Address:2001:DB8::1, URI:https://x' } as X509Certificate);
    expect(sans).toEqual({ dns: ['a.example.test', 'we, ird.test'], ip: ['2001:DB8::1'] });
    expect(subjectAltNames({ subjectAltName: undefined } as X509Certificate)).toEqual({ dns: [], ip: [] });
  });

  it('matches single-label wildcards and IPs', () => {
    const sans = { dns: ['*.example.test', 'example.test'], ip: ['192.0.2.1'] };
    expect(sanCovers(sans, 'a.example.test')).toBe(true);
    expect(sanCovers(sans, 'Example.Test.')).toBe(true);
    expect(sanCovers(sans, 'a.b.example.test')).toBe(false);
    expect(sanCovers(sans, '192.0.2.1')).toBe(true);
    expect(sanCovers(sans, '192.0.2.2')).toBe(false);
  });

  it('expands only literal server names', () => {
    expect(serverNameHosts('.example.test')).toEqual(['example.test', '*.example.test']);
    for (const skipped of ['_', '', '~^api', 'www.example.*', '$host', 'localhost', 'intranet']) expect(serverNameHosts(skipped)).toBeUndefined();
  });

  it('finds out-of-order and incomplete chains', () => {
    expect(chainProblem(parseCertificates(read('fullchain.pem')))).toBeUndefined();
    expect(chainProblem(parseCertificates(read('reversed.pem')))?.kind).toBe('order');
    expect(chainProblem(parseCertificates(read('leaf.pem')))?.kind).toBe('incomplete');
    const unrelated = [...parseCertificates(read('leaf.pem')), ...parseCertificates(read('expired-selfsigned.pem'))];
    expect(chainProblem(unrelated)).toMatchObject({ kind: 'incomplete', missingIssuer: 'CN=GMM Test Intermediate CA, O=GMM Test' });
    expect(chainProblem([])).toBeUndefined();
  });

  it('rejects broken PEM and classifies keys', () => {
    expect(parseCertificates('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')).toEqual([]);
    expect(parsePrivateKey(read('encrypted.key'))).toEqual({ kind: 'encrypted' });
    expect(parsePrivateKey(read('leaf.pem'))).toEqual({ kind: 'invalid' });
    expect(parsePrivateKey('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----')).toEqual({ kind: 'invalid' });
    expect(parsePrivateKey('-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n-----END RSA PRIVATE KEY-----')).toEqual({ kind: 'encrypted' });
  });
});
