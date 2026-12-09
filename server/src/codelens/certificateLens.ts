import { pathToFileURL } from 'url';
import { CodeLens } from 'vscode-languageserver-types';
import { daysLeft, validToDate } from '../certificates/analysis';
import { CertificateLoader } from '../certificates/certificateLoader';
import { ApacheDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { PathResolver } from '../navigation/pathResolver';
import { isLocalFileReference } from '../validation/rules/missingCertificateRule';

/** Client command that hands a certificate file to the CertView extension. */
export const OPEN_IN_CERTVIEW_COMMAND = 'apache.openInCertView';

const CERTIFICATE_DIRECTIVES = new Set([
  'sslcertificatefile',
  'sslcertificatechainfile',
  'sslcacertificatefile',
  'sslproxycacertificatefile',
  'sslproxymachinecertificatefile',
]);

/**
 * "Open in CertView" above SSLCertificateFile and the other certificate directives whose file exists locally,
 * with the expiry of readable certificates. The client drops these lenses when
 * CertView is not installed.
 */
export function provideCertificateLenses(
  document: ApacheDocument,
  paths: PathResolver | undefined,
  loader?: CertificateLoader,
  now: Date = new Date()
): CodeLens[] {
  if (!paths) return [];
  const lenses: CodeLens[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (!CERTIFICATE_DIRECTIVES.has(directive.key) || directive.args.length !== 1) continue;
    const argument = directive.args[0];
    if (!isLocalFileReference(argument.value)) continue;
    const [file] = paths.resolve(argument.value);
    if (!file) continue;
    lenses.push({
      range: directive.nameToken.range,
      command: {
        title: `$(shield) Open in CertView${isServedCertificate(directive.key) ? expiryNote(loader, argument.value, now) : ''}`,
        command: OPEN_IN_CERTVIEW_COMMAND,
        arguments: [pathToFileURL(file).toString()],
      },
    });
  }
  return lenses;
}

/** CA bundles hold many unrelated certificates; only a served certificate has one expiry. */
function isServedCertificate(key: string): boolean {
  return key === 'sslcertificatefile';
}

function expiryNote(loader: CertificateLoader | undefined, reference: string, now: Date): string {
  const leaf = loader?.certificates(reference)?.certificates[0];
  if (!leaf) return '';
  const days = daysLeft(leaf, now);
  if (validToDate(leaf).getTime() <= now.getTime()) return ' · expired';
  return days === 0 ? ' · expires today' : ` · expires in ${days} day${days === 1 ? '' : 's'}`;
}
