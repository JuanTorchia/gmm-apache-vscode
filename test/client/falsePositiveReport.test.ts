import * as fs from 'fs';
import * as path from 'path';

const openExternal = jest.fn();
jest.mock(
  'vscode',
  () => ({
    env: { openExternal },
    Uri: { parse: (value: string) => ({ toString: () => value }) },
  }),
  { virtual: true }
);

import { REPORT_FALSE_POSITIVE_COMMAND, reportFalsePositive } from '../../client/src/falsePositiveReport';
import { REPORT_FALSE_POSITIVE_COMMAND as SERVER_COMMAND } from '../../server/src/codeactions/falsePositiveReport';

describe('report false positive command', () => {
  beforeEach(() => jest.clearAllMocks());

  it('opens the issue form with the rule and the versions, and nothing else', async () => {
    await reportFalsePositive('tls-weak-protocol', '2.4.71', '0.3.7');
    expect(openExternal).toHaveBeenCalledTimes(1);
    const url = new URL(String(openExternal.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe('https://github.com/JuanTorchia/gmm-apache-vscode/issues/new');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      template: 'false_positive.yml',
      title: 'False positive: tls-weak-protocol',
      rule: 'tls-weak-protocol',
      'extension-version': '0.3.7',
      'httpd-version': '2.4.71',
    });
  });

  it('prefills fields that exist in the issue form', async () => {
    await reportFalsePositive('syntax', '2.4.71', '0.3.7');
    const form = fs.readFileSync(path.resolve(__dirname, '../../.github/ISSUE_TEMPLATE/false_positive.yml'), 'utf8');
    const ids = [...form.matchAll(/^ {4}id: (\S+)$/gm)].map((match) => match[1]);
    const keys = [...new URL(String(openExternal.mock.calls[0][0])).searchParams.keys()];
    expect(ids).toEqual(expect.arrayContaining(keys.filter((key) => key !== 'template' && key !== 'title')));
  });

  it('is the command the server offers', () => {
    expect(REPORT_FALSE_POSITIVE_COMMAND).toBe(SERVER_COMMAND);
  });
});
