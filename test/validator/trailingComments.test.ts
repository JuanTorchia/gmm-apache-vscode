import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { parseApache } from '../../server/src/parser/parser';
import { codes, lint } from '../helpers/lint';

interface Case {
  readonly name: string;
  readonly config: string;
  readonly error?: string;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CASES = require('../helpers/trailing-comments.cjs') as readonly Case[];
const byName = (rejected: boolean): (readonly [string, string])[] => CASES.filter(({ error }) => Boolean(error) === rejected).map(({ name, config }) => [name, config] as const);

describe('comments after a directive', () => {
  it.each(byName(false))('accepts: %s', (_name, config) => {
    expect(lint(config)).toEqual([]);
  });

  it.each(byName(true))('reports: %s', (_name, config) => {
    expect(lint(config).some(({ severity }) => severity === DiagnosticSeverity.Error)).toBe(true);
  });

  it('leaves the comment out of the section arguments', () => {
    const [section] = parseApache('<VirtualHost *:80 *:81> # main site\n</VirtualHost>', 'u').directives;
    expect(section.args.map(({ value }) => value)).toEqual(['*:80', '*:81']);
    expect(section.args[1].range).toEqual({ start: { line: 0, character: 18 }, end: { line: 0, character: 22 } });
    const [glued] = parseApache('<Directory /srv># note\n</Directory>', 'u').directives;
    expect(glued.args).toMatchObject([{ value: '/srv', range: { start: { character: 11 }, end: { character: 15 } } }]);
  });

  it('warns when a ">" in the comment changes what the section applies to', () => {
    const text = '<VirtualHost *:80> # old -> new\n</VirtualHost>';
    const [found] = lint(text);
    expect(found).toMatchObject({ code: 'syntax', severity: DiagnosticSeverity.Warning, range: { start: { line: 0, character: 19 }, end: { line: 0, character: 31 } } });
    expect(found.message).toContain('the comment becomes part of them');
    expect(parseApache(text, 'u').directives[0].args.map(({ value }) => value)).toEqual(['*:80']);
  });

  it('still checks the value before the comment', () => {
    expect(codes(lint('KeepAlive maybe # note'))).toEqual(['invalid-flag-value']);
    expect(codes(lint('SSLHonorCipherOrder on # note'))).toEqual(codes(lint('SSLHonorCipherOrder on')));
  });
});
