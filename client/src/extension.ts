import * as path from 'path';
import { commands, ExtensionContext, ViewColumn, window, workspace } from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { registerApacheDetection } from './apacheDetectionController';
import { filterCertViewLenses, isCertViewInstalled, OPEN_IN_CERTVIEW_COMMAND, openInCertView } from './certView';
import { restartLanguageServer, startLanguageServer } from './languageServerLifecycle';
import { createStartOnce, startWhenApacheAppears } from './lazyLanguageServer';

interface ConversionResult {
  readonly content: string;
  readonly language: 'nginx' | 'caddyfile';
}

const LSP_CONVERT_TO_NGINX = 'apache.convertDocumentToNginx';
const LSP_CONVERT_TO_CADDY = 'apache.convertDocumentToCaddy';

let client: LanguageClient | undefined;

export function activate(context: ExtensionContext): void {
  const lsClient = createLanguageClient(context);
  client = lsClient;
  const server = createStartOnce(() => startLanguageServer(lsClient, { showErrorMessage: window.showErrorMessage }));

  context.subscriptions.push(
    commands.registerCommand('apache.restartServer', async () => {
      if (!server.hasStarted()) {
        await server.start();
        return;
      }
      await restartLanguageServer(lsClient, {
        showErrorMessage: window.showErrorMessage,
        showInformationMessage: window.showInformationMessage,
      });
    }),
    commands.registerCommand(OPEN_IN_CERTVIEW_COMMAND, openInCertView),
    commands.registerCommand('apache.convertToNginx', () => executeConversion(LSP_CONVERT_TO_NGINX, server, lsClient)),
    commands.registerCommand('apache.convertToCaddy', () => executeConversion(LSP_CONVERT_TO_CADDY, server, lsClient))
  );
  registerApacheDetection(context);
  startWhenApacheAppears(context, () => void server.start());
}

async function executeConversion(
  command: typeof LSP_CONVERT_TO_NGINX | typeof LSP_CONVERT_TO_CADDY,
  server: { start(): Promise<boolean> },
  lsClient: LanguageClient
): Promise<void> {
  const editor = window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'apache') {
    await window.showErrorMessage('Open an Apache .htaccess or VirtualHost configuration before converting it.');
    return;
  }
  if (!(await server.start())) return;
  try {
    const result = await lsClient.sendRequest<ConversionResult>('workspace/executeCommand', {
      command,
      arguments: [{ uri: editor.document.uri.toString(), position: editor.selection.active }],
    });
    const document = await workspace.openTextDocument({ language: result.language, content: result.content });
    await window.showTextDocument(document, { viewColumn: ViewColumn.Beside, preview: false });
  } catch (error) {
    await window.showErrorMessage(error instanceof Error ? error.message : String(error));
  }
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}

function createLanguageClient(context: ExtensionContext): LanguageClient {
  const serverModule = context.asAbsolutePath(path.join('server', 'out', 'server.js'));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ['--nolazy', '--inspect=6011'] },
    },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'apache' },
      { scheme: 'untitled', language: 'apache' },
    ],
    outputChannelName: 'Apache',
    // Certificate hovers link to "Open in CertView"; no other command can run from server markdown.
    markdown: { isTrusted: { enabledCommands: [OPEN_IN_CERTVIEW_COMMAND] } },
    traceOutputChannel: window.createOutputChannel('Apache (Trace)', { log: true }),
    middleware: {
      provideCodeLenses: async (document, token, next) => {
        const lenses = await next(document, token);
        return lenses ? filterCertViewLenses(lenses, isCertViewInstalled()) : lenses;
      },
    },
  };
  return new LanguageClient('apache', 'Apache Language Server', serverOptions, clientOptions);
}
