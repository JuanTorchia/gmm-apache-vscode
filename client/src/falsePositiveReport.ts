import { env, Uri } from 'vscode';
import { REPOSITORY_URL } from './ratingPrompt';

export const REPORT_FALSE_POSITIVE_COMMAND = 'apache.reportFalsePositive';

/** Opens the false positive form with the rule and the versions filled in. The user writes the rest. */
export async function reportFalsePositive(rule: string, httpdVersion: string, extensionVersion: string): Promise<void> {
  // Except for `template` and `title`, the keys are field IDs of .github/ISSUE_TEMPLATE/false_positive.yml.
  const query = new URLSearchParams({
    template: 'false_positive.yml',
    title: `False positive: ${rule}`,
    rule,
    'extension-version': extensionVersion,
    'httpd-version': httpdVersion,
  });
  await env.openExternal(Uri.parse(`${REPOSITORY_URL}/issues/new?${query.toString()}`));
}
