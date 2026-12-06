// @vitest-environment happy-dom
//
// quoteTab and openTab against SERVERS' contract section 5: the quote, each
// prompt checked member by member, the opening this device's opener key
// checks and signs, the typed early answers, and no PRF output on any body.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage } from '@solana/web3.js';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);


import type { AccountIdentityResult } from './accountIdentity';
import type { AccountStepView } from './accountOperations';
import { openTab, quoteTab, type TabOpenQuote } from './accountOperations';
import { base58Decode } from './base58';
import { bytesToBase64, bytesToBase64url } from './base64';
import { TAB_STEP_EXTRA } from './accountTabOpen';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from './openerMessage';
import type { DexterDeviceKeyFunction } from './deviceKey';
import { openerKeyFor } from './__tests__/deviceKeyStandIn';

// The page's device key function: here the stand-in (the SDK entry's storage shape), in a store that
// structured-clones like IndexedDB (none in happy-dom).
const keys = { rows: new Map<string, unknown>() };
const store = {
  get: async (account: string) => keys.rows.has(account) ? structuredClone(keys.rows.get(account)) : undefined,
  putIfAbsent: async (account: string, value: unknown) => {
    if (!keys.rows.has(account)) keys.rows.set(account, structuredClone(value));
    return structuredClone(keys.rows.get(account));
  },
  delete: async (account: string) => { keys.rows.delete(account); },
};
const deviceKey: DexterDeviceKeyFunction = (account, { create }) => openerKeyFor(account, { create, store: store as never });

const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';
const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: CREDENTIAL, publicKey: 'A'.repeat(44) },
};
const address = () => Keypair.generate().publicKey.toBase58();
const PRINCIPAL = address(), WALLET = address(), OFFER = address(), SELLER = address(), MINT = address(), TAB = address(), FEE_PAYER = address();
// The page's SDK build (its ClaimsCore); connect pins none.
const CLAIMS_CORE = 'DEXcor9xYbiaSyvdEjKprMZuJFwe3MdgwW5kVzUiHdtu';
const ends = new Date(Date.now() + 86_400_000);
ends.setUTCMilliseconds(0);
const EXPIRES_ISO = ends.toISOString();
const EXPIRES_UNIX = String(ends.getTime() / 1000);
const open = { offer: OFFER, seller: SELLER, cap: { mint: MINT, amount: '25000000' }, expiresAt: EXPIRES_ISO };
const terms = {
  termsDigest: 'ab'.repeat(32), tab: TAB, mandate: address(), order: '7', offer: { address: OFFER, version: 3, hash: 'cd'.repeat(32) },
  seller: SELLER, tariffHash: 'ef'.repeat(32), graceSeconds: 900, tail: '1000000', cap: '25000000', expiresAt: EXPIRES_UNIX,
  maximumInterest: '0', sellerFeeBps: 150,
};
const OUT = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255);

let calls: Array<{ url: string; method: string; body: unknown; raw: string }>;
let replies: Response[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const path = (url: string) => url.split('/v1')[1];

beforeEach(() => {
  calls = []; replies = []; keys.rows.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://dexter.cash/account/tabs');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const raw = init.body ? String(init.body) : '';
    calls.push({ url, method: init.method ?? 'GET', body: raw ? JSON.parse(raw) : undefined, raw });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request ${url}`);
    return reply;
  }));
  // Every prompt's passkey also hands back PRF output nobody asked for, as text: it must reach no body.
  webauthn.startAuthentication.mockReset().mockImplementation(async () => ({
    id: CREDENTIAL, rawId: CREDENTIAL, type: 'public-key',
    response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null },
    clientExtensionResults: { prf: { results: { first: bytesToBase64url(OUT) } } },
  }));
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
});
afterEach(() => vi.unstubAllGlobals());

const me = () => json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } });
const publicKey = () => ({ challenge: bytesToBase64url(new Uint8Array(32).fill(9)), rpId: 'dexter.cash',
  allowCredentials: [{ type: 'public-key', id: CREDENTIAL }], userVerification: 'required', timeout: 120000 });
const measured = { wireBytes: 900, addresses: 20, signatures: 1 };

async function quoted(): Promise<TabOpenQuote> {
  replies.push(me(), json({ quoteId: 'quote_1', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
  const result = await quoteTab({ identity, open, deviceKey });
  if (result.status !== 'quoted') throw new Error('no quote');
  calls = [];
  return result;
}

function prompt(n: number, remaining: number, member: Record<string, unknown>) {
  return json({ status: 'approval-needed', operationId: `op_${n}`, flow: 'tab', step: 'open-tab', kind: 'passkey',
    stepsRemaining: remaining, summary: 'API words', statement: 'API statement', members: [{ ...member, group: n }], terms, publicKey: publicKey() });
}
const register = (opener: string) => ({ name: 'register-opener', signers: [FEE_PAYER], approval: { by: 'passkey' }, measured,
  line: 'Let this device open Tabs.', [TAB_STEP_EXTRA.registers]: { credential: opener } });
const budget = { name: 'budget', signers: [FEE_PAYER], approval: { by: 'passkey' }, measured, line: 'A budget.',
  [TAB_STEP_EXTRA.budget]: { asset: MINT, ceiling: '25000000' } };
const permission = { name: 'permission', signers: [FEE_PAYER], approval: { by: 'passkey' }, measured, line: 'A permission.',
  grants: { seller: SELLER, cap: '25000000', expiresAt: EXPIRES_UNIX, graceCeilingSeconds: 900, tailCeiling: '1000000', tab: TAB } };
const confirmedPrompt = (n: number, next: string) => json({ operationId: `op_${n}`, status: 'confirmed', signature: `sig${n}`, next });

function openingMessage(opener: string, extra: TransactionInstruction[] = [], payer = FEE_PAYER) {
  const instruction = new TransactionInstruction({ programId: new PublicKey(CLAIMS_CORE), data: Buffer.from([7, 7, 7]), keys: [
    { pubkey: new PublicKey(opener), isSigner: true, isWritable: false }, { pubkey: new PublicKey(TAB), isSigner: false, isWritable: true },
  ] });
  return new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: address(),
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), instruction, ...extra] }).compileToLegacyMessage().serialize();
}
function openerStep(opener: string, overrides: Record<string, unknown> = {}, message = openingMessage(opener)) {
  return json({ status: 'signature-needed', operationId: 'op_open', flow: 'tab', step: 'open-tab-opening', kind: 'opener',
    stepsRemaining: 0, summary: 'API words', terms, opening: { name: 'opening', signers: [FEE_PAYER, opener], opener, measured },
    message: bytesToBase64url(message), signer: opener, feePayer: FEE_PAYER, programs: [COMPUTE_BUDGET_PROGRAM_ADDRESS, CLAIMS_CORE], ...overrides });
}

describe('quoteTab', () => {
  it('sends the request with this device\'s opener key, and returns the checked terms', async () => {
    replies.push(me(), json({ quoteId: 'quote_1', expiresAt: '2026-12-06T07:10:00.000Z', terms }));
    const result = await quoteTab({ identity, open, deviceKey });
    expect(result).toMatchObject({ status: 'quoted', quoteId: 'quote_1', terms: { tab: TAB, termsDigest: 'ab'.repeat(32) } });
    expect(path(calls[1].url)).toBe('/tabs/open/quote');
    const opener = (result as TabOpenQuote).opener;
    expect(base58Decode(opener)?.length).toBe(32);
    expect(calls[1].body).toEqual({ ...open, opener: { credential: opener } });
    // The same device key on the next quote.
    replies.push(me(), json({ quoteId: 'quote_2', expiresAt: '2026-12-06T07:10:00.000Z', terms }));
    expect(((await quoteTab({ identity, open, deviceKey })) as TabOpenQuote).opener).toBe(opener);
  });

  it('refuses to quote without the SDK\'s device key function, before any request', async () => {
    await expect(quoteTab({ identity, open } as never)).rejects.toMatchObject({ code: 'device_key_function_missing' });
    expect(calls).toEqual([]);
  });

  it('refuses terms that are not what was asked', async () => {
    for (const changed of [{ cap: '25000001' }, { expiresAt: String(Number(EXPIRES_UNIX) + 60) }, { seller: address() },
      { offer: { ...terms.offer, address: address() } }]) {
      replies.push(me(), json({ quoteId: 'quote_1', expiresAt: '2026-12-06T07:10:00.000Z', terms: { ...terms, ...changed } }));
      await expect(quoteTab({ identity, open, deviceKey })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    }
  });

  it('turns the early answers into results', async () => {
    replies.push(me(), json({ status: 'recorded', tabId: TAB, state: 'open' }));
    expect(await quoteTab({ identity, open, deviceKey })).toEqual({ status: 'recorded', tabId: TAB, state: 'open' });
    replies.push(me(), json({ error: 'tab_open_unavailable', missing: ['custody', 'cash'] }, 409));
    expect(await quoteTab({ identity, open, deviceKey })).toEqual({ status: 'unavailable', missing: ['custody', 'cash'] });
    replies.push(me(), json({ error: 'principal_not_active', state: 'paused' }, 409));
    expect(await quoteTab({ identity, open, deviceKey })).toEqual({ status: 'principal-not-active', state: 'paused' });
  });
});

describe('openTab', () => {
  it('runs each prompt, then signs the opening with this device\'s key: one shared approval step', async () => {
    const quote = await quoted();
    const opener = quote.opener;
    const message = openingMessage(opener);
    replies.push(
      me(),
      prompt(0, 3, register(opener)), confirmedPrompt(0, 'open-tab'),
      prompt(1, 2, budget), confirmedPrompt(1, 'open-tab'),
      prompt(2, 1, permission), confirmedPrompt(2, 'open-tab-opening'),
      openerStep(opener, {}, message),
      json({ operationId: 'op_open', status: 'confirmed', signature: 'sigOpen', next: null, tabId: TAB, state: 'open', identityGrantId: 'grant_1' }),
    );
    const views: AccountStepView[] = [];
    const result = await openTab({ identity, deviceKey, quote, identityGrantId: 'grant_1', programs: [CLAIMS_CORE], onStep: view => views.push(view) });
    expect(result).toEqual({ status: 'open', signatures: ['sig0', 'sig1', 'sig2', 'sigOpen'], tabId: TAB, state: 'open', terms, identityGrantId: 'grant_1' });
    expect(calls.map(entry => path(entry.url))).toEqual(['/me', '/tabs/open/prepare', '/tabs/open/complete', '/tabs/open/prepare',
      '/tabs/open/complete', '/tabs/open/prepare', '/tabs/open/complete', '/tabs/open/prepare', '/tabs/open/complete']);
    expect(calls[1].body).toEqual({ ...open, opener: { credential: opener }, quoteId: 'quote_1', identityGrantId: 'grant_1' });
    // Each prompt: its kind, its place among the prompts, its members; screens never read the API's words.
    const passkey = views.filter(view => view.phase === 'passkey');
    expect(passkey.map(view => [view.kind, view.position])).toEqual([
      ['register-device', { index: 1, of: 3 }], ['budget', { index: 2, of: 3 }], ['approve-tab', { index: 3, of: 3 }],
    ]);
    expect(passkey[2].members?.[0]).toMatchObject({ kind: 'approve-tab', apiLine: 'A permission.', grants: { tab: TAB } });
    const openerView = views.find(view => view.kind === 'opener-signs' && view.phase === 'confirmed');
    expect(openerView).toMatchObject({ step: 'open-tab-opening', position: null, signature: 'sigOpen' });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(3);
    // The opening: this device's key signed the exact message bytes.
    const sent = calls[8].body as { operationId: string; signature: string };
    expect(Object.keys(sent).sort()).toEqual(['operationId', 'signature']);
    const row = keys.rows.get(PRINCIPAL) as { publicKey: CryptoKey };
    const signature = Uint8Array.from(atob(sent.signature.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    expect(signature.length).toBe(64);
    expect(await crypto.subtle.verify('Ed25519', row.publicKey, signature, new Uint8Array(message))).toBe(true);
  });

  it('passes the quote\'s extra fields through, opens by quoteId, reports each prompt and matches the confirm by operation', async () => {
    replies.push(me(), json({ quoteId: 'quote_9', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms,
      asksIdentity: true, prompts: 2, seller: { host: 'books.example', verified: true } }));
    const quote = await quoteTab({ identity, open, deviceKey }) as TabOpenQuote;
    expect(quote).toMatchObject({ asksIdentity: true, prompts: 2, seller: { host: 'books.example', verified: true } });
    calls = [];
    const prompts: unknown[] = [];
    replies.push(me(), prompt(0, 2, register(quote.opener)), confirmedPrompt(0, 'open-tab'), prompt(1, 1, permission));
    // The page confirms the first prompt by its operation, then names the wrong one for the second.
    let confirms = 0;
    await expect(openTab({ identity, deviceKey, quoteId: 'quote_9', programs: [CLAIMS_CORE],
      onPrompt: entry => prompts.push(entry),
      confirmStep: async view => (confirms++ === 0 ? view.operationId : 'op_someone_else') as string,
    })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(prompts).toMatchObject([{ operationId: 'op_0', position: { index: 1, of: 2 } }, { operationId: 'op_1', position: { index: 2, of: 2 } }]);
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
    await expect(openTab({ identity, deviceKey, quoteId: 'quote_unknown', programs: [CLAIMS_CORE] })).rejects.toMatchObject({ code: 'invalid_tab_open' });
  });

  it('turns the early answers into results, with nothing signed', async () => {
    const quote = await quoted();
    for (const [reply, expected] of [
      [json({ status: 'recorded', tabId: TAB, state: 'closing' }), { status: 'recorded', tabId: TAB, state: 'closing' }],
      [json({ error: 'tab_quote_stale' }, 409), { status: 'quote-stale' }],
      [json({ error: 'tab_quote_expired' }, 410), { status: 'quote-expired' }],
      [json({ error: 'grant_terms_mismatch' }, 409), { status: 'grant-terms-mismatch' }],
      [json({ error: 'tab_open_unavailable', missing: ['actor'] }, 409), { status: 'unavailable', missing: ['actor'] }],
      [json({ error: 'principal_not_active', state: 'exiting' }, 409), { status: 'principal-not-active', state: 'exiting' }],
    ] as const) {
      replies.push(me(), reply);
      expect(await openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] })).toEqual(expected);
    }
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it.each([
    ['another device as signer', (opener: string) => openerStep(opener, { signer: address() })],
    ['a program the page\'s SDK build does not have', (opener: string) => openerStep(opener, { programs: [CLAIMS_CORE, address()] })],
    ['a message calling a program outside the stated list', (opener: string) => openerStep(opener, {},
      openingMessage(opener, [SystemProgram.transfer({ fromPubkey: new PublicKey(opener), toPubkey: new PublicKey(FEE_PAYER), lamports: 1 })]))],
    ['a fee payer that is not the message\'s first account', (opener: string) => openerStep(opener, {}, openingMessage(opener, [], address()))],
    ['a stated fee payer that is not the opening\'s first signer', (opener: string) => openerStep(opener, { feePayer: address() })],
    ['terms that moved since the quote', (opener: string) => openerStep(opener, { terms: { ...terms, tail: '2000000' } })],
    ['a message that is not base64url', (opener: string) => openerStep(opener, { message: 'not base64url!' })],
  ])('refuses an opening with %s, signing and sending nothing', async (_label, build) => {
    const quote = await quoted();
    replies.push(me(), build(quote.opener));
    await expect(openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] })).rejects.toMatchObject({ code: expect.stringMatching(/^(account_operation_mismatch|opener_message_refused)$/) });
    expect(calls.map(entry => path(entry.url))).toEqual(['/me', '/tabs/open/prepare']);
  });

  it('refuses a prompt whose members do not match the quote, before the passkey is asked', async () => {
    const quote = await quoted();
    replies.push(me(), prompt(0, 1, { ...permission, grants: { ...permission.grants, cap: '30000000' } }));
    await expect(openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('reports a failed step as account_operation_failed', async () => {
    const quote = await quoted();
    replies.push(me(), prompt(0, 1, permission),
      json({ operationId: 'op_0', status: 'failed', signature: null, next: 'open-tab', message: 'The permission was refused.' }),
      json({ operationId: 'op_0', flow: 'tab', step: 'open-tab', status: 'failed', signature: null, next: null }));
    await expect(openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] })).rejects.toMatchObject({ code: 'account_operation_failed' });
  });

  it('never asks for PRF, needs the SDK build\'s programs, and needs the device key the quote named', async () => {
    const quote = await quoted();
    await expect(openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE], prf: { inputs: { first: new Uint8Array(32) }, onOutput: () => {} } }))
      .rejects.toMatchObject({ code: 'prf_not_allowed' });
    await expect(openTab({ identity, deviceKey, quote, programs: [] })).rejects.toMatchObject({ code: 'invalid_tab_open' });
    keys.rows.clear();
    replies.push(me());
    await expect(openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] })).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    calls = [];
    await expect(openTab({ identity, quote, programs: [CLAIMS_CORE] } as never)).rejects.toMatchObject({ code: 'device_key_function_missing' });
    expect(calls).toEqual([]);
  });

  it('puts no PRF output and no extension results on any body: quote, prepare, a prompt\'s complete, the opening\'s complete', async () => {
    const quote = await quoted();
    replies.push(me(), json({ quoteId: 'quote_1', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
    await quoteTab({ identity, open, deviceKey });
    replies.push(me(), prompt(0, 1, permission), confirmedPrompt(0, 'open-tab-opening'), openerStep(quote.opener),
      json({ operationId: 'op_open', status: 'confirmed', signature: 'sigOpen', next: null, tabId: TAB, state: 'open' }));
    await openTab({ identity, deviceKey, quote, programs: [CLAIMS_CORE] });
    const posted = calls.filter(entry => entry.method === 'POST');
    expect(posted.map(entry => path(entry.url))).toEqual(['/tabs/open/quote', '/tabs/open/prepare', '/tabs/open/complete', '/tabs/open/prepare', '/tabs/open/complete']);
    const forms = [bytesToBase64url(OUT), bytesToBase64(OUT), Array.from(OUT, b => b.toString(16).padStart(2, '0')).join('')];
    for (const entry of posted) {
      expect(entry.raw).not.toContain('clientExtensionResults');
      expect(entry.raw).not.toContain('"prf"');
      for (const form of forms) expect(entry.raw).not.toContain(form);
    }
  });
});
