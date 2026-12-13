const showQuickPick = jest.fn();
const openExternal = jest.fn();
jest.mock(
  'vscode',
  () => ({
    env: { openExternal },
    window: { showQuickPick },
    Uri: { parse: (value: string) => ({ toString: () => value }) },
  }),
  { virtual: true }
);

import { GITHUB_LINKS, openGitHubLinks } from '../../client/src/githubLinks';

describe('GitHub links command', () => {
  beforeEach(() => jest.clearAllMocks());

  it('opens the picked link in the browser', async () => {
    showQuickPick.mockResolvedValue(GITHUB_LINKS[1]);
    await openGitHubLinks();
    expect(String(openExternal.mock.calls[0][0])).toBe('https://github.com/JuanTorchia/gmm-apache-vscode/issues/new/choose');
  });

  it('opens nothing when the picker is dismissed', async () => {
    showQuickPick.mockResolvedValue(undefined);
    await openGitHubLinks();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
