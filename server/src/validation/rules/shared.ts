import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { Catalog } from '../../catalog/catalog';
import { ContextResolver } from '../../catalog/context';
import { ApacheDocument } from '../../parser/ast';
import { PathResolver } from '../../navigation/pathResolver';
import { TlsProfileName } from '../tls/profiles';
import { CertificateOptions, DEFAULT_CERTIFICATE_OPTIONS } from '../../certificates/options';

export const DIAGNOSTIC_SOURCE = 'apache';

/** Per-rule switches, read from `apache.validate.*`. */
export interface LintOptions {
  readonly unknownDirectives: boolean;
  readonly ignoredDirectives: readonly string[];
  readonly missingCertificates: boolean;
  /** `apache.htaccess.allowOverride`: the AllowOverride classes assumed for `.htaccess` files. */
  readonly allowOverride: readonly string[];
  readonly tls: TlsLintOptions;
  readonly security: SecurityLintOptions;
  readonly certificates: CertificateOptions;
}

/** `apache.tls.*`: the Mozilla TLS lint (docs/tls-lint.md). */
export interface TlsLintOptions {
  readonly enabled: boolean;
  readonly profile: TlsProfileName;
  readonly disabledRules: readonly string[];
}

/** `apache.security.lint.*`: static security checks (docs/security-lint.md). */
export interface SecurityLintOptions {
  readonly enabled: boolean;
  readonly disabledRules: readonly string[];
}

export const DEFAULT_LINT_OPTIONS: LintOptions = {
  unknownDirectives: true,
  ignoredDirectives: [],
  missingCertificates: true,
  allowOverride: ['All'],
  tls: { enabled: true, profile: 'intermediate', disabledRules: [] },
  security: { enabled: true, disabledRules: [] },
  certificates: DEFAULT_CERTIFICATE_OPTIONS,
};

export interface RuleContext {
  readonly document: ApacheDocument;
  readonly catalog: Catalog;
  readonly contexts: ContextResolver;
  readonly options: LintOptions;
  /** Undefined for documents that are not on disk. */
  readonly paths?: PathResolver;
  /** Reference time for certificate expiry. */
  readonly now: Date;
}

/** A validation rule: inspects the whole document and reports diagnostics. */
export type Rule = (context: RuleContext) => Diagnostic[];

/** Stable diagnostic codes, used by tests and quick fixes. */
export const Codes = {
  syntax: 'syntax',
  unknownDirective: 'unknown-directive',
  fcgidLegacyName: 'fcgid-legacy-name',
  notAllowedHere: 'not-allowed-here',
  overrideNotAllowed: 'override-not-allowed',
  argumentCount: 'argument-count',
  invalidFlag: 'invalid-flag-value',
  wrongSectionSyntax: 'section-syntax',
  rewriteFlag: 'rewrite-flag',
  rewriteRegex: 'rewrite-regex',
  rewriteLeadingSlash: 'rewrite-leading-slash',
  rewriteDanglingCond: 'rewrite-dangling-cond',
  missingCertificate: 'missing-certificate',
  tlsWeakProtocol: 'tls-weak-protocol',
  tlsProtocolNotInProfile: 'tls-protocol-not-in-profile',
  tlsWeakCipher: 'tls-weak-cipher',
  tlsCipherNotInProfile: 'tls-cipher-not-in-profile',
  tlsHstsMissing: 'tls-hsts-missing',
  tlsHstsShortMaxAge: 'tls-hsts-short-max-age',
  tlsPreferServerCiphers: 'tls-prefer-server-ciphers',
  tlsWeakDhparam: 'tls-weak-dhparam',
  tlsSessionTickets: 'tls-session-tickets',
  tlsCompression: 'tls-compression',
  tlsInsecureRenegotiation: 'tls-insecure-renegotiation',
  secOptionsIndexes: 'sec-options-indexes',
  secServerTokens: 'sec-server-tokens',
  secServerSignature: 'sec-server-signature',
  secTraceEnable: 'sec-trace-enable',
  secRootDirectoryGranted: 'sec-root-directory-granted',
  secOpenProxy: 'sec-open-proxy',
  secStatusPublic: 'sec-status-public',
  certExpired: 'cert-expired',
  certExpiring: 'cert-expiring',
  certKeyMismatch: 'cert-key-mismatch',
  certKeyUnverifiable: 'cert-key-unverifiable',
  certNameMismatch: 'cert-name-mismatch',
  certChainOrder: 'cert-chain-order',
  certChainIncomplete: 'cert-chain-incomplete',
} as const;

/** Every TLS lint rule ID, in the order of docs/tls-lint.md. */
export const TLS_RULE_IDS: readonly string[] = Object.entries(Codes)
  .filter(([key]) => key.startsWith('tls'))
  .map(([, code]) => code);

/** Every security lint rule ID, in the order of docs/security-lint.md. */
export const SECURITY_RULE_IDS: readonly string[] = Object.entries(Codes)
  .filter(([key]) => key.startsWith('sec'))
  .map(([, code]) => code);

/** A text replacement offered as a quick fix, carried in `Diagnostic.data`. */
export interface QuickFix {
  readonly title: string;
  readonly range: Range;
  readonly newText: string;
}

export function isQuickFix(value: unknown): value is QuickFix {
  if (typeof value !== 'object' || value === null) return false;
  const fix = value as Partial<QuickFix>;
  return typeof fix.title === 'string' && typeof fix.newText === 'string' && typeof fix.range === 'object';
}

export function diagnostic(
  range: Range,
  message: string,
  code: string,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): Diagnostic {
  return { range, message, code, severity, source: DIAGNOSTIC_SOURCE };
}

export function withQuickFix(target: Diagnostic, fix: QuickFix): Diagnostic {
  return { ...target, data: fix };
}
