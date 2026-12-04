import * as path from 'path';
import Mocha from 'mocha';
import { glob } from 'glob';

export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: 'tdd', color: true, timeout: 60000 });
  const testsRoot = path.resolve(__dirname);
  const pattern = process.env.APACHE_DEMO_CAPTURE ? '**/demo.capture.js' : '**/*.test.js';
  for (const file of await glob(pattern, { cwd: testsRoot })) mocha.addFile(path.resolve(testsRoot, file));
  return new Promise((resolve, reject) => {
    mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} test(s) failed`)) : resolve()));
  });
}
