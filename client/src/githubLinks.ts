import { env, QuickPickItem, Uri, window } from 'vscode';
import { REPOSITORY_URL } from './ratingPrompt';

export const GITHUB_LINKS_COMMAND = 'apache.openGitHubLinks';

interface LinkItem extends QuickPickItem {
  readonly url: string;
}

export const GITHUB_LINKS: readonly LinkItem[] = [
  { label: '$(star) Star on GitHub', detail: 'A star helps other developers find the extension.', url: REPOSITORY_URL },
  { label: '$(issues) Report an issue', detail: 'Bugs, false positives and missing directives.', url: `${REPOSITORY_URL}/issues/new/choose` },
  { label: '$(comment-discussion) Ask a question or suggest a feature', detail: 'GitHub Discussions.', url: `${REPOSITORY_URL}/discussions` },
];

export async function openGitHubLinks(): Promise<void> {
  const picked = await window.showQuickPick(GITHUB_LINKS, { placeHolder: 'Apache Config (GMM) on GitHub' });
  if (picked) await env.openExternal(Uri.parse(picked.url));
}
