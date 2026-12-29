// @vitest-environment happy-dom
//
// C18 (Builder's Brief 68): every write says whom it is for. Two people, one browser: A is signed in on this tab, B
// signs in on another, and the cookie is B's from then on. A store that knows `x-dexter-for-passkey` compares it with the
// session's passkey BEFORE it does anything, and answers another one `409 not_this_passkey`, nothing done, naming the
// session's passkey in `x-dexter-session-passkey`. On the real connect and its real session store: only Dexter's answers
// and the cookie are doubled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountIdentityResult } from './accountIdentity';
import { bytesToBase64url } from './base64';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

const A = 'Y3JlZGVudGlhbC1pZA', B = 'QmVuLXBhc3NrZXk';
const FOR = 'x-dexter-for-passkey', SESSION = 'x-dexter-session-passkey';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const session = (credentialId: string) => ({ profile: 'account-identity-v1', expiresAt: Math.floor(Date.now() / 1000) + 3_600,
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId, publicKey: 'A'.repeat(44) } });
const prepared = (step: string) => ({
  operationId: `op_${step}`, step, stepsRemaining: 1, summary: `Summary for ${step}`,
  publicKey: { challenge: bytesToBase64url(new Uint8Array(32).fill(7)), rpId: 'dexter.cash',
    allowCredentials: [{ type: 'public-key', id: A }], userVerification: 'required', timeout: 120000 },
  expiresAt: '2026-12-23T08:10:00Z',
});

type Sent = { method: string; path: string; forPasskey: string | null; as: string | null };
/** `cookie`: whose session the browser has. `knows`: the store compares the request's passkey before it does anything.
 * `beforeWrite`: run as a write arrives, before the store looks at the cookie. `signedOut`: whose sessions it ended. */
let store: { cookie: string | null; knows: boolean; sent: Sent[]; beforeWrite: Array<() => void>; signedOut: string[]; done: string[];
  /** C21: each true loses the answer of one send's complete, after the store applied it. */
  loseSendAnswer: boolean[] };
const MINT = 'GUaY2Z2aBRfyJd5hjBsyziGNq6BPaSq5fb1zJSMZNpt2', WALLET = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';

beforeEach(() => {
  vi.resetModules();
  localStorage.clear(); sessionStorage.clear();
  store = { cookie: A, knows: true, sent: [], beforeWrite: [], signedOut: [], done: [], loseSendAnswer: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const method = init.method ?? 'GET';
    const headers = (init.headers ?? {}) as Record<string, string>;
    const forPasskey = headers[FOR] ?? null;
    if (method !== 'GET') store.beforeWrite.shift()?.();
    const bearer = headers.Authorization;
    const who = bearer ? bearer.slice('Bearer token-'.length) : store.cookie;
    const named: Record<string, string> = who ? { [SESSION]: who } : {};
    const path = pathname.includes('/v1') ? pathname.split('/v1')[1] : pathname;
    store.sent.push({ method, path: `${path}${search}`, forPasskey, as: who });
    if (pathname.endsWith('/account-identity/session') && method === 'GET') {
      return who ? json(session(who), 200, named) : json({ error: 'account_session_required' }, 401);
    }
    if (!who) return json({ error: 'unauthorized' }, 401);
    // The store before the page: another passkey's write is refused before anything is done.
    if (method !== 'GET' && store.knows && forPasskey !== null && forPasskey !== who) return json({ error: 'not_this_passkey' }, 409, named);
    if (pathname.endsWith('/account-identity/session') && method === 'DELETE') {
      store.signedOut.push(search ? `${who} everywhere` : who);
      if (!bearer) store.cookie = null;
      return new Response(null, { status: 204, headers: named });
    }
    if (path === '/me') return json({ account: { principal: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm', wallet: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm',
      status: 'setting-up', nextStep: 'create-account' }, owner: null, passkey: { name: null, createdAt: null, credentialId: who } }, 200, named);
    if (path === '/setup/prepare') return json(prepared('create-account'), 200, named);
    if (path === '/setup/complete') { store.done.push(`setup for ${who}`); return json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }, 200, named); }
    if (path === '/send/prepare') return json({ ...prepared('approve-send'), operationId: 'op_send',
      details: { mint: MINT, amount: '2500000', to: WALLET, symbol: 'USDC', decimals: 6 } }, 200, named);
    if (path === '/send/complete') {
      // The store applies the send once, whatever is asked after (it answers a repeat with the first result).
      if (!store.done.includes(`send for ${who}`)) store.done.push(`send for ${who}`);
      if (store.loseSendAnswer.shift()) throw new TypeError('Failed to fetch');
      return json({ operationId: 'op_send', status: 'confirmed', signature: 'sigSend', next: null }, 200, named);
    }
    if (path.startsWith('/operations/')) return json({ operationId: 'op_create-account', flow: 'setup', step: 'create-account', status: 'prepared', signature: null, next: null }, 200, named);
    if (path.endsWith('/deny')) { store.done.push(`deny for ${who}`); return json({ state: 'denied' }, 200, named); }
    return json({ error: 'not_found' }, 404, named);
  }));
  Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://dexter.cash/account') });
  webauthn.startAuthentication.mockReset().mockImplementation(async () => ({
    id: A, rawId: A, type: 'public-key',
    response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** connect as a page loads it, by cookie, with A signed in and held by the session store. */
async function page(hook?: (ended: { credentialId: string; reason: string }) => void) {
  const settings = await import('./storageNamespace');
  const sessions = await import('./accountSession');
  const ops = await import('./accountOperations');
  const identityApi = await import('./accountIdentity');
  settings.configureDexterConnect({ sessionTransport: 'cookie', ...(hook ? { onSessionForgotten: hook } : {}) });
  const alice = { ...session(A), session: { transport: 'cookie', expiresAt: Math.floor(Date.now() / 1000) + 3_600, expiresIn: 3_600 } } as unknown as AccountIdentityResult;
  sessions.acceptAccountSession(alice);
  return { ...ops, ...identityApi, sessions, alice, held: () => sessions.currentAccountSession()?.credential.credentialId ?? null };
}
const writes = () => store.sent.filter(entry => entry.method !== 'GET');
/** B signs in on another tab: the browser's cookie is B's from the next request on; this tab still holds A. */
const bSignsInElsewhere = () => { store.cookie = B; };

describe('C18: every write says whom it is for', () => {
  it('every write carries x-dexter-for-passkey, by cookie and by token; no read does', async () => {
    const p = await page();
    await p.getAccountOverview({ identity: p.alice });
    await p.denyConnectionRequest({ identity: p.alice, requestId: 'req_1' });
    const byToken = { ...p.alice, session: { accessToken: `token-${A}`, tokenType: 'Bearer', expiresAt: 4_102_444_800, expiresIn: 600 } } as unknown as AccountIdentityResult;
    await p.denyConnectionRequest({ identity: byToken, requestId: 'req_2' });
    await p.signOutAccountIdentity({ identity: p.alice });
    expect(store.sent.filter(entry => entry.method === 'GET').map(entry => entry.forPasskey)).toEqual([null]);
    expect(writes().map(entry => [entry.method, entry.path, entry.forPasskey])).toEqual([
      ['POST', '/connections/requests/req_1/deny', A],
      ['POST', '/connections/requests/req_2/deny', A],
      ['DELETE', '/api/connect/account-identity/session', A],
    ]);
  });

  it('the id goes in the browser\'s own form, once: a padded one as its bytes; one that is no id is not sent', async () => {
    const p = await page();
    const padded = { ...p.alice, credential: { ...p.alice.credential, credentialId: `${A}==` } } as AccountIdentityResult;
    const noId = { ...p.alice, credential: { ...p.alice.credential, credentialId: '???' } } as AccountIdentityResult;
    await p.denyConnectionRequest({ identity: padded, requestId: 'req_1' }).catch(() => undefined);
    await p.denyConnectionRequest({ identity: noId, requestId: 'req_2' }).catch(() => undefined);
    expect(writes().map(entry => entry.forPasskey)).toEqual([A, null]);
  });

  it('a plain write the store refused for B\'s session: nothing was done, no details, and the tab follows to B', async () => {
    const p = await page();
    bSignsInElsewhere();
    const refused = await p.denyConnectionRequest({ identity: p.alice, requestId: 'req_1' }).catch((cause: { code: string; details?: unknown }) => cause);
    expect(refused).toMatchObject({ code: 'not_this_passkey' });
    expect((refused as { details?: unknown }).details).toBeUndefined();
    expect(store.done).toEqual([]);
    expect(p.held()).toBe(B);
  });

  it('an answer from B\'s session that is not the store\'s own refusal (an older store): still unknown, as before', async () => {
    store.knows = false;
    const p = await page();
    bSignsInElsewhere();
    await expect(p.denyConnectionRequest({ identity: p.alice, requestId: 'req_1' })).rejects.toMatchObject({ code: 'not_this_passkey', details: { written: 'unknown' } });
  });

  it('Sign out on A\'s tab after B signed in elsewhere: done for A, B stays signed in, the tab follows to B, and the page is told A was replaced', async () => {
    const forgotten: Array<{ credentialId: string; reason: string }> = [];
    const p = await page(ended => forgotten.push({ ...ended }));
    bSignsInElsewhere();
    await expect(p.signOutAccountIdentity({ identity: p.alice })).resolves.toBeUndefined();
    expect(store.signedOut).toEqual([]);
    expect(store.cookie).toBe(B);
    expect(p.held()).toBe(B);
    expect(forgotten).toEqual([{ credentialId: A, reason: 'replaced' }]);
  });

  it('the session store\'s own signOut(): done for A, and B\'s sign-in the tab followed to is not cleared', async () => {
    const p = await page();
    bSignsInElsewhere();
    // signOut() is the store's action; reach it as a page does, through the hook's actions.
    const { render } = await import('./testRender');
    let actions!: { signOut: () => Promise<void> };
    function Probe() { actions = p.sessions.useAccountSessionStore(false); return null; }
    const view = await render(<Probe/>);
    await actions.signOut();
    expect(store.signedOut).toEqual([]);
    expect(p.held()).toBe(B);
    await view.unmount();
  });

  it('Sign out everywhere on A\'s tab after B signed in: could not be done for A: not_this_passkey, B untouched, the tab follows', async () => {
    const p = await page();
    bSignsInElsewhere();
    await expect(p.signOutAccountIdentity({ identity: p.alice, everywhere: true })).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(store.signedOut).toEqual([]);
    expect(p.held()).toBe(B);
  });

  it('a flow\'s prepare refused for B\'s session ends with not_this_passkey before any prompt', async () => {
    const p = await page();
    store.beforeWrite = [bSignsInElsewhere];
    await expect(p.openAccount({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    expect(store.done).toEqual([]);
  });

  it('an approval already prompted whose complete is refused for B\'s session: a definite failure, not unsettled; nothing sent', async () => {
    const p = await page();
    webauthn.startAuthentication.mockImplementationOnce(async () => {
      bSignsInElsewhere();
      return { id: A, rawId: A, type: 'public-key', response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null } };
    });
    const failure = await p.openAccount({ identity: p.alice }).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: 'not_this_passkey' });
    expect(failure).not.toBeInstanceOf(p.AccountOperationUnsettledError);
    expect(store.done).toEqual([]);
    expect(store.sent.filter(entry => entry.path.startsWith('/operations/'))).toEqual([]);
  });
});

// C21: only a refusal of the FIRST complete is a definite failure. When the first one's answer was lost, it may have been
// applied; a refusal of the repeat says nothing about it, so the step ends unsettled.
describe('C21: a send whose complete is refused for another passkey\'s session', () => {
  const send = { mint: MINT, amount: '2500000', to: WALLET };
  const completes = () => store.sent.filter(entry => entry.path === '/send/complete');

  it('the first complete refused: a definite failure, one complete, nothing sent', async () => {
    const p = await page();
    webauthn.startAuthentication.mockImplementationOnce(async () => {
      bSignsInElsewhere();
      return { id: A, rawId: A, type: 'public-key', response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null } };
    });
    const failure = await p.sendFromAccount({ identity: p.alice, send }).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: 'not_this_passkey' });
    expect(failure).not.toBeInstanceOf(p.AccountOperationUnsettledError);
    expect(completes()).toHaveLength(1);
    expect(store.done).toEqual([]);
  });

  it('the first answer lost (it was applied), the repeat refused: unsettled with the operation\'s id, two completes, never a third', async () => {
    const p = await page();
    store.loseSendAnswer = [true];
    // The browser changes person between the lost answer and the repeat.
    store.beforeWrite = [() => undefined, () => undefined, bSignsInElsewhere];
    const failure = await p.sendFromAccount({ identity: p.alice, send }).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(p.AccountOperationUnsettledError);
    expect(failure).toMatchObject({ operationId: 'op_send' });
    expect(completes()).toHaveLength(2);
    expect(store.done).toEqual([`send for ${A}`]);
  });

  it('the first answer lost, the repeat answered: as today', async () => {
    const p = await page();
    store.loseSendAnswer = [true];
    expect(await p.sendFromAccount({ identity: p.alice, send })).toEqual({ signatures: ['sigSend'], outcome: {} });
    expect(completes()).toHaveLength(2);
  });
});
