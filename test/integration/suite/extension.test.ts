import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const EXAMPLES = path.resolve(__dirname, '../../../../examples');
const EXTENSION_ID = 'gmm.gmm-apache-vscode';

/** Opens a fixture; files whose name does not say Apache are switched to the apache language. */
async function open(relative: string): Promise<vscode.TextDocument> {
  let doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, relative)));
  if (doc.languageId !== 'apache') doc = await vscode.languages.setTextDocumentLanguage(doc, 'apache');
  await vscode.window.showTextDocument(doc);
  return doc;
}

async function openExample(relative: string): Promise<vscode.TextDocument> {
  let doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(EXAMPLES, relative)));
  if (doc.languageId !== 'apache') doc = await vscode.languages.setTextDocumentLanguage(doc, 'apache');
  await vscode.window.showTextDocument(doc);
  return doc;
}

function expectedDiagnostics(source: string): string[] {
  return [...source.matchAll(/# EXPECT:\s*([^\n]+)/g)].flatMap((match) => match[1].trim().split(/\s+/)).sort();
}

async function waitFor<T>(probe: () => T | Thenable<T>, done: (value: T) => boolean, timeoutMs = 15000): Promise<T> {
  const start = Date.now();
  let value = await probe();
  while (!done(value) && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    value = await probe();
  }
  return value;
}

const text = (hovers: vscode.Hover[]): string => hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))).join('');

suite('apache extension', () => {
  suiteTeardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('detects Apache files by name, folder and content', async () => {
    assert.ok(vscode.extensions.getExtension(EXTENSION_ID), 'extension not found');
    for (const file of ['stock/debian/apache2.conf', 'stock/rhel/conf/httpd.conf', 'htaccess/wordpress/.htaccess']) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, file)));
      assert.strictEqual(doc.languageId, 'apache', file);
    }
    const shared = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, 'detect/sites-available/detect')));
    const detected = await waitFor(
      () => vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === shared.uri.toString())?.languageId,
      (languageId) => languageId === 'apache'
    );
    assert.strictEqual(detected, 'apache');
  });

  test('reports no problems on a valid real-world config', async () => {
    const doc = await open('kitchen-sink.conf');
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(3, 3)),
      (h) => h.length > 0
    );
    assert.ok(hovers.length > 0, 'language server did not answer');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const problems = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.severity !== vscode.DiagnosticSeverity.Information);
    assert.deepStrictEqual(problems.map((d) => d.message), []);
  });

  test('reports errors in a broken config', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'apache',
      content: 'Listen 80\n<VirtualHost *:80>\n  ServerNme example.com\n  Listen 8080\n  RewriteRule ^a$ /b [L,X]\n',
    });
    await vscode.window.showTextDocument(doc);
    const diagnostics = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (d) => d.length >= 4);
    const codes = diagnostics.map((d) => String(typeof d.code === 'object' ? d.code.value : d.code)).sort();
    assert.deepStrictEqual(codes, ['not-allowed-here', 'rewrite-flag', 'syntax', 'unknown-directive']);
  });

  test('opens nginx and Caddy conversions beside the Apache source', async () => {
    const source = await open('htaccess/wordpress/.htaccess');
    const sourceColumn = vscode.window.activeTextEditor!.viewColumn;
    await vscode.commands.executeCommand('apache.convertToNginx');
    const nginx = vscode.window.activeTextEditor;
    assert.ok(nginx?.document.getText().includes('try_files $uri $uri/ /index.php$is_args$args;'));
    assert.notStrictEqual(nginx?.viewColumn, sourceColumn);

    await vscode.window.showTextDocument(source);
    await vscode.commands.executeCommand('apache.convertToCaddy');
    const caddy = vscode.window.activeTextEditor;
    assert.ok(caddy?.document.getText().includes('try_files {path} {path}/ /index.php?{query}'));
    assert.notStrictEqual(caddy?.viewColumn, sourceColumn);
  });

  test('lints TLS settings and fixes the protocols', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'apache',
      content: 'Listen 443\nSSLProtocol all -SSLv3\n',
    });
    await vscode.window.showTextDocument(doc);
    const [diagnostic] = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (d) => d.length > 0);
    assert.strictEqual(String(diagnostic?.code), 'tls-weak-protocol');
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, diagnostic.range);
    const fix = actions.find((action) => action.kind?.value === 'quickfix');
    assert.ok(fix?.edit, 'no quick fix offered');
    // VS Code can append actions of its own.
    assert.deepStrictEqual(actions.slice(0, 2).map(({ title, isPreferred }) => [title, Boolean(isPreferred)]), [
      ['Use the intermediate profile protocols: -all +TLSv1.2 +TLSv1.3', true],
      ['Report false positive (tls-weak-protocol)', false],
    ]);
    assert.ok((await vscode.commands.getCommands()).includes(actions[1].command?.command ?? ''), 'report command not registered');
    await vscode.workspace.applyEdit(fix.edit);
    assert.strictEqual(doc.lineAt(1).text, 'SSLProtocol -all +TLSv1.2 +TLSv1.3');
  });

  test('completes, hovers, outlines and formats', async () => {
    const doc = await open('kitchen-sink.conf');
    const line = doc.getText().split('\n').findIndex((l) => l.includes('ServerAdmin webmaster'));
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(line, 4)),
      (list) => list.items.some((item) => item.label === 'DocumentRoot')
    );
    const labels = completions.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
    assert.ok(labels.includes('DocumentRoot'), 'DocumentRoot not offered inside <VirtualHost>');
    assert.ok(!labels.includes('Listen'), 'server-only directive offered inside <VirtualHost>');

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(line, 6));
    assert.ok(text(hovers).includes('mod/core.html#serveradmin'), text(hovers));

    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', doc.uri);
    assert.ok(symbols.some((symbol) => symbol.name === 'www.example.test (*:80)'), symbols.map((s) => s.name).join(', '));

    const messy = await vscode.workspace.openTextDocument({ language: 'apache', content: '<VirtualHost *:80>\n# keep\nServerName a\n<Directory /x>\nRequire all granted\n</Directory>\n</VirtualHost>\n' });
    const edits = await waitFor(
      () => vscode.commands.executeCommand<vscode.TextEdit[] | undefined>('vscode.executeFormatDocumentProvider', messy.uri, { tabSize: 2, insertSpaces: true }),
      (result) => (result?.length ?? 0) > 0
    );
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.set(messy.uri, edits ?? []);
    await vscode.workspace.applyEdit(workspaceEdit);
    assert.strictEqual(messy.getText(), '<VirtualHost *:80>\n  # keep\n  ServerName a\n  <Directory /x>\n    Require all granted\n  </Directory>\n</VirtualHost>\n');
  });

  test('follows Include wildcards', async () => {
    const main = await open('workspace/etc/apache2/apache2.conf');
    const includes = await waitFor(
      () => vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', main.uri, new vscode.Position(2, 20)),
      (l) => l.length > 0
    );
    assert.deepStrictEqual(includes.map((l) => path.basename(l.uri.fsPath)), ['charset.conf', 'security.conf']);
  });

  test('hides the CertView lens while CertView is not installed and hovers the certificate', async () => {
    const doc = await open('certs/site.conf');
    const links = await waitFor(
      () => vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', doc.uri),
      (l) => l.length > 0
    );
    assert.strictEqual(links.length, 1);
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    assert.deepStrictEqual(lenses.filter((lens) => lens.command?.command === 'apache.openInCertView'), []);
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(3, 26)),
      (h) => h.length > 0
    );
    assert.ok(text(hovers).includes('**Certificate** `example.pem`'), text(hovers));
    assert.ok(text(hovers).includes('command:apache.openInCertView'), text(hovers));
  });

  for (const relative of [
    'virtual-host/app.conf',
    'diagnostics/broken.conf',
    'tls/weak-tls.conf',
    'conversion/.htaccess',
    'certificates/app.conf',
  ]) {
    test(`opens documented example ${relative} and reports its declared diagnostics`, async () => {
      const doc = await openExample(relative);
      const expected = expectedDiagnostics(doc.getText());
      const diagnostics = await waitFor(
        () => vscode.languages.getDiagnostics(doc.uri),
        (items) => expected.every((code) => items.some((item) => String(typeof item.code === 'object' ? item.code.value : item.code) === code)),
        30000
      );
      const actual = diagnostics.map((item) => String(typeof item.code === 'object' ? item.code.value : item.code)).sort();
      assert.deepStrictEqual(actual, expected);
    });
  }
});
