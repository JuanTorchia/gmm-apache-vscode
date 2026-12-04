import { pathToFileURL } from 'url';
import { DocumentLink } from 'vscode-languageserver-types';
import { ApacheDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { CERTIFICATE_FILE_DIRECTIVES, isLocalFileReference } from '../validation/rules/missingCertificateRule';
import { includePatternOf } from './definitionProvider';
import { PathResolver } from './pathResolver';

/** Clickable paths: `Include` targets that resolve to one file, and certificate/key files. */
export function provideDocumentLinks(document: ApacheDocument, paths: PathResolver | undefined): DocumentLink[] {
  if (!paths) return [];
  const links: DocumentLink[] = [];
  for (const directive of walkDirectives(document.directives)) {
    const include = includePatternOf(directive);
    if ((include === undefined && !CERTIFICATE_FILE_DIRECTIVES.has(directive.key)) || directive.args.length !== 1) continue;
    const argument = directive.args[0];
    if (!isLocalFileReference(argument.value)) continue;
    const files = paths.resolve(argument.value);
    if (files.length !== 1) continue;
    links.push({ range: argument.range, target: pathToFileURL(files[0]).toString(), tooltip: files[0] });
  }
  return links;
}
