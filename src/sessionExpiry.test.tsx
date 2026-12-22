// @vitest-environment happy-dom
//
// The expiry is the server's (MAIN COORDINATOR, Dec 22, 2:17 AM): connect takes the expiry Dexter states and refuses
// only an answer that is malformed (not a number, or not in the future by this page's clock). No upper bound of
// connect's own. Every lifetime below is this file's own fixture, not a fact about the server.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), startRegistration: vi.fn(),
}));
vi.mock('./popup', () => ({
  shouldUsePopup: vi.fn((transport?: string) => transport === 'popup'), openCeremonyPopup: vi.fn(),
}));

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { enrollAccountIdentity, signInAccountAccess, signInAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { acceptAccountSession, currentAccountSession, resetAccountSessionForTests } from './accountSession';
import { bytesToBase64, bytesToBase64url } from './base64';
import { openCeremonyPopup } from './popup';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';

const DAY = 24 * 60 * 60;
const YEAR = 365 * DAY;
const userHandle = bytesToBase64url(new Uint8Array(16).fill(1));
const credentialId = bytesToBase64url(new Uint8Array(32).fill(3));
const challenge = bytesToBase64url(new Uint8Array(32).fill(4));
const credential = {
  userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])), prfEnabled: true,
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const bearer = (expiresIn: number, expiresAt = nowSeconds() + expiresIn) =>
  ({ accessToken: 'signed-identity-session', tokenType: 'Bearer' as const, expiresAt, expiresIn });
const answer = (session: unknown, extra: Record<string, unknown> = {}) =>
  ({ profile: 'account-identity-v1', credential, session, ...extra });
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
const json = (value: unknown) => new Response(JSON.stringify(value));
const serve = (...answers: Response[]) => vi.stubGlobal('fetch', vi.fn(async () => answers.shift()!));
const at = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  vi.clearAllMocks();
  at('https://dexter.cash/account');
  vi.mocked(startAuthentication).mockResolvedValue(authentication);
  vi.mocked(startRegistration).mockResolvedValue(registration);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetAccountSessionForTests();
  resetConnectSettingsForTests();
});

describe('a Bearer sign-in or create answer takes the expiry Dexter states', () => {
  it.each([['one year', YEAR], ['30 days', 30 * DAY], ['one day', DAY]])('accepts and keeps a session that lasts %s', async (_label, life) => {
    const session = bearer(life);
    serve(json(loginChallenge), json(answer(session)), json(enrollChallenge), json(answer(session)));
    const signedIn = await signInAccountIdentity();
    expect(signedIn.session).toEqual(session);
    expect((await enrollAccountIdentity()).session).toEqual(session);
    acceptAccountSession(signedIn);
    expect(currentAccountSession()?.session).toEqual(session);
    expect(sessionStorage.getItem('dexter.account.credential-session.v1')).toBe('signed-identity-session');
  });

  it('accepts a year-long session from the hosted popup too', async () => {
    const session = bearer(YEAR);
    vi.mocked(openCeremonyPopup).mockResolvedValueOnce(answer(session));
    expect((await signInAccountIdentity({ transport: 'popup' })).session).toEqual(session);
  });

  it.each<[string, unknown]>([
    ['an expiry already past', bearer(3600, nowSeconds() - 60)],
    ['an expiry of right now', bearer(3600, nowSeconds())],
    ['a text expiry', { ...bearer(3600), expiresAt: String(nowSeconds() + 3600) }],
    ['a text remaining life', { ...bearer(3600), expiresIn: '3600' }],
    ['a fractional expiry', { ...bearer(3600), expiresAt: nowSeconds() + 3600.5 }],
  ])('refuses an answer with %s', async (_label, session) => {
    serve(json(loginChallenge), json(answer(session)), json(enrollChallenge), json(answer(session)));
    await expect(signInAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    await expect(enrollAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_request_uncertain' });
  });
});

describe('a cookie answer follows the same rule', () => {
  const cookieAnswer = (expiresIn: unknown, expiresAt: unknown) => answer({ expiresAt, expiresIn });

  it('accepts a session that lasts one year', async () => {
    configureDexterConnect({ sessionTransport: 'cookie' });
    const expiresAt = nowSeconds() + YEAR;
    serve(json(loginChallenge), json(cookieAnswer(YEAR, expiresAt)));
    expect((await signInAccountIdentity()).session).toEqual({ transport: 'cookie', expiresAt, expiresIn: YEAR });
  });

  it.each<[string, unknown, unknown]>([
    ['an expiry already past', 3600, nowSeconds() - 60],
    ['a text expiry', 3600, String(nowSeconds() + 3600)],
    ['a text remaining life', '3600', nowSeconds() + 3600],
  ])('refuses an answer with %s', async (_label, expiresIn, expiresAt) => {
    configureDexterConnect({ sessionTransport: 'cookie' });
    serve(json(loginChallenge), json(cookieAnswer(expiresIn, expiresAt)), json(enrollChallenge), json(cookieAnswer(expiresIn, expiresAt)));
    await expect(signInAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    await expect(enrollAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_request_uncertain' });
  });
});

describe('the request\'s refusal proof', () => {
  const request = { request_id: 'vpair_abc123', decline_token: '1'.repeat(64) };
  const review = 'https://dexter.cash/tabs/setup?request_id=vpair_abc123';
  const proof = (expiresAt: number) => ({ accessToken: 'distinct-request-proof', tokenType: 'Bearer', expiresAt, expiresIn: 900 });

  it('is taken as Dexter gives it, even when this page\'s clock already reads it as expired (a fast clock)', async () => {
    at(review);
    const fastClockProof = proof(nowSeconds() - 60);
    serve(json(loginChallenge), json(answer(bearer(YEAR), { refusalProof: fastClockProof })));
    const result = await signInAccountAccess({ accountRequest: request });
    expect(result.refusalProof).toEqual(fastClockProof);
    expect(result.session).toEqual(bearer(YEAR, result.session.expiresAt));
  });

  it('still refuses a malformed proof, and a session already past by this page\'s clock', async () => {
    at(review);
    serve(json(loginChallenge), json(answer(bearer(YEAR), { refusalProof: { ...proof(nowSeconds() + 900), expiresIn: 'soon' } })));
    await expect(signInAccountAccess({ accountRequest: request })).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    serve(json(loginChallenge), json(answer(bearer(3600, nowSeconds() - 60), { refusalProof: proof(nowSeconds() + 900) })));
    await expect(signInAccountAccess({ accountRequest: request })).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
  });
});

describe('the session store keeps a year-long session', () => {
  it('sets its expiry timer past the timer\'s own limit (about 24.8 days) and ends it at the stated time', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const session = bearer(YEAR);
    const identity: AccountIdentityResult = { profile: 'account-identity-v1', credential, session };
    acceptAccountSession(identity);
    expect(currentAccountSession()?.session).toEqual(session);
    vi.advanceTimersByTime(30 * DAY * 1000);
    expect(currentAccountSession()?.session).toEqual(session);
    vi.advanceTimersByTime((YEAR - 30 * DAY - 60) * 1000);
    expect(currentAccountSession()?.session).toEqual(session);
    vi.advanceTimersByTime(61 * 1000);
    expect(currentAccountSession()).toBeNull();
    expect(sessionStorage.getItem('dexter.account.credential-session.v1')).toBeNull();
  });
});
