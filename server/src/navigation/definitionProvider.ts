import { pathToFileURL } from 'url';
import { Location, Position } from 'vscode-languageserver-types';
import { ApacheDocument, Directive } from '../parser/ast';
import { contains, directiveAt } from '../parser/parser';
import { PathResolver } from './pathResolver';

const INCLUDE_DIRECTIVES = new Set(['include', 'includeoptional']);

/** The path of an `Include` / `IncludeOptional`, or undefined for any other directive. */
export function includePatternOf(directive: Directive): string | undefined {
  if (!INCLUDE_DIRECTIVES.has(directive.key) || directive.args.length !== 1) return undefined;
  const value = directive.args[0].value;
  return value.includes('${') ? undefined : value;
}

/** Go to definition on `Include` / `IncludeOptional`: every file the path, directory or wildcard matches. */
export function provideDefinition(document: ApacheDocument, position: Position, paths: PathResolver | undefined): Location[] {
  const directive = directiveAt(document.directives, position.line, position.character);
  const argument = directive?.args.find((arg) => contains(arg.range, position.line, position.character));
  if (!directive || !argument) return [];
  const include = includePatternOf(directive);
  if (include === undefined) return [];
  return (paths?.resolve(include) ?? []).map((file) => ({
    uri: pathToFileURL(file).toString(),
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  }));
}
