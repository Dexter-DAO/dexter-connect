// @vitest-environment happy-dom
//
// N1 (MAIN COORDINATOR, Dec 22, 3:06 AM, widened to both modes at 3:08 AM): a tab holding a stored token is signed out
// only on a 401. The restore from that token ends in one of three ways: a good answer signs in on the token; a 401
// forgets the token and signs out; anything else (no answer, a 5xx, a body connect cannot read) keeps the token and the
// tab in the checking state, on the retry timer and miss count, and after the fourth miss the store is unreachable.
// Without the cookie setting each retry is the restore again. With it there is no restore (C2, MAIN COORDINATOR, Dec 22,
// 9:53 AM): the stored token is deleted when the store starts and never sent, and each retry is the cookie ask alone.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('framer-motion', async (original) => ({ ...await original<typeof import('framer-motion')>(), useReducedMotion: () => true }));

import { resetAccountSessionForTests, useDexterAccountSession, type DexterAccountSessionState } from './accountSession';
import { configureDexterConnect, resetConnectSettingsForTests } from './storageNamespace';
import { flush, render, type RenderHandle } from './testRender';

const KEY = 'dexter.account.credential-session.v1';
const A = 'AAAAAAAAAAAAAAAAAAAAAA';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const answer = () => ({
  profile: 'account-identity-v1', expiresAt: nowSeconds() + 3600,
  credential: { userHandle: A, credentialId: 'cred-AAAA', publicKey: 'A'.repeat(44), prfEnabled: true },
});
/** A stand-in for fetch's Response: status, ok and json() are all connect reads. */
const reply = (status: number, body: unknown = {}) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

/** The cookie ask and the stored token's restore each answer in turn; past the list, the network is down. */
let cookieAnswers: Response[] = [];
let tokenAnswers: Response[] = [];
let sent: Array<'cookie' | 'token'> = [];
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage() { /* the ping is tested elsewhere */ }
  close() { /* nothing to release */ }
}

let view: RenderHandle | undefined;
let latest: DexterAccountSessionState;
function Probe() { latest = useDexterAccountSession(); return null; }
async function settle() { for (let i = 0; i < 10; i++) await flush(); }
async function load() { view = await render(<Probe/>); await settle(); }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); await settle(); }
const cookieOn = () => configureDexterConnect({ sessionTransport: 'cookie' });

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  sessionStorage.clear();
  sessionStorage.setItem(KEY, 'token-a');
  cookieAnswers = []; tokenAnswers = []; sent = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const bearer = (init.headers as Record<string, string> | undefined)?.Authorization !== undefined;
    sent.push(bearer ? 'token' : 'cookie');
    const next = (bearer ? tokenAnswers : cookieAnswers).shift();
    if (next === undefined) throw new Error('offline');
    return next;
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

// Changed by C2 (MAIN COORDINATOR, Dec 22, 9:53 AM): with the cookie setting a stored token is no longer restored. Each
// case below keeps its answers and now shows the token deleted when the store starts and never sent: no 'token' request.
describe('N1 and C2: with the cookie setting, a stored token is never restored', () => {
  it('a token Dexter would accept is never sent: the cookie ask alone, and with no answer the tab keeps checking', async () => {
    cookieOn();
    tokenAnswers.push(reply(200, answer()));
    await load();
    expect(sent).toEqual(['cookie']);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a token Dexter would refuse is never sent either: the tab keeps checking on the cookie alone', async () => {
    cookieOn();
    tokenAnswers.push(reply(401));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await advance(120_000);
    expect(sent).not.toContain('token');
  });

  it.each<[string, Response | undefined]>([
    ['no answer', undefined],
    ['a server error', reply(503, { error: 'unavailable' })],
    ['a body connect cannot read', reply(200, { profile: 'other' })],
  ])('%s to the cookie ask keeps the tab checking: never signed out, the token deleted and never sent', async (_label, failure) => {
    cookieOn();
    if (failure) cookieAnswers.push(failure);
    await load();
    expect(sent).toEqual(['cookie']);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('a cookie 401 signs out: there is no restore to wait on', async () => {
    cookieOn();
    cookieAnswers.push(reply(401));
    await load();
    expect(sent).toEqual(['cookie']);
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('each retry is the cookie ask alone, and the fourth miss is unreachable; the token went when the store started', async () => {
    cookieOn();
    await load();
    await advance(1_000);
    await advance(2_000);
    expect(latest).toMatchObject({ loading: true, unreachable: false });
    await advance(5_000);
    expect(sent).toEqual(['cookie', 'cookie', 'cookie', 'cookie']);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: true });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await advance(15_000);
    expect(sent).toEqual(['cookie', 'cookie', 'cookie', 'cookie', 'cookie']);
    expect(latest).toMatchObject({ loading: true, unreachable: true });
  });

  it('on a later retry only a cookie session signs the tab in: the token is never asked about', async () => {
    cookieOn();
    await load();
    await advance(1_000);
    await advance(2_000);
    await advance(5_000);
    expect(latest.unreachable).toBe(true);
    tokenAnswers.push(reply(200, answer()));
    await advance(15_000);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: true });
    cookieAnswers.push(reply(200, answer()));
    await advance(30_000);
    expect(latest).toMatchObject({ loading: false, unreachable: false });
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    await advance(120_000);
    expect(sent).toEqual(['cookie', 'cookie', 'cookie', 'cookie', 'cookie', 'cookie']);
  });

  it('a cookie session on a later retry signs in by cookie and deletes the stored token', async () => {
    cookieOn();
    await load();
    cookieAnswers.push(reply(200, answer()));
    await advance(1_000);
    expect(latest.identity?.session).toMatchObject({ transport: 'cookie' });
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});

// MAIN COORDINATOR, 3:08 AM: the same rule with the setting off. Each retry is the token's restore again.
describe('N1: with the setting off, the restore from a stored token', () => {
  it('a good answer signs in on the token, as 0.42.0 does', async () => {
    tokenAnswers.push(reply(200, answer()));
    await load();
    expect(sent).toEqual(['token']);
    expect(latest).toMatchObject({ loading: false, unreachable: false });
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
  });

  it('a 401 forgets the token and signs out, as 0.42.0 does', async () => {
    tokenAnswers.push(reply(401));
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await advance(120_000);
    expect(sent).toEqual(['token']);
  });

  it.each<[string, Response | undefined]>([
    ['no answer', undefined],
    ['a server error', reply(503, { error: 'unavailable' })],
    ['a body connect cannot read', reply(200, { profile: 'other' })],
  ])('%s keeps the token and the tab checking: never signed out', async (_label, failure) => {
    if (failure) tokenAnswers.push(failure);
    await load();
    expect(sent).toEqual(['token']);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: false });
    expect(sessionStorage.getItem(KEY)).toBe('token-a');
  });

  it('each retry is the restore again, on 1, 2 and 5 seconds, and the fourth miss is unreachable, token still stored', async () => {
    await load();
    for (const [wait, count] of [[1_000, 2], [2_000, 3], [5_000, 4]] as const) {
      await advance(wait - 1);
      expect(sent).toHaveLength(count - 1);
      await advance(1);
      expect(sent).toHaveLength(count);
    }
    expect(sent).toEqual(['token', 'token', 'token', 'token']);
    expect(latest).toMatchObject({ identity: null, loading: true, unreachable: true });
    expect(sessionStorage.getItem(KEY)).toBe('token-a');
  });

  it('an answer on a later retry signs the tab in on the token', async () => {
    await load();
    await advance(1_000);
    await advance(2_000);
    await advance(5_000);
    expect(latest.unreachable).toBe(true);
    tokenAnswers.push(reply(200, answer()));
    await advance(15_000);
    expect(latest).toMatchObject({ loading: false, unreachable: false });
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
    await advance(120_000);
    expect(sent).toHaveLength(5);
  });

  it('with nothing stored the tab is signed out at once and asks nothing, as 0.42.0 does', async () => {
    sessionStorage.clear();
    await load();
    expect(latest).toMatchObject({ identity: null, loading: false, unreachable: false });
    await advance(120_000);
    expect(sent).toEqual([]);
  });

  it('unmounting every reader stops the retries; a reader that comes back asks again', async () => {
    await load();
    await view!.unmount();
    view = undefined;
    await advance(120_000);
    expect(sent).toEqual(['token']);
    tokenAnswers.push(reply(200, answer()));
    await load();
    expect(sent).toEqual(['token', 'token']);
    expect(latest.identity?.session).toMatchObject({ accessToken: 'token-a' });
  });
});

describe('N1: the control and the entry draw the line for a token-mode page too', () => {
  const UNREACHABLE = 'Can’t reach Dexter right now. Still trying.';

  it('the control shows the line and Sign in after the fourth miss', async () => {
    const { DexterAccountControl } = await import('./DexterAccountControl');
    view = await render(<DexterAccountControl open onOpenChange={() => undefined}/>);
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(view.container.textContent).toContain('Checking your sign-in...');
    await advance(5_000);
    expect(view.container.textContent).toContain(UNREACHABLE);
    expect(Array.from(view.container.querySelectorAll('.dx-account-choices a')).map(link => link.textContent)).toEqual(['Sign in']);
  });

  it('the entry shows the line above its buttons', async () => {
    const { DexterAccountEntry } = await import('./DexterAccountEntry');
    view = await render(<><Probe/><DexterAccountEntry/></>);
    await settle();
    await advance(1_000);
    await advance(2_000);
    expect(view.container.textContent).not.toContain(UNREACHABLE);
    await advance(5_000);
    const line = Array.from(view.container.querySelectorAll('[role="status"]')).find(node => node.textContent === UNREACHABLE);
    expect(line?.nextElementSibling?.className).toBe('dx-entry-actions');
  });
});
