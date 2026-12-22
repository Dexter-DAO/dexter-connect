// @vitest-environment happy-dom
//
// N3 (MAIN COORDINATOR, Dec 22): with the cookie setting, a token in Dexter's answer is never kept. A sign-in, creation
// or session answer that carries one has it dropped before anything holds it (not in the session object, not in memory,
// not in sessionStorage), and one console warning names the route, never the token or its length. The rest of the
// answer is read as a cookie answer. A token this tab stored earlier is still deleted. The hosted ceremony, forced to
// token mode, keeps its token. The request's refusal proof (/tabs/setup) is a request-only proof and stays. With the
// setting off nothing changes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), startRegistration: vi.fn(),
}));

import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { enrollAccountIdentity, signInAccountAccess, signInAccountIdentity } from './accountIdentity';
import { acceptAccountSession, currentAccountSession, resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';
import { bytesToBase64, bytesToBase64url } from './base64';
import { runHostedCeremony } from './hosted';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { flush, render, type RenderHandle } from './testRender';

const KEY = 'dexter.account.credential-session.v1';
const TOKEN = 'signed-identity-session-from-a-faulty-server';
const userHandle = bytesToBase64url(new Uint8Array(16).fill(1));
const credentialId = bytesToBase64url(new Uint8Array(32).fill(3));
const challenge = bytesToBase64url(new Uint8Array(32).fill(4));
const credential = {
  userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])), prfEnabled: true,
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const EXPIRES_AT = nowSeconds() + 3600;
const tokenAnswer = { profile: 'account-identity-v1', credential,
  session: { accessToken: TOKEN, tokenType: 'Bearer', expiresAt: EXPIRES_AT, expiresIn: 3600 } };
const cookieSession = { transport: 'cookie', expiresAt: EXPIRES_AT, expiresIn: 3600 };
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
const serve = (...answers: Response[]) => vi.stubGlobal('fetch', vi.fn(async () => answers.shift() ?? new Response('{}', { status: 500 })));
const at = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });
/** Every value in sessionStorage and localStorage, to check that no token was written anywhere. */
const storedValues = () => [sessionStorage, localStorage].flatMap(storage =>
  Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!) ?? ''));
let warn: { mock: { calls: unknown[][] } };
const warnings = () => warn.mock.calls.map((call: unknown[]) => call.map(String).join(' '));
/** One warning, naming the route and the setting, and carrying neither the token nor its length. */
function expectOneWarning(route: string) {
  expect(warnings()).toHaveLength(1);
  const [message] = warnings();
  expect(message).toContain(route);
  expect(message).toContain("'cookie'");
  expect(message).not.toContain(TOKEN);
  expect(message).not.toContain(String(TOKEN.length));
}

class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage() { /* the ping is tested elsewhere */ }
  close() { /* nothing to release */ }
}

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  vi.clearAllMocks();
  at('https://dexter.cash/account');
  vi.mocked(startAuthentication).mockResolvedValue(authentication);
  vi.mocked(startRegistration).mockResolvedValue(registration);
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetAccountSessionForTests();
  resetConnectSettingsForTests();
});

describe('N3: with the cookie setting, a token in the answer is never kept', () => {
  it('a sign-in answer with a token: a cookie session, no token anywhere, a stored token deleted, one warning naming /login', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-stored-earlier');
    serve(json(loginChallenge), json(tokenAnswer));
    const result = await signInAccountIdentity();
    expect(result.session).toEqual(cookieSession);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    acceptAccountSession(result);
    expect(JSON.stringify(currentAccountSession())).not.toContain(TOKEN);
    expect(currentAccountSession()?.session).toEqual(cookieSession);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(storedValues().join(' ')).not.toContain(TOKEN);
    expectOneWarning('/api/connect/account-identity/login');
  });

  it('a creation answer with a token: the same, naming /enroll', async () => {
    cookieOn();
    serve(json(enrollChallenge), json(tokenAnswer));
    const result = await enrollAccountIdentity();
    expect(result.session).toEqual(cookieSession);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expectOneWarning('/api/connect/account-identity/enroll');
  });

  it('the rest of a token answer is read as a cookie answer: malformed stays malformed', async () => {
    cookieOn();
    const { expiresIn: _dropped, ...withoutLife } = tokenAnswer.session;
    serve(json(loginChallenge), json({ ...tokenAnswer, session: withoutLife }));
    await expect(signInAccountIdentity()).rejects.toMatchObject({ code: 'account_identity_result_malformed' });
    expectOneWarning('/api/connect/account-identity/login');
  });

  it('a session answer with a token at load: signed in by cookie, no token held, one warning naming /session', async () => {
    cookieOn();
    vi.stubGlobal('fetch', vi.fn(async () => json({
      profile: 'account-identity-v1', credential, expiresAt: EXPIRES_AT, accessToken: TOKEN,
      session: { accessToken: TOKEN, tokenType: 'Bearer', expiresAt: EXPIRES_AT, expiresIn: 3600 },
    })));
    let latest!: DexterAccountSessionState;
    function Probe() { latest = useDexterAccountSession(); return null; }
    const view: RenderHandle = await render(<Probe/>);
    for (let i = 0; i < 8; i++) await flush();
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    expect(JSON.stringify(latest.identity)).not.toContain(TOKEN);
    expect(storedValues().join(' ')).not.toContain(TOKEN);
    expectOneWarning('/api/connect/account-identity/session');
    await view.unmount();
  });

  it('the request\'s refusal proof on /tabs/setup is kept; the session token is dropped', async () => {
    cookieOn();
    at('https://dexter.cash/tabs/setup?request_id=vpair_abc123');
    const proof = { accessToken: 'distinct-request-proof', tokenType: 'Bearer', expiresAt: EXPIRES_AT, expiresIn: 900 };
    serve(json(loginChallenge), json({ ...tokenAnswer, refusalProof: proof }));
    const result = await signInAccountAccess({ accountRequest: { request_id: 'vpair_abc123', decline_token: '1'.repeat(64) } });
    expect(result.session).toEqual(cookieSession);
    expect(result.refusalProof).toEqual(proof);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expectOneWarning('/api/connect/account-identity/login');
  });

  it('the hosted ceremony, forced to token mode, still gets its token and warns nothing', async () => {
    cookieOn();
    at('https://dexter.cash/connect');
    serve(json(loginChallenge), json(tokenAnswer), json(enrollChallenge), json(tokenAnswer));
    expect((await runHostedCeremony({ operation: 'account-signin' })).session).toEqual(tokenAnswer.session);
    expect((await runHostedCeremony({ operation: 'account-enroll' })).session).toEqual(tokenAnswer.session);
    expect(warnings()).toEqual([]);
  });
});

describe('N3: with the setting off nothing changes', () => {
  it('a token answer is the Bearer session, kept and stored, and nothing is warned', async () => {
    serve(json(loginChallenge), json(tokenAnswer));
    const result = await signInAccountIdentity();
    expect(result.session).toEqual(tokenAnswer.session);
    acceptAccountSession(result);
    expect(sessionStorage.getItem(KEY)).toBe(TOKEN);
    expect(warnings()).toEqual([]);
  });
});
