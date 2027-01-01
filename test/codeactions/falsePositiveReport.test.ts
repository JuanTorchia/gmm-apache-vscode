import { CodeActionKind, CodeActionTriggerKind, Diagnostic } from 'vscode-languageserver-types';
import { HTTPD_VERSION } from '../../server/src/catalog/catalog';
import { provideFalsePositiveReports } from '../../server/src/codeactions/falsePositiveReport';
import { Codes } from '../../server/src/validation/rules/shared';
import { lint } from '../helpers/lint';

const PRIVATE = 'Listen 443\n<VirtualHost *:443>\n  ServerName intranet.corp.example\n  SecretDirectve hunter2\n  OtherSecret /srv/private\n  SSLProtocol all -SSLv3\n</VirtualHost>\n';

describe('report false positive action', () => {
  const diagnostics = lint(PRIVATE);
  const [own] = diagnostics;

  it('offers one action per rule, covering every diagnostic of that rule', () => {
    const actions = provideFalsePositiveReports({ diagnostics });
    expect(new Set(actions.map((action) => action.title)).size).toBe(actions.length);
    expect(actions.map((action) => action.title)).toEqual(
      expect.arrayContaining(['Report false positive (unknown-directive)', 'Report false positive (tls-weak-protocol)'])
    );
    expect(actions.flatMap((action) => action.diagnostics)).toHaveLength(diagnostics.length);
  });

  it('is a quick fix that is never preferred and never edits', () => {
    for (const action of provideFalsePositiveReports({ diagnostics })) {
      expect(action.kind).toBe(CodeActionKind.QuickFix);
      expect(action.isPreferred).toBeUndefined();
      expect(action.edit).toBeUndefined();
    }
  });

  it('passes only the rule ID and the httpd version, although messages quote the file', () => {
    expect(JSON.stringify(diagnostics)).toContain('SecretDirectve');
    const actions = provideFalsePositiveReports({ diagnostics });
    for (const { title, command } of actions) {
      const rule = /\((.+)\)$/.exec(title)?.[1];
      expect(command?.arguments).toEqual([rule, HTTPD_VERSION]);
      expect(Object.values(Codes)).toContain(rule);
    }
    expect(JSON.stringify(actions.map(({ title, command }) => ({ title, command })))).not.toMatch(/intranet|Secret|hunter2|private/);
  });

  it('targets an httpd release', () => {
    expect(HTTPD_VERSION).toMatch(/^2\.4\.\d+$/);
  });

  it('is offered for every rule', () => {
    const all = Object.values(Codes).map((code): Diagnostic => ({ ...own, code }));
    expect(provideFalsePositiveReports({ diagnostics: all })).toHaveLength(all.length);
  });

  it('ignores diagnostics of other tools and codes that are not rules', () => {
    const others = [{ ...own, source: 'other' }, { ...own, code: 'intranet.corp.example' }, { ...own, code: undefined }];
    expect(provideFalsePositiveReports({ diagnostics: others })).toEqual([]);
  });

  it('is not offered when the editor would run it by itself on save', () => {
    const only = [CodeActionKind.QuickFix];
    expect(provideFalsePositiveReports({ diagnostics, only, triggerKind: CodeActionTriggerKind.Automatic })).toEqual([]);
    expect(provideFalsePositiveReports({ diagnostics, only, triggerKind: CodeActionTriggerKind.Invoked })).not.toEqual([]);
    expect(provideFalsePositiveReports({ diagnostics, triggerKind: CodeActionTriggerKind.Automatic })).not.toEqual([]);
  });
});
