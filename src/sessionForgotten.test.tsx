// @vitest-environment happy-dom
//
// C8 (Builder's Brief 63, point 3): `configureDexterConnect({ onSessionForgotten })` hears of every sign-in the session
// store forgets, from its one forget() (and keep(), for a sign-in that replaces another passkey's), BEFORE anything
// changes; never when nothing ended. Each test loads connect as a fresh page (a tab): fresh module state, the same
// localStorage; a tab's own sessionStorage is set up by the test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

import type { AccountIdentityResult } from './accountIdentity';

const KEY = 'dexter.account.credential-session.v1';
const SCAN = 'site.passport-scan';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const answer = (credentialId: string, expiresIn = 3600) => ({
  profile: 'account-identity-v1', expiresAt: nowSeconds() + expiresIn,
  credential: { userHandle: 'A'.repeat(22), credentialId, publicKey: 'A'.repeat(44), prfEnabled: true },
});
const reply = (status: number, body: unknown = {}) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;
const identityOf = (credentialId: string, token: string, expiresIn = 3600): AccountIdentityResult => ({
  profile: 'account-identity-v1',
  session: { accessToken: token, expiresAt: nowSeconds() + expiresIn, expiresIn, tokenType: 'Bearer' },
  credential: { userHandle: 'A'.repeat(22), credentialId, publicKey: 'A'.repeat(44) },
});

let cookieAnswers: Response[] = [];
let tokenAnswers: Response[] = [];
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage() { /* other tabs are not modelled here */ }
  close() { /* nothing to release */ }
}
const unmounts: Array<() => Promise<void>> = [];

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  cookieAnswers = []; tokenAnswers = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const bearer = (init.headers as Record<string, string> | undefined)?.Authorization !== undefined;
    const next = (bearer ? tokenAnswers : cookieAnswers).shift();
    if (next === undefined) throw new Error('offline');
    return next;
  }));
  vi.stubGlobal('BroadcastChannel', FakeChannel);
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});
afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * One tab: fresh connect, configured with `hook` as onSessionForgotten, its store read by a mounted component. Every
 * call is recorded with what the store held at that instant (so "before anything changes" can be checked).
 */
async function tab(transport: 'token' | 'cookie', hook?: (credentialId: string | null) => void) {
  vi.resetModules();
  const session = await import('./accountSession');
  const settings = await import('./storageNamespace');
  const { render, flush } = await import('./testRender');
  const { act } = await import('react');
  const calls: Array<{ id: string | null; held: string | null; stored: string | null }> = [];
  settings.configureDexterConnect({
    sessionTransport: transport,
    onSessionForgotten: (id) => {
      calls.push({ id, held: session.currentAccountSession()?.credential.credentialId ?? null, stored: sessionStorage.getItem(KEY) });
      hook?.(id);
    },
  });
  let latest!: ReturnType<typeof session.useDexterAccountSession>;
  function Probe() { latest = session.useDexterAccountSession(); return null; }
  const settle = async () => { for (let i = 0; i < 10; i++) await flush(); };
  const view = await render(<Probe/>);
  // Each tab's own listeners (becoming visible) go with it, so an earlier test's tab never answers for a later one.
  unmounts.push(async () => { await view.unmount(); session.resetAccountSessionForTests(); });
  await settle();
  const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); };
  return { session, calls, state: () => latest, settle, advance, act };
}

describe('C8: onSessionForgotten hears of every ending, first', () => {
  it('THE PASSPORT ROAD (token mode): a new tab with no session of its own does not call it; tab 1\'s own 401 does, and the scan goes', async () => {
    const removeScan = () => localStorage.removeItem(SCAN);
    // Tab 1: signed in, with a saved scan.
    sessionStorage.setItem(KEY, 'token-a');
    tokenAnswers.push(reply(200, answer('cred-A')));
    const first = await tab('token', removeScan);
    expect(first.state().identity?.credential.credentialId).toBe('cred-A');
    localStorage.setItem(SCAN, 'scan-of-A');
    // Tab 2, opened by the passport app: no session and no stored token of its own (its own sessionStorage).
    const tab1Storage = sessionStorage.getItem(KEY);
    sessionStorage.clear();
    const second = await tab('token', removeScan);
    expect(second.state()).toMatchObject({ identity: null, loading: false });
    expect(second.calls).toEqual([]);
    expect(localStorage.getItem(SCAN)).toBe('scan-of-A');
    // Tab 1's own session ends: its next load's restore answers 401. The hook IS called and the scan goes.
    sessionStorage.setItem(KEY, tab1Storage!);
    tokenAnswers.push(reply(401));
    const again = await tab('token', removeScan);
    expect(again.calls).toEqual([{ id: null, held: null, stored: 'token-a' }]);
    expect(localStorage.getItem(SCAN)).toBeNull();
    expect(again.state()).toMatchObject({ identity: null, loading: false });
  });

  it('token mode, nothing stored, still loading (no reader yet): an app\'s clear() and an expired sign-in handed to accept do not call it; the scan stays', async () => {
    vi.resetModules();
    const session = await import('./accountSession');
    const settings = await import('./storageNamespace');
    const calls: Array<string | null> = [];
    settings.configureDexterConnect({ onSessionForgotten: id => { calls.push(id); localStorage.removeItem(SCAN); } });
    localStorage.setItem(SCAN, 'scan-of-A');
    session.clearAccountSession();
    session.acceptAccountSession(identityOf('cred-A', 'token-a', -10));
    expect(calls).toEqual([]);
    expect(localStorage.getItem(SCAN)).toBe('scan-of-A');
  });

  it('token mode with a stored token, its restore answered 401: one call, with null', async () => {
    sessionStorage.setItem(KEY, 'token-a');
    tokenAnswers.push(reply(401));
    const page = await tab('token');
    expect(page.calls).toEqual([{ id: null, held: null, stored: 'token-a' }]);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a 401 at load with the cookie: called with null (the cookie is the browser\'s)', async () => {
    cookieAnswers.push(reply(401));
    const page = await tab('cookie');
    expect(page.calls).toEqual([{ id: null, held: null, stored: null }]);
  });

  it('a cookie session that a later ask answers 401 (the page becomes visible): called with its passkey, before it is forgotten', async () => {
    cookieAnswers.push(reply(200, answer('cred-A')));
    const page = await tab('cookie');
    expect(page.state().identity?.credential.credentialId).toBe('cred-A');
    cookieAnswers.push(reply(401));
    await page.advance(31_000);
    await page.act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await page.settle();
    expect(page.calls).toEqual([{ id: 'cred-A', held: 'cred-A', stored: null }]);
    expect(page.state().identity).toBeNull();
  });

  it('the same cookie session confirmed again: not called', async () => {
    const same = answer('cred-A');
    cookieAnswers.push(reply(200, same));
    const page = await tab('cookie');
    cookieAnswers.push(reply(200, same));
    await page.advance(31_000);
    await page.act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await page.settle();
    expect(page.state().identity?.credential.credentialId).toBe('cred-A');
    // The store did ask again, and the answer was the same session.
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    expect(cookieAnswers).toEqual([]);
    expect(page.calls).toEqual([]);
  });

  it('the session\'s expiry: called with its passkey, before it is forgotten', async () => {
    const page = await tab('token');
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a', 10)));
    await page.advance(11_000);
    expect(page.calls).toEqual([{ id: 'cred-A', held: 'cred-A', stored: 'token-a' }]);
    expect(page.state().identity).toBeNull();
  });

  it('clear(), as connect\'s own clears use it: called once, before anything changes', async () => {
    const page = await tab('token');
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a')));
    await page.act(async () => page.session.clearAccountSession());
    expect(page.calls).toEqual([{ id: 'cred-A', held: 'cred-A', stored: 'token-a' }]);
    // Clearing again: nothing ended, not called.
    await page.act(async () => page.session.clearAccountSession());
    expect(page.calls).toHaveLength(1);
  });

  it('another passkey\'s sign-in replacing one: called with the replaced passkey; the same passkey again is not', async () => {
    const page = await tab('token');
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a')));
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a2')));
    expect(page.calls).toEqual([]);
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-B', 'token-b')));
    expect(page.calls).toEqual([{ id: 'cred-A', held: 'cred-A', stored: 'token-a2' }]);
    expect(page.state().identity?.credential.credentialId).toBe('cred-B');
  });

  it('a hook that throws never stops the ending', async () => {
    const page = await tab('token', () => { throw new Error('the app failed'); });
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a')));
    await page.act(async () => page.session.clearAccountSession());
    expect(page.calls).toHaveLength(1);
    expect(page.session.currentAccountSession()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a hook that itself clears the session does not loop', async () => {
    let session!: typeof import('./accountSession');
    const page = await tab('token', () => session.clearAccountSession());
    session = page.session;
    await page.act(async () => page.session.acceptAccountSession(identityOf('cred-A', 'token-a')));
    await page.act(async () => page.session.clearAccountSession());
    expect(page.calls).toHaveLength(1);
    expect(page.session.currentAccountSession()).toBeNull();
  });
});
