// @vitest-environment happy-dom
//
// C4 (0.43.1): the name a person types at Create reaches the store on every road. It is kept in this browser's
// localStorage (connect's namespace rule) until the store answers that it holds it; connect sends it itself once the
// Account's set-up has begun (an opening step, the end of the opening, an overview with no owner name); a failure is
// kept, tried again, and said through useDexterAccountNameStatus. The API is stood in for by route.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import { bytesToBase64url } from './base64';

const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';
const PRINCIPAL = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const WALLET = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
const KEY = `dexter.account.typed-name.v1:${CREDENTIAL}`;
const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: CREDENTIAL, publicKey: 'A'.repeat(44) },
};
const READY = { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const prepared = (step: string) => ({
  operationId: `op_${step}`, step, stepsRemaining: 1, summary: `Summary for ${step}`,
  publicKey: { challenge: bytesToBase64url(new Uint8Array(32).fill(7)), rpId: 'dexter.cash',
    allowCredentials: [{ type: 'public-key', id: CREDENTIAL }], userVerification: 'required', timeout: 120000 },
  expiresAt: '2026-11-30T05:10:00Z',
});

type Reply = Response | Error | (() => Promise<Response>);
let api: { account: unknown; owner: unknown; patch: Reply[]; patched: string[]; calls: string[]; tokens: string[] };

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  api = { account: null, owner: null, patch: [], patched: [], calls: [], tokens: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET', path = url.split('/v1')[1];
    api.calls.push(`${method} ${path}`);
    if (method === 'PATCH' && path === '/me') {
      const name = JSON.parse(String(init.body)).ownerName as string;
      api.patched.push(name);
      api.tokens.push((init.headers as Record<string, string>).Authorization ?? '');
      const reply = api.patch.shift();
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return reply();
      if (reply) return reply;
      api.owner = { name, kind: 'person' };
      return json({ owner: { name, kind: 'person' } });
    }
    if (method === 'GET' && path === '/me') return json({ account: api.account, owner: api.owner });
    if (method === 'POST' && path === '/setup/prepare') return json(prepared('create-account'));
    if (method === 'POST' && path === '/setup/complete') {
      api.account = READY;
      return json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null });
    }
    throw new Error(`unexpected ${method} ${path}`);
  }));
  Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://dexter.cash/account') });
  webauthn.startAuthentication.mockReset().mockImplementation(async () => ({
    id: CREDENTIAL, rawId: CREDENTIAL, type: 'public-key',
    response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** connect as a page loads it: fresh module state, the same storage. */
async function load() {
  vi.resetModules();
  const names = await import('./accountName');
  const ops = await import('./accountOperations');
  const settings = await import('./storageNamespace');
  return { ...names, ...ops, settings };
}
/** Lets the stand-in's answers and connect's own follow-ups land. */
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 10; j += 1) await Promise.resolve();
    if (!vi.isFakeTimers()) await new Promise(resolve => setTimeout(resolve, 0));
  }
};

describe('C4: the typed name is kept until the store has it', () => {
  it('is kept in localStorage at Create, under connect\'s key for the credential', async () => {
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: null });
    expect(api.patched).toEqual([]);
  });

  it('the Account\'s opening: ONE PATCH with the typed name; stored, the kept entry gone', async () => {
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    await page.openAccount({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: false, problem: null });
  });

  it('a reload, then an overview with no owner name: the PATCH is sent; with wrong_step first, kept silently and sent later', async () => {
    (await load()).nameAtCreate(CREDENTIAL, 'Branch');
    // A reload: fresh module state, the same storage. Set-up not begun yet: the store answers wrong_step.
    let page = await load();
    api.account = { ...READY, status: 'setting-up' };
    api.patch.push(json({ error: 'wrong_step' }, 409));
    await page.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: null });
    // Another load, later: the set-up has begun; the store takes it.
    page = await load();
    await page.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch', 'Branch']);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: false, problem: null });
  });

  it('an overview that already carries an owner name: nothing sent, the kept entry gone', async () => {
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    api.account = READY;
    api.owner = { name: 'Branch', kind: 'person' };
    await page.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual([]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each([['a 5xx', () => json({ error: 'internal_error' }, 500)], ['the network', () => new TypeError('Failed to fetch')]])(
    'the PATCH fails (%s): still kept, the status says failed, a later occasion sends it again and stores it', async (_name, reply) => {
      const page = await load();
      page.nameAtCreate(CREDENTIAL, 'Branch');
      api.account = READY;
      api.patch.push(reply());
      // One occasion (an overview of an open Account with no owner name), so one try. (Inside an opening, the next
      // step's occasion would already try again.)
      await page.getAccountOverview({ identity });
      await settle();
      expect(api.patched).toEqual(['Branch']);
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
      expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: 'failed' });
      await page.getAccountOverview({ identity });
      await settle();
      expect(api.patched).toEqual(['Branch', 'Branch']);
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: false, problem: null });
      // No timer of this load's left for the next test.
      page.resetAccountNamesForTests();
    });

  it('a failure is tried again by itself after a wait while the page is open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    api.account = READY;
    api.patch.push(json({ error: 'internal_error' }, 503));
    await page.getAccountOverview({ identity });
    await settle();
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: 'failed' });
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(api.patched).toEqual(['Branch', 'Branch']);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('refused: kept, status refused, not sent again by itself; a Rename then stores another name and clears it', async () => {
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    api.patch.push(json({ error: 'invalid_name' }, 400));
    await page.openAccount({ identity });
    await settle();
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: 'refused' });
    await page.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    // A reload does not send it again by itself either.
    const later = await load();
    await later.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(later.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: 'refused' });
    expect(await later.saveAccountName(identity, 'Branch M')).toBe('stored');
    expect(api.patched).toEqual(['Branch', 'Branch M']);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(later.accountNameStatus(CREDENTIAL)).toEqual({ kept: false, problem: null });
  });

  it('two tabs: one send', async () => {
    (await load()).nameAtCreate(CREDENTIAL, 'Branch');
    api.account = READY;
    let answer: () => void = () => undefined;
    api.patch.push(() => new Promise(resolve => { answer = () => resolve(json({ owner: { name: 'Branch', kind: 'person' } })); }));
    const first = await load();
    const firstRead = first.getAccountOverview({ identity });
    await settle();
    const second = await load();
    await second.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    answer();
    await firstRead;
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('a storage namespace: another build\'s kept name is not read', async () => {
    (await load()).nameAtCreate(CREDENTIAL, 'Branch');
    const other = await load();
    other.settings.configureDexterConnect({ storageNamespace: 'b1' });
    api.account = READY;
    await other.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual([]);
    expect(other.accountNameStatus(CREDENTIAL)).toEqual({ kept: false, problem: null });
    // Its own name goes under its own key.
    other.nameAtCreate(CREDENTIAL, 'Other build');
    expect(JSON.parse(localStorage.getItem(`dexter-ns:b1:${KEY}`)!)).toEqual({ v: 1, name: 'Other build' });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
  });

  // C5: an ended session is not retried on a timer and is not a problem with the name.
  it('an ended session: kept, no timer sends again with the old session, nothing said; the next sign-in\'s occasion sends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    api.account = READY;
    api.patch.push(json({ error: 'unauthorized' }, 401));
    await page.getAccountOverview({ identity });
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: null });
    // Past every wait a failure would have: no second PATCH with the dead session.
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await settle();
    expect(api.patched).toEqual(['Branch']);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
    // The next sign-in's identity, at its first occasion.
    const next: AccountIdentityResult = { ...identity, session: { ...identity.session, accessToken: 'token-new' } };
    await page.getAccountOverview({ identity: next });
    await settle();
    expect(api.patched).toEqual(['Branch', 'Branch']);
    expect(api.tokens).toEqual(['Bearer token-abc', 'Bearer token-new']);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  // C5: a store with no name door (404, 405) has not refused the name: not yet.
  it.each([['404 not_found', () => json({ error: 'not_found' }, 404)], ['405', () => json({}, 405)]])(
    'no name door (%s): kept, nothing said, no timer; the next occasion tries again', async (_name, reply) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const page = await load();
      page.nameAtCreate(CREDENTIAL, 'Branch');
      api.account = READY;
      api.patch.push(reply());
      await page.getAccountOverview({ identity });
      await settle();
      expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: null });
      expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch' });
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      await settle();
      expect(api.patched).toEqual(['Branch']);
      await page.getAccountOverview({ identity });
      await settle();
      expect(api.patched).toEqual(['Branch', 'Branch']);
      expect(localStorage.getItem(KEY)).toBeNull();
    });

  it('invalid_name is still refused, and said', async () => {
    const page = await load();
    page.nameAtCreate(CREDENTIAL, 'Branch');
    api.account = READY;
    api.patch.push(json({ error: 'invalid_name' }, 400));
    await page.getAccountOverview({ identity });
    await settle();
    expect(page.accountNameStatus(CREDENTIAL)).toEqual({ kept: true, problem: 'refused' });
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ v: 1, name: 'Branch', refused: true });
  });

  it('useDexterAccountNameStatus: the name typed, kept, and the problem once a try failed', async () => {
    const page = await load();
    // The renderer from the same module state as this load's connect (one React).
    const { render } = await import('./testRender');
    const seen: unknown[] = [];
    function Reader() { seen.push(page.useDexterAccountNameStatus(identity)); return null; }
    page.nameAtCreate(CREDENTIAL, 'Branch');
    const view = await render(<Reader/>);
    expect(seen.at(-1)).toEqual({ name: 'Branch', kept: true, problem: null });
    api.patch.push(json({ error: 'internal_error' }, 500));
    const { act } = await import('react');
    await act(async () => { page.saveNameAfterOpeningStep(identity, { phase: 'ready' }); await settle(); });
    expect(seen.at(-1)).toEqual({ name: 'Branch', kept: true, problem: 'failed' });
    await view.unmount();
    page.resetAccountNamesForTests();
  });
});
