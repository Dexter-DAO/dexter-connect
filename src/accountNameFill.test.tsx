// @vitest-environment happy-dom
//
// C6 (0.44.0, Builder's Brief 62 and the coordinator's 9:51 PM ruling): every send connect starts by itself only ever
// FILLS an EMPTY name, and only for ITS OWN passkey. At the store: its own route (POST /me/owner-name-fill, body
// { ownerName, forCredentialId }), which a store without it answers 404 and never turns into a write. In the browser:
// the session current at the instant of sending, never one an occasion or a timer held. The stand-in below is a store
// with people: each sign-in (a cookie, or a token) is one person's, and each person's Account has its own owner name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import { bytesToBase64url } from './base64';

const A = 'Y3JlZGVudGlhbC1pZA';
const B = 'QmVuLXBhc3NrZXk';
const FILL = '/me/owner-name-fill';
const keyOf = (credentialId: string) => `dexter.account.typed-name.v1:${credentialId}`;
const PRINCIPAL = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const WALLET = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
const READY = { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const prepared = (step: string) => ({
  operationId: `op_${step}`, step, stepsRemaining: 1, summary: `Summary for ${step}`,
  publicKey: { challenge: bytesToBase64url(new Uint8Array(32).fill(7)), rpId: 'dexter.cash',
    allowCredentials: [{ type: 'public-key', id: A }], userVerification: 'required', timeout: 120000 },
  expiresAt: '2026-11-30T05:10:00Z',
});

let expiry = Math.floor(Date.now() / 1000) + 86_400;
/** One sign-in: a cookie session (names nobody) or a Bearer token. Each new one has its own expiry. */
function signInOf(credentialId: string, token?: string): AccountIdentityResult {
  expiry += 1;
  return {
    profile: 'account-identity-v1',
    session: token
      ? { accessToken: token, expiresAt: expiry, expiresIn: 86_400, tokenType: 'Bearer' }
      : { transport: 'cookie', expiresAt: expiry, expiresIn: 86_400 } as unknown as AccountIdentityResult['session'],
    credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId, publicKey: 'A'.repeat(44) },
  };
}

type Person = { account: unknown; owner: { name: string | null; kind: string } | null; passkey?: { name: string; createdAt: null } };
type Sent = { method: string; path: string; body: Record<string, unknown> | null; as: string | null };
type FillReply = Response | Error | ((body: Record<string, unknown>, who: string) => Promise<Response>);
let store: {
  people: Record<string, Person>; cookie: string | null; tokens: Record<string, string>; oldStore: boolean;
  fill: FillReply[]; sent: Sent[]; urls: string[];
  /** C14, C15: GET /me names the session's passkey (`passkey.credentialId`, the store owner's name for it). */
  says?: boolean;
  /** C15: run as a PATCH arrives, before the store reads whose session it is. */
  beforePatch?: () => void;
};

/** What a store with the fill route does: fills an empty name for the session's own passkey, else says why not. */
function fillDefault(body: Record<string, unknown>, who: string): Response {
  const person = store.people[who];
  if (body.forCredentialId !== who) return json({ error: 'not_this_passkey' }, 409);
  if (person.owner?.name) return json({ error: 'owner_name_already_set' }, 409);
  if (!person.account) return json({ error: 'wrong_step' }, 409);
  person.owner = { name: String(body.ownerName), kind: 'person' };
  return json({ filled: true, owner: person.owner });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  store = {
    people: { [A]: { account: null, owner: null }, [B]: { account: null, owner: null } },
    cookie: null, tokens: {}, oldStore: false, fill: [], sent: [], urls: [],
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET', path = url.split('/v1')[1];
    store.urls.push(`${method} ${url}`);
    const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
    const who = auth ? store.tokens[auth.replace(/^Bearer /, '')] ?? null : init.credentials === 'include' ? store.cookie : null;
    // Whose session the browser has (accountSession.ts's own ask), for a tab that asks again.
    if (url.endsWith('/account-identity/session')) {
      if (!who) return json({ error: 'account_session_required' }, 401);
      return json({ profile: 'account-identity-v1', expiresAt: Math.floor(Date.now() / 1000) + 3_600,
        credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: who, publicKey: 'A'.repeat(44) } });
    }
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    store.sent.push({ method, path, body, as: who });
    if (!who) return json({ error: 'unauthorized' }, 401);
    const person = store.people[who];
    if (method === 'GET' && path === '/me') {
      return json({ account: person.account, owner: person.owner,
        ...(store.says ? { passkey: { name: null, createdAt: null, ...person.passkey, credentialId: who } } : person.passkey ? { passkey: person.passkey } : {}) });
    }
    if (method === 'POST' && path === FILL) {
      if (store.oldStore) return json({ error: 'not_found' }, 404);
      const reply = store.fill.shift();
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return reply(body!, who);
      if (reply) return reply;
      return fillDefault(body!, who);
    }
    if (method === 'PATCH' && path === '/me') {
      store.beforePatch?.();
      const now = auth ? who : store.cookie!;
      // C15: a store with the guard writes only for the passkey the name was typed under; an older one ignores the member.
      if (store.says && body!.forCredentialId !== undefined && body!.forCredentialId !== now) return json({ error: 'not_this_passkey' }, 409);
      if (now !== who) { store.people[now].owner = { name: String(body!.ownerName), kind: 'person' }; return json({ owner: store.people[now].owner }); }
      person.owner = { name: String(body!.ownerName), kind: 'person' };
      return json({ owner: person.owner });
    }
    if (method === 'POST' && path === '/setup/prepare') return json(prepared('create-account'));
    if (method === 'POST' && path === '/setup/complete') {
      person.account = READY;
      return json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null });
    }
    throw new Error(`unexpected ${method} ${path}`);
  }));
  Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://dexter.cash/account') });
  webauthn.startAuthentication.mockReset().mockImplementation(async () => ({
    id: A, rawId: A, type: 'public-key',
    response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** connect as a page loads it: fresh module state, the same storage. */
async function load(transport: 'token' | 'cookie' = 'token') {
  vi.resetModules();
  const names = await import('./accountName');
  const ops = await import('./accountOperations');
  const settings = await import('./storageNamespace');
  const session = await import('./accountSession');
  settings.configureDexterConnect({ sessionTransport: transport });
  /** A sign-in on this browser: the store's cookie (or token) is this person's, and connect's session store holds it. */
  const signIn = (identity: AccountIdentityResult) => {
    const token = (identity.session as { accessToken?: string }).accessToken;
    if (token) store.tokens[token] = identity.credential.credentialId;
    else store.cookie = identity.credential.credentialId;
    session.acceptAccountSession(identity);
  };
  const signOut = () => { session.clearAccountSession(); store.cookie = null; };
  return { ...names, ...ops, settings, session, signIn, signOut };
}
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 10; j += 1) await Promise.resolve();
    if (!vi.isFakeTimers()) await new Promise(resolve => setTimeout(resolve, 0));
  }
};
const fills = () => store.sent.filter(entry => entry.method === 'POST' && entry.path === FILL);
const patches = () => store.sent.filter(entry => entry.method === 'PATCH');
const kept = (credentialId: string) => {
  const raw = localStorage.getItem(keyOf(credentialId));
  return raw === null ? null : JSON.parse(raw) as { name: string };
};

describe('C6: the kept name only ever fills its own passkey\'s empty name', () => {
  it('1. two people on one browser, cookie session: A\'s retry never carries A\'s name under B; A\'s next sign-in sends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    store.people[A].account = READY;
    store.fill.push(json({ error: 'internal_error' }, 503));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(1);
    expect(page.accountNameStatus(A).problem).toBe('failed');
    // A signs out; B signs in on the same browser before A's retry timer fires. B's Account has no name yet.
    page.signOut();
    store.people[B].account = READY;
    page.signIn(signInOf(B));
    const sentBefore = store.sent.length;
    // Past every timer.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await settle();
    const since = store.sent.slice(sentBefore);
    expect(since.filter(entry => entry.body && entry.body.ownerName === 'Alice')).toEqual([]);
    expect(patches()).toEqual([]);
    expect(store.people[B].owner).toBeNull();
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    // B signs out, A signs in again: the next occasion sends it, under A, with the two members.
    page.signOut();
    const aliceAgain = signInOf(A);
    page.signIn(aliceAgain);
    await page.getAccountOverview({ identity: aliceAgain });
    await settle();
    const last = fills().at(-1)!;
    expect(last).toEqual({ method: 'POST', path: FILL, body: { ownerName: 'Alice', forCredentialId: A }, as: A });
    expect(store.people[A].owner?.name).toBe('Alice');
    expect(store.people[B].owner).toBeNull();
    expect(kept(A)).toBeNull();
  });

  it('2. a stale identity handed to getAccountOverview after B signed in: nothing is sent or dropped for A', async () => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    page.signOut();
    store.people[B].account = READY;
    page.signIn(signInOf(B));
    // The app still holds A's identity; the cookie is B's, so the overview is B's.
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toEqual([]);
    expect(store.people[B].owner).toBeNull();
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    // B has a name: an overview read with A's stale identity does not drop A's kept name.
    store.people[B].owner = { name: 'Bob', kind: 'person' };
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toEqual([]);
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    expect(page.accountNameStatus(A).kept).toBe(true);
  });

  it('3. every send connect starts by itself is the fill with the two members; a Rename is the plain PATCH', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    // The opening's steps and its end.
    page.nameAtCreate(A, 'Alice');
    await page.openAccount({ identity: alice });
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice');
    // An overview, then a timer.
    store.people[A] = { ...store.people[A], owner: null };
    page.nameAtCreate(A, 'Alice 2');
    store.fill.push(json({ error: 'internal_error' }, 503));
    await page.getAccountOverview({ identity: alice });
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice 2');
    // An app's own saveNameAfterOpeningStep.
    store.people[A] = { ...store.people[A], owner: null };
    page.nameAtCreate(A, 'Alice 3');
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice 3');
    expect(patches()).toEqual([]);
    expect(fills().length).toBeGreaterThanOrEqual(4);
    for (const fill of fills()) {
      expect(Object.keys(fill.body!).sort()).toEqual(['forCredentialId', 'ownerName']);
      expect(fill.body!.forCredentialId).toBe(A);
    }
    // The person's own Rename.
    expect(await page.saveAccountName(alice, 'Alice M')).toBe('stored');
    expect(patches()).toEqual([{ method: 'PATCH', path: '/me', body: { ownerName: 'Alice M', forCredentialId: A }, as: A }]);
  });

  it('4. owner_name_already_set clears the entry silently; not_this_passkey keeps it, silent, no timer, nothing more under that session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'owner_name_already_set' }, 409));
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(kept(A)).toBeNull();
    expect(page.accountNameStatus(A)).toEqual({ kept: false, keptIn: null, problem: null });

    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'not_this_passkey' }, 409));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(2);
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await page.getAccountOverview({ identity: alice });
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(fills()).toHaveLength(2);
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    // A new sign-in of the same passkey is another session: it may try.
    const aliceAgain = signInOf(A, 'token-alice-2');
    page.signIn(aliceAgain);
    await page.getAccountOverview({ identity: aliceAgain });
    await settle();
    expect(fills()).toHaveLength(3);
    expect(store.people[A].owner?.name).toBe('Alice');
  });

  it('5a. a Rename on another device ("Bob"), then this browser\'s opening step: only a fill is asked; "Bob" stays', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    store.people[A].account = { ...READY, status: 'setting-up', nextStep: 'create-account' };
    store.people[A].owner = { name: 'Bob', kind: 'person' };
    await page.openAccount({ identity: alice });
    await settle();
    expect(fills().length).toBeGreaterThanOrEqual(1);
    expect(patches()).toEqual([]);
    expect(store.people[A].owner?.name).toBe('Bob');
    expect(kept(A)).toBeNull();
  });

  it.each([['the fill lands first', true], ['the Rename lands first', false]])(
    '5b. a Rename racing an in-flight kept send (%s): the Rename\'s name stands, at the store and on the page', async (_name, fillFirst) => {
      const page = await load();
      const { render } = await import('./testRender');
      const { act } = await import('react');
      const alice = signInOf(A, 'token-alice');
      page.signIn(alice);
      store.people[A].account = READY;
      page.nameAtCreate(A, 'Alice');
      let release: () => void = () => undefined;
      const gate = new Promise<void>(resolve => { release = resolve; });
      store.fill.push(async (body, who) => {
        if (fillFirst) { const reply = fillDefault(body, who); await gate; return reply; }
        await gate;
        return fillDefault(body, who);
      });
      const seen: Array<{ name: string | null }> = [];
      function Reader() { seen.push(page.useDexterAccountNameStatus(alice)); return null; }
      const view = await render(<Reader/>);
      await act(async () => { page.saveNameAfterOpeningStep(alice, { phase: 'ready' }); await settle(); });
      expect(fills()).toHaveLength(1);
      await act(async () => {
        expect(await page.saveAccountName(alice, 'Bob')).toBe('stored');
        page.rememberAccountName(A, 'Bob');
        release();
        await settle();
      });
      expect(store.people[A].owner?.name).toBe('Bob');
      expect(seen.at(-1)!.name).toBe('Bob');
      expect(kept(A)).toBeNull();
      expect(patches()).toHaveLength(1);
      await view.unmount();
    });

  it('6. storage that throws on every call: kept for the page, sent on the occasion, and the status says page only', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse, get length() { return refuse(); } });
    page.nameAtCreate(A, 'Alice');
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'page', problem: null });
    store.people[A].account = READY;
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills().map(fill => fill.body)).toEqual([{ ownerName: 'Alice', forCredentialId: A }]);
    expect(store.people[A].owner?.name).toBe('Alice');
    expect(page.accountNameStatus(A)).toEqual({ kept: false, keptIn: null, problem: null });
  });

  it('7. a hung fill: no second send in this page while it hangs; after the 15-second lease another tab may try; nothing loops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const alice = signInOf(A, 'token-alice');
    const first = await load();
    first.signIn(alice);
    store.people[A].account = READY;
    first.nameAtCreate(A, 'Alice');
    const never = () => new Promise<Response>(() => undefined);
    store.fill.push(never, never);
    await first.getAccountOverview({ identity: alice });
    await first.getAccountOverview({ identity: alice });
    first.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(fills()).toHaveLength(1);
    // Another tab, within the lease.
    const second = await load();
    second.signIn(alice);
    await second.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(1);
    // The lease lapses: that tab may try, once.
    await vi.advanceTimersByTimeAsync(15_001);
    await second.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(2);
    // Both hang; nothing loops.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settle();
    expect(fills()).toHaveLength(2);
  });

  it('8a. a not-yet that outlasts the opening is said as waiting; before an opening has ended it is silent', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    store.people[A].account = { ...READY, status: 'setting-up', nextStep: 'create-account' };
    store.fill.push(json({ error: 'wrong_step' }, 409));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
    // The store keeps answering not yet through the whole opening and after it.
    for (let i = 0; i < 8; i += 1) store.fill.push(json({ error: 'wrong_step' }, 409));
    await page.openAccount({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: 'waiting' });
  });

  it('8b. a kept name older than ten minutes is said as waiting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const page = await load();
    page.nameAtCreate(A, 'Alice');
    expect(page.accountNameStatus(A).problem).toBeNull();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(page.accountNameStatus(A).problem).toBe('waiting');
  });

  it('8c. the default left untouched: nothing kept, nothing sent', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Dexter Account');
    expect(kept(A)).toBeNull();
    expect(page.accountNameStatus(A)).toEqual({ kept: false, keptIn: null, problem: null });
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toEqual([]);
    expect(patches()).toEqual([]);
  });

  it.each([
    ['owner without filled', () => json({ owner: { name: 'Alice', kind: 'person' } })],
    ['filled not true', () => json({ filled: 'yes', owner: { name: 'Alice', kind: 'person' } })],
    ['no body', () => new Response(null, { status: 204 })],
  ])('9. a success without proof of the fill (%s): said as failed, never repeated by itself', async (_name, reply) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(reply());
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: 'failed' });
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await page.getAccountOverview({ identity: alice });
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(fills()).toHaveLength(1);
    // A reload does not repeat it either, and still says it.
    const later = await load();
    later.signIn(alice);
    await later.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(1);
    expect(later.accountNameStatus(A).problem).toBe('failed');
  });

  it('10. an old store (the route answers 404): nothing written anywhere, no PATCH ever, kept, and the hook says waiting', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const { render } = await import('./testRender');
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.oldStore = true;
    page.nameAtCreate(A, 'Alice');
    await page.openAccount({ identity: alice });
    await page.getAccountOverview({ identity: alice });
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await settle();
    expect(fills().length).toBeGreaterThanOrEqual(1);
    expect(patches()).toEqual([]);
    expect(store.people[A].owner).toBeNull();
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    const seen: unknown[] = [];
    function Reader() { seen.push(page.useDexterAccountNameStatus(alice)); return null; }
    const view = await render(<Reader/>);
    expect(seen.at(-1)).toEqual({ name: 'Alice', kept: true, keptIn: 'browser', problem: 'waiting' });
    await view.unmount();
  });
});

// C8 (Builder's Brief 63 and the coordinator's lines after it).
describe('C8: what was left after C6 and C7', () => {
  it('1. the fill goes to exactly https://api.dexter.cash/api/account/v1/me/owner-name-fill', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(store.urls).toEqual(['POST https://api.dexter.cash/api/account/v1/me/owner-name-fill']);
  });

  it('2a. an overview read by cookie for B while this tab still holds A: A\'s entry is kept, and A\'s next sign-in sends it', async () => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    // B signs in in another tab: the browser's cookie is B's; this tab has not heard yet. B's Account has a name.
    store.cookie = B;
    store.people[B] = { account: READY, owner: { name: 'Bob', kind: 'person' } };
    await page.getAccountOverview({ identity: alice });
    await settle();
    // The store was asked with a fill for A, under B's cookie: not this passkey, nothing changed.
    expect(fills().map(fill => [fill.body, fill.as])).toEqual([[{ ownerName: 'Alice', forCredentialId: A }, B]]);
    expect(store.people[B].owner?.name).toBe('Bob');
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
    // A signs in again (a new session): the name is filled on A's own Account.
    page.signOut();
    store.people[A].account = READY;
    const aliceAgain = signInOf(A);
    page.signIn(aliceAgain);
    await page.getAccountOverview({ identity: aliceAgain });
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice');
    expect(kept(A)).toBeNull();
  });

  it('2b. an overview read with this passkey\'s own Bearer token that carries an owner name still drops the entry, with no fill', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    store.people[A] = { account: READY, owner: { name: 'Alice M', kind: 'person' } };
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toEqual([]);
    expect(kept(A)).toBeNull();
  });

  it('2c. by cookie, an owner name that IS this passkey\'s: the fill answers owner_name_already_set and the entry is cleared', async () => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    store.people[A] = { account: READY, owner: { name: 'Alice M', kind: 'person' } };
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills().map(fill => fill.as)).toEqual([A]);
    expect(store.people[A].owner?.name).toBe('Alice M');
    expect(kept(A)).toBeNull();
    expect(page.accountNameStatus(A)).toEqual({ kept: false, keptIn: null, problem: null });
  });

  it('5. two passkeys on one page: an opening that ended for A does not make B\'s first not-yet say waiting', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    await page.openAccount({ identity: alice });
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice');
    // B, on the same page, before B has opened anything.
    page.signOut();
    const ben = signInOf(B, 'token-ben');
    page.signIn(ben);
    page.nameAtCreate(B, 'Ben');
    store.people[B].account = { ...READY, status: 'setting-up', nextStep: 'create-account' };
    store.fill.push(json({ error: 'wrong_step' }, 409));
    await page.getAccountOverview({ identity: ben });
    await settle();
    expect(page.accountNameStatus(B)).toEqual({ kept: true, keptIn: 'browser', problem: null });
  });

  it('invalid_credential_id: connect\'s own fault, said as failed, kept, never retried by itself; a bare 400 still refuses the name', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'invalid_credential_id' }, 400));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: 'failed' });
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(1);
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    // A bare 400 (no code): as before, a refusal of the name.
    page.nameAtCreate(A, 'Alice 2');
    store.fill.push(json({}, 400));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(2);
    expect(page.accountNameStatus(A).problem).toBe('refused');
  });

  it('a former owner (403 not_current_owner): kept, nothing said, no timer, nothing more under that session', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'not_current_owner', message: 'This passkey no longer owns this Account.' }, 403));
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await page.getAccountOverview({ identity: alice });
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(fills()).toHaveLength(1);
    expect(kept(A)).toMatchObject({ name: 'Alice' });
  });

  it('after a hand-over to a new passkey the Account\'s name stays: the new passkey\'s fill answers owner_name_already_set and clears its entry', async () => {
    const page = await load();
    const ben = signInOf(B, 'token-ben');
    page.signIn(ben);
    // The Account passed from A to B with its owner's name.
    store.people[B] = { account: READY, owner: { name: 'Alice', kind: 'person' } };
    page.nameAtCreate(B, 'Ben');
    page.saveNameAfterOpeningStep(ben, { phase: 'ready' });
    await settle();
    expect(fills().map(fill => fill.body)).toEqual([{ ownerName: 'Ben', forCredentialId: B }]);
    expect(store.people[B].owner?.name).toBe('Alice');
    expect(kept(B)).toBeNull();
    expect(page.accountNameStatus(B)).toEqual({ kept: false, keptIn: null, problem: null });
  });

  it('wrong_step for days, across sign-ins: kept, never a failure, no timer; then the store lets the passkey in and the name is filled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const page = await load();
    const signInToday = (token: string): AccountIdentityResult => ({
      profile: 'account-identity-v1',
      session: { accessToken: token, expiresAt: Math.floor(Date.now() / 1000) + 3600, expiresIn: 3600, tokenType: 'Bearer' },
      credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: A, publicKey: 'A'.repeat(44) },
    });
    page.nameAtCreate(A, 'Alice');
    // Not let in: the store answers wrong_step (no Account for this passkey yet).
    for (let day = 1; day <= 3; day += 1) {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      const today = signInToday(`token-day-${day}`);
      page.signIn(today);
      page.saveNameAfterOpeningStep(today, { phase: 'ready' });
      await settle();
      expect(fills()).toHaveLength(day);
      expect(page.accountNameStatus(A).kept).toBe(true);
      expect(page.accountNameStatus(A).problem).not.toBe('failed');
      page.signOut();
    }
    // Hours with nothing happening send nothing by themselves.
    await vi.advanceTimersByTimeAsync(6 * 60 * 60_000);
    expect(fills()).toHaveLength(3);
    // Let in: the next sign-in's set-up step fills it.
    store.people[A].account = READY;
    const letIn = signInToday('token-let-in');
    page.signIn(letIn);
    page.saveNameAfterOpeningStep(letIn, { phase: 'ready' });
    await settle();
    expect(store.people[A].owner?.name).toBe('Alice');
    expect(kept(A)).toBeNull();
  });
});

// C9: the name both hooks return: the owner name connect has read for this passkey, else the kept name, else the
// passkey's label, else null.
describe('C9: after a reload connect still says which name is waiting', () => {
  /** Renders both hooks for `identity` in this load's React; returns what each saw last. */
  async function both(page: Awaited<ReturnType<typeof load>>, identity: AccountIdentityResult) {
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen = { name: [] as Array<string | null>, status: [] as Array<string | null> };
    function Reader() {
      seen.name.push(page.useDexterAccountName(identity));
      seen.status.push(page.useDexterAccountNameStatus(identity).name);
      return null;
    }
    const view = await render(<Reader/>);
    await act(async () => { await settle(); });
    return { last: () => [seen.name.at(-1), seen.status.at(-1)], view, act };
  }

  it('create, reload, an overview with no owner name: both hooks return the typed name', async () => {
    (await load()).nameAtCreate(A, 'Alice');
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    const seen = await both(page, alice);
    expect(store.sent.map(entry => `${entry.method} ${entry.path}`)).toContain('GET /me');
    expect(seen.last()).toEqual(['Alice', 'Alice']);
    await seen.view.unmount();
  });

  it('the same when the overview carries the passkey\'s own label', async () => {
    (await load()).nameAtCreate(A, 'Alice');
    store.people[A].passkey = { name: 'Phone', createdAt: null };
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    const seen = await both(page, alice);
    expect(seen.last()).toEqual(['Alice', 'Alice']);
    await seen.view.unmount();
  });

  it('a refused name is still the one returned', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    store.people[A].passkey = { name: 'Phone', createdAt: null };
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'invalid_name' }, 400));
    const later = await load();
    later.signIn(alice);
    const seen = await both(later, alice);
    expect(later.accountNameStatus(A).problem).toBe('refused');
    expect(seen.last()).toEqual(['Alice', 'Alice']);
    await seen.view.unmount();
  });

  it('the store holds another name (owner_name_already_set, by cookie): the entry goes, and the store\'s name shows after the next overview', async () => {
    (await load('cookie')).nameAtCreate(A, 'Alice');
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A] = { account: READY, owner: { name: 'Bob', kind: 'person' } };
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    store.fill.push(async (body, who) => { await gate; return fillDefault(body, who); });
    const seen = await both(page, alice);
    // The hook's own read was by cookie: not proof. Until the store answers the fill, the kept name shows.
    expect(fills().map(fill => fill.as)).toEqual([A]);
    expect(seen.last()).toEqual(['Alice', 'Alice']);
    await seen.act(async () => { release(); await settle(); });
    expect(kept(A)).toBeNull();
    await seen.act(async () => { await page.getAccountOverview({ identity: alice }); await settle(); });
    expect(seen.last()).toEqual(['Bob', 'Bob']);
    await seen.view.unmount();
  });

  it('storage refused: the page\'s own copy is returned, over a passkey label an overview handed over', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse, get length() { return refuse(); } });
    page.nameAtCreate(A, 'Alice');
    page.rememberOverviewName(A, { owner: null, passkey: { name: 'Phone', createdAt: null } });
    const seen = await both(page, alice);
    expect(page.accountNameStatus(A).keptIn).toBe('page');
    expect(seen.last()).toEqual(['Alice', 'Alice']);
    await seen.view.unmount();
  });

  it('saveAccountName answers not-yet for wrong_step, and a name stays kept, now the newest (C10); invalid_name is still refused', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    // No Account yet: the store answers the plain PATCH with wrong_step.
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'wrong_step' }, 409));
    expect(await page.saveAccountName(alice, 'Alice M')).toBe('not-yet');
    expect(kept(A)).toMatchObject({ name: 'Alice M' });
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'invalid_name' }, 400));
    expect(await page.saveAccountName(alice, 'Alice N')).toBe('refused');
    expect(kept(A)).toMatchObject({ name: 'Alice M' });
  });
});

// C10: a Rename the store cannot take yet is the person's latest word: it replaces the name kept from Create, or the
// store would later be given the older one.
describe('C10: the newest name is the one kept', () => {
  it('a Rename answered not-yet, then the store lets the passkey in: the newest name is filled, never the older one', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    page.nameAtCreate(A, 'Alice');
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'wrong_step' }, 409));
    expect(await page.saveAccountName(alice, 'Alice M')).toBe('not-yet');
    // Said at once: the person has just been told it is not there yet.
    expect(page.accountNameStatus(A)).toMatchObject({ kept: true, problem: 'waiting' });
    expect(fills()).toEqual([]);
    store.people[A].account = READY;
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills().map(fill => fill.body?.ownerName)).toEqual(['Alice M']);
    expect(store.people[A].owner?.name).toBe('Alice M');
    expect(kept(A)).toBeNull();
  });

  it('with nothing kept, a Rename answered not-yet is kept too; the default is not', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'wrong_step' }, 409));
    expect(await page.saveAccountName(alice, 'Dexter Account')).toBe('not-yet');
    expect(kept(A)).toBeNull();
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'wrong_step' }, 409));
    expect(await page.saveAccountName(alice, 'Alice')).toBe('not-yet');
    expect(kept(A)).toMatchObject({ name: 'Alice' });
  });

  it('a refused name kept from Create, renamed while not yet: the new name is kept and is no longer refused', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    localStorage.setItem(keyOf(A), JSON.stringify({ v: 1, name: 'Bad', at: Date.now() - 1000, refused: true }));
    expect(page.accountNameStatus(A).problem).toBe('refused');
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'wrong_step' }, 409));
    await page.saveAccountName(alice, 'Alice');
    expect(page.accountNameStatus(A).problem).toBe('waiting');
    expect(JSON.parse(localStorage.getItem(keyOf(A))!)).not.toHaveProperty('refused');
  });

  it('a store that keeps no names (404): a kept name is replaced by the newer one; nothing kept stays nothing kept', async () => {
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'not_found' }, 404));
    expect(await page.saveAccountName(alice, 'Alice')).toBe('passkey-only');
    expect(kept(A)).toBeNull();
    page.nameAtCreate(A, 'Alice');
    vi.mocked(fetch).mockImplementationOnce(async () => json({ error: 'not_found' }, 404));
    expect(await page.saveAccountName(alice, 'Alice M')).toBe('passkey-only');
    expect(kept(A)).toMatchObject({ name: 'Alice M' });
  });
});

// C13 (Builder's Brief 66): the name, the version, the README.
describe('C13: a stuck kept name gives way to the store\'s, and every 403 ends quietly', () => {
  it.each([
    ['refused', () => json({ error: 'invalid_name' }, 400)],
    ['unproven', () => json({ owner: { name: 'Alice', kind: 'person' } })],
  ])('D1: a %s kept name, then an owner name read by cookie: both hooks show the store\'s, no problem; one fill per session clears it', async (_name, stuck) => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(stuck());
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(page.accountNameStatus(A).problem).not.toBeNull();
    // A rename elsewhere: the store holds "Bob". The next overview, by cookie, carries it.
    store.people[A].owner = { name: 'Bob', kind: 'person' };
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    store.fill.push(async (body, who) => { await gate; return fillDefault(body, who); });
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen: Array<[string | null, string | null, string | null]> = [];
    function Reader() {
      const status = page.useDexterAccountNameStatus(alice);
      seen.push([page.useDexterAccountName(alice), status.name, status.problem]);
      return null;
    }
    const view = await render(<Reader/>);
    await act(async () => { await page.getAccountOverview({ identity: alice }); await settle(); });
    // C14 changes C13's expectation here: before the fill answers, a cookie read proves nothing, so the kept name still
    // shows, its problem still said. The store's name shows after the fill's owner_name_already_set, one round trip on.
    expect(seen.at(-1)).toEqual(['Alice', 'Alice', _name === 'refused' ? 'refused' : 'failed']);
    expect(fills()).toHaveLength(2);
    await act(async () => { release(); await settle(); });
    expect(kept(A)).toBeNull();
    expect(seen.at(-1)).toEqual(['Bob', 'Bob', null]);
    await view.unmount();
  });

  it('D1: by cookie under another person\'s cookie the stuck entry stays, and only one fill is sent for it under that session', async () => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'invalid_name' }, 400));
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    // The browser's cookie is now B's (another tab); this tab still holds A. B's Account has a name.
    store.cookie = B;
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    await page.getAccountOverview({ identity: alice });
    await settle();
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills().map(fill => fill.as)).toEqual([A, B]);
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    expect(store.people[B].owner?.name).toBe('Ben');
  });

  it.each([
    ['not_current_owner', () => json({ error: 'not_current_owner' }, 403)],
    ['another code', () => json({ error: 'forbidden' }, 403)],
    ['no code', () => json({}, 403)],
  ])('D3, T2: a 403 (%s) ends quietly: no timer, nothing more under that session, still nothing said past ten minutes', async (_name, reply) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(reply());
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(fills()).toHaveLength(1);
    expect(page.accountNameStatus(A)).toEqual({ kept: true, keptIn: 'browser', problem: null });
  });

  it('D2: not_this_passkey says nothing past ten minutes either', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const page = await load();
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'not_this_passkey' }, 409));
    await page.getAccountOverview({ identity: alice });
    await settle();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(page.accountNameStatus(A).problem).toBeNull();
  });
});

// C14 (X1): a name read by cookie while a name is kept is held aside, never this passkey's until the fill's
// owner_name_already_set proves the session was this passkey's.
describe('C14: a cookie read never makes another person\'s name this passkey\'s', () => {
  it.each([
    ['occasion', 'refused'], ['occasion', 'waiting'],
    ['hook', 'refused'], ['hook', 'waiting'],
    ['app', 'refused'], ['app', 'waiting'],
  ] as const)('X1: road %s, a %s kept name: A, then B\'s cookie, then A back with no reload: never B\'s name, no PATCH', async (road, kind) => {
    let page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    if (kind === 'refused') {
      store.fill.push(json({ error: 'invalid_name' }, 400));
      page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
      await settle();
    }
    if (road === 'hook') { page = await load('cookie'); page.signIn(alice); }
    // B signs in in another tab: the browser's cookie is B's; this tab still holds A. B's Account is named "Ben".
    store.cookie = B;
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen: Array<string | null> = [];
    // What both hooks return, and so what a Rename field opens with.
    function Reader() { seen.push(page.useDexterAccountName(alice), page.useDexterAccountNameStatus(alice).name); return null; }
    const view = await render(<Reader/>);
    await act(async () => {
      if (road === 'occasion') await page.getAccountOverview({ identity: alice });
      if (road === 'app') page.rememberOverviewName(A, await page.getAccountOverview({ identity: alice }));
      await settle();
    });
    expect(store.people[B].owner?.name).toBe('Ben');
    // A back with no reload: a new sign-in of A; its first set-up step fills or meets A's own name.
    store.people[A].owner = { name: 'Alice M', kind: 'person' };
    await act(async () => {
      page.signOut();
      const aliceAgain = signInOf(A);
      page.signIn(aliceAgain);
      page.saveNameAfterOpeningStep(aliceAgain, { phase: 'ready' });
      await settle();
    });
    expect(seen).not.toContain('Ben');
    expect(seen.at(-1)).not.toBe('Ben');
    expect(patches()).toEqual([]);
    await view.unmount();
  });

  it('A\'s own rename elsewhere still shows after its own owner_name_already_set (D1 stays closed)', async () => {
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A].account = READY;
    page.nameAtCreate(A, 'Alice');
    store.fill.push(json({ error: 'invalid_name' }, 400));
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    store.people[A].owner = { name: 'Alice M', kind: 'person' };
    await page.getAccountOverview({ identity: alice });
    await settle();
    expect(kept(A)).toBeNull();
    expect(page.accountNameStatus(A).problem).toBeNull();
    const { render } = await import('./testRender');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(alice)); return null; }
    const view = await render(<Reader/>);
    expect(seen.at(-1)).toBe('Alice M');
    await view.unmount();
  });

  it.each([
    ['the store does not name the passkey', false], ['the store names it', true],
  ])('C15: already_set with no name held, then B signs in elsewhere before connect reads the name again (%s): never B\'s name', async (_name, says) => {
    store.says = says;
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A] = { account: READY, owner: { name: 'Alice M', kind: 'person' } };
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    page.nameAtCreate(A, 'Alice');
    // A set-up step's fill carries no overview: Dexter answers for A, and the browser's cookie is B's a moment later.
    store.fill.push(async (body, who) => { const answer = fillDefault(body, who); store.cookie = B; return answer; });
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(alice), page.useDexterAccountNameStatus(alice).name); return null; }
    const view = await render(<Reader/>);
    await act(async () => { page.saveNameAfterOpeningStep(alice, { phase: 'ready' }); await settle(); });
    expect(store.sent.filter(sent => sent.method === 'GET' && sent.path === '/me').map(sent => sent.as)).toEqual([B]);
    expect(kept(A)).toBeNull();
    expect(seen).not.toContain('Ben');
    expect(patches()).toEqual([]);
    await view.unmount();
  });

  it.each([
    ['by cookie, the store naming the passkey', 'cookie', true], ['by this passkey\'s own token', 'token', false],
  ] as const)('C15: already_set with no name held: the name read again is shown when it is proven (%s)', async (_name, transport, says) => {
    store.says = says;
    const page = await load(transport);
    const alice = signInOf(A, transport === 'token' ? 'token-alice' : undefined);
    page.signIn(alice);
    store.people[A] = { account: READY, owner: { name: 'Alice M', kind: 'person' } };
    page.nameAtCreate(A, 'Alice');
    page.saveNameAfterOpeningStep(alice, { phase: 'ready' });
    await settle();
    expect(kept(A)).toBeNull();
    const { render } = await import('./testRender');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(alice)); return null; }
    const view = await render(<Reader/>);
    expect(seen.at(-1)).toBe('Alice M');
    await view.unmount();
  });

  it('C15: the hook\'s own first read, nothing kept, a stale sign-in of A under B\'s cookie: the store names B\'s passkey, so no name', async () => {
    store.says = true;
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.cookie = B;
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(alice)); return null; }
    const view = await render(<Reader/>);
    await act(async () => { await settle(); });
    expect(store.sent.map(sent => [sent.method, sent.path, sent.as])).toEqual([['GET', '/me', B]]);
    expect(seen.every(name => name === null)).toBe(true);
    await view.unmount();
  });

  it('GET /me naming another passkey (passkey.credentialId): the overview gives this passkey no name, kept or not', async () => {
    store.says = true;
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.cookie = B;
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    const { render } = await import('./testRender');
    const { act } = await import('react');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(alice)); return null; }
    const view = await render(<Reader/>);
    // C16: that answer is not handed over at all now. An app that hands B's own overview over under A's passkey is
    // refused by the same mark.
    await act(async () => { await expect(page.getAccountOverview({ identity: alice })).rejects.toMatchObject({ code: 'not_this_passkey' }); await settle(); });
    await act(async () => { page.rememberOverviewName(A, await page.getAccountOverview({ identity: signInOf(B) })); await settle(); });
    expect(seen).not.toContain('Ben');
    expect(fills()).toEqual([]);
    await view.unmount();
  });
});

// C15 (the store owner's finding, ruled Dec 23, 2026, 12:20 AM ET): what is WRITTEN is guarded as what is shown is. A
// Rename carries the passkey its field was opened for; another person's session never gets it.
describe('C15: a Rename is written only under the passkey its field was opened for', () => {
  const setUp = async (says: boolean) => {
    store.says = says;
    const page = await load('cookie');
    const alice = signInOf(A);
    page.signIn(alice);
    store.people[A] = { account: READY, owner: { name: 'Alice M', kind: 'person' } };
    store.people[B] = { account: READY, owner: { name: 'Ben', kind: 'person' } };
    return { page, alice };
  };
  const following = async (page: Awaited<ReturnType<typeof load>>) => { await settle(); return page.session.currentAccountSession()?.credential.credentialId ?? null; };

  it('her own session: read first, then written, with her passkey\'s id', async () => {
    const { page, alice } = await setUp(true);
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('stored');
    expect(store.sent.map(sent => `${sent.method} ${sent.path}`)).toEqual(['GET /me', 'PATCH /me']);
    expect(patches()[0].body).toEqual({ ownerName: 'Alice Two', forCredentialId: A });
    expect(store.people[A].owner?.name).toBe('Alice Two');
  });

  it('the browser is another person\'s and the store says so: nothing is sent, and the tab asks again whose session it is', async () => {
    const { page, alice } = await setUp(true);
    store.cookie = B;
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('not-this-passkey');
    expect(patches()).toEqual([]);
    expect(store.people[B].owner?.name).toBe('Ben');
    expect(await following(page)).toBe(B);
  });

  it('the session changes between the read and the write: the store refuses it, nothing is written, and the typed name is nowhere', async () => {
    const { page, alice } = await setUp(true);
    store.beforePatch = () => { store.cookie = B; };
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('not-this-passkey');
    expect(patches()).toHaveLength(1);
    expect([store.people[A].owner?.name, store.people[B].owner?.name]).toEqual(['Alice M', 'Ben']);
    expect(await following(page)).toBe(B);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('Alice Two');
    expect([page.accountNameStatus(A).kept, page.accountNameStatus(B).kept]).toEqual([false, false]);
    const { render } = await import('./testRender');
    const seen: Array<string | null> = [];
    function Reader() { seen.push(page.useDexterAccountName(), page.useDexterAccountName(alice)); return null; }
    const view = await render(<Reader/>);
    await settle();
    expect(seen).not.toContain('Alice Two');
    await view.unmount();
  });

  it('a name kept from Create stays hers through it, and is not sent under the other session', async () => {
    const { page, alice } = await setUp(true);
    page.nameAtCreate(A, 'Alice');
    store.cookie = B;
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('not-this-passkey');
    await settle();
    expect(kept(A)).toMatchObject({ name: 'Alice' });
    expect(store.people[B].owner?.name).toBe('Ben');
  });

  it('a store that does not name the passkey yet: the rename goes as before, carrying the id for the day it is read', async () => {
    const { page, alice } = await setUp(false);
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('stored');
    expect(patches()[0].body).toEqual({ ownerName: 'Alice Two', forCredentialId: A });
  });

  it('the read before it fails: nothing is written', async () => {
    const { page, alice } = await setUp(true);
    store.people[A] = undefined as never;
    expect(await page.saveAccountName(alice, 'Alice Two')).toBe('failed');
    expect(patches()).toEqual([]);
  });

  it('by her own token there is no read first: the token is the passkey\'s', async () => {
    store.says = true;
    const page = await load('token');
    const alice = signInOf(A, 'token-alice');
    page.signIn(alice);
    store.people[A] = { account: READY, owner: null };
    expect(await page.saveAccountName(alice, 'Alice')).toBe('stored');
    expect(store.sent.map(sent => `${sent.method} ${sent.path}`)).toEqual(['PATCH /me']);
    expect(patches()[0].body).toEqual({ ownerName: 'Alice', forCredentialId: A });
  });
});
