import * as path from 'path';
import { commands, ExtensionContext, ViewColumn, window, workspace } from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { registerApacheDetection } from './apacheDetectionController';
import { filterCertViewLenses, isCertViewInstalled, OPEN_IN_CERTVIEW_COMMAND, openInCertView } from './certView';
import { REPORT_FALSE_POSITIVE_COMMAND, reportFalsePositive } from './falsePositiveReport';
import { restartLanguageServer, startLanguageServer } from './languageServerLifecycle';
import { GITHUB_LINKS_COMMAND, openGitHubLinks } from './githubLinks';
import { createStartOnce, startWhenApacheAppears } from './lazyLanguageServer';
import { createRatingPrompt, SuccessfulUseListener } from './ratingPromptController';

interface ConversionResult {
  readonly content: string;
  readonly language: 'nginx' | 'caddyfile';
}

const LSP_CONVERT_TO_NGINX = 'apache.convertDocumentToNginx';
const LSP_CONVERT_TO_CADDY = 'apache.convertDocumentToCaddy';

let client: LanguageClient | undefined;

export function activate(context: ExtensionContext): void {
  const onSuccessfulUse = createRatingPrompt(context);
  const lsClient = createLanguageClient(context, onSuccessfulUse);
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
    commands.registerCommand('apache.convertToNginx', () =>
      executeConversion(LSP_CONVERT_TO_NGINX, server, lsClient, onSuccessfulUse)
    ),
    commands.registerCommand('apache.convertToCaddy', () =>
      executeConversion(LSP_CONVERT_TO_CADDY, server, lsClient, onSuccessfulUse)
    ),
    commands.registerCommand(REPORT_FALSE_POSITIVE_COMMAND, (rule: string, httpdVersion: string) =>
      reportFalsePositive(rule, httpdVersion, (context.extension.packageJSON as { version: string }).version)
    ),
    commands.registerCommand(GITHUB_LINKS_COMMAND, openGitHubLinks)
  );
  registerApacheDetection(context);
  startWhenApacheAppears(context, () => void server.start());
}

async function executeConversion(
  command: typeof LSP_CONVERT_TO_NGINX | typeof LSP_CONVERT_TO_CADDY,
  server: { start(): Promise<boolean> },
  lsClient: LanguageClient,
  onSuccessfulUse: SuccessfulUseListener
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
    onSuccessfulUse();
  } catch (error) {
    await window.showErrorMessage(error instanceof Error ? error.message : String(error));
  }
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}

function createLanguageClient(context: ExtensionContext, onSuccessfulUse: SuccessfulUseListener): LanguageClient {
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
      handleDiagnostics: (uri, diagnostics, next) => {
        next(uri, diagnostics);
        onSuccessfulUse();
      },
      provideCodeLenses: async (document, token, next) => {
        const lenses = await next(document, token);
        return lenses ? filterCertViewLenses(lenses, isCertViewInstalled()) : lenses;
      },
    },
  };
  return new LanguageClient('apache', 'Apache Language Server', serverOptions, clientOptions);
}
