import * as fs from 'fs';
import * as path from 'path';
import * as oniguruma from 'vscode-oniguruma';
import { INITIAL, Registry, type IGrammar, type IRawGrammar } from 'vscode-textmate';

export interface Token {
  text: string;
  scopes: string[];
}

const ROOT = path.resolve(__dirname, '../..');
let grammar: Promise<IGrammar> | undefined;

function load(): Promise<IGrammar> {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  const onigLib = oniguruma.loadWASM(wasm).then(() => ({
    createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
    createOnigString: (text: string) => new oniguruma.OnigString(text),
  }));
  const registry = new Registry({
    onigLib,
    loadGrammar: () => Promise.resolve(JSON.parse(fs.readFileSync(path.join(ROOT, 'syntaxes/apache.tmLanguage.json'), 'utf8')) as IRawGrammar),
  });
  return registry.loadGrammar('source.apacheconf').then((loaded) => loaded!);
}

/** Tokenizes a nginx config the way VS Code does and returns one token list per line. */
export async function tokenize(source: string): Promise<Token[][]> {
  grammar ??= load();
  const loaded = await grammar;
  let state = INITIAL;
  return source.split('\n').map((line) => {
    const result = loaded.tokenizeLine(line, state);
    state = result.ruleStack;
    return result.tokens.map((token) => ({ text: line.slice(token.startIndex, token.endIndex), scopes: token.scopes }));
  });
}
