import {
  CodeAction,
  CodeActionKind,
  CodeLens,
  CompletionItem,
  createConnection,
  DidChangeConfigurationNotification,
  DocumentLink,
  DocumentSymbol,
  FoldingRange,
  Hover,
  InitializeParams,
  InitializeResult,
  Location,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCatalog } from './catalog/catalog';
import { ContextResolver } from './catalog/context';
import { provideFalsePositiveReports } from './codeactions/falsePositiveReport';
import { provideQuickFixes } from './codeactions/quickFixProvider';
import { CertificateLoader } from './certificates/certificateLoader';
import { provideCertificateLenses } from './codelens/certificateLens';
import { provideCompletions } from './completion/completionProvider';
import { CONVERT_TO_CADDY, CONVERT_TO_NGINX, ConversionRequest, convertApache } from './conversion/converter';
import { DocumentPipeline } from './documentPipeline';
import { DocumentState } from './documentState';
import { provideFoldingRanges } from './folding/foldingProvider';
import { formatEdits } from './formatting/formatter';
import { provideCertificateHover } from './hover/certificateHover';
import { provideHover } from './hover/hoverProvider';
import { provideDefinition } from './navigation/definitionProvider';
import { provideDocumentLinks } from './navigation/documentLinkProvider';
import { createPathResolver, uriToPath } from './navigation/pathResolver';
import { isContinued } from './parser/lines';
import { parseApache } from './parser/parser';
import { DEFAULT_SETTINGS, parseServerSettings, ServerSettings } from './settings';
import { provideSymbols } from './symbols/symbolsProvider';
import { looksLikeApache } from './validation/apacheShape';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments<TextDocument>(TextDocument);
const documentState = new DocumentState();
const astCache = documentState.astCache;

let settings: ServerSettings = DEFAULT_SETTINGS;
let hasConfigurationCapability = false;
let workspaceRoots: readonly string[] = [];

const pipeline = new DocumentPipeline(connection, documentState, () => ({ settings, workspaceRoots }));

connection.onInitialize((params: InitializeParams): InitializeResult => {
  hasConfigurationCapability = Boolean(params.capabilities.workspace?.configuration);
  workspaceRoots = (params.workspaceFolders ?? [])
    .map((folder) => uriToPath(folder.uri))
    .filter((root): root is string => root !== undefined);

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { resolveProvider: false, triggerCharacters: [' ', '<', '/', '[', ','] },
      hoverProvider: true,
      documentFormattingProvider: true,
      documentSymbolProvider: true,
      definitionProvider: true,
      documentLinkProvider: { resolveProvider: false },
      foldingRangeProvider: true,
      codeLensProvider: { resolveProvider: false },
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      executeCommandProvider: { commands: [CONVERT_TO_NGINX, CONVERT_TO_CADDY] },
    },
  };
});

connection.onInitialized(() => {
  if (hasConfigurationCapability) {
    void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  }
  void refreshSettings().then(() => documents.all().forEach((doc) => pipeline.revalidate(doc)));
});

connection.onDidChangeConfiguration(() => {
  void refreshSettings().then(() => documents.all().forEach((doc) => pipeline.revalidate(doc)));
});

documents.onDidOpen((event) => pipeline.refresh(event.document));
documents.onDidChangeContent((event) => pipeline.refresh(event.document));
documents.onDidClose((event) => {
  documentState.release(event.document.uri);
  void connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
});

connection.onShutdown(() => documentState.releaseAll());
connection.onExit(() => documentState.releaseAll());

connection.onCompletion((params): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  const ast = astCache.get(params.textDocument.uri);
  if (!settings.completionEnabled || !doc || !ast) return [];
  let firstLine = params.position.line;
  while (firstLine > 0 && isContinued(lineText(doc, firstLine - 1))) firstLine--;
  const textBefore = doc.getText().slice(doc.offsetAt({ line: firstLine, character: 0 }), doc.offsetAt(params.position));
  return provideCompletions(ast, getCatalog(), params.position, textBefore);
});

connection.onHover((params): Hover | null => {
  const ast = astCache.get(params.textDocument.uri);
  if (!ast) return null;
  const paths = createPathResolver(params.textDocument.uri, workspaceRoots);
  const certificate = paths ? provideCertificateHover(ast, params.position, new CertificateLoader(paths, settings.lint.certificates)) : null;
  return certificate ?? provideHover(ast, getCatalog(), params.position);
});

connection.onDocumentSymbol((params): DocumentSymbol[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideSymbols(ast) : [];
});

connection.onFoldingRanges((params): FoldingRange[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideFoldingRanges(ast) : [];
});

connection.onDefinition((params): Location[] => {
  const ast = astCache.get(params.textDocument.uri);
  if (!ast) return [];
  return provideDefinition(ast, params.position, createPathResolver(params.textDocument.uri, workspaceRoots));
});

connection.onDocumentLinks((params): DocumentLink[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideDocumentLinks(ast, createPathResolver(params.textDocument.uri, workspaceRoots)) : [];
});

connection.onCodeLens((params): CodeLens[] => {
  const ast = astCache.get(params.textDocument.uri);
  if (!ast || !settings.certViewCodeLens) return [];
  const paths = createPathResolver(params.textDocument.uri, workspaceRoots);
  return provideCertificateLenses(ast, paths, paths && new CertificateLoader(paths, settings.lint.certificates));
});

connection.onCodeAction((params): CodeAction[] => [
  ...provideQuickFixes(params.textDocument.uri, params.context.diagnostics),
  ...provideFalsePositiveReports(params.context),
]);

connection.onDocumentFormatting((params): TextEdit[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const ast = astCache.get(doc.uri) ?? parseApache(doc.getText(), doc.uri);
  return looksLikeApache(ast, getCatalog(), new ContextResolver(getCatalog(), ast)) ? formatEdits(doc.getText(), params.options) : [];
});

connection.onExecuteCommand((params) => {
  if (params.command !== CONVERT_TO_NGINX && params.command !== CONVERT_TO_CADDY) return null;
  const request = params.arguments?.[0] as ConversionRequest | undefined;
  if (!request || typeof request.uri !== 'string') throw new Error('The conversion command needs an Apache document URI.');
  const document = documents.get(request.uri);
  const ast = astCache.get(request.uri);
  if (!document || !ast) throw new Error('Open the Apache configuration before converting it.');
  return convertApache(document.getText(), ast, params.command, request.position);
});

function lineText(doc: TextDocument, line: number): string {
  return doc.getText({ start: { line, character: 0 }, end: { line: line + 1, character: 0 } }).replace(/\n$/, '');
}

async function refreshSettings(): Promise<void> {
  if (!hasConfigurationCapability) return;
  try {
    settings = parseServerSettings(await connection.workspace.getConfiguration('apache'));
  } catch {
    connection.console.error('Failed to read apache settings, using defaults.');
  }
}

documents.listen(connection);
connection.listen();
