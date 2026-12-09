import { lint } from '../helpers/lint';

describe('large Apache configuration performance', () => {
  it('parses and validates more than 5,000 lines in under one second', () => {
    const text = Array.from({ length: 5_100 }, (_, index) => `SetEnv GMM_KEY_${index} value`).join('\n');
    const started = performance.now();
    const diagnostics = lint(text);
    const elapsed = performance.now() - started;

    expect(text.split('\n')).toHaveLength(5_100);
    expect(diagnostics).toEqual([]);
    expect(elapsed).toBeLessThan(1_000);
  });
});
