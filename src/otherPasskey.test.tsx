// @vitest-environment happy-dom
//
// C16 (MAIN COORDINATOR's ruling, Dec 23, 2026, 12:20 and 1:38 AM ET; the store's contract, GET /me): an answer that names
// another passkey than the one the page believes is signed in is DROPPED WHOLE, never shown as this person's. The browser
// changed person: connect asks whose session it is, so the tab follows, and reads once more only when it is still this
// person's. An answer that names nobody is an older store's, and is taken as before. On the real session store.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountIdentityResult } from './accountIdentity';

const A = 'Y3JlZGVudGlhbC1pZA', B = 'QmVuLXBhc3NrZXk';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
/** `cookie`: whose session the browser has now. `says`: how the store names it: in GET /me, in the header, or not at all.
 * `writes`: the form it writes the id in.
 * `onRead`: run as a read of the Account arrives, before the store looks at the cookie. */
let store: { cookie: string | null; says: 'me' | 'header' | 'none'; writes: (who: string) => string; asks: string[]; onRead: Array<() => void> };
const PRINCIPAL = { [A]: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm', [B]: '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch' };
const session = (credentialId: string) => ({ profile: 'account-identity-v1', expiresAt: Math.floor(Date.now() / 1000) + 3_600,
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId, publicKey: 'A'.repeat(44) } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear(); sessionStorage.clear();
  store = { cookie: A, says: 'me', writes: who => who, asks: [], onRead: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/account-identity/session')) { store.asks.push('whose session'); return store.cookie ? json(session(store.cookie)) : json({ error: 'account_session_required' }, 401); }
    store.asks.push(`${init.method} ${path.split('/v1')[1]}`);
    store.onRead.shift()?.();
    const bearer = (init.headers as Record<string, string>).Authorization;
    const who = bearer ? bearer.slice('Bearer token-'.length) : store.cookie;
    if (!who) return json({ error: 'unauthorized' }, 401);
    const headers: Record<string, string> = store.says === 'header' ? { 'x-dexter-session-passkey': store.writes(who) } : {};
    if (path.endsWith('/me')) return json({ account: { principal: PRINCIPAL[who as never], wallet: PRINCIPAL[who as never], status: 'ready', nextStep: null }, network: 'devnet',
      owner: { name: who === A ? 'Alice' : 'Ben', kind: 'person' }, passkey: { name: null, createdAt: null, ...(store.says === 'me' ? { credentialId: store.writes(who) } : {}) } }, 200, headers);
    if (path.endsWith('/tabs')) return json([], 200, headers);
    if (path.endsWith('/balances')) return json({ wallet: PRINCIPAL[who as never], sol: { lamports: '0' }, slot: 1, commitment: 'finalized',
      tokens: [{ mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', symbol: 'USDC', amount: who === A ? '1000001' : '2000002', decimals: 6 }] }, 200, headers);
    if (path.endsWith('/deny')) return json({ state: 'denied' }, 200, headers);
    if (path.endsWith('/revoke')) return json({ state: 'revoked', grantId: path.split('/').at(-2), revokedAt: '2026-12-23T06:50:00Z' }, 200, headers);
    return json({ error: 'not_found' }, 404, headers);
  }));
  Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://dexter.cash/account') });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** connect as a page loads it, by cookie, with A signed in and held by the session store. */
async function page() {
  const settings = await import('./storageNamespace');
  const store_ = await import('./accountSession');
  const ops = await import('./accountOperations');
  settings.configureDexterConnect({ sessionTransport: 'cookie' });
  const alice = { ...session(A), session: { transport: 'cookie', expiresAt: Math.floor(Date.now() / 1000) + 3_600, expiresIn: 3_600 } } as unknown as AccountIdentityResult;
  store_.acceptAccountSession(alice);
  return { ...ops, alice, held: () => store_.currentAccountSession()?.credential.credentialId ?? null };
}

describe.each(['me', 'header'] as const)('the store names the session\'s passkey (%s)', says => {
  beforeEach(() => { store.says = says; });

  it('her own answer: taken, one read and no question', async () => {
    const p = await page();
    expect(await p.getAccountOverview({ identity: p.alice })).toMatchObject({ account: { principal: PRINCIPAL[A] }, owner: { name: 'Alice' } });
    expect(store.asks).toEqual(['GET /me']);
  });

  it('B signed in on this browser: B\'s Account is never handed over; the tab follows to B', async () => {
    const p = await page();
    store.cookie = B;
    await expect(p.getAccountOverview({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
    await expect(p.getAccount({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(p.held()).toBe(B);
    expect(store.asks.slice(0, 2)).toEqual(['GET /me', 'whose session']);
  });

  it('B, and by the time connect asks it is A again: read once more, and A\'s answer is taken', async () => {
    const p = await page();
    store.onRead = [() => { store.cookie = B; queueMicrotask(() => { store.cookie = A; }); }];
    expect(await p.getAccountOverview({ identity: p.alice })).toMatchObject({ account: { principal: PRINCIPAL[A] } });
    expect(store.asks).toEqual(['GET /me', 'whose session', 'GET /me']);
    expect(p.held()).toBe(A);
  });

  it('nobody signed in by then: the tab signs out, and nothing is handed over', async () => {
    const p = await page();
    store.onRead = [() => { store.cookie = B; queueMicrotask(() => { store.cookie = null; }); }];
    await expect(p.getAccountOverview({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(p.held()).toBeNull();
  });

  it('never a third read, when it keeps changing', async () => {
    const p = await page();
    const flip = () => { store.cookie = B; queueMicrotask(() => { store.cookie = A; }); };
    store.onRead = [flip, flip, flip];
    await expect(p.getAccountOverview({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(store.asks.filter(ask => ask === 'GET /me')).toHaveLength(2);
  });
});

describe('the header names it on every answer', () => {
  beforeEach(() => { store.says = 'header'; });

  it.each(['the Tabs', 'the balance'])('%s: B\'s are not handed over as A\'s, and the tab follows', async what => {
    const p = await page();
    const read = () => what === 'the Tabs' ? p.listTabs({ identity: p.alice }) : p.getAccountBalances({ identity: p.alice });
    const hers = await read();
    expect(JSON.stringify(hers)).toContain(what === 'the Tabs' ? '[]' : '1000001');
    store.cookie = B;
    await expect(read()).rejects.toMatchObject({ code: 'not_this_passkey' });
    expect(p.held()).toBe(B);
  });

  it('a refusal is dropped the same way: B\'s "not found" is not A\'s', async () => {
    const p = await page();
    store.cookie = B;
    await expect(p.getConnection({ identity: p.alice, connectionId: 'con_1' })).rejects.toMatchObject({ code: 'not_this_passkey' });
  });

  it('A WRITE IS NEVER REPEATED by itself, also when the browser is A\'s again by then; its answer is dropped whole', async () => {
    const p = await page();
    store.onRead = [() => { store.cookie = B; queueMicrotask(() => { store.cookie = A; }); }];
    // Whether it went through is not known, and the error says so: a page reads the state again before it offers it again.
    await expect(p.denyConnectionRequest({ identity: p.alice, requestId: 'req_1' })).rejects.toMatchObject({ code: 'not_this_passkey', details: { written: 'unknown' } });
    expect(store.asks).toEqual(['POST /connections/requests/req_1/deny', 'whose session']);
    expect(p.held()).toBe(A);
  });

  it('by her own token the answer is hers whoever the cookie is', async () => {
    const p = await page();
    store.cookie = B;
    const byToken = { ...p.alice, session: { accessToken: `token-${A}`, tokenType: 'Bearer', expiresAt: 4_102_444_800, expiresIn: 600 } } as unknown as AccountIdentityResult;
    expect(await p.getAccountOverview({ identity: byToken })).toMatchObject({ account: { principal: PRINCIPAL[A] } });
    expect(store.asks).toEqual(['GET /me']);
  });
});

it('a store that names nobody is an older one: taken as before, no question', async () => {
  store.says = 'none';
  const p = await page();
  store.cookie = B;
  expect(await p.getAccountOverview({ identity: p.alice })).toMatchObject({ account: { principal: PRINCIPAL[B] } });
  expect(store.asks).toEqual(['GET /me']);
});

it('a page that keeps its own sign-in (connect\'s store holds none): refused, and nothing is asked', async () => {
  const p = await page();
  const { clearAccountSession } = await import('./accountSession');
  clearAccountSession();
  store.asks.length = 0; store.cookie = B;
  await expect(p.getAccountOverview({ identity: p.alice })).rejects.toMatchObject({ code: 'not_this_passkey' });
  expect(store.asks).toEqual(['GET /me']);
});

// C17 (W1, the reader's condition): the same passkey in another form, or named twice by a proxy, is still hers. An exact
// comparison would drop EVERY answer and shut a person out of their own Account. IDs whose bytes write `-` and `_`.
describe('the same passkey in another form is the same passkey', () => {
  const HERS = '-_-_AAECAwQFBgcICQ', HIS = '-_-_AAECAwQFBgcICg';
  const plain = (id: string) => id.replace(/-/g, '+').replace(/_/g, '/');
  const FORMS: Array<[string, (who: string) => string]> = [
    ['padding', id => `${id}==`],
    ['the plain base64 alphabet, padded', id => `${plain(id)}==`],
    ['the plain base64 alphabet', plain],
    ['the header doubled by a proxy', id => `${id}, ${id}`],
    ['doubled in two forms', id => `${id},${plain(id)}==`],
    ['beside a value that is no id', id => `${id}, ???`],
  ];
  const signIn = (p: Awaited<ReturnType<typeof page>>, how: 'cookie' | 'Bearer') => ({ ...session(HERS),
    session: how === 'cookie' ? p.alice.session : { accessToken: `token-${HERS}`, tokenType: 'Bearer', expiresAt: 4_102_444_800, expiresIn: 600 } }) as unknown as AccountIdentityResult;
  beforeEach(() => { (PRINCIPAL as Record<string, string>)[HERS] = PRINCIPAL[A]; (PRINCIPAL as Record<string, string>)[HIS] = PRINCIPAL[B]; });

  describe.each(['cookie', 'Bearer'] as const)('%s', how => {
    describe.each(FORMS)('%s', (_name, writes) => {
      it.each(['header', 'me'] as const)('her own answers are taken, and nobody is asked whose session it is (%s)', async says => {
        store.says = says; store.writes = writes; store.cookie = HERS;
        const p = await page();
        const me = signIn(p, how);
        expect(await p.getAccountOverview({ identity: me })).toMatchObject({ account: { principal: PRINCIPAL[A] } });
        expect(await p.listTabs({ identity: me })).toEqual([]);
        expect(await p.denyConnectionRequest({ identity: me, requestId: 'req_1' })).toMatchObject({ state: 'denied' });
        expect(store.asks).toEqual(['GET /me', 'GET /tabs', 'POST /connections/requests/req_1/deny']);
      });

      it.each(['header', 'me'] as const)('another person\'s, in that form, is still refused (%s)', async says => {
        store.says = says; store.writes = () => writes(HIS); store.cookie = HERS;
        const p = await page();
        await expect(p.getAccountOverview({ identity: signIn(p, how) })).rejects.toMatchObject({ code: 'not_this_passkey' });
      });
    });

    it('two values that differ are another person\'s', async () => {
      store.says = 'header'; store.writes = () => `${HERS}, ${HIS}`; store.cookie = HERS;
      const p = await page();
      await expect(p.listTabs({ identity: signIn(p, how) })).rejects.toMatchObject({ code: 'not_this_passkey' });
    });

    it.each([['not base64', '???'], ['a length no bytes have', 'AAAAA'], ['empty', ' , ']])('a value that is no id is an older store\'s, never a mismatch: %s', async (_name, value) => {
      const p = await page();
      const me = signIn(p, how);
      store.cookie = HERS;
      for (const says of ['header', 'me'] as const) {
        store.says = says; store.writes = () => value;
        expect(await p.getAccountOverview({ identity: me })).toMatchObject({ account: { principal: PRINCIPAL[A] } });
      }
      expect(store.asks).toEqual(['GET /me', 'GET /me']);
    });
  });
});

it('a withdrawal whose answer is dropped says it is not known whether it went through; a rename that was refused does not', async () => {
  store.says = 'header';
  const p = await page();
  store.onRead = [() => { store.cookie = B; }];
  await expect(p.revokeGrant({ identity: p.alice, grantId: '3f0c2f0e-6c1e-4a53-9a55-0d6f6f0f9a11' })).rejects.toMatchObject({ code: 'not_this_passkey', details: { written: 'unknown' } });
  // A rename reads whose session it is first: the read is refused, so nothing was sent and nothing is unknown.
  const renamed = await p.setOwnerName({ identity: p.alice, name: 'Alice' }).catch((cause: { code: string; details?: unknown }) => cause);
  expect(renamed).toMatchObject({ code: 'not_this_passkey' });
  expect((renamed as { details?: unknown }).details).toBeUndefined();
  expect(store.asks.filter(ask => ask.startsWith('PATCH'))).toEqual([]);
});
