// @vitest-environment happy-dom
//
// At load, signed out is shown only on a definite answer (MAIN COORDINATOR, Dec 22, 2:19 AM). With the session cookie
// on, when GET …/session gets no answer connect can read (the fetch fails or times out, a server error, a success it
// cannot read) and it is not a 401, the tab stays loading and asks again after 1, 2, 5 and 15 seconds and then every 30,
// each plus up to a fifth more, until a 401 (signed out) or a session (signed in). A token an earlier page stored is
// deleted when the store starts and never restored (C2, MAIN COORDINATOR, Dec 22, 9:53 AM; until C2 a tab that held one
// restored from it). The endpoint answers 401 for every missing or refused session, so a 401
// is the only definite "no session". A sign-in or sign-out in this tab wins. With the setting off nothing changes.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountIdentityResult } from './accountIdentity';
import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { flush, render, type RenderHandle } from './testRender';

const KEY = 'dexter.account.credential-session.v1';
const A = 'AAAAAAAAAAAAAAAAAAAAAA', B = 'AQEBAQEBAQEBAQEBAQEBAQ';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const credentialOf = (userHandle: string) => ({
  userHandle, credentialId: `cred-${userHandle.slice(0, 4)}`, publicKey: 'A'.repeat(44), prfEnabled: true,
});
const answer = (userHandle: string) => ({
  profile: 'account-identity-v1', credential: credentialOf(userHandle), expiresAt: nowSeconds() + 3600,
});
const cookieIdentity = (userHandle: string): AccountIdentityResult => ({
  profile: 'account-identity-v1', credential: credentialOf(userHandle),
  session: { transport: 'cookie', expiresAt: nowSeconds() + 3600, expiresIn: 3600 },
});
/** A stand-in for fetch's Response: status, ok and json() are all connect reads. */
const reply = (status: number, body: unknown = {}) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;
function deferred() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>(resolve => { release = resolve; });
  return { promise, release };
}

type Sent = { url: string; init: RequestInit; at: number };
let sent: Sent[] = [];
let answers: Array<Response | Error | Promise<Response>> = [];
/** Answers in turn; past the list, every request fails as if the network were down. */
const serve = (...next: Array<Response | Error | Promise<Response>>) => { answers.push(...next); };
let opened: FakeChannel[] = [];
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) { opened.push(this); }
  postMessage() { /* the ping is tested elsewhere */ }
  close() { /* nothing to release */ }
}

let view: RenderHandle | undefined;
let latest: DexterAccountSessionState;
function Probe() { latest = useDexterAccountSession(); return null; }
async function settle() { for (let i = 0; i < 8; i++) await flush(); }
async function load() { view = await render(<Probe/>); await settle(); }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); }
async function becomeVisible() {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await settle();
}
async function hearPing() {
  await act(async () => { for (const channel of opened) channel.onmessage?.({ data: { v: 1, ns: null } } as MessageEvent); });
  await settle();
}
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });
const userOf = () => latest.identity?.credential.userHandle ?? null;

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  sent = []; answers = []; opened = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init, at: Date.now() });
    const next = answers.shift();
    if (next === undefined || next instanceof Error) throw next ?? new Error('offline');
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

// Changed by C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): no answer no longer restores from the stored token. The token is
// deleted when the store starts and never sent; the tab stays loading, as a tab with nothing stored does.
describe('at load, no answer and a stored token', () => {
  it.each<[string, Response | Error]>([
    ['a network failure', new Error('offline')],
    ['a server error', reply(503, { error: 'unavailable' })],
    ['a success connect cannot read', reply(200, { profile: 'other' })],
  ])('%s does not restore from the stored token: it is deleted and never sent, and the tab stays loading', async (_label, failure) => {
    cookieOn();
    sessionStorage.setItem(KEY, 'token-a');
    serve(failure, reply(200, answer(A)));
    await load();
    expect(sent).toHaveLength(1);
    expect(sent[0].init).toMatchObject({ credentials: 'include' });
    expect(Object.keys((sent[0].init.headers ?? {}) as Record<string, string>)).toEqual([]);
    expect(latest).toMatchObject({ identity: null, loading: true });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

describe('at load, no answer and nothing stored', () => {
  it('stays loading, then signs in when a later attempt answers with a session, with no reload', async () => {
    cookieOn();
    serve(new Error('offline'));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true });
    serve(reply(200, answer(A)));
    await advance(1_000);
    expect(sent).toHaveLength(2);
    expect(latest.loading).toBe(false);
    expect(userOf()).toBe(A);
    await advance(120_000);
    expect(sent).toHaveLength(2);
  });

  it('stays loading, then signs out on a later 401', async () => {
    cookieOn();
    serve(reply(502, { error: 'bad_gateway' }));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true });
    serve(reply(401));
    await advance(1_000);
    expect(latest).toMatchObject({ identity: null, loading: false });
    await advance(120_000);
    expect(sent).toHaveLength(2);
  });

  it('asks again after 1, 2, 5 and 15 seconds and then every 30', async () => {
    cookieOn();
    await load();
    const start = sent[0].at;
    for (const wait of [1_000, 2_000, 5_000, 15_000, 30_000, 30_000]) {
      const before = sent.length;
      await advance(wait - 1);
      expect(sent).toHaveLength(before);
      await advance(1);
      expect(sent).toHaveLength(before + 1);
    }
    expect(sent.map(({ at }) => at - start)).toEqual([0, 1_000, 3_000, 8_000, 23_000, 53_000, 83_000]);
    expect(latest.loading).toBe(true);
  });

  it('each wait is the step plus up to a fifth more, at random', async () => {
    vi.mocked(Math.random).mockReturnValue(0.99);
    cookieOn();
    await load();
    await advance(1_000);
    expect(sent).toHaveLength(1);
    await advance(198);
    expect(sent).toHaveLength(2);
  });

  it('a sign-in during the wait wins, stops the retries, and a late answer cannot overwrite it', async () => {
    cookieOn();
    await load();
    const late = deferred();
    serve(late.promise);
    await advance(1_000);
    expect(sent).toHaveLength(2);
    await act(async () => latest.accept(cookieIdentity(B)));
    await act(async () => { late.release(reply(200, answer(A))); });
    await settle();
    expect(userOf()).toBe(B);
    await advance(120_000);
    expect(sent).toHaveLength(2);
    expect(userOf()).toBe(B);
  });

  it('a sign-out during the wait wins and stops the retries', async () => {
    cookieOn();
    await load();
    const late = deferred();
    serve(late.promise);
    await advance(1_000);
    await act(async () => latest.clear());
    await act(async () => { late.release(reply(200, answer(A))); });
    await settle();
    expect(latest).toMatchObject({ identity: null, loading: false });
    await advance(120_000);
    expect(sent).toHaveLength(2);
  });

  it('unmounting every reader, or the test reset, stops the timers; a reader that comes back asks again', async () => {
    cookieOn();
    await load();
    await view!.unmount();
    view = undefined;
    await advance(120_000);
    expect(sent).toHaveLength(1);
    serve(reply(200, answer(A)));
    await load();
    expect(sent).toHaveLength(2);
    expect(userOf()).toBe(A);
    resetAccountSessionForTests();
    await advance(120_000);
    expect(sent).toHaveLength(2);
  });

  it('becoming visible asks at once, and an ask already in flight is not doubled', async () => {
    cookieOn();
    await load();
    const late = deferred();
    serve(late.promise);
    await advance(100);
    await becomeVisible();
    expect(sent).toHaveLength(2);
    await becomeVisible();
    await advance(2_000);
    expect(sent).toHaveLength(2);
    serve(reply(200, answer(A)));
    await act(async () => { late.release(reply(503)); });
    await settle();
    expect(latest.loading).toBe(true);
    await advance(2_000);
    expect(sent).toHaveLength(3);
    expect(userOf()).toBe(A);
  });

  it('a ping asks at once', async () => {
    cookieOn();
    await load();
    serve(reply(200, answer(A)));
    await hearPing();
    expect(sent).toHaveLength(2);
    expect(userOf()).toBe(A);
  });
});

describe('with the setting off', () => {
  // Changed by N1 (MAIN COORDINATOR, 3:08 AM): the same rule in both modes. Each retry is the restore again.
  it('a restore that gets no answer keeps the token and the tab checking, and asks again', async () => {
    sessionStorage.setItem(KEY, 'token-a');
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true });
    expect(sessionStorage.getItem(KEY)).toBe('token-a');
    await advance(1_000);
    expect(sent).toHaveLength(2);
    expect(sent[1].init).toMatchObject({ credentials: 'omit', headers: { Authorization: 'Bearer token-a' } });
  });
});
