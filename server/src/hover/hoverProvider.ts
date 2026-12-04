import { Hover, MarkupKind, Position } from 'vscode-languageserver-types';
import { Catalog, DirectiveInfo } from '../catalog/catalog';
import { allowedInContext, ContextResolver } from '../catalog/context';
import { ApacheDocument, Directive, Token } from '../parser/ast';
import { contains, directiveAt } from '../parser/parser';
import { findFlag, flagUrl, REWRITE_COND_FLAGS, REWRITE_RULE_FLAGS, splitFlags } from '../rewrite/flags';

/** Documentation for the directive name (or the mod_rewrite flag) under the cursor, from httpd.apache.org. */
export function provideHover(document: ApacheDocument, catalog: Catalog, position: Position): Hover | null {
  const directive = directiveAt(document.directives, position.line, position.character);
  if (!directive) return null;
  if (contains(directive.nameToken.range, position.line, position.character)) {
    const entries = catalog.get(directive.name);
    if (entries.length === 0) return null;
    const inContext = allowedInContext(entries, new ContextResolver(catalog, document).contextOf(directive));
    const shown = inContext.length > 0 ? inContext : entries;
    return {
      contents: { kind: MarkupKind.Markdown, value: shown.map((entry) => renderDirective(entry, document.htaccess)).join('\n\n---\n\n') },
      range: directive.nameToken.range,
    };
  }
  return flagHover(directive, position);
}

/** Markdown documentation for one directive (shared with completion). */
export function renderDirective(entry: DirectiveInfo, htaccess = false): string {
  const lines = ['```apache', entry.syntax, '```', '', entry.summary, ''];
  lines.push(`**Default:** ${entry.default ? `\`${entry.default}\`` : '—'}  `);
  lines.push(`**Context:** ${entry.contexts.join(', ')}  `);
  if (entry.overrides.length > 0) lines.push(`**Override:** ${entry.overrides.join(', ')}${htaccess ? ' (needed in AllowOverride for this .htaccess)' : ''}  `);
  lines.push(`**Module:** [${entry.module}](${entry.url}) · ${entry.status}${entry.compatibility ? `  \n**Compatibility:** ${entry.compatibility}` : ''}`);
  if (entry.description) lines.push('', entry.description);
  return lines.join('\n');
}

function flagHover(directive: Directive, position: Position): Hover | null {
  const condition = directive.key === 'rewritecond';
  if (!condition && directive.key !== 'rewriterule') return null;
  const token: Token | undefined = directive.args[2];
  if (!token || !contains(token.range, position.line, position.character) || token.range.start.line !== token.range.end.line) return null;
  const entries = splitFlags(token.value);
  if (!entries) return null;
  const column = position.character - token.range.start.character - (token.quoted ? 1 : 0);
  const entry = entries.find((e) => column >= e.offset && column <= e.offset + e.length);
  const flag = entry && findFlag(condition ? REWRITE_COND_FLAGS : REWRITE_RULE_FLAGS, entry.key);
  if (!entry || !flag) return null;
  const base = token.range.start.character + (token.quoted ? 1 : 0);
  const value = [
    `**[${flag.name}${flag.valueHint ? `=${flag.valueHint}` : ''}]** · ${flag.aliases.filter((alias) => alias !== flag.name.toLowerCase()).join(', ') || flag.name.toLowerCase()}`,
    '',
    flag.summary,
    '',
    `[${condition ? 'RewriteCond' : 'RewriteRule'} flags](${flagUrl(flag, condition)})`,
  ].join('\n');
  return {
    contents: { kind: MarkupKind.Markdown, value },
    range: { start: { line: token.range.start.line, character: base + entry.offset }, end: { line: token.range.start.line, character: base + entry.offset + entry.length } },
  };
}
