// @vitest-environment happy-dom
//
// The store says when Dexter cannot be reached, and Sign in stays within reach (MAIN COORDINATOR, Dec 22, 2:40 AM).
// With the session cookie on, after the fourth unanswered attempt at load (the first ask and three retries) the store
// marks itself `unreachable` beside `loading` and keeps asking. connect's control (on the browser's own sign-in) shows
// one line and one button, the entry shows the line above its buttons. A definite answer, a sign-in or a sign-out
// clears it. `loading` and `identity` are unchanged; with the setting off it is always false.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), startRegistration: vi.fn(),
}));
vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

import { startAuthentication } from '@simplewebauthn/browser';
import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';
import { bytesToBase64, bytesToBase64url } from './base64';
import { DexterAccountControl } from './DexterAccountControl';
import { DexterAccountEntry } from './DexterAccountEntry';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { click, flush, render, type RenderHandle } from './testRender';

const UNREACHABLE = 'Can’t reach Dexter right now. Still trying.';
const KEY = 'dexter.account.credential-session.v1';
const userHandle = bytesToBase64url(new Uint8Array(16).fill(1));
const credentialId = bytesToBase64url(new Uint8Array(32).fill(3));
const challenge = bytesToBase64url(new Uint8Array(32).fill(4));
const credential = {
  userHandle, credentialId, publicKey: bytesToBase64(new Uint8Array([2, ...new Uint8Array(32).fill(5)])), prfEnabled: true,
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const sessionAnswer = () => ({ profile: 'account-identity-v1', credential, expiresAt: nowSeconds() + 3600 });
const loginChallenge = { options: { challenge, rpId: 'dexter.cash', userVerification: 'required' } };
const authentication = {
  id: credentialId, rawId: credentialId, type: 'public-key' as const, clientExtensionResults: {},
  response: { clientDataJSON: 'YQ', authenticatorData: 'Yg', signature: 'Yw', userHandle },
};
/** A stand-in for fetch's Response: status, ok and json() are all connect reads. */
const reply = (status: number, body: unknown = {}) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;
function deferred() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>(resolve => { release = resolve; });
  return { promise, release };
}

/** GET …/session answers in turn (past the list, the network is down); the sign-in's two POSTs always answer. */
let sessionAnswers: Array<Response | Promise<Response>> = [];
let sessionAsks = 0;
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage() { /* the ping is tested elsewhere */ }
  close() { /* nothing to release */ }
}

let view: RenderHandle | undefined;
let latest: DexterAccountSessionState;
function Probe() { latest = useDexterAccountSession(); return null; }
async function settle() { for (let i = 0; i < 10; i++) await flush(); }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); }
/** The first ask and three retries go unanswered (1, 2 and 5 seconds apart with no randomness). */
async function fourMisses() { await advance(1_000); await advance(2_000); await advance(5_000); }
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });
const text = () => view!.container.textContent ?? '';
const statusLines = () => Array.from(view!.container.querySelectorAll('[role="status"]')).map(node => node.textContent);
const choiceLinks = () => Array.from(view!.container.querySelectorAll('.dx-account-choices a'))
  .map(link => [link.textContent, link.getAttribute('href')]);

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  sessionAnswers = [];
  sessionAsks = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/account');
  vi.mocked(startAuthentication).mockResolvedValue(authentication);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/login-challenge')) return reply(200, loginChallenge);
    if (url.endsWith('/login')) return reply(200, { profile: 'account-identity-v1', credential,
      session: { expiresAt: nowSeconds() + 3600, expiresIn: 3600 } });
    if (url.endsWith('/session') && (init.method ?? 'GET') === 'GET') {
      sessionAsks++;
      const next = sessionAnswers.shift();
      if (next === undefined) throw new Error('offline');
      return await next;
    }
    throw new Error(`unexpected request ${url}`);
  }));
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  resetAccountSessionForTests();
  resetConnectSettingsForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the store\'s unreachable field', () => {
  it('is false through the first three unanswered attempts and true at the fourth, while loading stays true', async () => {
    cookieOn();
    view = await render(<Probe/>);
    await settle();
    expect(sessionAsks).toBe(1);
    expect(latest).toMatchObject({ loading: true, identity: null, unreachable: false });
    await advance(1_000);
    expect(sessionAsks).toBe(2);
    expect(latest.unreachable).toBe(false);
    await advance(2_000);
    expect(sessionAsks).toBe(3);
    expect(latest.unreachable).toBe(false);
    await advance(5_000);
    expect(sessionAsks).toBe(4);
    expect(latest).toMatchObject({ loading: true, identity: null, unreachable: true });
    await advance(15_000);
    expect(sessionAsks).toBe(5);
    expect(latest).toMatchObject({ loading: true, unreachable: true });
  });

  // Changed by N1 (MAIN COORDINATOR, 3:06 AM): a stored token whose restore gets no answer counts the same misses.
  // Changed again by C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): with the setting there is no restore. A tab that had a
  // stored token counts the same misses on the cookie asks alone; the token is deleted when the store starts.
  it('a tab that had a stored token counts the same misses on the cookie asks alone, the token deleted', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    view = await render(<Probe/>);
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(latest).toMatchObject({ loading: true, unreachable: false });
    await advance(5_000);
    expect(latest).toMatchObject({ loading: true, identity: null, unreachable: true });
    expect(sessionAsks).toBe(4);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('goes false when the store stops (no reader left), and a returning reader starts counting again', async () => {
    cookieOn();
    view = await render(<Probe/>);
    await settle();
    await fourMisses();
    expect(latest.unreachable).toBe(true);
    await view.unmount();
    view = await render(<Probe/>);
    expect(latest).toMatchObject({ loading: true, unreachable: false });
  });

  // Changed by N1 (MAIN COORDINATOR, 3:08 AM): the same rule with the setting off.
  it('with the setting off: false with nothing stored; with a stored token whose restore gets no answer, true at the fourth miss', async () => {
    view = await render(<Probe/>);
    await settle();
    expect(latest).toMatchObject({ loading: false, unreachable: false });
    await view.unmount();
    resetAccountSessionForTests();
    sessionStorage.setItem(KEY, 'token-a');
    view = await render(<Probe/>);
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(latest).toMatchObject({ loading: true, unreachable: false });
    await advance(5_000);
    expect(latest).toMatchObject({ loading: true, identity: null, unreachable: true });
    expect(sessionStorage.getItem(KEY)).toBe('token-a');
  });
});

describe('the control on the browser\'s own sign-in', () => {
  const control = () => <DexterAccountControl open onOpenChange={() => undefined} renderSummary={() => <p>summary</p>}
    navigation={{ signIn: { href: 'https://dexter.cash/account?start=signin', label: 'Sign in' } }}/>;

  it('shows "Checking your sign-in..." before, and after the fourth miss one line and Sign in, with no Create', async () => {
    cookieOn();
    view = await render(control());
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(statusLines()).toEqual(['Checking your sign-in...']);
    expect(choiceLinks()).toEqual([]);
    await advance(5_000);
    expect(statusLines()).toEqual([UNREACHABLE]);
    expect(text()).not.toContain('Checking your sign-in...');
    expect(choiceLinks()).toEqual([['Sign in', 'https://dexter.cash/account?start=signin']]);
    expect(text()).not.toContain('Create');
  });

  it('a definite 401 arriving later removes the line and shows the signed-out control', async () => {
    cookieOn();
    view = await render(control());
    await settle();
    await fourMisses();
    expect(statusLines()).toEqual([UNREACHABLE]);
    sessionAnswers.push(reply(401));
    await advance(15_000);
    expect(statusLines()).toEqual([]);
    expect(text()).not.toContain(UNREACHABLE);
    expect(choiceLinks().map(([label]) => label)).toEqual(['Sign in', 'Create']);
  });

  it('a session arriving later removes the line and shows signed in', async () => {
    cookieOn();
    view = await render(control());
    await settle();
    await fourMisses();
    sessionAnswers.push(reply(200, sessionAnswer()));
    await advance(15_000);
    expect(text()).not.toContain(UNREACHABLE);
    expect(text()).toContain('summary');
    expect(view.container.querySelector('.dx-account-signOut')?.textContent).toBe('Sign out');
  });

  it('with a host session nothing changes', async () => {
    cookieOn();
    view = await render(<><Probe/><DexterAccountControl accountIdentity={null} accountLoading open onOpenChange={() => undefined}/></>);
    await settle();
    await fourMisses();
    expect(latest.unreachable).toBe(true);
    expect(statusLines()).toEqual(['Checking your sign-in...']);
    expect(choiceLinks()).toEqual([]);
  });
});

describe('the entry', () => {
  it('shows the line above its buttons, and a sign-in from it is kept: the line goes and no late answer overwrites it', async () => {
    cookieOn();
    view = await render(<><Probe/><DexterAccountEntry/></>);
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(text()).not.toContain(UNREACHABLE);
    await advance(5_000);
    const line = Array.from(view.container.querySelectorAll('[role="status"]')).find(node => node.textContent === UNREACHABLE);
    expect(line).toBeDefined();
    expect(line!.nextElementSibling?.className).toBe('dx-entry-actions');
    // The next check is in flight when the person signs in.
    const late = deferred();
    sessionAnswers.push(late.promise);
    await advance(15_000);
    expect(sessionAsks).toBe(5);
    const signIn = Array.from(view.container.querySelectorAll('button')).find(button => button.textContent === 'Sign in');
    await click(signIn);
    await settle();
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    expect(latest).toMatchObject({ loading: false, unreachable: false });
    expect(text()).not.toContain(UNREACHABLE);
    await act(async () => { late.release(reply(401)); });
    await settle();
    expect(latest.identity?.credential.userHandle).toBe(userHandle);
    await advance(120_000);
    expect(sessionAsks).toBe(5);
  });
});
