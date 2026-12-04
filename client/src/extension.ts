import * as path from 'path';
import { commands, ExtensionContext, window } from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { registerApacheDetection } from './apacheDetectionController';
import { filterCertViewLenses, isCertViewInstalled, OPEN_IN_CERTVIEW_COMMAND, openInCertView } from './certView';
import { restartLanguageServer, startLanguageServer } from './languageServerLifecycle';
import { createStartOnce, startWhenApacheAppears } from './lazyLanguageServer';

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
    commands.registerCommand(OPEN_IN_CERTVIEW_COMMAND, openInCertView)
  );
  registerApacheDetection(context);
  startWhenApacheAppears(context, () => void server.start());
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
