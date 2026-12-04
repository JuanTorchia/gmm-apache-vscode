const executeCommand = jest.fn();
const getExtension = jest.fn();
const showInformationMessage = jest.fn();
jest.mock(
  'vscode',
  () => ({
    commands: { executeCommand },
    extensions: { getExtension },
    window: { showInformationMessage },
    Uri: { parse: (value: string) => ({ toString: () => value }) },
  }),
  { virtual: true }
);

import { filterCertViewLenses, openInCertView, OPEN_IN_CERTVIEW_COMMAND } from '../../client/src/certView';

const certLens = { command: { command: OPEN_IN_CERTVIEW_COMMAND, title: 'Open in CertView' } };
const otherLens = { command: { command: 'other', title: 'Other' } };

describe('CertView integration', () => {
  beforeEach(() => jest.clearAllMocks());

  it('hides the CertView lens when CertView is not installed', () => {
    expect(filterCertViewLenses([certLens, otherLens], false)).toEqual([otherLens]);
    expect(filterCertViewLenses([certLens, otherLens], true)).toEqual([certLens, otherLens]);
  });

  it('opens the certificate with CertView, activating it first', async () => {
    const activate = jest.fn();
    getExtension.mockReturnValue({ isActive: false, activate });
    await openInCertView('file:///etc/apache2/ssl/site.pem');
    expect(getExtension).toHaveBeenCalledWith('gmm.certview');
    expect(activate).toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledWith('certview.openCertificate', expect.objectContaining({}));
    expect(String(executeCommand.mock.calls[0][1])).toBe('file:///etc/apache2/ssl/site.pem');
  });

  it('points to CertView when it is missing', async () => {
    getExtension.mockReturnValue(undefined);
    showInformationMessage.mockResolvedValue('Show CertView');
    await openInCertView('file:///a.pem');
    expect(executeCommand).toHaveBeenCalledWith('workbench.extensions.search', 'gmm.certview');
  });
});
