import { env, ExtensionContext, Uri, window, workspace } from 'vscode';
import {
  applyAnswer,
  INITIAL_RATING_PROMPT_STATE,
  RatingPromptAnswer,
  RatingPromptState,
  recordUse,
  REPOSITORY_URL,
  reviewUrl,
  shouldPrompt,
} from './ratingPrompt';

const STATE_KEY = 'apache.ratingPrompt';
const RATE_ACTION = 'Rate';
const STAR_ACTION = 'Star on GitHub';
const LATER_ACTION = 'Later';
const NEVER_ACTION = "Don't ask again";

const ANSWERS: Readonly<Record<string, RatingPromptAnswer>> = {
  [RATE_ACTION]: 'rate',
  [STAR_ACTION]: 'star',
  [LATER_ACTION]: 'later',
  [NEVER_ACTION]: 'never',
};

/** Called after the language server validated an Apache file or a conversion succeeded. */
export type SuccessfulUseListener = () => void;

/**
 * Counts days with a successful use and, after enough of them, occasionally asks for
 * a review or a GitHub star. Nothing is sent anywhere; links open only on click.
 */
export function createRatingPrompt(context: ExtensionContext): SuccessfulUseListener {
  const isFirstSession = readState(context).firstUseAt === undefined;
  let promptedThisSession = false;

  const onSuccessfulUse = async (): Promise<void> => {
    const now = new Date();
    const previous = readState(context);
    const state = recordUse(previous, now);
    if (state === previous) return;
    await context.globalState.update(STATE_KEY, state);

    if (!isEnabled() || !shouldPrompt(state, { isFirstSession, promptedThisSession }, now)) return;
    promptedThisSession = true;
    await showPrompt(context);
  };

  return () => {
    onSuccessfulUse().catch(() => undefined);
  };
}

async function showPrompt(context: ExtensionContext): Promise<void> {
  const selected = await window.showInformationMessage(
    'Is Apache Config (GMM) useful to you? A rating or a GitHub star helps other developers find it.',
    RATE_ACTION,
    STAR_ACTION,
    LATER_ACTION,
    NEVER_ACTION
  );
  const answer = selected === undefined ? undefined : ANSWERS[selected];
  await context.globalState.update(STATE_KEY, applyAnswer(readState(context), answer, new Date()));

  if (answer === 'rate') {
    const { publisher, name } = context.extension.packageJSON as { publisher: string; name: string };
    await env.openExternal(Uri.parse(reviewUrl(env.appName, publisher, name)));
  } else if (answer === 'star') {
    await env.openExternal(Uri.parse(REPOSITORY_URL));
  }
}

function readState(context: ExtensionContext): RatingPromptState {
  return context.globalState.get<RatingPromptState>(STATE_KEY, INITIAL_RATING_PROMPT_STATE);
}

function isEnabled(): boolean {
  return workspace.getConfiguration('apache').get<boolean>('ratingPrompt.enabled', true);
}
