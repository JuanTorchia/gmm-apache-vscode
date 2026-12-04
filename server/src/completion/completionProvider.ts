import {
  CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
  Position,
} from 'vscode-languageserver-types';
import { Catalog, DirectiveInfo } from '../catalog/catalog';
import { allowedInContext, ContextResolver, DirectiveContext } from '../catalog/context';
import { renderDirective } from '../hover/hoverProvider';
import { ApacheDocument, Directive } from '../parser/ast';
import { REWRITE_COND_FLAGS, REWRITE_RULE_FLAGS, RewriteFlag } from '../rewrite/flags';

const OPTIONS = ['All', 'None', 'ExecCGI', 'FollowSymLinks', 'Includes', 'IncludesNOEXEC', 'Indexes', 'MultiViews', 'SymLinksIfOwnerMatch'];
const OVERRIDES = ['All', 'None', 'AuthConfig', 'FileInfo', 'Indexes', 'Limit', 'Options', 'Nonfatal=Override', 'Nonfatal=Unknown', 'Nonfatal=All'];
const REQUIRE = ['all granted', 'all denied', 'local', 'ip', 'host', 'forward-dns', 'env', 'method', 'expr', 'user', 'group', 'valid-user', 'file-owner', 'file-group', 'not'];

/**
 * Directive names and sections valid where the cursor is, the closing tag of the
 * open section after `</`, and after a directive name its keyword values
 * (`On`/`Off`, `Options`, `AllowOverride`, `Require`) or mod_rewrite flags.
 * @param textBefore Document text from the start of the cursor's line (with the lines it continues) to the cursor.
 */
export function provideCompletions(
  document: ApacheDocument,
  catalog: Catalog,
  position: Position,
  textBefore: string
): CompletionItem[] {
  const section = enclosingSection(document.directives, position);
  const context = new ContextResolver(catalog, document).contextInside(section);
  if (context.opaque) return [];
  const statement = textBefore.replace(/\\[ \t]*\r?\n/g, ' ').trimStart();

  if (/^<\/[A-Za-z]*$/.test(statement)) return section ? [closingItem(section)] : [];
  if (/^<?[A-Za-z0-9_]*$/.test(statement)) return directiveItems(catalog, context, document.htaccess, statement.startsWith('<'));
  const name = /^([A-Za-z0-9_]+)\s/.exec(statement)?.[1];
  return name ? valueItems(catalog, context, name, statement) : [];
}

function closingItem(section: Directive): CompletionItem {
  return { label: `</${section.name}>`, kind: CompletionItemKind.Keyword, insertText: `/${section.name}>`, filterText: `</${section.name}>`, detail: 'Close the open section' };
}

function directiveItems(catalog: Catalog, context: DirectiveContext, htaccess: boolean, sectionsOnly: boolean): CompletionItem[] {
  const items: CompletionItem[] = [];
  for (const entries of catalog.all()) {
    const allowed = allowedInContext(entries, context);
    if (allowed.length === 0) continue;
    const primary = allowed[0];
    if (sectionsOnly && !primary.section) continue;
    const deprecated = primary.status === 'Deprecated';
    items.push({
      label: primary.section ? `<${primary.name}>` : primary.name,
      kind: primary.section ? CompletionItemKind.Module : CompletionItemKind.Property,
      detail: primary.summary,
      documentation: { kind: MarkupKind.Markdown, value: renderDirective(primary, htaccess) },
      filterText: primary.section ? `<${primary.name}` : primary.name,
      insertText: snippetFor(primary, sectionsOnly),
      insertTextFormat: InsertTextFormat.Snippet,
      sortText: `${deprecated ? '2' : primary.section ? '1' : '0'}${primary.name.toLowerCase()}`,
      ...(deprecated ? { tags: [1] } : {}),
    });
  }
  return items;
}

function snippetFor(entry: DirectiveInfo, afterBracket: boolean): string {
  if (entry.section) {
    const open = afterBracket ? '' : '<';
    const args = /^<\S+>/.test(entry.syntax) || ['Else', 'RequireAll', 'RequireAny', 'RequireNone'].includes(entry.name) ? '' : ' $1';
    return `${open}${entry.name}${args}>\n\t$0\n</${entry.name}>`;
  }
  if (entry.choices) return `${entry.name} \${1|${entry.choices.join(',')}|}`;
  return entry.arity?.max === 0 ? entry.name : `${entry.name} $0`;
}

function valueItems(catalog: Catalog, context: DirectiveContext, name: string, statement: string): CompletionItem[] {
  const key = name.toLowerCase();
  const current = /(\S*)$/.exec(statement)?.[1] ?? '';
  if (key === 'rewriterule' || key === 'rewritecond') {
    if (!current.startsWith('[') || current.endsWith(']')) return [];
    return flagItems(key === 'rewritecond' ? REWRITE_COND_FLAGS : REWRITE_RULE_FLAGS);
  }
  if (key === 'options') return keywordItems(OPTIONS.flatMap((option) => (['All', 'None'].includes(option) ? [option] : [option, `+${option}`, `-${option}`])), 'Options');
  if (key === 'allowoverride') return keywordItems(OVERRIDES, 'AllowOverride');
  if (key === 'require' && statement.trim().split(/\s+/).length <= 2) return keywordItems(REQUIRE, 'Require');
  const seen = new Set<string>();
  const items: CompletionItem[] = [];
  for (const entry of allowedInContext(catalog.get(name), context)) {
    for (const choice of entry.choices ?? []) {
      if (seen.has(choice.toLowerCase())) continue;
      seen.add(choice.toLowerCase());
      items.push({ label: choice, kind: CompletionItemKind.EnumMember, detail: entry.syntax });
    }
  }
  return items;
}

function keywordItems(words: readonly string[], detail: string): CompletionItem[] {
  return words.map((word) => ({ label: word, kind: CompletionItemKind.EnumMember, detail }));
}

function flagItems(flags: readonly RewriteFlag[]): CompletionItem[] {
  return flags.map((flag) => ({
    label: flag.name,
    kind: CompletionItemKind.EnumMember,
    detail: flag.aliases.join(', '),
    documentation: flag.summary,
    insertText: flag.value === 'required' ? `${flag.name}=` : flag.name,
  }));
}

/** The innermost section whose open and close tags surround the position. */
export function enclosingSection(directives: readonly Directive[], position: Position): Directive | undefined {
  for (const directive of directives) {
    const block = directive.block;
    if (!block) continue;
    if (!isAfter(position, block.openRange.end) || position.line === block.openRange.end.line) continue;
    if (block.closeRange && !isAfter(block.closeRange.start, position)) continue;
    return enclosingSection(block.children, position) ?? directive;
  }
  return undefined;
}

function isAfter(a: Position, b: Position): boolean {
  return a.line > b.line || (a.line === b.line && a.character >= b.character);
}
