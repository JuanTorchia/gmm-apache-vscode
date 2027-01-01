import { CodeAction, CodeActionContext, CodeActionKind, CodeActionTriggerKind, Diagnostic } from 'vscode-languageserver-types';
import { HTTPD_VERSION } from '../catalog/catalog';
import { Codes, DIAGNOSTIC_SOURCE } from '../validation/rules/shared';

/** Implemented by the client (client/src/falsePositiveReport.ts), which knows the extension version. */
export const REPORT_FALSE_POSITIVE_COMMAND = 'apache.reportFalsePositive';

const RULE_IDS: ReadonlySet<unknown> = new Set(Object.values(Codes));

/** One action per rule, never preferred. It carries only the rule ID and the httpd version: messages can quote the file. */
export function provideFalsePositiveReports({ diagnostics, only, triggerKind }: CodeActionContext): CodeAction[] {
  // `editor.codeActionsOnSave` requests a kind automatically and runs every result, which would open the browser on save.
  if (only && triggerKind === CodeActionTriggerKind.Automatic) return [];
  const byRule = new Map<string, Diagnostic[]>();
  for (const target of diagnostics) {
    if (target.source !== DIAGNOSTIC_SOURCE || !isRuleId(target.code)) continue;
    byRule.set(target.code, [...(byRule.get(target.code) ?? []), target]);
  }
  return [...byRule].map(([rule, targets]) => {
    const title = `Report false positive (${rule})`;
    return {
      title,
      kind: CodeActionKind.QuickFix,
      diagnostics: targets,
      command: { title, command: REPORT_FALSE_POSITIVE_COMMAND, arguments: [rule, HTTPD_VERSION] },
    };
  });
}

function isRuleId(value: unknown): value is string {
  return RULE_IDS.has(value);
}
