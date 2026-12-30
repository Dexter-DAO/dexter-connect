// @vitest-environment happy-dom
//
// quoteTab and openTab against the API's contract section 5 and the issuer form
// ruled Dec 6 (the wire assumptions W1-W9 in tabOpenWire.ts): the quote, the
// owner's one list checked member by member, this device's co-signature of
// that same transaction, the opening alone under a standing permission, the
// typed early answers and the race, and no PRF output on any body.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);


import type { AccountIdentityResult } from './accountIdentity';
import type { AccountStepView } from './accountOperations';
import { AccountOperationUnsettledError, openTab, quoteTab, type TabOpenQuote } from './accountOperations';
import { base58Decode } from './base58';
import { bytesToBase64, bytesToBase64url } from './base64';
import { SECP256R1_PROGRAM_ADDRESS } from './openerMessage';
import type { DexterDeviceKeyFunction } from './deviceKey';
import { openerKeyFor } from './__tests__/deviceKeyStandIn';
import { issuerTransaction, openingAlone, ownerList, tabWorld, termsJson, type TabWorld } from './__tests__/tabOpenFixtures';
import { compileV1 } from './__tests__/v1Message';
// C4: the typed name's keeper, loaded as a page using connect's React entry loads it.
import { accountNameStatus, nameAtCreate, resetAccountNamesForTests } from './accountName';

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
const MANDATE = address(), ACTOR = address(), BUDGET = address(), GENESIS = address();
// The page's SDK build (its ClaimsCore and PrincipalRegistry); connect pins none.
const CLAIMS_CORE = 'DEXcor9xYbiaSyvdEjKprMZuJFwe3MdgwW5kVzUiHdtu';
const REGISTRY = address();
const PROGRAMS = [CLAIMS_CORE, REGISTRY];
const ends = new Date(Date.now() + 86_400_000);
ends.setUTCMilliseconds(0);
const EXPIRES_ISO = ends.toISOString();
const EXPIRES_UNIX = String(ends.getTime() / 1000);
const open = { offer: OFFER, seller: SELLER, cap: { mint: MINT, amount: '25000000' }, expiresAt: EXPIRES_ISO };
const world = (opener: string): TabWorld => tabWorld({ opener, feePayer: FEE_PAYER, seller: SELLER, tab: TAB, mint: MINT, offer: OFFER,
  mandate: MANDATE, actor: ACTOR, budget: BUDGET, genesis: GENESIS, expiresAt: EXPIRES_UNIX });
// The terms name no device key.
const terms = termsJson(world(FEE_PAYER));
const OUT = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255);

let calls: Array<{ url: string; method: string; body: unknown; raw: string }>;
/** An Error in the queue is a lost answer (C21). */
let replies: Array<Response | Error>;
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
    if (reply instanceof Error) throw reply;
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

async function quoted(): Promise<TabOpenQuote> {
  replies.push(me(), json({ quoteId: 'quote_1', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
  const result = await quoteTab({ identity, open, deviceKey });
  if (result.status !== 'quoted') throw new Error('no quote');
  calls = [];
  return result;
}

type Member = Record<string, unknown>;
function prompt(n: number, remaining: number, members: Member[], extra: Record<string, unknown> = {}) {
  return json({ status: 'approval-needed', operationId: `op_${n}`, flow: 'tab', step: 'open-tab', kind: 'passkey',
    stepsRemaining: remaining, summary: 'API words', statement: 'API statement', members, terms, publicKey: publicKey(), ...extra });
}
/** W10: the SDK's prepared approval in its own JSON, trimmed; its one authorization's challenge is the prompt's (9s). */
const sdkOperation = (challengeHex = '09'.repeat(32)) => ({ profile: 'account-passkey-attempt-v2', feePayer: FEE_PAYER,
  targetDigest: { bytes: 'ab'.repeat(32) }, authorizations: [{ nonce: { bigint: '3' }, challenge: { bytes: challengeHex } }] });
/** A prompt whose approval landed on its own (the permission form). */
const landedPrompt = (n: number, next: string) => json({ operationId: `op_${n}`, status: 'confirmed', signature: `sig${n}`, next });
/** W3: an issuer-form list the passkey approved, held unsent until this device co-signs. */
const heldPrompt = (n: number) => json({ operationId: `op_${n}`, status: 'confirmed', signature: null, next: 'open-tab-cosign' });
const opened = (operationId: string, extra: Record<string, unknown> = {}) =>
  json({ operationId, status: 'confirmed', signature: 'sigOpen', next: null, tabId: TAB, state: 'open', ...extra });
const operationFailed = (operationId: string, step: string) =>
  json({ operationId, flow: 'tab', step, status: 'failed', signature: null, next: null });

/** The opening's message as the SDK compiles it: v1, in the issuer form led by the passkey proof (secp256r1, then the registry). */
function openingMessage(opener: string, { proof = true, extra = [] as TransactionInstruction[], payer = FEE_PAYER } = {}) {
  const accept = new TransactionInstruction({ programId: new PublicKey(CLAIMS_CORE), data: Buffer.alloc(1200, 7), keys: [
    { pubkey: new PublicKey(opener), isSigner: true, isWritable: false }, { pubkey: new PublicKey(TAB), isSigner: false, isWritable: true },
  ] });
  const lead = proof ? [
    new TransactionInstruction({ programId: new PublicKey(SECP256R1_PROGRAM_ADDRESS), keys: [], data: Buffer.alloc(182, 1) }),
    new TransactionInstruction({ programId: new PublicKey(REGISTRY), keys: [], data: Buffer.alloc(200, 2) }),
  ] : [];
  return compileV1(new PublicKey(payer), [...lead, accept, ...extra]);
}
/** W3: the co-sign step, for the list the prompt held. */
function cosignStep(opener: string, list: Member[], overrides: Record<string, unknown> = {}, message = openingMessage(opener)) {
  return json({ status: 'signature-needed', operationId: 'op_cosign', flow: 'tab', step: 'open-tab-cosign', kind: 'cosign',
    stepsRemaining: 0, summary: 'API words', terms, transaction: issuerTransaction(world(opener), list),
    message: bytesToBase64url(message), signer: opener, feePayer: FEE_PAYER, programs: [SECP256R1_PROGRAM_ADDRESS, REGISTRY, CLAIMS_CORE], ...overrides });
}
/** Contract 5.3 item 4: the opening alone, under a standing permission. */
function openerStep(opener: string, overrides: Record<string, unknown> = {}, message = openingMessage(opener, { proof: false })) {
  return json({ status: 'signature-needed', operationId: 'op_open', flow: 'tab', step: 'open-tab-opening', kind: 'opener',
    stepsRemaining: 0, summary: 'API words', terms, opening: openingAlone(world(opener)),
    message: bytesToBase64url(message), signer: opener, feePayer: FEE_PAYER, programs: [CLAIMS_CORE], ...overrides });
}
/** Whether a complete body carries this device's 64-byte Ed25519 signature over exactly these bytes. */
async function signedOver(body: unknown, message: Uint8Array): Promise<boolean> {
  const sent = body as { operationId: string; signature: string };
  if (Object.keys(sent).sort().join() !== 'operationId,signature') return false;
  const row = keys.rows.get(PRINCIPAL) as { publicKey: CryptoKey };
  const signature = Uint8Array.from(atob(sent.signature.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  return signature.length === 64 && crypto.subtle.verify('Ed25519', row.publicKey, signature, new Uint8Array(message));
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

  it('sends the reader\'s time zone on the quote and on the opening, the same, and no key at all when the page gives none', async () => {
    const zoned = { ...open, timeZone: 'America/New_York' };
    replies.push(me(), json({ quoteId: 'quote_tz', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
    const quote = await quoteTab({ identity, open: zoned, deviceKey }) as TabOpenQuote;
    expect(quote.request.timeZone).toBe('America/New_York');
    replies.push(me(), json({ status: 'recorded', tabId: TAB, state: 'open' }));
    await openTab({ identity, deviceKey, quote, programs: PROGRAMS });
    expect(calls.map(entry => `${entry.method} ${path(entry.url)}`)).toEqual(['GET /me', 'POST /tabs/open/quote', 'GET /me', 'POST /tabs/open/prepare']);
    // The two bodies, exactly as sent: the same request, the time zone in both as the page gave it.
    const request = `"offer":"${OFFER}","seller":"${SELLER}","cap":{"mint":"${MINT}","amount":"25000000"},"expiresAt":"${EXPIRES_ISO}",`
      + `"timeZone":"America/New_York","opener":{"credential":"${quote.opener}"}`;
    expect(calls[1].raw).toBe(`{${request}}`);
    expect(calls[3].raw).toBe(`{${request},"quoteId":"quote_tz"}`);
    // By quoteId too: the quote this page kept carries it.
    replies.push(me(), json({ status: 'recorded', tabId: TAB, state: 'open' }));
    await openTab({ identity, deviceKey, quoteId: 'quote_tz', programs: PROGRAMS });
    expect(calls[5].raw).toBe(`{${request},"quoteId":"quote_tz"}`);
    // Without it: neither body carries the key.
    calls = [];
    replies.push(me(), json({ quoteId: 'quote_plain', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
    const plain = await quoteTab({ identity, open, deviceKey }) as TabOpenQuote;
    replies.push(me(), json({ status: 'recorded', tabId: TAB, state: 'open' }));
    await openTab({ identity, deviceKey, quote: plain, programs: PROGRAMS });
    expect(calls[1].raw).not.toContain('timeZone');
    expect(calls[3].raw).not.toContain('timeZone');
    expect(calls[3].body).toEqual({ ...open, opener: { credential: plain.opener }, quoteId: 'quote_plain' });
  });

  it('refuses to quote without the SDK\'s device key function, before any request', async () => {
    await expect(quoteTab({ identity, open } as never)).rejects.toMatchObject({ code: 'device_key_function_missing' });
    expect(calls).toEqual([]);
  });

  it('refuses terms that are not what was asked', async () => {
    for (const changed of [{ cap: '25000001' }, { expiresAt: String(Number(EXPIRES_UNIX) + 60) }, { seller: address() },
      { offer: { ...(terms.offer as object), address: address() } }, { token: { mint: address(), decimals: 6, known: null } }]) {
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
  it('opens a passkey owner\'s Tab with one prompt: the list checked, then this device co-signs that same transaction', async () => {
    const quote = await quoted();
    const opener = quote.opener;
    const list = ownerList(world(opener));
    const message = openingMessage(opener);
    expect(message.length).toBeGreaterThan(1232);
    replies.push(me(), prompt(0, 1, list), heldPrompt(0), cosignStep(opener, list, {}, message), opened('op_cosign', { identityGrantId: 'grant_1' }));
    const views: AccountStepView[] = [];
    const prompts: unknown[] = [];
    const result = await openTab({ identity, deviceKey, quote, identityGrantId: 'grant_1', programs: PROGRAMS,
      onStep: view => views.push(view), onPrompt: entry => prompts.push(entry) });
    expect(result).toEqual({ status: 'open', signatures: ['sigOpen'], tabId: TAB, state: 'open', terms, identityGrantId: 'grant_1' });
    expect(calls.map(entry => path(entry.url))).toEqual(['/me', '/tabs/open/prepare', '/tabs/open/complete', '/tabs/open/prepare', '/tabs/open/complete']);
    expect(calls[1].body).toEqual({ ...open, opener: { credential: opener }, quoteId: 'quote_1', identityGrantId: 'grant_1' });
    // One prompt, an opening: this device, the own-money setup and the purchase, three lines; screens never read the API's words.
    const passkey = views.filter(view => view.phase === 'passkey');
    expect(passkey.map(view => [view.kind, view.position, view.memberCount, view.lineCount])).toEqual([['open-tab', { index: 1, of: 1 }, 7, 3]]);
    expect(prompts).toMatchObject([{ operationId: 'op_0', kind: 'open-tab', position: { index: 1, of: 1 }, memberCount: 7, lineCount: 3 }]);
    expect(passkey[0].members?.[6]).toMatchObject({ kind: 'open-tab', opens: { tab: TAB, cap: '25000000' }, facts: { opener } });
    // The co-signature: not a prompt, the approved list's members, the transaction as the SDK shaped it.
    const cosign = views.find(view => view.kind === 'opener-cosigns' && view.phase === 'confirmed');
    expect(cosign).toMatchObject({ step: 'open-tab-cosign', position: null, signature: 'sigOpen', memberCount: 7, operationId: 'op_cosign',
      opening: { steps: list.map(member => member.name), opener } });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
    expect(calls[4].body).toMatchObject({ operationId: 'op_cosign' });
    expect(await signedOver(calls[4].body, message)).toBe(true);
  });

  it('carries the SDK\'s approval and lines to the page untouched, and refuses an approval the passkey would not sign', async () => {
    const quote = await quoted();
    const opener = quote.opener;
    const list = ownerList(world(opener));
    const lines = ['Let this device open Tabs for your Account.', 'Set up your Account for Tabs, once.',
      'Open a Tab with Paperlane, up to 25.00 devnet USDC, until Dec 13, 2026, 1:00 AM EST.'];
    const operation = sdkOperation();
    replies.push(me(), prompt(0, 1, list, { passkeyOperation: operation, lines }), heldPrompt(0), cosignStep(opener, list), opened('op_cosign'));
    const views: AccountStepView[] = [];
    const prompts: Array<{ lines: unknown; passkeyOperation: unknown }> = [];
    await openTab({ identity, deviceKey, quote, programs: PROGRAMS, onStep: view => views.push(view), onPrompt: entry => prompts.push(entry) });
    expect(prompts[0].lines).toEqual(lines);
    expect(prompts[0].passkeyOperation).toEqual(operation);
    const shown = views.find(view => view.phase === 'passkey')!;
    expect([shown.lines, shown.passkeyOperation, shown.statement]).toEqual([lines, operation, 'API statement']);
    // A prompt without them says so: null, never words connect made up.
    replies.push(me(), prompt(0, 1, list), heldPrompt(0), cosignStep(opener, list), opened('op_cosign'));
    const plain: AccountStepView[] = [];
    await openTab({ identity, deviceKey, quote, programs: PROGRAMS, onStep: view => plain.push(view) });
    expect(plain.find(view => view.phase === 'passkey')).toMatchObject({ lines: null, passkeyOperation: null });
    // An SDK approval for another challenge: refused before the prompt is shown or the passkey asked.
    webauthn.startAuthentication.mockClear();
    replies.push(me(), prompt(0, 1, list, { passkeyOperation: sdkOperation('0a'.repeat(32)), lines }));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject({ code: 'account_challenge_refused' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('names the SDK\'s refusals: a money step with no approved line, a list that does not fit', async () => {
    const quote = await quoted();
    replies.push(me(), json({ error: 'passkey_no_statement_line', message: 'The Tab cannot open on these terms.',
      sdk: 'PASSKEY_NO_STATEMENT_LINE:create_mandate' }, 409));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS }))
      .toEqual({ status: 'sdk-refused', code: 'PASSKEY_NO_STATEMENT_LINE', target: 'create_mandate' });
    replies.push(me(), json({ error: 'tab_list_under_floor', message: 'The Tab cannot open on these terms.', sdk: 'TAB_LIST_UNDER_FLOOR' }, 409));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toEqual({ status: 'sdk-refused', code: 'TAB_LIST_UNDER_FLOOR', target: null });
    // At the quote too, and only for a code shaped as the SDK's.
    replies.push(me(), json({ error: 'tab_list_too_large', sdk: 'TAB_LIST_TOO_LARGE' }, 409));
    expect(await quoteTab({ identity, open, deviceKey })).toEqual({ status: 'sdk-refused', code: 'TAB_LIST_TOO_LARGE', target: null });
    replies.push(me(), json({ error: 'chain_refused', sdk: 'not an SDK code' }, 503));
    await expect(quoteTab({ identity, open, deviceKey })).rejects.toMatchObject({ code: 'chain_refused' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('opens in the permission form: the owner\'s list without the opening, then this device signs the opening alone', async () => {
    const quote = await quoted();
    const opener = quote.opener;
    const message = openingMessage(opener, { proof: false });
    replies.push(me(), prompt(0, 1, ownerList(world(opener), { mode: 'permission' })), landedPrompt(0, 'open-tab-opening'),
      openerStep(opener, {}, message), opened('op_open'));
    const views: AccountStepView[] = [];
    const result = await openTab({ identity, deviceKey, quote, programs: PROGRAMS, onStep: view => views.push(view) });
    expect(result).toMatchObject({ status: 'open', signatures: ['sig0', 'sigOpen'], tabId: TAB });
    expect(views.filter(view => view.phase === 'passkey').map(view => [view.kind, view.memberCount, view.lineCount])).toEqual([['register-device', 7, 4]]);
    expect(views.find(view => view.kind === 'opener-signs' && view.phase === 'confirmed'))
      .toMatchObject({ step: 'open-tab-opening', position: null, opening: { name: 'opening', opener } });
    expect(await signedOver(calls[4].body, message)).toBe(true);
  });

  it('opens under a permission that already stands: no prompt, this device signs the opening alone', async () => {
    const quote = await quoted();
    const message = openingMessage(quote.opener, { proof: false });
    replies.push(me(), openerStep(quote.opener, {}, message), opened('op_open'));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toMatchObject({ status: 'open', signatures: ['sigOpen'] });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    expect(await signedOver(calls[2].body, message)).toBe(true);
  });

  it('answers raced when another approval took the permission\'s number first: at prepare, or when the co-signed list is sent', async () => {
    const quote = await quoted();
    const raced = { status: 'raced', reason: 'permission-number-taken', tab: TAB };
    replies.push(me(), json(raced));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toEqual(raced);
    const list = ownerList(world(quote.opener));
    replies.push(me(), prompt(0, 1, list), heldPrompt(0), cosignStep(quote.opener, list),
      json({ error: 'tab_permission_raced', tab: TAB }, 409), operationFailed('op_cosign', 'open-tab-cosign'));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toEqual(raced);
    // A race named for another Tab is not this opening's answer.
    replies.push(me(), json({ ...raced, tab: address() }));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject({ code: 'account_response_malformed' });
  });

  it.each<[string, (opener: string, list: Member[]) => Response]>([
    ['another device as signer', (opener, list) => cosignStep(opener, list, { signer: address() })],
    ['a transaction that is not the approved list', (opener, list) => cosignStep(opener, list, { transaction: issuerTransaction(world(opener), list.slice(1)) })],
    ['a transaction for another device', (opener, list) => cosignStep(opener, list, { transaction: { ...issuerTransaction(world(opener), list), opener: address() } })],
    ['a program the page\'s SDK build does not have', (opener, list) => cosignStep(opener, list, { programs: [SECP256R1_PROGRAM_ADDRESS, REGISTRY, CLAIMS_CORE, address()] })],
    ['a message calling a program outside the stated list', (opener, list) => cosignStep(opener, list, {}, openingMessage(opener,
      { extra: [SystemProgram.transfer({ fromPubkey: new PublicKey(opener), toPubkey: new PublicKey(FEE_PAYER), lamports: 1 })] }))],
    ['a fee payer that is not the message\'s first account', (opener, list) => cosignStep(opener, list, {}, openingMessage(opener, { payer: address() }))],
    ['a stated fee payer that is not the transaction\'s first signer', (opener, list) => cosignStep(opener, list, { feePayer: address() })],
    ['terms that moved since the quote', (opener, list) => cosignStep(opener, list, { terms: { ...terms, tail: '2000000' } })],
    ['a message that is not base64url', (opener, list) => cosignStep(opener, list, { message: 'not base64url!' })],
  ])('refuses to co-sign %s, signing and sending nothing', async (_label, build) => {
    const quote = await quoted();
    const list = ownerList(world(quote.opener));
    replies.push(me(), prompt(0, 1, list), heldPrompt(0), build(quote.opener, list));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject({ code: expect.stringMatching(/^(account_operation_mismatch|opener_message_refused)$/) });
    expect(calls.map(entry => path(entry.url))).toEqual(['/me', '/tabs/open/prepare', '/tabs/open/complete', '/tabs/open/prepare']);
  });

  it('co-signs only a list the passkey just approved and the API holds unsent', async () => {
    const quote = await quoted();
    const opener = quote.opener;
    const list = ownerList(world(opener));
    const refused = { code: 'account_operation_mismatch' };
    // No prompt in this call.
    replies.push(me(), cosignStep(opener, list));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject(refused);
    // A list that already landed on its own.
    replies.push(me(), prompt(0, 1, list), landedPrompt(0, 'open-tab-cosign'), cosignStep(opener, list));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject(refused);
    // A held list without the opening (the permission form).
    const limit = ownerList(world(opener), { mode: 'permission' });
    replies.push(me(), prompt(0, 1, limit), heldPrompt(0), cosignStep(opener, limit));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject(refused);
    expect(calls.filter(entry => entry.method === 'POST' && (entry.body as { signature?: unknown }).signature !== undefined)).toEqual([]);
  });

  it('passes the quote\'s extra fields through, opens by quoteId, reports each prompt and matches the confirm by operation', async () => {
    const prompted = { tab: 2, identityGrant: 0 };
    replies.push(me(), json({ quoteId: 'quote_9', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms,
      prompts: prompted, seller: { host: 'books.example', name: 'Books', address: SELLER, slug: null, nameSource: 'dexter' } }));
    const quote = await quoteTab({ identity, open, deviceKey }) as TabOpenQuote;
    expect(quote).toMatchObject({ prompts: prompted, seller: { host: 'books.example', nameSource: 'dexter' } });
    calls = [];
    const prompts: unknown[] = [];
    const [register, , permission] = ownerList(world(quote.opener), { mode: 'permission', setup: false });
    replies.push(me(), prompt(0, 2, [register]), landedPrompt(0, 'open-tab'), prompt(1, 1, [permission]));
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
      [json({ error: 'tab_connect_device_first' }, 409), { status: 'connect-device-first' }],
      [json({ error: 'grant_terms_mismatch' }, 409), { status: 'grant-terms-mismatch' }],
      [json({ error: 'tab_open_unavailable', missing: ['actor'] }, 409), { status: 'unavailable', missing: ['actor'] }],
      [json({ error: 'principal_not_active', state: 'exiting' }, 409), { status: 'principal-not-active', state: 'exiting' }],
      [json({ error: 'tab_permission_raced' }, 409), { status: 'raced', reason: 'permission-number-taken', tab: TAB }],
    ] as const) {
      replies.push(me(), reply);
      expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toEqual(expected);
    }
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it.each([
    ['another device as signer', (opener: string) => openerStep(opener, { signer: address() })],
    ['a program the page\'s SDK build does not have', (opener: string) => openerStep(opener, { programs: [CLAIMS_CORE, address()] })],
    ['a message calling a program outside the stated list', (opener: string) => openerStep(opener, {}, openingMessage(opener,
      { proof: false, extra: [SystemProgram.transfer({ fromPubkey: new PublicKey(opener), toPubkey: new PublicKey(FEE_PAYER), lamports: 1 })] }))],
    ['a fee payer that is not the message\'s first account', (opener: string) => openerStep(opener, {}, openingMessage(opener, { proof: false, payer: address() }))],
    ['a stated fee payer that is not the opening\'s first signer', (opener: string) => openerStep(opener, { feePayer: address() })],
    ['terms that moved since the quote', (opener: string) => openerStep(opener, { terms: { ...terms, tail: '2000000' } })],
    ['an opening for another Tab', (opener: string) => openerStep(opener, { opening: { ...openingAlone(world(opener)),
      opens: { ...(openingAlone(world(opener)).opens as object), tab: address() } } })],
    ['an opening with no terms', (opener: string) => openerStep(opener, { opening: { ...openingAlone(world(opener)), opens: undefined } })],
    ['a message that is not base64url', (opener: string) => openerStep(opener, { message: 'not base64url!' })],
  ])('refuses an opening alone with %s, signing and sending nothing', async (_label, build) => {
    const quote = await quoted();
    replies.push(me(), build(quote.opener));
    await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject({ code: expect.stringMatching(/^(account_operation_mismatch|opener_message_refused)$/) });
    expect(calls.map(entry => path(entry.url))).toEqual(['/me', '/tabs/open/prepare']);
  });

  it('refuses a prompt whose members do not match the quote, before the passkey is asked', async () => {
    const quote = await quoted();
    for (const change of [{ cap: '30000000' }, { onlyOrder: '8' }]) {
      const list = ownerList(world(quote.opener)).map(member => member.name === 'permission'
        ? { ...member, grants: { ...(member.grants as object), ...change } } : member);
      replies.push(me(), prompt(0, 1, list));
      await expect(openTab({ identity, deviceKey, quote, programs: PROGRAMS })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    }
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('reports a failed step as account_operation_failed', async () => {
    const quote = await quoted();
    replies.push(me(), prompt(0, 1, ownerList(world(quote.opener))),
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

  it('puts no PRF output and no extension results on any body: quote, prepare, the prompt\'s complete, the co-signature\'s complete', async () => {
    const quote = await quoted();
    replies.push(me(), json({ quoteId: 'quote_1', expiresAt: new Date(Date.now() + 600_000).toISOString(), terms }));
    await quoteTab({ identity, open, deviceKey });
    const list = ownerList(world(quote.opener));
    replies.push(me(), prompt(0, 1, list), heldPrompt(0), cosignStep(quote.opener, list), opened('op_cosign'));
    await openTab({ identity, deviceKey, quote, programs: PROGRAMS });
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

// C4 (Builder's Brief 60), his road: an Account made at Create and set up by a Tab's opening, with no Account-opening
// screen. Connect sends the typed name itself once the opening's first step is prepared (its owner's list carries the
// set-up), and the store's answer clears the kept name.
describe('C4: the typed name after a Tab opening that does its own set-up', () => {
  it('sends ONE fill with the typed name after the opening\'s first prepared step, and clears what it kept', async () => {
    localStorage.clear();
    resetAccountNamesForTests();
    nameAtCreate(CREDENTIAL, 'Branch');
    const quote = await quoted();
    // C6: connect's own send is the fill route, never PATCH /me. C13: a PATCH is recorded and asserted (a throw here
    // would be swallowed by connect's call() as account_unavailable).
    const patched: Array<{ name: string; after: string[] }> = [];
    const plainPatches: string[] = [];
    const standIn = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'PATCH') { plainPatches.push(path(url)); return json({ owner: { name: 'Branch', kind: 'person' } }); }
      if (init.method === 'POST' && path(url) === '/me/owner-name-fill') {
        patched.push({ name: JSON.parse(String(init.body)).ownerName, after: calls.map(entry => `${entry.method} ${path(entry.url)}`) });
        return json({ filled: true, owner: { name: 'Branch', kind: 'person' } });
      }
      return standIn(url, init);
    }));
    const opener = quote.opener;
    const message = openingMessage(opener, { proof: false });
    replies.push(me(), prompt(0, 1, ownerList(world(opener), { mode: 'permission' })), landedPrompt(0, 'open-tab-opening'),
      openerStep(opener, {}, message), opened('op_open'));
    expect(await openTab({ identity, deviceKey, quote, programs: PROGRAMS })).toMatchObject({ status: 'open' });
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
    expect(patched.map(entry => entry.name)).toEqual(['Branch']);
    expect(patched[0].after).toEqual(['GET /me', 'POST /tabs/open/prepare']);
    expect(accountNameStatus(CREDENTIAL)).toEqual({ kept: false, keptIn: null, problem: null });
    expect(plainPatches).toEqual([]);
  });
});

// C21: the step this device's key signs (the opening alone). Only a refusal of the FIRST complete is a definite failure;
// a refusal of the repeat after a lost answer ends unsettled, since the first one may have been applied.
describe('C21: the opening this device signs, refused for another passkey\'s session', () => {
  const refused = () => new Response(JSON.stringify({ error: 'not_this_passkey' }), { status: 409,
    headers: { 'Content-Type': 'application/json', 'x-dexter-session-passkey': 'QmVuLXBhc3NrZXk' } });
  async function opening(...answers: Array<Response | Error>) {
    const quote = await quoted();
    const opener = quote.opener;
    replies.push(me(), prompt(0, 1, ownerList(world(opener), { mode: 'permission' })), landedPrompt(0, 'open-tab-opening'),
      openerStep(opener, {}, openingMessage(opener, { proof: false })), ...answers);
    const result = await openTab({ identity, deviceKey, quote, programs: PROGRAMS }).catch((cause: unknown) => cause);
    const openerCompletes = calls.filter(entry => path(entry.url) === '/tabs/open/complete' && (entry.body as { signature?: unknown }).signature !== undefined
      && (entry.body as { assertion?: unknown }).assertion === undefined);
    return { result, openerCompletes };
  }

  it('the first complete refused: a definite failure, one complete', async () => {
    const { result, openerCompletes } = await opening(refused());
    expect(result).toMatchObject({ code: 'not_this_passkey' });
    expect(result).not.toBeInstanceOf(AccountOperationUnsettledError);
    expect(openerCompletes).toHaveLength(1);
  });

  it('the first answer lost, the repeat refused: unsettled with the operation\'s id, two completes, never a third', async () => {
    const { result, openerCompletes } = await opening(new TypeError('Failed to fetch'), refused());
    expect(result).toBeInstanceOf(AccountOperationUnsettledError);
    expect(result).toMatchObject({ operationId: 'op_open' });
    expect(openerCompletes).toHaveLength(2);
  });

  it('the first answer lost, the repeat answered: open, as today', async () => {
    const { result, openerCompletes } = await opening(new TypeError('Failed to fetch'), opened('op_open'));
    expect(result).toMatchObject({ status: 'open' });
    expect(openerCompletes).toHaveLength(2);
  });
});
