// @vitest-environment happy-dom
//
// connect's half of the session cookie, in the session store (accountSession.ts):
//   2.  Setting off: no BroadcastChannel is opened, and becoming visible asks nothing.
//   4.  A cookie sign-in is kept in memory only: nothing in sessionStorage or localStorage.
//   6.  At load, GET …/session with the cookie decides; a 401 signs out. A token an earlier page stored is deleted when
//       the store starts and never read or sent (C2; until C2 a 401 fell back to the token's restore).
//   7.  signOut and signOutEverywhere end the session with the cookie, then forget.
//   8.  The ping carries exactly { v, ns }; a tab that hears it asks again and follows; it posts nothing back.
//   9.  Becoming visible asks again, at most once in 30 seconds.
//   10. A sign-in or sign-out in this tab wins over a re-check's late answer.
//   11. No BroadcastChannel: everything but the ping works.
//   And (MAIN COORDINATOR, Dec 22): every well-formed answer for a cookie session replaces what the tab holds,
//   expiry included, and the expiry timer is set again from it.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountIdentityResult } from './accountIdentity';
import {
  acceptAccountSession, clearAccountSession, currentAccountSession, resetAccountSessionForTests,
  useDexterAccountSession, type DexterAccountSessionState,
} from './accountSession';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { flush, render, type RenderHandle } from './testRender';

const KEY = 'dexter.account.credential-session.v1';
const PASSKEY_KEY = 'dexter.account.credential-session-passkey.v1';
const CHANNEL = 'dexter.account.session-changed.v1';
const SESSION_URL = 'https://api.dexter.cash/api/connect/account-identity/session';
const A = 'AAAAAAAAAAAAAAAAAAAAAA', B = 'AQEBAQEBAQEBAQEBAQEBAQ';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const LATER = nowSeconds() + 3600;
const credentialOf = (userHandle: string) => ({
  userHandle, credentialId: `cred-${userHandle.slice(0, 4)}`, publicKey: 'A'.repeat(44), prfEnabled: true,
});
/** Dexter's answer to GET …/session. */
const answer = (userHandle: string, expiresAt = LATER) => ({
  profile: 'account-identity-v1', credential: credentialOf(userHandle), expiresAt,
});
const cookieIdentity = (userHandle: string, expiresAt = LATER): AccountIdentityResult => ({
  profile: 'account-identity-v1', credential: credentialOf(userHandle),
  session: { transport: 'cookie', expiresAt, expiresIn: expiresAt - nowSeconds() },
});
const bearerIdentity = (token: string, userHandle: string, expiresAt = LATER): AccountIdentityResult => ({
  profile: 'account-identity-v1', credential: credentialOf(userHandle),
  session: { tokenType: 'Bearer', accessToken: token, expiresAt, expiresIn: expiresAt - nowSeconds() },
});
/** A stand-in for fetch's Response: status, ok and json() are all connect reads. */
const reply = (status: number, body: unknown = {}) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;
function deferred() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>(resolve => { release = resolve; });
  return { promise, release };
}

type Sent = { url: string; init: RequestInit };
let sent: Sent[] = [];
let answers: Array<Response | Error | Promise<Response>> = [];
const serve = (...next: Array<Response | Error | Promise<Response>>) => { answers.push(...next); };
const headerNames = (init: RequestInit) => Object.keys((init.headers ?? {}) as Record<string, string>).map(name => name.toLowerCase());

/** Every message any tab of this file's run posted: test 8 reads them all at the end. */
const posted: unknown[] = [];
let opened: FakeChannel[] = [];
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  constructor(readonly name: string) { opened.push(this); }
  postMessage(data: unknown) { posted.push(structuredClone(data)); }
  close() { this.closed = true; }
}
/** Another tab of this browser posts on the channel. */
async function hear(data: unknown) {
  await act(async () => {
    for (const channel of opened) if (!channel.closed) channel.onmessage?.({ data } as MessageEvent);
  });
  await settle();
}
async function becomeVisible(visibility: 'visible' | 'hidden' = 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: visibility, configurable: true });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await settle();
}
async function settle() { for (let i = 0; i < 8; i++) await flush(); }
/** Promises only, for the tests that fake the clock. */
async function ticks() { for (let i = 0; i < 20; i++) await Promise.resolve(); }

let view: RenderHandle | undefined;
let latest: DexterAccountSessionState;
function Probe() { latest = useDexterAccountSession(); return null; }
async function load() { view = await render(<Probe/>); await settle(); }
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });
const userOf = () => latest.identity?.credential.userHandle ?? null;

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  localStorage.clear();
  sent = []; answers = []; opened = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    const next = answers.shift();
    if (next === undefined) throw new Error('no answer was set for this request');
    if (next instanceof Error) throw next;
    return await next;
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

describe('2. with the setting off', () => {
  it('opens no BroadcastChannel and asks nothing on becoming visible, through load, sign-in, clear and both sign-outs', async () => {
    sessionStorage.setItem(KEY, 'token-a');
    serve(reply(200, answer(A)));
    await load();
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
    await becomeVisible();
    await act(async () => latest.accept(bearerIdentity('token-b', B)));
    await act(async () => latest.clear());
    await act(async () => latest.accept(bearerIdentity('token-c', B)));
    serve(reply(204));
    await act(async () => latest.signOut());
    await act(async () => latest.accept(bearerIdentity('token-d', B)));
    serve(reply(204));
    await act(async () => latest.signOutEverywhere());
    expect(opened).toEqual([]);
    expect(sent).toHaveLength(3);
    expect(sent.filter(({ init }) => init.credentials !== 'omit')).toEqual([]);
  });
});

describe('4. a cookie sign-in in the store', () => {
  it('is kept in memory only: nothing in sessionStorage or localStorage, and a stale stored token goes', () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'stale-token');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    acceptAccountSession(cookieIdentity(A));
    expect(currentAccountSession()?.session).toEqual(cookieIdentity(A).session);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
    expect(writes).not.toHaveBeenCalled();
  });

  // Changed by C2b (Dec 22): with the setting a stored token is never read back (C2), so a token sign-in the page
  // accepts is no longer written either. Until C2b it was stored "as today", where nothing could use it again.
  it('a token sign-in with the setting on is held in memory only: nothing is stored, and a stale stored token goes', () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'stale-token');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    acceptAccountSession(bearerIdentity('token-b', B));
    expect(currentAccountSession()?.session).toMatchObject({ tokenType: 'Bearer', accessToken: 'token-b' });
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
    expect(writes).not.toHaveBeenCalled();
  });

  it('opens nothing at import or when the setting is made', () => {
    cookieOn();
    expect(opened).toEqual([]);
  });
});

describe('6. at load, with the setting on', () => {
  it('a 200 signs in with the cookie alone and deletes a stale stored token', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'stale-token');
    serve(reply(200, answer(A)));
    await load();
    expect(latest.loading).toBe(false);
    expect(latest.identity?.session).toEqual({ transport: 'cookie', expiresAt: LATER, expiresIn: expect.any(Number) });
    expect(userOf()).toBe(A);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(SESSION_URL);
    expect(sent[0].init).toMatchObject({ credentials: 'include', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    expect(sent[0].init.method ?? 'GET').toBe('GET');
    expect(headerNames(sent[0].init)).not.toContain('authorization');
  });

  // Changed by C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): a 401 no longer falls back to the stored token and restores it.
  // The token is deleted when the store starts and never sent, even when Dexter would still accept it.
  it('a 401 signs out: a stored token Dexter would still accept is deleted when the store starts and never sent', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    serve(reply(401), reply(200, answer(A)));
    await load();
    expect(sent.map(({ url }) => url)).toEqual([SESSION_URL]);
    expect(sent[0].init.credentials).toBe('include');
    expect(headerNames(sent[0].init)).not.toContain('authorization');
    expect(latest).toMatchObject({ identity: null, loading: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a 401 with nothing stored is signed out', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false });
    expect(sent).toHaveLength(1);
  });

  // Changed by C2: the stored token is no longer sent for Dexter to refuse. It is deleted when the store starts.
  it('a 401 with a stored token Dexter would refuse: signed out, the token deleted and never sent', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'stale-token');
    serve(reply(401), reply(401));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(headerNames(sent[0].init)).not.toContain('authorization');
  });

  // Changed by MAIN COORDINATOR's 2:19 AM ruling: an answer that is not definite no longer shows signed out when a
  // token is stored; the tab restores from it. Here that restore gets no answer either: today's restore, signed out for
  // now, and nothing deleted.
  // Changed again by N1 (MAIN COORDINATOR, 3:06 and 3:08 AM): a restore that gets no definite answer keeps the token and
  // the tab checking; only a 401 says signed out.
  // Changed again by C2: there is no restore. The tab keeps checking on the cookie alone; the token was deleted at start.
  it('a malformed 200 keeps the tab checking: the stored token is deleted when the store starts and never sent', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    serve(reply(200, { ...answer(A), credential: { ...credentialOf(A), publicKey: 'short' } }));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(headerNames(sent[0].init)).not.toContain('authorization');
  });

  // Changed by C2, as above.
  it.each<[string, Response | Error]>([
    ['a network failure', new Error('offline')],
    ['a server error', reply(503, { error: 'unavailable' })],
  ])('%s keeps the tab checking: the stored token is deleted when the store starts and never sent', async (_label, failure) => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    serve(failure);
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(headerNames(sent[0].init)).not.toContain('authorization');
  });
});

describe('7. signing out a cookie session', () => {
  async function signedIn() {
    cookieOn();
    serve(reply(200, answer(A)));
    await load();
    expect(userOf()).toBe(A);
  }

  it('signOut ends it with the cookie, then forgets it and tells the other tabs', async () => {
    await signedIn();
    const pings = posted.length;
    serve(reply(204));
    await act(async () => latest.signOut());
    expect(sent[1].url).toBe(SESSION_URL);
    expect(sent[1].init).toMatchObject({ method: 'DELETE', credentials: 'include', redirect: 'error', cache: 'no-store' });
    expect(sent[1].init.headers).toEqual({ Accept: 'application/json', 'Content-Type': 'application/json' });
    expect(latest.identity).toBeNull();
    expect(posted.length).toBe(pings + 1);
  });

  it('signOutEverywhere does the same with ?scope=all, and stays signed in when it fails, as today', async () => {
    await signedIn();
    const pings = posted.length;
    serve(reply(503, { error: 'unavailable' }));
    await expect(latest.signOutEverywhere()).rejects.toMatchObject({ code: 'unavailable' });
    expect(userOf()).toBe(A);
    expect(posted.length).toBe(pings);
    serve(reply(204));
    await act(async () => latest.signOutEverywhere());
    expect(sent.slice(1).map(({ url, init }) => [init.method, url, init.credentials])).toEqual([
      ['DELETE', `${SESSION_URL}?scope=all`, 'include'], ['DELETE', `${SESSION_URL}?scope=all`, 'include'],
    ]);
    expect(latest.identity).toBeNull();
    expect(posted.length).toBe(pings + 1);
  });

  it('signOut stays signed in when Dexter could not end a cookie session: the cookie is still there', async () => {
    await signedIn();
    const pings = posted.length;
    serve(new Error('offline'));
    await expect(latest.signOut()).rejects.toMatchObject({ code: 'account_identity_unavailable' });
    expect(userOf()).toBe(A);
    expect(posted.length).toBe(pings);
    serve(reply(204));
    await act(async () => latest.signOut());
    expect(latest.identity).toBeNull();
  });

  it('a Bearer session with the setting on signs out as today, forgetting even when Dexter cannot be reached', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    await act(async () => latest.accept(bearerIdentity('token-b', B)));
    serve(new Error('offline'));
    await act(async () => latest.signOut());
    expect(latest.identity).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent[1].init).toMatchObject({ method: 'DELETE', credentials: 'omit', headers: { Accept: 'application/json', Authorization: 'Bearer token-b' } });
  });

  it('clear forgets a cookie session in this page only, without asking Dexter', async () => {
    await signedIn();
    const pings = posted.length;
    await act(async () => latest.clear());
    expect(latest.identity).toBeNull();
    expect(sent).toHaveLength(1);
    expect(posted.length).toBe(pings + 1);
  });
});

describe('8. the ping between tabs', () => {
  it('a sign-in and a clear each post one bare ping, on the channel under the namespace', async () => {
    configureDexterConnect({ storageNamespace: 'run', sessionTransport: 'cookie' });
    const from = posted.length;
    acceptAccountSession(cookieIdentity(A));
    clearAccountSession();
    acceptAccountSession(cookieIdentity(A));
    expect(opened.map(channel => channel.name)).toEqual([`dexter-ns:run:${CHANNEL}`]);
    expect(posted.slice(from)).toEqual([{ v: 1, ns: 'run' }, { v: 1, ns: 'run' }, { v: 1, ns: 'run' }]);
  });

  it('signOut and signOutEverywhere each post one; with no namespace the channel has its plain name and ns is null', async () => {
    cookieOn();
    const from = posted.length;
    serve(reply(200, answer(A)));
    await load();
    serve(reply(204));
    await act(async () => latest.signOut());
    await act(async () => latest.accept(cookieIdentity(A)));
    serve(reply(204));
    await act(async () => latest.signOutEverywhere());
    expect(opened.map(channel => channel.name)).toEqual([CHANNEL]);
    expect(posted.slice(from)).toEqual([{ v: 1, ns: null }, { v: 1, ns: null }, { v: 1, ns: null }]);
  });

  it('a tab that hears it asks again and follows the answer, signed in to signed out, and posts nothing', async () => {
    cookieOn();
    serve(reply(200, answer(A)));
    await load();
    const pings = posted.length;
    serve(reply(401));
    await hear({ v: 1, ns: null });
    expect(sent).toHaveLength(2);
    expect(sent[1].init).toMatchObject({ credentials: 'include' });
    expect(headerNames(sent[1].init)).not.toContain('authorization');
    expect(latest.identity).toBeNull();
    expect(posted.length).toBe(pings);
  });

  it('and signed out to signed in, and to whoever is signed in now', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    const pings = posted.length;
    serve(reply(200, answer(A)));
    await hear({ v: 1, ns: null });
    expect(userOf()).toBe(A);
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    serve(reply(200, answer(B)));
    await hear({ v: 1, ns: null });
    expect(userOf()).toBe(B);
    expect(posted.length).toBe(pings);
  });

  it('a message with another ns, or malformed, is ignored and makes no request', async () => {
    configureDexterConnect({ storageNamespace: 'run', sessionTransport: 'cookie' });
    serve(reply(200, answer(A)));
    await load();
    for (const message of [
      { v: 1, ns: 'other' }, { v: 1, ns: null }, { v: 2, ns: 'run' }, { v: 1 }, { ns: 'run' },
      { v: 1, ns: 'run', token: 'x' }, 'ping', null, [1, 'run'],
    ]) await hear(message);
    expect(sent).toHaveLength(1);
    expect(userOf()).toBe(A);
  });

  // Changed by C2: a stored token is no longer restored under the setting, so the Bearer session here is one the page
  // accepted itself, the only way one is held under the setting now. The re-ask carries no Authorization.
  it('a Bearer session is not the cookie\'s to end: a 401 after a ping leaves it', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    await act(async () => latest.accept(bearerIdentity('token-a', A)));
    serve(reply(401));
    await hear({ v: 1, ns: null });
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
    // C2b: the session is held in memory only; with the setting no token is written.
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(2);
    expect(headerNames(sent[1].init)).not.toContain('authorization');
  });

  // Changed by C2, as above: the Bearer session is one the page accepted, not one restored from storage.
  // Changed by C2b: no token is written with the setting, so there is none to delete; the session in memory is replaced.
  it('a Bearer tab that hears of a cookie sign-in takes the cookie session; no token was stored before or after', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    await act(async () => latest.accept(bearerIdentity('token-a', A)));
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    serve(reply(200, answer(B)));
    await hear({ v: 1, ns: null });
    expect(userOf()).toBe(B);
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe('9. becoming visible', () => {
  it('asks again, and not more than once in 30 seconds', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    cookieOn();
    serve(reply(200, answer(A)));
    await load();
    await becomeVisible();
    expect(sent).toHaveLength(1);
    now += 31_000;
    await becomeVisible('hidden');
    expect(sent).toHaveLength(1);
    serve(reply(200, answer(A)));
    await becomeVisible();
    expect(sent).toHaveLength(2);
    now += 10_000;
    await becomeVisible();
    expect(sent).toHaveLength(2);
    now += 21_000;
    serve(reply(401));
    await becomeVisible();
    expect(sent).toHaveLength(3);
    expect(latest.identity).toBeNull();
  });
});

describe('10. this tab wins over a late re-check', () => {
  it('a sign-in during a re-check wins: a late 401 cannot sign this tab out', async () => {
    cookieOn();
    serve(reply(401));
    await load();
    const late = deferred();
    serve(late.promise);
    await hear({ v: 1, ns: null });
    await act(async () => latest.accept(cookieIdentity(A)));
    await act(async () => { late.release(reply(401)); });
    await settle();
    expect(userOf()).toBe(A);
  });

  it('a sign-out during a re-check wins: a late 200 cannot sign this tab back in', async () => {
    cookieOn();
    serve(reply(200, answer(A)));
    await load();
    const late = deferred();
    serve(late.promise);
    await hear({ v: 1, ns: null });
    serve(reply(204));
    await act(async () => latest.signOut());
    await act(async () => { late.release(reply(200, answer(A))); });
    await settle();
    expect(latest.identity).toBeNull();
  });

  it('a sign-in during the load wins over the load\'s answer', async () => {
    cookieOn();
    const late = deferred();
    serve(late.promise);
    view = await render(<Probe/>);
    await act(async () => latest.accept(cookieIdentity(B)));
    await act(async () => { late.release(reply(200, answer(A))); });
    await settle();
    expect(userOf()).toBe(B);
  });

  // Changed by C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): the superseding ask's 401 no longer falls back to the stored
  // token. It signs out; the token was deleted when the store started and is never sent.
  it('a ping during the load supersedes it, and its 401 signs out: the stored token is not restored', async () => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    const first = deferred();
    serve(first.promise);
    view = await render(<Probe/>);
    serve(reply(401), reply(200, answer(A)));
    await hear({ v: 1, ns: null });
    await act(async () => { first.release(reply(200, answer(B))); });
    await settle();
    expect(latest).toMatchObject({ identity: null, loading: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(sent).toHaveLength(2);
    expect(sent.filter(({ init }) => headerNames(init).includes('authorization'))).toEqual([]);
  });
});

describe('11. no BroadcastChannel in the environment', () => {
  it('everything but the ping works', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    cookieOn();
    serve(reply(200, answer(A)));
    await load();
    expect(userOf()).toBe(A);
    now += 31_000;
    serve(reply(200, answer(B)));
    await becomeVisible();
    expect(userOf()).toBe(B);
    await act(async () => latest.accept(cookieIdentity(A)));
    expect(userOf()).toBe(A);
    serve(reply(204));
    await act(async () => latest.signOut());
    expect(latest.identity).toBeNull();
    expect(opened).toEqual([]);
  });
});

describe('the expiry follows Dexter\'s answer', () => {
  it('a re-check whose answer carries a later expiry moves the expiry timer: not signed out at the old time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    cookieOn();
    const first = nowSeconds() + 60, second = nowSeconds() + 600;
    acceptAccountSession(cookieIdentity(A, first));
    serve(reply(200, answer(A, second)));
    for (const channel of opened) channel.onmessage?.({ data: { v: 1, ns: null } } as MessageEvent);
    await ticks();
    expect(currentAccountSession()?.session.expiresAt).toBe(second);
    vi.advanceTimersByTime(61_000);
    expect(currentAccountSession()?.credential.userHandle).toBe(A);
    vi.advanceTimersByTime(540_000);
    expect(currentAccountSession()).toBeNull();
  });

  it('an earlier expiry in a fresh answer is taken as given', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    cookieOn();
    const first = nowSeconds() + 60, second = nowSeconds() + 600;
    acceptAccountSession(cookieIdentity(A, second));
    serve(reply(200, answer(A, first)));
    for (const channel of opened) channel.onmessage?.({ data: { v: 1, ns: null } } as MessageEvent);
    await ticks();
    expect(currentAccountSession()?.session.expiresAt).toBe(first);
    vi.advanceTimersByTime(61_000);
    expect(currentAccountSession()).toBeNull();
  });

  it('the same answer again keeps the session as it is', async () => {
    cookieOn();
    acceptAccountSession(cookieIdentity(A));
    const held = currentAccountSession();
    serve(reply(200, answer(A)));
    for (const channel of opened) channel.onmessage?.({ data: { v: 1, ns: null } } as MessageEvent);
    await ticks();
    expect(sent).toHaveLength(1);
    expect(currentAccountSession()).toBe(held);
  });
});

// C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): under the cookie transport a token an earlier page stored is deleted when the
// store starts, before any request, and is never read into memory or sent, on any path. Under the token transport
// nothing changes. Here sessionStorage is a recorder: every call, with the number of requests sent before it.
describe('C2. a stored token under the cookie transport', () => {
  type StorageCall = [method: 'getItem' | 'setItem' | 'removeItem', key: string, requestsBefore: number];
  function recordStorage(seed: Record<string, string>, fail: { read?: boolean; remove?: boolean } = {}) {
    const values = new Map(Object.entries(seed));
    const calls: StorageCall[] = [];
    vi.stubGlobal('sessionStorage', {
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem(key: string) {
        calls.push(['getItem', key, sent.length]);
        if (fail.read) throw new Error('storage cannot be read');
        return values.get(key) ?? null;
      },
      setItem(key: string, value: string) { calls.push(['setItem', key, sent.length]); values.set(key, String(value)); },
      removeItem(key: string) {
        calls.push(['removeItem', key, sent.length]);
        if (fail.remove) throw new Error('storage cannot be written');
        values.delete(key);
      },
      clear() { values.clear(); },
    });
    return { values, calls };
  }
  const withAuthorization = () => sent.filter(({ init }) => headerNames(init).includes('authorization'));
  const readsOf = (calls: StorageCall[], key: string) => calls.filter(([method, name]) => method === 'getItem' && name === key);
  async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); }

  it('1. the cookie ask answered 401: signed out, the key deleted before the first request, never read, no Authorization', async () => {
    cookieOn();
    const storage = recordStorage({ [KEY]: 'token-a' });
    serve(reply(401), reply(200, answer(A)));
    await load();
    expect(sent).toHaveLength(1);
    expect(withAuthorization()).toEqual([]);
    expect(storage.calls[0]).toEqual(['removeItem', KEY, 0]);
    expect(readsOf(storage.calls, KEY)).toEqual([]);
    expect(storage.values.has(KEY)).toBe(false);
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
  });

  it('2. the cookie ask failing four times: checking and then unreachable, the key deleted, no Authorization on any try', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    cookieOn();
    const storage = recordStorage({ [KEY]: 'token-a' });
    serve(new Error('offline'), reply(503, { error: 'unavailable' }), reply(200, { profile: 'other' }), new Error('offline'));
    await load();
    await advance(1_000);
    await advance(2_000);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: false });
    await advance(5_000);
    expect(sent).toHaveLength(4);
    expect(sent.map(({ init }) => init.credentials)).toEqual(['include', 'include', 'include', 'include']);
    expect(withAuthorization()).toEqual([]);
    expect(readsOf(storage.calls, KEY)).toEqual([]);
    expect(storage.values.has(KEY)).toBe(false);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: true });
  });

  it('3. the cookie ask answered with a session: signed in by cookie, the key deleted before the request, never read, no Authorization', async () => {
    cookieOn();
    const storage = recordStorage({ [KEY]: 'token-a' });
    serve(reply(200, answer(A)));
    await load();
    expect(userOf()).toBe(A);
    expect(latest.identity?.session).toEqual({ transport: 'cookie', expiresAt: LATER, expiresIn: expect.any(Number) });
    expect(sent).toHaveLength(1);
    expect(withAuthorization()).toEqual([]);
    expect(storage.calls[0]).toEqual(['removeItem', KEY, 0]);
    expect(readsOf(storage.calls, KEY)).toEqual([]);
    expect(storage.values.has(KEY)).toBe(false);
  });

  it('4. a ping after a sign-out elsewhere: the re-ask carries no Authorization, from checking or from signed in', async () => {
    cookieOn();
    const storage = recordStorage({ [KEY]: 'token-a' });
    // Still checking: the first ask got no answer.
    serve(new Error('offline'));
    await load();
    serve(reply(401));
    await hear({ v: 1, ns: null });
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    // Signed in by cookie, and then signed out in another tab.
    await act(async () => latest.accept(cookieIdentity(A)));
    serve(reply(401));
    await hear({ v: 1, ns: null });
    expect(latest.identity).toBeNull();
    expect(sent).toHaveLength(3);
    expect(sent.map(({ init }) => init.credentials)).toEqual(['include', 'include', 'include']);
    expect(withAuthorization()).toEqual([]);
    expect(readsOf(storage.calls, KEY)).toEqual([]);
    expect(storage.values.has(KEY)).toBe(false);
  });

  it.each<[string, string | null]>([
    ['without a storage namespace', null],
    ['with a storage namespace', 'run'],
  ])('5. %s: only this page\'s session key is deleted, when the store starts; another namespace\'s token and connect\'s other keys stay', async (_label, ns) => {
    configureDexterConnect(ns === null ? { sessionTransport: 'cookie' } : { storageNamespace: ns, sessionTransport: 'cookie' });
    const mine = ns === null ? KEY : `dexter-ns:${ns}:${KEY}`;
    // C12: the passkey id beside the token goes with it, unread.
    const minePasskey = ns === null ? PASSKEY_KEY : `dexter-ns:${ns}:${PASSKEY_KEY}`;
    const others: Record<string, string> = {
      [ns === null ? `dexter-ns:run:${KEY}` : KEY]: 'token-other',
      [`dexter-ns:other:${KEY}`]: 'token-other-namespace',
      'the-site-own-key': 'kept',
    };
    const storage = recordStorage({ [mine]: 'token-a', ...others });
    const local = ['dexter:passkey:userHandle', 'dexter:passkey:wallets', 'dexter:pending-wallet-creation:v1',
      `dexter:wallet-identity-proof-session:${A}`].flatMap(name => [name, `dexter-ns:run:${name}`, `dexter-ns:other:${name}`]);
    for (const name of local) localStorage.setItem(name, 'kept');
    const first = deferred();
    serve(first.promise);
    view = await render(<Probe/>);
    await settle();
    // The first ask is still unanswered: the key went when the store started.
    expect(sent).toHaveLength(1);
    expect(storage.calls).toEqual([['removeItem', mine, 0], ['removeItem', minePasskey, 0]]);
    expect(Object.fromEntries(storage.values)).toEqual(others);
    await act(async () => { first.release(reply(401)); });
    await settle();
    expect(latest).toMatchObject({ identity: null, loading: false });
    expect(withAuthorization()).toEqual([]);
    expect(storage.calls.filter(([, name]) => name !== mine && name !== minePasskey)).toEqual([]);
    expect(readsOf(storage.calls, mine)).toEqual([]);
    expect(readsOf(storage.calls, minePasskey)).toEqual([]);
    expect(Object.fromEntries(storage.values)).toEqual(others);
    expect(localStorage.length).toBe(local.length);
    for (const name of local) expect(localStorage.getItem(name)).toBe('kept');
  });

  it('6. the token transport: a stored token is read and restored as today, the request carries it, and the key stays', async () => {
    const storage = recordStorage({ [KEY]: 'token-a' });
    serve(reply(200, answer(A)));
    await load();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(SESSION_URL);
    expect(sent[0].init).toEqual({
      headers: { Authorization: 'Bearer token-a' }, credentials: 'omit', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal),
    });
    expect(latest.identity?.session).toEqual({ tokenType: 'Bearer', accessToken: 'token-a', expiresAt: LATER, expiresIn: expect.any(Number) });
    expect(storage.values.get(KEY)).toBe('token-a');
    // C12: the passkey id is written beside the token.
    expect(storage.calls).toEqual([['getItem', KEY, 0], ['setItem', KEY, 1], ['setItem', PASSKEY_KEY, 1]]);
    expect(storage.values.get(PASSKEY_KEY)).toBe(latest.identity!.credential.credentialId);
  });

  it.each<[string, { read?: boolean; remove?: boolean }]>([
    ['on read', { read: true }],
    ['on remove', { remove: true }],
    ['on read and on remove', { read: true, remove: true }],
  ])('7. storage that throws %s: the store does not throw, and under the cookie transport nothing carries Authorization', async (_label, fail) => {
    cookieOn();
    const storage = recordStorage({ [KEY]: 'token-a' }, fail);
    serve(reply(401), reply(200, answer(A)));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    expect(sent).toHaveLength(1);
    // A removal that failed leaves the token where it was, and it is still never read.
    expect(storage.values.has(KEY)).toBe(fail.remove === true);
    serve(reply(200, answer(A)));
    await hear({ v: 1, ns: null });
    expect(userOf()).toBe(A);
    await act(async () => latest.clear());
    expect(latest.identity).toBeNull();
    expect(sent).toHaveLength(2);
    expect(withAuthorization()).toEqual([]);
    expect(readsOf(storage.calls, KEY)).toEqual([]);
  });

  it.each<[string, { read?: boolean; remove?: boolean }]>([
    ['on read', { read: true }],
    ['on remove', { remove: true }],
  ])('7. the token transport with storage that throws %s: the store does not throw, as today', async (_label, fail) => {
    recordStorage({ [KEY]: 'token-a' }, fail);
    serve(reply(401));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    expect(sent).toHaveLength(fail.read ? 0 : 1);
  });

  // C2b: with the setting nothing is written either. A Bearer session the page accepts itself (the hosted ceremony's) is
  // held in memory for this page only, since a stored token is never read back. The token transport writes it as today.
  it('8. a Bearer session accepted with the setting on is held in memory only: no write to storage, ever', async () => {
    cookieOn();
    const storage = recordStorage({});
    serve(reply(401));
    await load();
    await act(async () => latest.accept(bearerIdentity('token-b', B)));
    expect(latest.identity?.session).toMatchObject({ tokenType: 'Bearer', accessToken: 'token-b' });
    expect(storage.calls.filter(([method]) => method !== 'removeItem')).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it('8. the token transport: a Bearer session the page accepts is written as today', async () => {
    const storage = recordStorage({});
    await load();
    await act(async () => latest.accept(bearerIdentity('token-b', B)));
    expect(storage.values.get(KEY)).toBe('token-b');
    // C12: the passkey id is written beside the token.
    expect(storage.calls).toEqual([['getItem', KEY, 0], ['setItem', KEY, 0], ['setItem', PASSKEY_KEY, 0]]);
  });
});

describe('8. every message posted in this file\'s run', () => {
  it('is exactly { v: 1, ns } and nothing else', () => {
    expect(posted.length).toBeGreaterThan(10);
    for (const message of posted) {
      expect(Object.keys(message as object).sort()).toEqual(['ns', 'v']);
      const { v, ns } = message as { v: unknown; ns: unknown };
      expect(v).toBe(1);
      expect([null, 'run']).toContain(ns);
    }
  });
});
