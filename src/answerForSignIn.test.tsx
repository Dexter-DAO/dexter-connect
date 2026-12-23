// @vitest-environment happy-dom
//
// C19 (Builder's Brief 68): one comparison for everything that reads Dexter's answers. A page that calls Dexter itself
// (its grants or identity client) uses the exported `ensureAnswerIsForSignIn` and `writeHeadersForSignIn` instead of
// copying the comparison; and every place connect compares two passkey ids does it by bytes, through one helper. On the
// real connect and its real session store: only Dexter's answers and the cookie are doubled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountIdentityResult } from './accountIdentity';

const A = 'Y3JlZGVudGlhbC1pZA', B = 'QmVuLXBhc3NrZXk';
const SESSION = 'x-dexter-session-passkey';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const session = (credentialId: string) => ({ profile: 'account-identity-v1', expiresAt: Math.floor(Date.now() / 1000) + 3_600,
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId, publicKey: 'A'.repeat(44) } });
let cookie: string | null;
let asked: number;

beforeEach(() => {
  vi.resetModules();
  localStorage.clear(); sessionStorage.clear();
  cookie = A; asked = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (new URL(url).pathname.endsWith('/account-identity/session')) {
      asked += 1;
      return cookie ? json(session(cookie)) : json({ error: 'account_session_required' }, 401);
    }
    throw new Error(`unexpected ${url}`);
  }));
  Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://dexter.cash/account') });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** connect as a page loads it, by cookie, with A signed in; the exports as an app imports them. */
async function page(hook?: (ended: { credentialId: string; reason: string }) => void) {
  const settings = await import('./storageNamespace');
  const sessions = await import('./accountSession');
  const root = await import('./index');
  const react = await import('./react');
  settings.configureDexterConnect({ sessionTransport: 'cookie', ...(hook ? { onSessionForgotten: hook } : {}) });
  const alice = { ...session(A), session: { transport: 'cookie', expiresAt: Math.floor(Date.now() / 1000) + 3_600, expiresIn: 3_600 } } as unknown as AccountIdentityResult;
  sessions.acceptAccountSession(alice);
  return { root, react, sessions, alice, held: () => sessions.currentAccountSession()?.credential.credentialId ?? null };
}

describe('C19: ensureAnswerIsForSignIn, for a page that calls Dexter itself', () => {
  it('is exported from both entries, with writeHeadersForSignIn', async () => {
    const p = await page();
    expect(typeof p.root.ensureAnswerIsForSignIn).toBe('function');
    expect(p.react.ensureAnswerIsForSignIn).toBe(p.root.ensureAnswerIsForSignIn);
    expect(p.react.writeHeadersForSignIn).toBe(p.root.writeHeadersForSignIn);
  }, 30_000); // The first test loads both entries whole.

  it('her own answer, in any base64 form, or one that names nobody: resolves, asks nothing, and leaves the body to read', async () => {
    const p = await page();
    for (const named of [A, `${A}==`, `${A}, ${A}`, null]) {
      const answer = json({ grants: [] }, 200, named === null ? {} : { [SESSION]: named });
      await expect(p.root.ensureAnswerIsForSignIn(answer, p.alice)).resolves.toBeUndefined();
      expect(await answer.json()).toEqual({ grants: [] });
    }
    expect(asked).toBe(0);
  });

  it('another passkey\'s answer: not_this_passkey, connect asks whose session it is, and the tab follows', async () => {
    const p = await page();
    cookie = B;
    const read = await p.root.ensureAnswerIsForSignIn(json({ grants: ['his'] }, 200, { [SESSION]: B }), p.alice).catch((cause: { code: string; details?: unknown }) => cause);
    expect(read).toMatchObject({ code: 'not_this_passkey' });
    expect((read as { details?: unknown }).details).toBeUndefined();
    expect(asked).toBe(1);
    expect(p.held()).toBe(B);
  });

  it('a write answered from another passkey\'s session says its outcome is unknown; the store\'s own refusal says nothing was done', async () => {
    const p = await page();
    cookie = B;
    await expect(p.root.ensureAnswerIsForSignIn(json({ state: 'revoked' }, 200, { [SESSION]: B }), p.alice, { write: true }))
      .rejects.toMatchObject({ code: 'not_this_passkey', details: { written: 'unknown' } });
    const refused = await p.root.ensureAnswerIsForSignIn(json({ error: 'not_this_passkey' }, 409, { [SESSION]: B }), p.alice, { write: true })
      .catch((cause: { code: string; details?: unknown }) => cause);
    expect(refused).toMatchObject({ code: 'not_this_passkey' });
    expect((refused as { details?: unknown }).details).toBeUndefined();
  });

  it('writeHeadersForSignIn names the passkey in the browser\'s own form, once; nothing for an id that is no id', async () => {
    const p = await page();
    expect(p.root.writeHeadersForSignIn(p.alice)).toEqual({ 'x-dexter-for-passkey': A });
    expect(p.root.writeHeadersForSignIn({ credential: { credentialId: `${A}==` } })).toEqual({ 'x-dexter-for-passkey': A });
    expect(p.root.writeHeadersForSignIn({ credential: { credentialId: '???' } })).toEqual({});
  });
});

describe('C19: two passkey ids are compared by their bytes, through one helper', () => {
  const HERS = '-_-_AAECAwQFBgcICQ', HERS_PLAIN = '+/+/AAECAwQFBgcICQ';
  it('the same passkey handed over again in the other base64 alphabet is not another person\'s: nothing is said replaced', async () => {
    const forgotten: Array<{ credentialId: string; reason: string }> = [];
    const p = await page(ended => forgotten.push({ ...ended }));
    const sessions = p.sessions;
    const signIn = (credentialId: string, token: string) => ({ ...session(credentialId),
      session: { accessToken: token, tokenType: 'Bearer', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600 } }) as unknown as AccountIdentityResult;
    sessions.acceptAccountSession(signIn(HERS, 'token-1'));
    forgotten.length = 0;
    sessions.acceptAccountSession(signIn(HERS_PLAIN, 'token-2'));
    expect(forgotten).toEqual([]);
    // Another passkey's is still another's.
    sessions.acceptAccountSession(signIn(B, 'token-3'));
    expect(forgotten).toEqual([{ credentialId: HERS_PLAIN, reason: 'replaced' }]);
  });
});
