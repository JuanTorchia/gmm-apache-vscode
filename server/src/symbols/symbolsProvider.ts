import { DocumentSymbol, SymbolKind } from 'vscode-languageserver-types';
import { ApacheDocument, Directive } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

/** Outline: every section, with ServerName, ServerAlias and DocumentRoot next to each virtual host. */
export function provideSymbols(document: ApacheDocument): DocumentSymbol[] {
  return toSymbols(document.directives);
}

function toSymbols(directives: readonly Directive[]): DocumentSymbol[] {
  return directives.filter((directive) => directive.block).map(toSymbol);
}

function toSymbol(directive: Directive): DocumentSymbol {
  const name = label(directive);
  const info = detail(directive);
  return {
    name,
    ...(info ? { detail: info } : {}),
    kind: kindOf(directive.key),
    range: directive.range,
    selectionRange: directive.nameToken.range,
    children: toSymbols(directive.block!.children),
  };
}

function label(directive: Directive): string {
  if (directive.key === 'virtualhost') {
    const serverName = firstValue(directive, 'servername');
    const addresses = directive.args.map((arg) => arg.value).join(' ');
    return serverName ? `${serverName} (${addresses})` : `<VirtualHost ${addresses}>`;
  }
  const args = directive.args.map((arg) => arg.text).join(' ');
  return args ? `<${directive.name} ${args}>` : `<${directive.name}>`;
}

function detail(directive: Directive): string | undefined {
  if (directive.key !== 'virtualhost') return undefined;
  const children = [...walkDirectives(directive.block?.children ?? [])];
  const aliases = children.filter((child) => child.key === 'serveralias').flatMap((child) => child.args.map((arg) => arg.value));
  const root = firstValue(directive, 'documentroot');
  const tls = children.some((child) => child.key === 'sslengine' && /^on$/i.test(child.args[0]?.value ?? ''));
  const parts = [aliases.length > 0 ? `alias ${aliases.join(' ')}` : undefined, root, tls ? 'TLS' : undefined].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function firstValue(section: Directive, key: string): string | undefined {
  return [...walkDirectives(section.block?.children ?? [])].find((child) => child.key === key)?.args[0]?.value;
}

function kindOf(key: string): SymbolKind {
  switch (key) {
    case 'virtualhost':
      return SymbolKind.Class;
    case 'directory':
    case 'directorymatch':
      return SymbolKind.Package;
    case 'location':
    case 'locationmatch':
      return SymbolKind.Method;
    case 'files':
    case 'filesmatch':
      return SymbolKind.File;
    case 'proxy':
    case 'proxymatch':
      return SymbolKind.Interface;
    case 'ifmodule':
    case 'ifdefine':
    case 'ifversion':
    case 'iffile':
    case 'ifdirective':
    case 'ifsection':
    case 'if':
    case 'elseif':
    case 'else':
      return SymbolKind.Namespace;
    case 'macro':
      return SymbolKind.Function;
    default:
      return SymbolKind.Object;
  }
}
