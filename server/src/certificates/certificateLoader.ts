import { X509Certificate } from 'crypto';
import { PathResolver } from '../navigation/pathResolver';
import { readReferencedFile } from '../navigation/workspaceFiles';
import { isLocalFileReference } from '../validation/rules/missingCertificateRule';
import { parseCertificates, parsePrivateKey, PrivateKeyInfo } from './certificateFile';
import { CertificateOptions } from './options';

export interface LoadedCertificates {
  readonly file: string;
  readonly certificates: readonly X509Certificate[];
}

/**
 * Reads certificate and key files referenced by a config. Files outside the
 * workspace are never read unless `allowOutsideWorkspace` is set; anything that
 * cannot be resolved, read or parsed yields undefined so callers stay silent.
 */
export class CertificateLoader {
  constructor(
    private readonly paths: PathResolver,
    private readonly options: Pick<CertificateOptions, 'allowOutsideWorkspace'>
  ) {}

  certificates(reference: string): LoadedCertificates | undefined {
    const read = this.read(reference);
    if (!read) return undefined;
    const certificates = parseCertificates(read.text);
    return certificates.length > 0 ? { file: read.file, certificates } : undefined;
  }

  privateKey(reference: string): PrivateKeyInfo | undefined {
    const read = this.read(reference);
    return read ? parsePrivateKey(read.text) : undefined;
  }

  /** Raw text of a referenced file, for keys stored next to the certificate. */
  text(reference: string): string | undefined {
    return this.read(reference)?.text;
  }

  private read(reference: string): { file: string; text: string } | undefined {
    if (!isLocalFileReference(reference)) return undefined;
    const [file] = this.paths.resolve(reference);
    if (!file) return undefined;
    const text = readReferencedFile(file, this.paths.workspaceRoots, this.options.allowOutsideWorkspace);
    return text === undefined ? undefined : { file, text };
  }
}
