/**
 * Screenshot capture for the README, run with `npm run demo:capture` under Xvfb.
 * Not part of the test run: index.ts only loads this file when APACHE_DEMO_CAPTURE is set.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const DEMO = process.env.APACHE_DEMO_WORKSPACE ?? path.resolve(__dirname, '../../../../docs/demo');
const OUT = path.resolve(__dirname, '../../../../docs/images/frames');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function shot(name: string): void {
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync('import', ['-window', 'root', path.join(OUT, `${name}.png`)]);
}

async function open(relative: string, line = 0, character = 0): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(path.join(DEMO, relative));
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  const position = new vscode.Position(line, character);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  return editor;
}

async function type(text: string, frame?: string): Promise<void> {
  for (const ch of text) {
    await vscode.commands.executeCommand('type', { text: ch });
    await sleep(60);
  }
  await vscode.commands.executeCommand('editor.action.triggerSuggest');
  await sleep(900);
  if (frame) shot(frame);
}

suite('demo capture', () => {
  suiteSetup(async () => {
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await sleep(3000);
  });

  // A fresh editor per scene, so no hover or suggestion widget leaks into the next shot.
  setup(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('syntax highlighting and outline', async () => {
    await open('apache2/sites-available/app.conf', 11, 0);
    await vscode.commands.executeCommand('outline.focus');
    await sleep(2500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    shot('01-highlighting');
  });

  test('diagnostics', async () => {
    await open('apache2/sites-available/broken.conf', 2, 6);
    await sleep(2500);
    await vscode.commands.executeCommand('workbench.actions.view.problems');
    await sleep(1500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(1500);
    shot('02-diagnostics');
    await vscode.commands.executeCommand('workbench.action.closePanel');
  });

  test('hover documentation', async () => {
    await open('apache2/sites-available/app.conf', 24, 8);
    await sleep(1000);
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(2000);
    shot('03-hover');
  });

  test('context-aware completion', async () => {
    const editor = await open('apache2/sites-available/app.conf', 26, 0);
    await sleep(800);
    await vscode.commands.executeCommand('type', { text: '    ' });
    shot('04-completion-0');
    await type('Pro', '04-completion-1');
    await type('xyTi', '04-completion-2');
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    await sleep(400);
    await vscode.commands.executeCommand('type', { text: '30' });
    await vscode.commands.executeCommand('cursorEnd');
    await sleep(800);
    shot('04-completion-3');
    await vscode.commands.executeCommand('workbench.action.files.revert');
    void editor;
  });

  test('rewrite flags', async () => {
    await open('www/.htaccess', 6, 56);
    await sleep(1500);
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(2000);
    shot('05-rewrite-flags');
  });

  test('formatting', async () => {
    await open('apache2/sites-available/messy.conf', 0, 0);
    await sleep(1500);
    shot('06-format-0');
    await vscode.commands.executeCommand('editor.action.formatDocument');
    await sleep(1500);
    shot('06-format-1');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('follow Include', async () => {
    await open('apache2/apache2.conf', 15, 25);
    await sleep(1000);
    await vscode.commands.executeCommand('editor.action.peekDefinition');
    await sleep(2500);
    shot('07-peek-include');
    await vscode.commands.executeCommand('closeReferenceSearch');
  });

  test('certificate hover and CertView', async () => {
    await open('apache2/sites-available/app.conf', 12, 26);
    await sleep(2500);
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(2000);
    shot('08-certificate-hover');
    await vscode.commands.executeCommand('editor.action.cancelSelectionAnchor');
    await vscode.commands.executeCommand('cursorMove', { to: 'left' });
    shot('09-certview-lens');
    if (!vscode.extensions.getExtension('gmm.certview')) return;
    await vscode.commands.executeCommand('apache.openInCertView', vscode.Uri.file(path.join(DEMO, 'apache2/ssl/example.pem')).toString());
    await sleep(4000);
    shot('10-certview-open');
  });
});
