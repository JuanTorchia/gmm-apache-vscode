/** `apache.certificates.*` settings. */
export interface CertificateOptions {
  readonly diagnostics: boolean;
  readonly expiryWarningDays: number;
  readonly allowOutsideWorkspace: boolean;
}

export const DEFAULT_CERTIFICATE_OPTIONS: CertificateOptions = {
  diagnostics: true,
  expiryWarningDays: 30,
  allowOutsideWorkspace: false,
};
