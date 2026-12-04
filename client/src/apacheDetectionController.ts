import { Disposable, ExtensionContext, languages, TextDocument, workspace } from 'vscode';
import { isDetectionCandidate, looksLikeApacheConfig } from './apacheDetection';

const APACHE_LANGUAGE_ID = 'apache';

/** VS Code calls the controller needs, injectable for unit tests. */
export interface DetectionApi {
  textDocuments(): readonly TextDocument[];
  onDidOpenTextDocument(listener: (doc: TextDocument) => void): Disposable;
  setTextDocumentLanguage(doc: TextDocument, languageId: string): Thenable<TextDocument>;
}

const vscodeApi: DetectionApi = {
  textDocuments: () => workspace.textDocuments,
  onDidOpenTextDocument: (listener) => workspace.onDidOpenTextDocument(listener),
  setTextDocumentLanguage: (doc, languageId) => languages.setTextDocumentLanguage(doc, languageId),
};

/**
 * Switch `sites-available/*`, `conf.d/*.conf` and other ambiguous files that contain
 * Apache sections or directives to the Apache language. Each document is evaluated
 * once per session, so a manual language choice is never overridden.
 * @param context Extension context that owns the listener.
 * @param api VS Code calls; replaced in tests.
 */
export function registerApacheDetection(context: ExtensionContext, api: DetectionApi = vscodeApi): void {
  const evaluated = new Set<string>();
  const detect = (doc: TextDocument): void => {
    const key = doc.uri.toString();
    if (evaluated.has(key)) return;
    evaluated.add(key);
    const candidate = isDetectionCandidate({ languageId: doc.languageId, fileName: doc.fileName, uriScheme: doc.uri.scheme });
    if (!candidate || !looksLikeApacheConfig(doc.getText())) return;
    Promise.resolve(api.setTextDocumentLanguage(doc, APACHE_LANGUAGE_ID)).catch(() => undefined);
  };
  context.subscriptions.push(api.onDidOpenTextDocument(detect));
  api.textDocuments().forEach(detect);
}
