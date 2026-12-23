// @vitest-environment happy-dom
//
// connect's half of the session cookie, on the wire: signing in and creating, every Account call, and signing out.
//   2.  Setting off: no request carries credentials: 'include'.
//   3.  Setting on: sign-in and create send sessionTransport: "cookie" with credentials: 'include'.
//   4.  A cookie answer (no token) is a signed-in session; every later call goes with the cookie and no header.
//   5.  A token answer with the setting on is today's session, and every call after it is today's call.
//   The hosted ceremony answers another origin, so it always asks for a token.
//   12. The setting is fixed once connect has signed in, called the Account or signed out.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), startRegistration: vi.fn(),
}));
vi.mock('./popup', () => ({
  shouldUsePopup: vi.fn((transport?: string) => transport === 'popup'), openCeremonyPopup: vi.fn(),
}));

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import {
  enrollAccountAccess, enrollAccountIdentity, signInAccountAccess, signInAccountIdentity, signOutAccountIdentity,
  type AccountIdentityResult,
} from './accountIdentity';
import { denyConnectionRequest, getAccount, setOwnerName } from './accountOperations';
import { bytesToBase64, bytesToBase64url } from './base64';
import { runHostedCeremony } from './hosted';
import { openCeremonyPopup } from './popup';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';

const userHandle = bytesToBase64url(new Uint8Array(16).fill(1));
const credentialId = bytesToBase64url(new Uint8Array(32).fill(3));
const challenge = bytesToBase64url(new Uint8Array(32).fill(4));
const credential = {
  userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])), prfEnabled: true,
};
const EXPIRES_AT = Math.floor(Date.now() / 1000) + 3600;
const tokenSession = { accessToken: 'signed-identity-session', expiresAt: EXPIRES_AT, expiresIn: 3600, tokenType: 'Bearer' as const };
const tokenAnswer = { profile: 'account-identity-v1' as const, credential, session: tokenSession };
const cookieAnswer = { profile: 'account-identity-v1' as const, credential, session: { expiresAt: EXPIRES_AT, expiresIn: 3600 } };
const cookieSession = { transport: 'cookie' as const, expiresAt: EXPIRES_AT, expiresIn: 3600 };
const bearerIdentity: AccountIdentityResult = tokenAnswer;
const cookieIdentity: AccountIdentityResult = { ...tokenAnswer, session: cookieSession };
const authentication = {
  id: credentialId, rawId: credentialId, type: 'public-key' as const, clientExtensionResults: {},
  response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw', userHandle },
};
const registration = {
  id: credentialId, rawId: credentialId, type: 'public-key' as const, clientExtensionResults: {},
  response: { clientDataJSON: 'YQ', attestationObject: 'Yg' },
};
const loginChallenge = { options: { challenge, rpId: 'dexter.cash', userVerification: 'required' } };
const enrollChallenge = { options: {
  challenge, rp: { id: 'dexter.cash', name: 'Dexter' },
  user: { id: userHandle, name: 'generated', displayName: 'generated' },
  authenticatorSelection: { userVerification: 'required', residentKey: 'required' },
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
} };
const request = { request_id: 'vpair_abc123', decline_token: '1'.repeat(64) };
const proof = { accessToken: 'distinct-request-proof', expiresAt: EXPIRES_AT, expiresIn: 300, tokenType: 'Bearer' as const };

type Sent = { url: string; init: RequestInit };
let sent: Sent[] = [];
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
/** Answer the requests in turn; anything past the list gets a 500. Every request is kept in `sent`. */
function serve(...answers: Response[]) {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answers.shift() ?? json({ error: 'internal_error' }, 500);
  }));
}
const headers = (init: RequestInit) => init.headers as Record<string, string>;
const bodyOf = (init: RequestInit) => (init.body === undefined ? undefined : JSON.parse(init.body as string));
const at = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });

/** A read, a rename, a write, and both sign-outs: one of every method connect sends to the Account. */
async function everyAccountCall(identity: AccountIdentityResult) {
  await getAccount({ identity }).catch(() => undefined);
  await setOwnerName({ identity, name: 'Fieldnote' }).catch(() => undefined);
  await denyConnectionRequest({ identity, requestId: 'req_1' }).catch(() => undefined);
  await signOutAccountIdentity({ identity }).catch(() => undefined);
  await signOutAccountIdentity({ identity, everywhere: true }).catch(() => undefined);
}

beforeEach(() => {
  resetConnectSettingsForTests();
  vi.clearAllMocks();
  at('https://dexter.cash/account');
  vi.mocked(startAuthentication).mockResolvedValue(authentication);
  vi.mocked(startRegistration).mockResolvedValue(registration);
});
afterEach(() => { vi.unstubAllGlobals(); resetConnectSettingsForTests(); });

describe('2. with the setting off', () => {
  it('no request carries credentials: include, through sign-in, create, every Account call and sign-out', async () => {
    serve(json(loginChallenge), json(tokenAnswer), json(enrollChallenge), json(tokenAnswer));
    const signedIn = await signInAccountIdentity();
    await enrollAccountIdentity();
    const before = sent;
    serve();
    await everyAccountCall(signedIn);
    const all = [...before, ...sent];
    expect(all).toHaveLength(9);
    expect(all.filter(({ init }) => init.credentials !== 'omit')).toEqual([]);
    expect(all.filter(({ init }) => bodyOf(init)?.sessionTransport !== undefined)).toEqual([]);
  });

  it('a session with no token is refused before any request, as one with no token always was', async () => {
    serve();
    await expect(getAccount({ identity: cookieIdentity })).rejects.toMatchObject({ code: 'account_session_required' });
    await expect(signOutAccountIdentity({ identity: cookieIdentity })).rejects.toMatchObject({ code: 'account_session_required' });
    expect(sent).toEqual([]);
  });

  it('an answer with no token is refused, as it always was', async () => {
    serve(json(loginChallenge), json(cookieAnswer));
    await expect(signInAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
  });
});

describe('3. with the setting on, sign-in and create ask for the cookie', () => {
  it('the completing sign-in and create send sessionTransport cookie with credentials include; the challenges do not', async () => {
    cookieOn();
    serve(json(loginChallenge), json(cookieAnswer), json(enrollChallenge), json(cookieAnswer));
    await signInAccountIdentity();
    await enrollAccountIdentity({ name: 'Fieldnote' });
    expect(sent.map(({ url, init }) => [url, init.credentials, bodyOf(init).sessionTransport])).toEqual([
      ['https://api.dexter.cash/api/connect/account-identity/login-challenge', 'omit', undefined],
      ['https://api.dexter.cash/api/connect/account-identity/login', 'include', 'cookie'],
      ['https://api.dexter.cash/api/connect/account-identity/enroll-challenge', 'omit', undefined],
      ['https://api.dexter.cash/api/connect/account-identity/enroll', 'include', 'cookie'],
    ]);
    expect(bodyOf(sent[1].init)).toEqual({ credential: authentication, sessionTransport: 'cookie' });
    expect(bodyOf(sent[3].init)).toEqual({ credential: registration, sessionTransport: 'cookie' });
    for (const { init } of sent) {
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
      expect(headers(init)).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
    }
  });

  it('the first-party request\'s sign-in and create ask for it too, and keep the request\'s own refusal proof', async () => {
    cookieOn();
    at('https://dexter.cash/tabs/setup?request_id=vpair_abc123');
    serve(json(loginChallenge), json({ ...cookieAnswer, refusalProof: proof }),
      json(enrollChallenge), json({ ...cookieAnswer, refusalProof: proof }));
    const signedIn = await signInAccountAccess({ accountRequest: request });
    const created = await enrollAccountAccess({ accountRequest: request, name: 'Fieldnote' });
    for (const result of [signedIn, created]) {
      expect(result.session).toEqual(cookieSession);
      expect(result.refusalProof).toEqual(proof);
    }
    expect(bodyOf(sent[1].init)).toEqual({ credential: authentication, accountRequest: request, sessionTransport: 'cookie' });
    expect(bodyOf(sent[3].init)).toEqual({ credential: registration, accountRequest: request, sessionTransport: 'cookie' });
    expect([sent[1].init.credentials, sent[3].init.credentials]).toEqual(['include', 'include']);
  });
});

describe('4. a cookie answer, and every call after it', () => {
  it('a sign-in answered with no token is a signed-in cookie session, and nothing is written to storage', async () => {
    cookieOn();
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    serve(json(loginChallenge), json(cookieAnswer), json(enrollChallenge), json(cookieAnswer));
    for (const result of [await signInAccountIdentity(), await enrollAccountIdentity()]) {
      expect(result).toEqual({ profile: 'account-identity-v1', credential, session: cookieSession });
      expect(Object.isFrozen(result.session)).toBe(true);
      expect(JSON.stringify(result)).not.toContain('accessToken');
    }
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
  });

  it('every later call: no Authorization, credentials include, and JSON Content-Type on every call that is not a GET', async () => {
    cookieOn();
    serve(json(loginChallenge), json(cookieAnswer));
    const identity = await signInAccountIdentity();
    // C15: by cookie a rename reads whose session it is first, so there is one GET more.
    serve(json({}), json({}), json({}), json({}), new Response(null, { status: 204 }), new Response(null, { status: 204 }));
    await everyAccountCall(identity);
    expect(sent.map(({ init }) => init.method)).toEqual(['GET', 'GET', 'PATCH', 'POST', 'DELETE', 'DELETE']);
    expect(sent.slice(4).map(({ url }) => url)).toEqual([
      'https://api.dexter.cash/api/connect/account-identity/session',
      'https://api.dexter.cash/api/connect/account-identity/session?scope=all',
    ]);
    for (const { init } of sent) {
      expect(Object.keys(headers(init)).map(name => name.toLowerCase())).not.toContain('authorization');
      expect(init).toMatchObject({ credentials: 'include', redirect: 'error', cache: 'no-store' });
      expect(headers(init).Accept).toBe('application/json');
      expect(headers(init)['Content-Type']).toBe(init.method === 'GET' ? undefined : 'application/json');
    }
    expect(bodyOf(sent[0].init)).toBeUndefined();
    expect(sent[4].init.body).toBeUndefined();
  });

  it('a cookie sign-out answers as today: 204 done, 401 already signed out, everywhere needs a live session', async () => {
    cookieOn();
    serve(new Response(null, { status: 204 }), json({ error: 'unauthorized' }, 401), json({ error: 'unauthorized' }, 401));
    await expect(signOutAccountIdentity({ identity: cookieIdentity })).resolves.toBeUndefined();
    await expect(signOutAccountIdentity({ identity: cookieIdentity })).resolves.toBeUndefined();
    await expect(signOutAccountIdentity({ identity: cookieIdentity, everywhere: true })).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('an expired cookie session makes no call', async () => {
    cookieOn();
    serve();
    const expired: AccountIdentityResult = { ...cookieIdentity, session: { ...cookieSession, expiresAt: 1 } };
    await expect(getAccount({ identity: expired })).rejects.toMatchObject({ code: 'account_session_expired' });
    expect(sent).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['no expiry', { expiresIn: 3600 }],
    ['a zero expiry', { expiresAt: 0, expiresIn: 3600 }],
    ['a text expiry', { expiresAt: String(EXPIRES_AT), expiresIn: 3600 }],
    ['no remaining life', { expiresAt: EXPIRES_AT }],
    ['no session at all', undefined],
  ])('refuses a cookie answer with %s', async (_label, session) => {
    cookieOn();
    serve(json(loginChallenge), json({ ...cookieAnswer, session }), json(enrollChallenge), json({ ...cookieAnswer, session }));
    await expect(signInAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    await expect(enrollAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_request_uncertain' });
  });
});

// Changed by N3 (MAIN COORDINATOR, Dec 22): with the setting on, a token in the answer is no longer kept as a Bearer
// session; it is dropped and the answer is read as a cookie answer. With the setting off it is today's session.
describe('5. a token answer', () => {
  it('with the setting off is today\'s session, and every call after it is today\'s call', async () => {
    serve(json(loginChallenge), json(tokenAnswer));
    const signedIn = await signInAccountIdentity();
    expect(signedIn).toEqual(tokenAnswer);
    serve();
    await everyAccountCall(signedIn);
    for (const { init } of sent) {
      expect(init.credentials).toBe('omit');
      expect(headers(init).Authorization).toBe('Bearer signed-identity-session');
    }
    // The sign-out DELETE sends what it sent before, and since 0.45.0 the passkey it is for (C18).
    expect(headers(sent[3].init)).toEqual({ Accept: 'application/json', Authorization: 'Bearer signed-identity-session',
      'x-dexter-for-passkey': signedIn.credential.credentialId });
  });

  it('with the setting on has its token dropped: a cookie session, and every call after it goes with the cookie', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    cookieOn();
    serve(json(loginChallenge), json(tokenAnswer));
    const signedIn = await signInAccountIdentity();
    expect(signedIn.session).toEqual(cookieSession);
    expect(JSON.stringify(signedIn)).not.toContain('signed-identity-session');
    expect(warn).toHaveBeenCalledTimes(1);
    serve();
    await everyAccountCall(signedIn);
    for (const { init } of sent) {
      expect(init.credentials).toBe('include');
      expect(Object.keys(headers(init)).map(name => name.toLowerCase())).not.toContain('authorization');
    }
    warn.mockRestore();
  });
});

describe('the hosted ceremony answers another origin: with the setting on it still asks for a token', () => {
  it.each(['account-signin', 'account-enroll'] as const)('%s sends no sessionTransport, omits credentials, and refuses an answer with no token', async operation => {
    cookieOn();
    at('https://dexter.cash/connect');
    const options = operation === 'account-signin' ? loginChallenge : enrollChallenge;
    const run = () => (operation === 'account-signin'
      ? runHostedCeremony({ operation: 'account-signin' }) : runHostedCeremony({ operation: 'account-enroll' }));
    serve(json(options), json(tokenAnswer));
    expect(await run()).toEqual(tokenAnswer);
    expect(sent.map(({ init }) => [init.credentials, bodyOf(init).sessionTransport])).toEqual([['omit', undefined], ['omit', undefined]]);
    serve(json(options), json(cookieAnswer));
    await expect(run()).rejects.toMatchObject({
      code: operation === 'account-signin' ? 'account_identity_result_malformed' : 'account_identity_request_uncertain',
    });
    // Outside the hosted ceremony the setting holds again.
    at('https://dexter.cash/account');
    serve(json(loginChallenge), json(cookieAnswer));
    expect((await signInAccountIdentity()).session).toEqual(cookieSession);
  });

  it('a popup\'s result with no token is refused: it comes from the hosted page, which always answers with a token', async () => {
    cookieOn();
    vi.mocked(openCeremonyPopup).mockResolvedValueOnce(cookieAnswer);
    await expect(signInAccountIdentity({ transport: 'popup' })).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    vi.mocked(openCeremonyPopup).mockResolvedValueOnce(tokenAnswer);
    expect(await signInAccountIdentity({ transport: 'popup' })).toEqual(tokenAnswer);
  });
});

describe('12. the setting is fixed once connect has called Dexter', () => {
  it('after an Account call', async () => {
    serve();
    await getAccount({ identity: bearerIdentity }).catch(() => undefined);
    expect(() => cookieOn()).toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
  });

  it('after a sign-in', async () => {
    serve(json(loginChallenge), json(tokenAnswer));
    await signInAccountIdentity();
    expect(() => cookieOn()).toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
  });

  it('after a sign-out', async () => {
    serve(new Response(null, { status: 204 }));
    await signOutAccountIdentity({ identity: bearerIdentity });
    expect(() => cookieOn()).toThrow(expect.objectContaining({ code: 'session_transport_fixed' }));
  });
});
