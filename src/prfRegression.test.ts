// @vitest-environment happy-dom
//
// With no `prf` anywhere (not in the server's options, not from the page), every
// ceremony sends exactly what it sent before PRF support. The literal requests
// below were recorded from the code at 5eb6719, before this change; this file
// imports nothing PRF-specific so it runs against both.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({
  startAuthentication: vi.fn(), startRegistration: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true),
}));
vi.mock('@simplewebauthn/browser', () => webauthn);

import { enrollAccountIdentity, signInAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { openAccount } from './accountOperations';
import { signAccountChallenge } from './accountChallenge';
import { bytesToBase64, bytesToBase64url } from './base64';

const b64u = bytesToBase64url;
const userHandle = b64u(new Uint8Array(16).fill(1));
const credentialId = b64u(new Uint8Array(32).fill(3));
const challenge = b64u(new Uint8Array(32).fill(4));
const identityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'signed-identity-session', expiresAt: 2_000_000_000, expiresIn: 2_592_000, tokenType: 'Bearer' },
  credential: { userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])) },
};
const assertion = {
  id: credentialId, rawId: credentialId, type: 'public-key' as const, authenticatorAttachment: 'platform',
  response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw', userHandle },
  clientExtensionResults: {},
};

let wire: string[];
let replies: Response[];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

/** Every byte that left: each ceremony's options and each request's method, URL, headers and body. */
function recorded(): string {
  const ceremonies = [...webauthn.startAuthentication.mock.calls, ...webauthn.startRegistration.mock.calls]
    .map(([argument]) => `webauthn ${JSON.stringify(argument)}`);
  return [...ceremonies, ...wire].join('\n');
}

beforeEach(() => {
  wire = []; replies = [];
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/account');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    wire.push(`${init?.method ?? 'GET'} ${url} ${JSON.stringify(init?.headers ?? {})} ${String(init?.body ?? '')}`);
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request ${url}`);
    return reply;
  }));
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
  webauthn.startAuthentication.mockReset().mockResolvedValue(assertion);
  webauthn.startRegistration.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('no prf anywhere: requests unchanged', () => {
  it('sign-in', async () => {
    replies.push(json({ options: { challenge, rpId: 'dexter.cash', userVerification: 'required', timeout: 120000,
      extensions: { credProps: true } } }), json(identityResult));
    await signInAccountIdentity();
    expect(recorded()).toMatchInlineSnapshot(`
      "webauthn {"optionsJSON":{"challenge":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ","rpId":"dexter.cash","userVerification":"required","timeout":120000,"extensions":{"credProps":true}}}
      POST https://api.dexter.cash/api/connect/account-identity/login-challenge {"Content-Type":"application/json","Accept":"application/json"} {}
      POST https://api.dexter.cash/api/connect/account-identity/login {"Content-Type":"application/json","Accept":"application/json"} {"credential":{"id":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","rawId":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","type":"public-key","authenticatorAttachment":"platform","response":{"clientDataJSON":"YQ","authenticatorData":"Yg","signature":"Yw","userHandle":"AQEBAQEBAQEBAQEBAQEBAQ"},"clientExtensionResults":{}}}"
    `);
  });

  it('creation', async () => {
    webauthn.startRegistration.mockResolvedValue({
      id: credentialId, rawId: credentialId, type: 'public-key', authenticatorAttachment: 'platform',
      response: { clientDataJSON: 'YQ', attestationObject: 'Yg', transports: ['internal'] },
      clientExtensionResults: { credProps: { rk: true } },
    });
    replies.push(json({ options: {
      challenge, rp: { id: 'dexter.cash', name: 'Dexter' },
      user: { id: userHandle, name: 'generated', displayName: 'generated' },
      authenticatorSelection: { userVerification: 'required', residentKey: 'required' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }], timeout: 120000, extensions: { credProps: true },
    } }), json(identityResult));
    await enrollAccountIdentity({ name: 'Laptop' });
    expect(recorded()).toMatchInlineSnapshot(`
      "webauthn {"optionsJSON":{"challenge":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ","rp":{"id":"dexter.cash","name":"Dexter"},"user":{"id":"AQEBAQEBAQEBAQEBAQEBAQ","name":"Laptop","displayName":"Laptop"},"authenticatorSelection":{"userVerification":"required","residentKey":"required"},"pubKeyCredParams":[{"type":"public-key","alg":-7}],"timeout":120000,"extensions":{"credProps":true}}}
      POST https://api.dexter.cash/api/connect/account-identity/enroll-challenge {"Content-Type":"application/json","Accept":"application/json"} {}
      POST https://api.dexter.cash/api/connect/account-identity/enroll {"Content-Type":"application/json","Accept":"application/json"} {"credential":{"id":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","rawId":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","type":"public-key","authenticatorAttachment":"platform","response":{"clientDataJSON":"YQ","attestationObject":"Yg","transports":["internal"]},"clientExtensionResults":{"credProps":{"rk":true}}}}"
    `);
  });

  it('approvals', async () => {
    const account = { principal: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm', wallet: '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch', status: 'ready', nextStep: null };
    replies.push(json({ account: null }), json({
      operationId: 'op_create-account', step: 'create-account', stepsRemaining: 1, summary: 'Create',
      publicKey: {
        challenge, rpId: 'dexter.cash', allowCredentials: [{ type: 'public-key', id: credentialId }],
        userVerification: 'required', timeout: 120000, extensions: { credProps: true },
      },
    }), json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }), json({ account }));
    await openAccount({ identity: identityResult as AccountIdentityResult });
    expect(recorded()).toMatchInlineSnapshot(`
      "webauthn {"optionsJSON":{"challenge":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ","rpId":"dexter.cash","allowCredentials":[{"type":"public-key","id":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM"}],"userVerification":"required","timeout":120000}}
      GET https://api.dexter.cash/api/account/v1/me {"Accept":"application/json","Authorization":"Bearer signed-identity-session"} 
      POST https://api.dexter.cash/api/account/v1/setup/prepare {"Accept":"application/json","Authorization":"Bearer signed-identity-session","Content-Type":"application/json","x-dexter-for-passkey":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM"} {}
      POST https://api.dexter.cash/api/account/v1/setup/complete {"Accept":"application/json","Authorization":"Bearer signed-identity-session","Content-Type":"application/json","x-dexter-for-passkey":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM"} {"operationId":"op_create-account","assertion":{"credentialId":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","authenticatorData":"Yg","clientDataJSON":"YQ","signature":"Yw","userHandle":"AQEBAQEBAQEBAQEBAQEBAQ"}}
      GET https://api.dexter.cash/api/account/v1/me {"Accept":"application/json","Authorization":"Bearer signed-identity-session"} "
    `);
  });

  it('challenge signing', async () => {
    const result = await signAccountChallenge({
      challenge: new Uint8Array(32).fill(4), rpId: 'dexter.cash', allowCredentialIds: [credentialId], timeoutMs: 60000,
    });
    expect(recorded()).toMatchInlineSnapshot(`"webauthn {"optionsJSON":{"challenge":"BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ","rpId":"dexter.cash","allowCredentials":[{"id":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","type":"public-key"}],"userVerification":"required","timeout":60000}}"`);
    expect(JSON.stringify(result)).toMatchInlineSnapshot(`"{"status":"signed","assertion":{"credentialId":"AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM","authenticatorData":"Yg","clientDataJSON":"YQ","signature":"Yw","userHandle":"AQEBAQEBAQEBAQEBAQEBAQ"}}"`);
  });
});
