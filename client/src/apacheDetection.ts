/** Lines inspected when deciding whether an ambiguous file is an Apache configuration. */
export const DETECTION_LINE_LIMIT = 200;

/** Apache sections and directives no other common config format starts a line with. */
const APACHE_LINE =
  /^\s*(?:<\/?(?:VirtualHost|Directory|DirectoryMatch|Location|LocationMatch|Files|FilesMatch|IfModule|IfDefine|IfVersion|Proxy|RequireAll|RequireAny)\b|(?:ServerName|ServerAlias|DocumentRoot|DirectoryIndex|RewriteEngine|RewriteRule|RewriteCond|LoadModule|ErrorLog|CustomLog|AllowOverride|ProxyPass|ProxyPassReverse|SSLEngine|SSLCertificateFile|Header|Require)\s)/;

/** Languages a document may have before detection switches it: generic ones and nginx (shared folder names). */
const SWITCHABLE_LANGUAGES = new Set(['plaintext', 'ini', 'properties', 'nginx']);

/** Folders and names that hold Apache files but also files of other servers. */
const CANDIDATE_PATH = /(?:[\\/](?:sites-available|sites-enabled|conf-available|conf-enabled|conf\.d|conf\.modules\.d|mods-available|mods-enabled|vhosts?\.d)[\\/][^\\/]+|\.conf|\.vhost)$/i;

/**
 * Whether a document looks like an Apache configuration: at least two lines
 * that start with an Apache section tag or a directive nginx and the ini formats
 * never use (nginx directives are lowercase and end with `;`).
 * @param text Full document text.
 */
export function looksLikeApacheConfig(text: string): boolean {
  let hits = 0;
  for (const line of text.split(/\r?\n/, DETECTION_LINE_LIMIT)) {
    if (APACHE_LINE.test(line) && !/;\s*$/.test(line) && ++hits >= 2) return true;
  }
  return false;
}

/**
 * Whether a document may be switched to Apache by content detection.
 * @param doc Language, file name and URI scheme of the document.
 */
export function isDetectionCandidate(doc: { languageId: string; fileName: string; uriScheme: string }): boolean {
  return doc.uriScheme === 'file' && SWITCHABLE_LANGUAGES.has(doc.languageId) && CANDIDATE_PATH.test(doc.fileName);
}
