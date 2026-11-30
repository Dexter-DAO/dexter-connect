// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import { signAccountChallenge } from './accountChallenge';
import { bytesToBase64url } from './base64';

const digest = new Uint8Array(32).map((_, i) => i + 1);
const request = { app: 'Claude', origin: 'https://claude.ai', returnUrl: 'https://claude.ai/cb', state: 's1' };
const credential = {
  id: 'Y3JlZA',
  response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'MEUCIQDer', userHandle: 'dXNlcg' },
};

describe('signAccountChallenge', () => {
  beforeEach(() => {
    webauthn.startAuthentication.mockReset();
    webauthn.browserSupportsWebAuthn.mockReturnValue(true);
  });

  it('signs the exact caller bytes and returns the raw assertion with the request context', async () => {
    webauthn.startAuthentication.mockResolvedValue(credential);
    const result = await signAccountChallenge({
      challenge: digest, rpId: 'dexter.cash', allowCredentialIds: ['Y3JlZA'], connectionRequest: request,
      principal: { kind: 'company', address: 'Principal111' },
    });
    const options = webauthn.startAuthentication.mock.calls[0][0].optionsJSON;
    expect(options.challenge).toBe(bytesToBase64url(digest));
    expect(options.rpId).toBe('dexter.cash');
    expect(options.allowCredentials).toEqual([{ id: 'Y3JlZA', type: 'public-key' }]);
    expect(options.userVerification).toBe('required');
    expect(result).toEqual({
      status: 'signed',
      assertion: { credentialId: 'Y3JlZA', authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'MEUCIQDer', userHandle: 'dXNlcg' },
      connectionRequest: request,
      principal: { kind: 'company', address: 'Principal111' },
    });
  });

  it('never defaults rpId or credentials', async () => {
    webauthn.startAuthentication.mockResolvedValue({ ...credential, response: { ...credential.response, userHandle: undefined } });
    const result = await signAccountChallenge({ challenge: digest });
    const options = webauthn.startAuthentication.mock.calls[0][0].optionsJSON;
    expect('rpId' in options).toBe(false);
    expect('allowCredentials' in options).toBe(false);
    expect(result.status === 'signed' && result.assertion.userHandle).toBeNull();
  });

  it('reports a dismissed prompt as cancelled, keeping the request', async () => {
    webauthn.startAuthentication.mockRejectedValue(Object.assign(new Error('dismissed'), { name: 'NotAllowedError' }));
    expect(await signAccountChallenge({ challenge: digest, connectionRequest: request })).toEqual({ status: 'cancelled', connectionRequest: request });
  });

  it('refuses without retrying', async () => {
    webauthn.startAuthentication.mockRejectedValue(Object.assign(new Error('bad rp'), { name: 'SecurityError' }));
    expect(await signAccountChallenge({ challenge: digest })).toMatchObject({ status: 'refused', reason: 'webauthn_failed' });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);

    webauthn.startAuthentication.mockResolvedValue({ ...credential, id: 'other' });
    expect(await signAccountChallenge({ challenge: digest, allowCredentialIds: ['Y3JlZA'] })).toMatchObject({ status: 'refused', reason: 'credential_not_allowed' });

    expect(await signAccountChallenge({ challenge: new Uint8Array(8) })).toMatchObject({ status: 'refused', reason: 'invalid_challenge' });
    webauthn.browserSupportsWebAuthn.mockReturnValue(false);
    expect(await signAccountChallenge({ challenge: digest })).toMatchObject({ status: 'refused', reason: 'webauthn_unavailable' });
  });
});
