import { CodeAction, CodeActionKind, Diagnostic } from 'vscode-languageserver-types';
import { DIAGNOSTIC_SOURCE, isQuickFix } from '../validation/rules/shared';

/** Quick fixes carried by the diagnostics in the request (`Diagnostic.data`). */
export function provideQuickFixes(uri: string, diagnostics: readonly Diagnostic[]): CodeAction[] {
  const actions: CodeAction[] = [];
  for (const target of diagnostics) {
    if (target.source !== DIAGNOSTIC_SOURCE || !isQuickFix(target.data)) continue;
    const fix = target.data;
    actions.push({
      title: fix.title,
      kind: CodeActionKind.QuickFix,
      diagnostics: [target],
      isPreferred: true,
      edit: { changes: { [uri]: [{ range: fix.range, newText: fix.newText }] } },
    });
  }
  return actions;
}
