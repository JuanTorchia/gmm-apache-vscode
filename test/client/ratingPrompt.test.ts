import {
  applyAnswer,
  INITIAL_RATING_PROMPT_STATE,
  MAX_PROMPTS,
  MIN_DAYS_SINCE_FIRST_USE,
  MIN_USE_DAYS,
  RatingPromptState,
  recordUse,
  reviewUrl,
  shouldPrompt,
  SNOOZE_DAYS,
} from '../../client/src/ratingPrompt';

const DAY_MS = 24 * 60 * 60 * 1000;
const start = new Date(2026, 0, 1, 12);
const laterSession = { isFirstSession: false, promptedThisSession: false };
const daysAfterStart = (days: number) => new Date(start.getTime() + days * DAY_MS);

function eligibleState(): RatingPromptState {
  let state = INITIAL_RATING_PROMPT_STATE;
  for (let day = 0; day < MIN_USE_DAYS; day++) state = recordUse(state, daysAfterStart(day));
  return state;
}

describe('rating prompt policy', () => {
  it('counts each calendar day once', () => {
    const once = recordUse(INITIAL_RATING_PROMPT_STATE, start);
    expect(recordUse(once, new Date(start.getTime() + 60_000))).toBe(once);
    expect(recordUse(once, daysAfterStart(1)).useDays).toBe(2);
    expect(once.firstUseAt).toBe(start.getTime());
  });

  it('prompts only after enough days of use and enough time since the first use', () => {
    const eligibleAt = daysAfterStart(MIN_DAYS_SINCE_FIRST_USE);
    expect(shouldPrompt(eligibleState(), laterSession, eligibleAt)).toBe(true);
    expect(shouldPrompt(eligibleState(), laterSession, daysAfterStart(MIN_DAYS_SINCE_FIRST_USE - 1))).toBe(false);
    const tooFewDays = { ...eligibleState(), useDays: MIN_USE_DAYS - 1 };
    expect(shouldPrompt(tooFewDays, laterSession, eligibleAt)).toBe(false);
    expect(shouldPrompt(INITIAL_RATING_PROMPT_STATE, laterSession, eligibleAt)).toBe(false);
  });

  it('never prompts in the first session or twice in one session', () => {
    const eligibleAt = daysAfterStart(MIN_DAYS_SINCE_FIRST_USE);
    expect(shouldPrompt(eligibleState(), { isFirstSession: true, promptedThisSession: false }, eligibleAt)).toBe(false);
    expect(shouldPrompt(eligibleState(), { isFirstSession: false, promptedThisSession: true }, eligibleAt)).toBe(false);
  });

  it.each(['rate', 'star', 'never'] as const)('stops prompting after "%s"', (answer) => {
    const now = daysAfterStart(MIN_DAYS_SINCE_FIRST_USE);
    const answered = applyAnswer(eligibleState(), answer, now);
    expect(answered.done).toBe(true);
    expect(shouldPrompt(answered, laterSession, daysAfterStart(365))).toBe(false);
  });

  it.each(['later', undefined] as const)('snoozes after %s and gives up after the last prompt', (answer) => {
    const firstPrompt = daysAfterStart(MIN_DAYS_SINCE_FIRST_USE);
    const snoozed = applyAnswer(eligibleState(), answer, firstPrompt);
    expect(shouldPrompt(snoozed, laterSession, new Date(firstPrompt.getTime() + (SNOOZE_DAYS - 1) * DAY_MS))).toBe(false);
    const secondPrompt = new Date(firstPrompt.getTime() + SNOOZE_DAYS * DAY_MS);
    expect(shouldPrompt(snoozed, laterSession, secondPrompt)).toBe(true);

    const exhausted = applyAnswer(snoozed, answer, secondPrompt);
    expect(exhausted.promptCount).toBe(MAX_PROMPTS);
    expect(shouldPrompt(exhausted, laterSession, daysAfterStart(365))).toBe(false);
  });

  it('sends Microsoft VS Code to Marketplace reviews and other editors to Open VSX', () => {
    expect(reviewUrl('Visual Studio Code', 'gmm', 'gmm-apache-vscode')).toBe(
      'https://marketplace.visualstudio.com/items?itemName=gmm.gmm-apache-vscode&ssr=false#review-details'
    );
    expect(reviewUrl('Visual Studio Code - Insiders', 'gmm', 'gmm-apache-vscode')).toContain('marketplace.visualstudio.com');
    for (const appName of ['VSCodium', 'Cursor', 'Windsurf']) {
      expect(reviewUrl(appName, 'gmm', 'gmm-apache-vscode')).toBe(
        'https://open-vsx.org/extension/gmm/gmm-apache-vscode/reviews'
      );
    }
  });
});
