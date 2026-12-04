import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule } from './shared';

/** Directives (lowercase) whose single argument is a certificate, key or CA bundle on disk. */
export const CERTIFICATE_FILE_DIRECTIVES: ReadonlySet<string> = new Set([
  'sslcertificatefile',
  'sslcertificatekeyfile',
  'sslcertificatechainfile',
  'sslcacertificatefile',
  'sslproxycacertificatefile',
  'sslproxymachinecertificatefile',
  'sslproxymachinecertificatechainfile',
]);

/** Values that are not filesystem paths: variables, PKCS#11 URIs and engine keys. */
export function isLocalFileReference(value: string): boolean {
  return value.length > 0 && !value.includes('${') && !/^(?:pkcs11|engine|store|data):/i.test(value);
}

/** Information diagnostic for certificate files that cannot be found locally. */
export const missingCertificateRule: Rule = ({ document, options, paths }) => {
  if (!options.missingCertificates || !paths) return [];
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (!CERTIFICATE_FILE_DIRECTIVES.has(directive.key) || directive.args.length !== 1) continue;
    const file = directive.args[0];
    if (!isLocalFileReference(file.value) || paths.resolve(file.value).length > 0) continue;
    diagnostics.push(
      diagnostic(
        file.range,
        `File not found: ${file.value}. Searched next to the config and in the workspace. Turn off "apache.validate.missingCertificates" if it exists only on the server.`,
        Codes.missingCertificate,
        DiagnosticSeverity.Information
      )
    );
  }
  return diagnostics;
};
