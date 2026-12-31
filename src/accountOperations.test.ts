// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import {
  AccountOperationUnsettledError, getConnection, getConnectionRequest, denyConnectionRequest, grantConnection, connectionClientLabel, getConnectionApproval, approveConnectionPayment, declineConnectionPayment, listTabs, closeTab, tokenLabel, listConnections, revokeConnection, formatAccountAmount, getAccount, getAccountBalances, getAccountOperation, getAccountOverview,
  openAccount, parseAccountAmount, sendFromAccount, stopAllConnections, setOwnerName, listActivity, getPortfolioHistory, type AccountStepView,
} from './accountOperations';
import { signOutAccountIdentity } from './accountIdentity';
import { shapes } from './__tests__/accountApiShapes';
import { bytesToBase64url } from './base64';
import { Keypair } from '@solana/web3.js';

const CREDENTIAL = 'Y3JlZGVudGlhbC1pZA';
const PRINCIPAL = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const WALLET = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
const MINT = 'GUaY2Z2aBRfyJd5hjBsyziGNq6BPaSq5fb1zJSMZNpt2';
const challenge = bytesToBase64url(new Uint8Array(32).fill(7));

const identity: AccountIdentityResult = {
  profile: 'account-identity-v1',
  session: { accessToken: 'token-abc', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600, tokenType: 'Bearer' },
  credential: { userHandle: 'AAAAAAAAAAAAAAAAAAAAAA', credentialId: CREDENTIAL, publicKey: 'A'.repeat(44) },
};

const prepared = (step: string, extra: Record<string, unknown> = {}) => ({
  operationId: `op_${step}`, step, stepsRemaining: 1, summary: `Summary for ${step}`,
  publicKey: {
    challenge, rpId: 'dexter.cash', allowCredentials: [{ type: 'public-key', id: CREDENTIAL }],
    userVerification: 'required', timeout: 120000,
  },
  expiresAt: '2026-11-30T05:10:00Z', ...extra,
});
const assertion = () => ({
  id: CREDENTIAL, rawId: CREDENTIAL, type: 'public-key',
  response: { authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50', signature: 'c2ln', userHandle: null },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let calls: Array<{ url: string; method: string; body: unknown; auth: string | null }>;
let replies: Array<Response | Error>;

beforeEach(() => {
  calls = []; replies = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    calls.push({
      url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string>).Authorization ?? null,
    });
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected request');
    if (reply instanceof Error) throw reply;
    return reply;
  }));
  Object.defineProperty(window, 'location', {
    configurable: true, value: new URL('https://dexter.cash/account'),
  });
  webauthn.startAuthentication.mockReset().mockImplementation(async () => assertion());
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
});
afterEach(() => vi.unstubAllGlobals());

describe('reading the Account', () => {
  it('returns null when no Account is open, and sends only the Account session token', async () => {
    replies.push(json({ account: null }));
    expect(await getAccount({ identity })).toBeNull();
    expect(calls[0]).toMatchObject({
      url: 'https://api.dexter.cash/api/account/v1/me', method: 'GET', auth: 'Bearer token-abc',
    });
  });

  it('reads the chain and the owning passkey beside the Account, and treats any chain but mainnet as a test', async () => {
    replies.push(json({ account: null, network: 'local-validator', passkey: { name: 'My laptop', createdAt: '2026-11-30T10:21:19.000Z' } }));
    expect(await getAccountOverview({ identity })).toEqual({
      account: null, network: 'test', passkey: { name: 'My laptop', createdAt: '2026-11-30T10:21:19.000Z' }, unsettled: null,
      owner: null, receiveReady: true,
    });
    replies.push(json({ account: null, network: 'mainnet' }));
    expect(await getAccountOverview({ identity })).toEqual({ account: null, network: 'mainnet', passkey: null, unsettled: null, owner: null, receiveReady: true });
    replies.push(json({ account: null }));
    expect(await getAccountOverview({ identity })).toEqual({ account: null, network: null, passkey: null, unsettled: null, owner: null, receiveReady: true });
  });

  it('reads an operation whose outcome is not known yet', async () => {
    replies.push(json({ account: null, network: 'test', unsettled: { operationId: 'op_9', flow: 'send', step: 'approve-send' } }));
    expect((await getAccountOverview({ identity })).unsettled).toEqual({ operationId: 'op_9', flow: 'send', step: 'approve-send' });
  });

  it('reads where one operation stands', async () => {
    replies.push(json({ operationId: 'op_9', flow: 'send', step: 'approve-send', status: 'confirmed', signature: 'sig9', next: null }));
    expect(await getAccountOperation({ identity, operationId: 'op_9' })).toEqual({
      operationId: 'op_9', flow: 'send', step: 'approve-send', status: 'confirmed', signature: 'sig9', next: null, outcome: {},
    });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/operations/op_9');
    replies.push(json({ operationId: 'op_9', flow: 'send', step: 'approve-send', status: 'confirmed', signature: null }));
    await expect(getAccountOperation({ identity, operationId: 'op_9' })).rejects.toMatchObject({ code: 'account_response_malformed' });
    await expect(getAccountOperation({ identity, operationId: '../me' })).rejects.toMatchObject({ code: 'invalid_account_operation' });
  });

  it('refuses an expired session before any request', async () => {
    const expired = { ...identity, session: { ...identity.session, expiresAt: 1 } };
    await expect(getAccount({ identity: expired })).rejects.toMatchObject({ code: 'account_session_expired' });
    expect(calls).toHaveLength(0);
  });

  it('carries the server error code and sentence', async () => {
    replies.push(json({ error: 'not_found', message: 'Not found.' }, 404));
    await expect(getAccount({ identity })).rejects.toMatchObject({ code: 'not_found', message: 'Not found.' });
  });

  it('reads balances as smallest-unit strings', async () => {
    replies.push(json({
      wallet: WALLET, sol: { lamports: '1000000' }, slot: 5, commitment: 'confirmed',
      tokens: [{ mint: MINT, symbol: 'USDC', decimals: 6, amount: '2500000' }],
    }));
    const balances = await getAccountBalances({ identity });
    expect(balances.tokens[0]).toEqual({ mint: MINT, symbol: 'USDC', name: null, verified: false, decimals: 6, amount: '2500000' });
  });
});

describe('opening an Account', () => {
  describe('with this device in the same approval', () => {
    const DEVICE = Keypair.fromSeed(new Uint8Array(32).fill(21)).publicKey.toBase58();
    const ready = { account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } };
    const opens = () => replies.push(json({ account: null }), json({ account: PRINCIPAL }), json(prepared('create-account', { stepsRemaining: 1 })),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }), json(ready));
    const deviceKey = vi.fn(async () => ({ address: DEVICE, sign: async () => new Uint8Array(64) }));

    it('asks for the Account\'s address first, keeps the key by it, and names the key with the prepare', async () => {
      opens();
      const views: AccountStepView[] = [];
      await openAccount({ identity, deviceKey, timeZone: 'America/New_York', onStep: view => views.push(view) });
      expect(calls.map(entry => entry.url.split('/v1')[1])).toEqual(['/me', '/setup/account', '/setup/prepare', '/setup/complete', '/me']);
      expect(deviceKey).toHaveBeenCalledWith(PRINCIPAL, { create: true });
      expect(calls[2].body).toEqual({ device: { credential: DEVICE }, timeZone: 'America/New_York' });
      expect(views.find(view => view.phase === 'passkey')?.deviceClaims).toEqual([DEVICE]);
    });

    it.each(['opener_key_unsupported', 'opener_key_unavailable'])('a browser that can\'t keep a key (%s) opens the Account without the device', async code => {
      opens();
      const views: AccountStepView[] = [];
      await openAccount({ identity, deviceKey: async () => { throw Object.assign(new Error(code), { code }); }, onStep: view => views.push(view) });
      expect(calls[2].body).toEqual({});
      expect(views.every(view => view.deviceClaims === undefined)).toBe(true);
    });

    it('refuses before any prompt an address that is not the Account on record, or no address', async () => {
      replies.push(json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'setting-up', nextStep: 'bind-wallet' } }), json({ account: DEVICE }));
      await expect(openAccount({ identity, deviceKey })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
      replies.push(json({ account: null }), json({}));
      await expect(openAccount({ identity, deviceKey })).rejects.toMatchObject({ code: 'account_response_malformed' });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });
  });

  it('follows next until the API says the flow is finished', async () => {
    replies.push(
      json({ account: null }),
      json(prepared('create-account', { stepsRemaining: 2 })),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: 'bind-wallet' }),
      json(prepared('bind-wallet')),
      json({ operationId: 'op_bind-wallet', status: 'confirmed', signature: 'sig2', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    const steps: AccountStepView[] = [];
    const account = await openAccount({ identity, onStep: view => steps.push(view) });
    expect(account).toEqual({ principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(2);
    expect(calls.map(entry => entry.url.split('/v1')[1])).toEqual([
      '/me', '/setup/prepare', '/setup/complete', '/setup/prepare', '/setup/complete', '/me',
    ]);
    expect(calls[2].body).toEqual({
      operationId: 'op_create-account',
      assertion: {
        credentialId: CREDENTIAL, authenticatorData: 'YXV0aA', clientDataJSON: 'Y2xpZW50',
        signature: 'c2ln', userHandle: null,
      },
    });
    expect(steps.map(view => `${view.step}:${view.phase}`)).toEqual([
      'create-account:preparing', 'create-account:passkey', 'create-account:sending', 'create-account:confirmed',
      'bind-wallet:preparing', 'bind-wallet:passkey', 'bind-wallet:sending', 'bind-wallet:confirmed',
    ]);
  });

  it('finishes with one approval when the API asks for one', async () => {
    replies.push(
      json({ account: null }),
      json(prepared('open-account', { stepsRemaining: 1 })),
      json({ operationId: 'op_open-account', status: 'confirmed', signature: 'sig1', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    await openAccount({ identity });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when the Account is already ready', async () => {
    replies.push(json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }));
    await openAccount({ identity });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['another passkey', { allowCredentials: [{ type: 'public-key', id: 'b3RoZXI' }] }],
    ['another site', { rpId: 'example.com' }],
    ['no user verification', { userVerification: 'preferred' }],
    ['a short challenge', { challenge: 'c2hvcnQ' }],
  ])('refuses a challenge for %s without prompting', async (_name, change) => {
    const body = prepared('create-account');
    replies.push(json({ account: null }), json({ ...body, publicKey: { ...body.publicKey, ...change } }));
    await expect(openAccount({ identity })).rejects.toMatchObject({ code: 'account_challenge_refused' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('holds each step for the owner when the page asks to confirm', async () => {
    replies.push(
      json({ account: null }), json(prepared('create-account')),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    const phases: string[] = [];
    let release = () => {};
    const done = openAccount({
      identity, onStep: view => phases.push(view.phase),
      confirmStep: () => new Promise<void>(resolve => { release = resolve; }),
    });
    await vi.waitFor(() => expect(phases).toContain('ready'));
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    release();
    await done;
    expect(phases).toEqual(['preparing', 'ready', 'passkey', 'sending', 'confirmed']);
  });

  it('treats a declined step as cancelled', async () => {
    replies.push(json({ account: null }), json(prepared('create-account')));
    await expect(openAccount({ identity, confirmStep: () => Promise.reject(new Error('no')) }))
      .rejects.toMatchObject({ code: 'user_cancelled' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('repeats complete once with the same operation when the reply is lost', async () => {
    replies.push(
      json({ account: null }), json(prepared('create-account')), new TypeError('network'),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    await openAccount({ identity });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
    expect(calls[3].body).toEqual(calls[2].body);
  });

  it('holds both approvals at sign-up with lazy opening, and treats a held Account as open', async () => {
    replies.push(
      json({ account: null }),
      json(prepared('create-account', { stepsRemaining: 2 })),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: null, next: 'bind-wallet' }),
      json(prepared('bind-wallet')),
      json({ operationId: 'op_bind-wallet', status: 'confirmed', signature: null, next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'held', nextStep: null } }),
    );
    const phases: string[] = [];
    const account = await openAccount({ identity, onStep: view => phases.push(`${view.step}:${view.phase}`) });
    expect(account).toEqual({ principal: PRINCIPAL, wallet: WALLET, status: 'held', nextStep: null });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(2);
    expect(phases).toContain('bind-wallet:confirmed');
    replies.push(json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'held', nextStep: null } }));
    await openAccount({ identity });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(2);
  });

  it('settles a held setup step through the status read', async () => {
    replies.push(
      json({ account: null }), json(prepared('create-account')), new TypeError('network'), new TypeError('network'),
      json({ operationId: 'op_create-account', flow: 'setup', step: 'create-account', status: 'confirmed', signature: null, next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'held', nextStep: null } }),
    );
    expect((await openAccount({ identity })).status).toBe('held');
  });

  it('finishes when prepare says nothing is left to approve', async () => {
    replies.push(
      json({ account: { principal: PRINCIPAL, wallet: null, status: 'setting-up', nextStep: 'bind-wallet' } }),
      json({ status: 'complete', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    expect((await openAccount({ identity })).status).toBe('ready');
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('asks prepare again while the chain is not ready', async () => {
    replies.push(
      json({ account: null }), json({ error: 'chain_not_ready', message: 'Try again.' }, 503),
      json(prepared('create-account')),
      json({ operationId: 'op_create-account', status: 'confirmed', signature: 'sig1', next: null }),
      json({ account: { principal: PRINCIPAL, wallet: WALLET, status: 'ready', nextStep: null } }),
    );
    await openAccount({ identity });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
  });

  it('reports a closed prompt as cancelled and sends nothing', async () => {
    replies.push(json({ account: null }), json(prepared('create-account')));
    webauthn.startAuthentication.mockRejectedValueOnce(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
    await expect(openAccount({ identity })).rejects.toMatchObject({ code: 'user_cancelled' });
    expect(calls).toHaveLength(2);
  });

  it('runs only on dexter.cash', async () => {
    Object.defineProperty(window, 'location', { configurable: true, value: new URL('https://example.com/') });
    replies.push(json({ account: null }));
    await expect(openAccount({ identity })).rejects.toMatchObject({ code: 'hosted_ceremony_origin_required' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });
});

describe('sending', () => {
  const send = { mint: MINT, amount: '2500000', to: WALLET };
  const details = { ...send, symbol: 'USDC', decimals: 6 };

  it('approves once and returns the signature', async () => {
    replies.push(json(prepared('approve-send', { details })), json({ status: 'confirmed', signature: 'sig9', next: null }));
    expect(await sendFromAccount({ identity, send })).toEqual({ signatures: ['sig9'], outcome: {} });
    expect(calls[0].body).toEqual(send);
  });

  it('sets a token up first when the API asks, then approves the send', async () => {
    replies.push(
      json(prepared('prepare-token', { stepsRemaining: 2, details: { mint: MINT, symbol: 'USDC', decimals: 6 } })),
      json({ status: 'confirmed', signature: 'sig8', next: 'approve-send' }),
      json(prepared('approve-send', { details })),
      json({ status: 'confirmed', signature: 'sig9', next: null }),
    );
    const steps: string[] = [];
    const result = await sendFromAccount({ identity, send, onStep: view => { if (view.phase === 'passkey') steps.push(view.step); } });
    expect(result.signatures).toEqual(['sig8', 'sig9']);
    expect(steps).toEqual(['prepare-token', 'approve-send']);
  });

  it('refuses a token setup for another token, or one that names an amount', async () => {
    replies.push(json(prepared('prepare-token', { details: { mint: WALLET, symbol: 'X', decimals: 6 } })));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    replies.push(json(prepared('prepare-token', { details })));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('refuses a send step that carries no details', async () => {
    replies.push(json(prepared('approve-send')));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('refuses to prompt when the API prepared something else', async () => {
    replies.push(json(prepared('approve-send', { details: { ...details, amount: '9900000' } })));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  const sendState = (status: string, extra: Record<string, unknown> = {}) =>
    json({ operationId: 'op_approve-send', flow: 'send', step: 'approve-send', status, signature: null, next: null, ...extra });

  it.each([
    ['a lost reply, twice', [new TypeError('network'), new TypeError('network')]],
    ['a proxy timeout page', [new Response('<html>timeout</html>', { status: 524 })]],
    ['a step already in flight', [json({ error: 'wrong_step' }, 409)]],
    ['a finalize timeout', [json({ error: 'chain_refused', message: 'did not finalize in time' }, 503)]],
  ])('leaves a send unsettled after %s while the API still says sending', async (_name, failure) => {
    replies.push(json(prepared('approve-send', { details })), ...failure, sendState('sending'));
    const error = await sendFromAccount({ identity, send }).catch(cause => cause);
    expect(error).toBeInstanceOf(AccountOperationUnsettledError);
    expect(error).toMatchObject({ code: 'account_operation_unsettled', operationId: 'op_approve-send', flow: 'send', step: 'approve-send' });
  });

  // C17: the approval's answer named another passkey, so it was dropped whole: never sent again, never called a failure.
  it('leaves a send unsettled when the answer to its approval was another passkey\'s, and never sends it twice', async () => {
    const anothers = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json', 'x-dexter-session-passkey': 'QmVuLXBhc3NrZXk' } });
    replies.push(json(prepared('approve-send', { details })), anothers(), anothers());
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_unsettled', operationId: 'op_approve-send' });
    expect(calls.filter(call => call.url.endsWith('/complete'))).toHaveLength(1);
    expect(replies).toHaveLength(0);
  });

  it('leaves a send unsettled when complete answers that it is still sending', async () => {
    replies.push(json(prepared('approve-send', { details })),
      json({ operationId: 'op_approve-send', status: 'sending', signature: null, next: null }, 202), sendState('sending'));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_unsettled' });
  });

  it('stays unsettled while the chain cannot be read', async () => {
    replies.push(json(prepared('approve-send', { details })), json({ error: 'wrong_step' }, 409),
      json({ error: 'chain_unavailable' }, 502));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_unsettled' });
  });

  it('stays unsettled when the status cannot be read either', async () => {
    replies.push(json(prepared('approve-send', { details })), new TypeError('network'), new TypeError('network'),
      json({ error: 'not_found' }, 404));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_unsettled' });
  });

  it('carries on when the status says the step landed', async () => {
    replies.push(json(prepared('approve-send', { details })), json({ error: 'wrong_step' }, 409),
      sendState('confirmed', { signature: 'sig9' }));
    expect(await sendFromAccount({ identity, send })).toEqual({ signatures: ['sig9'], outcome: {} });
  });

  it('reports a failure only when the status says nothing landed', async () => {
    replies.push(json(prepared('approve-send', { details })),
      json({ error: 'chain_refused', message: 'Refused.' }, 503), sendState('failed'));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'chain_refused' });
    replies.push(json(prepared('approve-send', { details })), new TypeError('network'), new TypeError('network'),
      sendState('failed'));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_failed' });
  });

  it('keeps waiting for the reply after the page lets go', async () => {
    const controller = new AbortController();
    replies.push(json(prepared('approve-send', { details })), json({ status: 'confirmed', signature: 'sig9', next: null }));
    const result = sendFromAccount({ identity, send, signal: controller.signal,
      onStep: view => { if (view.phase === 'sending') controller.abort(); } });
    expect(await result).toEqual({ signatures: ['sig9'], outcome: {} });
  });

  it('never takes a send as confirmed without the signature of what it sent', async () => {
    replies.push(json(prepared('approve-send', { details })), json({ status: 'confirmed', signature: null, next: null }),
      sendState('confirmed', { signature: null }));
    await expect(sendFromAccount({ identity, send })).rejects.toMatchObject({ code: 'account_operation_unsettled' });
  });

  it('passes the kit statement through for the page to show', async () => {
    replies.push(json(prepared('approve-send', { details, statement: 'Approve one send.' })),
      json({ status: 'confirmed', signature: 'sig9', next: null }));
    const statements: Array<string | null> = [];
    await sendFromAccount({ identity, send, onStep: view => statements.push(view.statement) });
    expect(statements[0]).toBe('Approve one send.');
  });

  it('refuses a zero or malformed amount before any request', async () => {
    await expect(sendFromAccount({ identity, send: { ...send, amount: '0' } })).rejects.toMatchObject({ code: 'invalid_account_send' });
    await expect(sendFromAccount({ identity, send: { ...send, amount: '2.5' } })).rejects.toMatchObject({ code: 'invalid_account_send' });
    expect(calls).toHaveLength(0);
  });
});

describe('amounts', () => {
  it('formats without rounding', () => {
    expect(formatAccountAmount('2500000', 6)).toBe('2.5');
    expect(formatAccountAmount('1', 6)).toBe('0.000001');
    expect(formatAccountAmount('3000000', 6)).toBe('3');
    expect(formatAccountAmount('0', 9)).toBe('0');
  });
  it('parses what a person types and refuses what it cannot represent', () => {
    expect(parseAccountAmount('2.5', 6)).toBe('2500000');
    expect(parseAccountAmount('.5', 6)).toBe('500000');
    expect(parseAccountAmount('3', 6)).toBe('3000000');
    expect(parseAccountAmount('0.0000001', 6)).toBeNull();
    expect(parseAccountAmount('0', 6)).toBeNull();
    expect(parseAccountAmount('abc', 6)).toBeNull();
    expect(parseAccountAmount('', 6)).toBeNull();
  });
});

describe('agent connections', () => {
  const usdc = (amount: string) => ({ amount, mint: MINT, decimals: 6, symbol: 'USDC', name: 'USD Coin', verified: true });
  const total = (amount: string, remaining: string | null = null) =>
    ({ kind: 'total' as const, total: usdc(amount), remaining: remaining ? usdc(remaining) : null });
  const limits = { perPayment: usdc('50000000'), budget: total('500000000'), endsAt: null };
  const review = {
    requestId: 'req_1', client: { door: 'browser' as const, host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt' as const },
    scope: 'account.payments', limits, payee: { name: 'Test seller', address: WALLET }, expiresAt: '2026-12-02T20:00:00Z',
  };
  const grantStep = (extra: Record<string, unknown> = {}) => prepared('grant-permission', {
    details: { connectionId: 'conn_1', limits, payee: review.payee, client: review.client }, ...extra,
  });

  it('reads a request for review, with the figures the API sent', async () => {
    replies.push(json(review));
    const read = await getConnectionRequest({ identity, requestId: 'req_1' });
    expect(read.limits).toMatchObject({ endsAt: null });
    expect(read.limits.perPayment.amount).toBe('50000000');
    expect(read.client).toEqual({ door: 'browser', host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt' });
    expect(connectionClientLabel(read.client)).toBe('ChatGPT');
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/connections/requests/req_1');
    await expect(getConnectionRequest({ identity, requestId: '../me' })).rejects.toMatchObject({ code: 'invalid_connection_request' });
  });

  it('approves a permission with one passkey and returns the redirect on the reviewed host', async () => {
    replies.push(json(grantStep()), json({
      operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1',
      redirectUrl: 'https://chatgpt.com/connector/oauth/callback?code=abc&state=s',
    }));
    const steps: string[] = [];
    const result = await grantConnection({ identity, request: review, onStep: view => steps.push(`${view.step}:${view.phase}`) });
    expect(result).toMatchObject({ signatures: ['sigG'], connectionId: 'conn_1', redirectUrl: 'https://chatgpt.com/connector/oauth/callback?code=abc&state=s' });
    expect(calls[0].body).toEqual({ requestId: 'req_1', limits: {
      perPayment: { amount: '50000000' }, budget: { amount: '500000000' }, endsAt: null } });
    expect(calls[1].url).toBe('https://api.dexter.cash/api/account/v1/connections/grant/complete');
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
    expect(steps).toContain('grant-permission:passkey');
  });

  it('refuses to send the person to any host but the one they reviewed', async () => {
    replies.push(json(grantStep()), json({
      operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1',
      redirectUrl: 'https://evil.example/callback?code=abc',
    }));
    await expect(grantConnection({ identity, request: review })).rejects.toMatchObject({ code: 'connection_redirect_refused' });
  });

  describe('the client\'s registration (client.registered)', () => {
    const registered = {
      clientId: 'https://chatgpt.com/.well-known/oauth-client', clientKind: 'cimd',
      redirectUri: 'https://chatgpt.com/connector/oauth/callback', registeredClientName: 'ChatGPT',
    };
    const unverified = { host: 'agent.example', verified: false, name: 'Claude', kind: 'claude' };

    it('passes a well-formed registration through unchanged, without touching verified, name or kind', async () => {
      for (const client of [review.client, unverified]) {
        replies.push(json({ ...review, client }), json({ ...review, client: { ...client, registered } }));
        const without = await getConnectionRequest({ identity, requestId: 'req_1' });
        const withIt = await getConnectionRequest({ identity, requestId: 'req_1' });
        expect(withIt.client.registered).toEqual(registered);
        const { registered: _passed, ...rest } = withIt.client;
        expect(rest).toEqual(without.client);
        expect(without.client).not.toHaveProperty('registered');
      }
      // A code-started request's registration has no callback; a registration may have no name.
      const code = { ...registered, clientKind: 'dcr', redirectUri: null, registeredClientName: null };
      replies.push(json({ ...review, client: { ...unverified, registered: code } }));
      const read = await getConnectionRequest({ identity, requestId: 'req_1' });
      expect(read.client).toEqual({ door: 'browser', host: 'agent.example', verified: false, name: null, kind: 'other', registered: code });
    });

    it.each([
      ['null', null],
      ['a string', 'cimd'],
      ['an unknown clientKind', { ...registered, clientKind: 'oauth' }],
      ['a numeric clientId', { ...registered, clientId: 7 }],
      ['an empty clientId', { ...registered, clientId: '' }],
      ['an over-long clientId', { ...registered, clientId: `https://x.example/${'a'.repeat(2048)}` }],
      ['a numeric redirectUri', { ...registered, redirectUri: 5 }],
      ['a missing redirectUri', { clientId: registered.clientId, clientKind: 'cimd', registeredClientName: 'ChatGPT' }],
      ['an over-long registeredClientName', { ...registered, registeredClientName: 'C'.repeat(201) }],
    ])('drops %s without failing the read, and leaves verified, name and kind as they were', async (_label, bad) => {
      replies.push(json({ ...review, client: { ...unverified, registered: bad } }), json({ ...review, client: { ...review.client, registered: bad } }));
      expect((await getConnectionRequest({ identity, requestId: 'req_1' })).client)
        .toEqual({ door: 'browser', host: 'agent.example', verified: false, name: null, kind: 'other' });
      expect((await getConnectionRequest({ identity, requestId: 'req_1' })).client)
        .toEqual({ door: 'browser', host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt' });
    });

    it('carries it on the connections list and on a single connection read', async () => {
      const client = { ...review.client, registered };
      const connection = { connectionId: 'conn_1', client, limits, state: 'active', createdAt: '2026-11-30T21:00:00Z', stoppedAt: null, revokedAt: null };
      replies.push(json({ connections: [connection, { ...connection, connectionId: 'conn_2', client: review.client }] }), json(connection));
      const listed = await listConnections({ identity });
      expect(listed[0].client.registered).toEqual(registered);
      expect(listed[1].client).not.toHaveProperty('registered');
      expect((await getConnection({ identity, connectionId: 'conn_1' })).client)
        .toEqual({ door: 'browser', host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt', registered });
    });
  });

  describe('a request started from a typed code', () => {
    const codeClient = { door: 'code', host: null, verified: false, name: 'OpenDexter CLI', userCode: 'K7Q2-9F3M',
      registered: { clientId: 'opendexter-cli', clientKind: 'static', redirectUri: null, registeredClientName: null } };
    const codeReview = { ...review, door: 'code', client: codeClient };
    const confirmed = (extra: Record<string, unknown> = {}) => json({
      operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1', ...extra,
    });

    it('reads it with no host, never verified, named only by the registered program, with the typed code', async () => {
      replies.push(json(codeReview));
      const read = await getConnectionRequest({ identity, requestId: 'req_1' });
      expect(read.door).toBe('code');
      expect(read.client).toEqual({ ...codeClient, kind: 'other' });
      expect(connectionClientLabel(read.client)).toBe('OpenDexter CLI');
      replies.push(json({ ...codeReview, client: { ...codeClient, name: null } }));
      expect(connectionClientLabel((await getConnectionRequest({ identity, requestId: 'req_1' })).client)).toBe('an unrecognized app');
    });

    it.each([
      ['a host', { ...codeReview, client: { ...codeClient, host: 'claude.ai' } }],
      ['a verified mark', { ...codeReview, client: { ...codeClient, verified: true } }],
      ['no typed code', { ...codeReview, client: { ...codeClient, userCode: undefined } }],
      ['a malformed typed code', { ...codeReview, client: { ...codeClient, userCode: 'k7q2 9f3m' } }],
      ['doors that disagree', { ...codeReview, door: 'browser' }],
      ['a browser door with no host', { ...review, door: 'browser', client: { ...review.client, host: null } }],
    ])('refuses one with %s', async (_label, answer) => {
      replies.push(json(answer));
      await expect(getConnectionRequest({ identity, requestId: 'req_1' })).rejects.toMatchObject({ code: 'account_response_malformed' });
    });

    it('grants with no redirect and returns redirectUrl null, or the site\'s closing screen when the API sends it', async () => {
      replies.push(json(codeReview));
      const read = await getConnectionRequest({ identity, requestId: 'req_1' });
      replies.push(json(grantStep()), confirmed());
      expect(await grantConnection({ identity, request: read })).toMatchObject({ signatures: ['sigG'], connectionId: 'conn_1', redirectUrl: null });
      replies.push(json(grantStep()), confirmed({ redirectUrl: 'https://dexter.cash/account/connect/done?result=connected' }));
      expect((await grantConnection({ identity, request: read })).redirectUrl).toBe('https://dexter.cash/account/connect/done?result=connected');
    });

    it('still throws malformed for a browser request with no redirect, and refuses any other address for either door', async () => {
      replies.push(json(grantStep()), confirmed());
      await expect(grantConnection({ identity, request: review })).rejects.toMatchObject({ code: 'account_response_malformed' });
      replies.push(json(codeReview));
      const read = await getConnectionRequest({ identity, requestId: 'req_1' });
      for (const redirectUrl of ['https://evil.example/account/connect/done?result=connected', 'https://dexter.cash/account/connect/done?result=denied',
        'https://dexter.cash/elsewhere?result=connected']) {
        replies.push(json(grantStep()), confirmed({ redirectUrl }));
        await expect(grantConnection({ identity, request: read })).rejects.toMatchObject({ code: 'connection_redirect_refused' });
      }
      replies.push(json(grantStep()), confirmed({ redirectUrl: 'https://evil.example/callback?code=abc' }));
      await expect(grantConnection({ identity, request: review })).rejects.toMatchObject({ code: 'connection_redirect_refused' });
    });

    it('lists a code-started connection beside browser ones', async () => {
      const connection = { connectionId: 'conn_1', client: codeClient, limits, state: 'active', createdAt: '2026-11-30T21:00:00Z', stoppedAt: null, revokedAt: null };
      replies.push(json({ connections: [connection, { ...connection, connectionId: 'conn_2', client: { ...review.client, door: 'browser' } }] }));
      const listed = await listConnections({ identity });
      expect(listed.map(entry => entry.client.door)).toEqual(['code', 'browser']);
    });

    it('says no to a request, going to the site\'s closing screen', async () => {
      replies.push(json({ state: 'denied', redirectUrl: 'https://dexter.cash/account/connect/done?result=denied' }));
      expect(await denyConnectionRequest({ identity, requestId: 'req_1' })).toEqual({ state: 'denied', redirectUrl: 'https://dexter.cash/account/connect/done?result=denied' });
      expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.dexter.cash/api/account/v1/connections/requests/req_1/deny' });
      replies.push(json({ error: 'grant_sent', message: 'The approval already went out.' }, 409));
      await expect(denyConnectionRequest({ identity, requestId: 'req_1' })).rejects.toMatchObject({ code: 'grant_sent' });
      replies.push(json({ state: 'denied', redirectUrl: 'https://evil.example/done?result=denied' }));
      await expect(denyConnectionRequest({ identity, requestId: 'req_1' })).rejects.toMatchObject({ code: 'connection_redirect_refused' });
      await expect(denyConnectionRequest({ identity, requestId: '../me' })).rejects.toMatchObject({ code: 'invalid_connection_request' });
    });
  });

  it('never shows a name for a host Dexter has not verified', async () => {
    replies.push(json({ ...review, client: { host: 'ChatGPT.Example', verified: false, name: 'ChatGPT', kind: 'chatgpt' } }));
    const read = await getConnectionRequest({ identity, requestId: 'req_1' });
    expect(read.client).toEqual({ door: 'browser', host: 'chatgpt.example', verified: false, name: null, kind: 'other' });
    expect(connectionClientLabel(read.client)).toBe('chatgpt.example');
  });

  it('approves the limits the owner chose, and refuses a prepared grant with others', async () => {
    const terms = { perPayment: '200000000', budget: '2000000000', endsAt: '2027-03-01T00:00:00.456Z' };
    const chosen = { perPayment: usdc(terms.perPayment), budget: total(terms.budget), endsAt: '2027-03-01T00:00:00.000Z' };
    replies.push(json(prepared('grant-permission', { details: { connectionId: 'conn_1', limits: chosen, client: review.client } })), json({
      operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1',
      redirectUrl: 'https://chatgpt.com/cb?code=abc',
    }));
    await grantConnection({ identity, request: review, terms });
    expect(calls[0].body).toEqual({ requestId: 'req_1', limits: {
      perPayment: { amount: '200000000' }, budget: { amount: '2000000000' }, endsAt: '2027-03-01T00:00:00.000Z' } });

    // The API prepared the starting figures instead of the owner's: no passkey prompt.
    replies.push(json(grantStep()));
    await expect(grantConnection({ identity, request: review, terms })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
  });

  // The SDK's own agent permission (Dec 30, 2026): a budget, and the stores the owner approved.
  describe('the stores an agent may pay at', () => {
    const at = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n)).publicKey.toBase58();
    const books = { address: at(31), host: 'books.dexter.cash', name: 'Dexter Bookstore', slug: 'dexter-bookstore' };
    const unnamed = { address: at(32), host: null, name: null, slug: null };
    const forStores = { ...review, payee: null, stores: [books, unnamed] };
    const step = (stores: unknown[]) => json(prepared('grant-permission', { details: { connectionId: 'conn_1', limits, client: review.client, state: 'pending', stores } }));
    const landed = () => json({ operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1', redirectUrl: 'https://chatgpt.com/cb?code=abc' });

    it('are read on the request, the prompt and the connection, each as a Tab\'s seller; none on the older kind', async () => {
      replies.push(json(forStores), json(review));
      expect((await getConnectionRequest({ identity, requestId: 'req_1' })).stores).toEqual([books, unnamed]);
      expect((await getConnectionRequest({ identity, requestId: 'req_1' })).stores).toEqual([]);
      const connection = { connectionId: 'conn_1', client: review.client, limits, state: 'active', createdAt: null, stoppedAt: null, revokedAt: null };
      replies.push(json({ connections: [{ ...connection, permission: at(33), agent: at(34), stores: [books] }, { ...connection, connectionId: 'conn_2', permission: at(35), agent: null, stores: [] }] }));
      expect((await listConnections({ identity })).map(({ permission, agent, stores }) => ({ permission, agent, stores }))).toEqual([
        { permission: at(33), agent: at(34), stores: [books] }, { permission: at(35), agent: null, stores: [] }]);
      for (const stores of [[books, books], [{ ...books, address: 'x' }], 'all']) {
        replies.push(json({ ...forStores, stores }));
        await expect(getConnectionRequest({ identity, requestId: 'req_1' })).rejects.toMatchObject({ code: 'account_response_malformed' });
      }
    });

    it('the owner\'s choice is sent, all of them when none is said, and the prompt must name exactly it', async () => {
      replies.push(step([books]), landed(), step([unnamed, books]), landed());
      await grantConnection({ identity, request: forStores, stores: [books.address] });
      expect((calls[0].body as { stores: string[] }).stores).toEqual([books.address]);
      await grantConnection({ identity, request: forStores });
      expect((calls[2].body as { stores: string[] }).stores).toEqual([books.address, unnamed.address]);
      const asked = webauthn.startAuthentication.mock.calls.length;
      for (const stores of [[books, unnamed], [unnamed], []]) {
        replies.push(step(stores));
        await expect(grantConnection({ identity, request: forStores, stores: [books.address] })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
      }
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(asked);
    });

    it('a choice that is empty, repeated or was never proposed is refused before the API is asked', async () => {
      for (const stores of [[], [books.address, books.address], [at(40)]]) {
        await expect(grantConnection({ identity, request: forStores, stores })).rejects.toMatchObject({ code: 'invalid_stores' });
      }
      await expect(grantConnection({ identity, request: review, stores: [books.address] })).rejects.toMatchObject({ code: 'invalid_stores' });
      expect(calls).toHaveLength(0);
    });

    it('an Account not open yet is said by name, with no prompt', async () => {
      replies.push(json({ error: 'account_not_open' }, 409));
      await expect(grantConnection({ identity, request: forStores })).rejects.toMatchObject({ code: 'account_not_open' });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });

    it('a stop carries what it acts on: the agent, and any Tab it closes; more than one approval where they do not fit', async () => {
      const stop = (closes: unknown, more = 0) => json({ ...prepared('revoke-permission', { details: { connectionId: 'conn_1', state: 'stopped', permission: at(33), agent: at(34), closes } }), stepsRemaining: 1 + more });
      const ended = (next: string | null) => json({ operationId: 'op_revoke-permission', status: 'confirmed', signature: 'sigR', next, connectionId: 'conn_1', state: 'revoked' });
      replies.push(stop([at(41)], 1), ended('revoke-permission'), stop([at(42)]), ended(null));
      const seen: unknown[] = [];
      const result = await revokeConnection({ identity, connectionId: 'conn_1', onStep: view => { if (view.phase === 'passkey') seen.push([view.connection?.agent, view.connection?.closes]); } });
      expect(seen).toEqual([[at(34), [at(41)]], [at(34), [at(42)]]]);
      expect(result.state).toBe('revoked');
      const asked = webauthn.startAuthentication.mock.calls.length;
      replies.push(stop(['not an address']));
      await expect(revokeConnection({ identity, connectionId: 'conn_1' })).rejects.toMatchObject({ code: 'account_response_malformed' });
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(asked);
    });
  });

  it('refuses limits that make no sense before asking the API', async () => {
    for (const terms of [
      { perPayment: '0', budget: '1', endsAt: null },
      { perPayment: '5', budget: '4', endsAt: null },
      { perPayment: '1', budget: '2', endsAt: '2020-01-01T00:00:00Z' },
      { perPayment: '1.5', budget: '2', endsAt: null },
    ]) {
      await expect(grantConnection({ identity, request: review, terms })).rejects.toMatchObject({ code: 'invalid_connection_limits' });
    }
    expect(calls).toHaveLength(0);
  });

  it('refuses to prompt for anything but a grant during a grant', async () => {
    replies.push(json(prepared('revoke-permission', { details: { connectionId: 'conn_1' } })));
    await expect(grantConnection({ identity, request: review })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('stops a connection, then revokes it on chain with one passkey', async () => {
    replies.push(
      json(prepared('revoke-permission', { details: { connectionId: 'conn_1', state: 'stopped' } })),
      json({ operationId: 'op_revoke-permission', status: 'confirmed', signature: 'sigR', next: null, connectionId: 'conn_1', state: 'revoked' }),
    );
    const views: Array<string | null | undefined> = [];
    const result = await revokeConnection({ identity, connectionId: 'conn_1', onStep: view => views.push(view.connection?.state) });
    expect(result).toMatchObject({ signatures: ['sigR'], state: 'revoked' });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/connections/conn_1/revoke/prepare');
    expect(views[0]).toBe('stopped');
  });

  it('refuses a stop prepared for another connection', async () => {
    replies.push(json(prepared('revoke-permission', { details: { connectionId: 'conn_2' } })));
    await expect(revokeConnection({ identity, connectionId: 'conn_1' })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
  });

  it('lists and reads connections', async () => {
    const connection = { connectionId: 'conn_1', client: review.client, limits: { ...limits, budget: total('500000000', '497000000') },
      state: 'active', createdAt: '2026-11-30T21:00:00Z', stoppedAt: null, revokedAt: null };
    replies.push(json({ connections: [connection, { ...connection, connectionId: 'conn_2', state: 'stopped', stoppedAt: '2026-12-01T01:00:00Z',
      stoppedReason: 'refresh_replayed' }, { ...connection, connectionId: 'conn_3', stoppedReason: 'something-new' }] }), json(connection));
    const listed = await listConnections({ identity });
    expect(listed[0]).toMatchObject({ state: 'active', stoppedReason: null });
    expect(listed[1]).toMatchObject({ state: 'stopped', stoppedReason: 'refresh_replayed' });
    expect(listed[2].stoppedReason).toBeNull();
    const read = await getConnection({ identity, connectionId: 'conn_1' });
    expect(read.limits.budget).toMatchObject({ kind: 'total', remaining: { amount: '497000000' } });
    // What a stop revokes, or null when the API does not say or says it wrong.
    const permission = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
    replies.push(json({ connections: [{ ...connection, permission }, { ...connection, connectionId: 'conn_2' }, { ...connection, connectionId: 'conn_3', permission: 'x' }] }));
    expect((await listConnections({ identity })).map(entry => entry.permission)).toEqual([permission, null, null]);
  });

  it('reads a refilling budget, and refuses one with no period', async () => {
    const refilling = { kind: 'refilling', periodSeconds: 2_592_000, amount: usdc('500000000'), remaining: null, refillsAt: null };
    replies.push(json({ ...review, limits: { ...limits, budget: refilling } }));
    expect((await getConnectionRequest({ identity, requestId: 'req_1' })).limits.budget).toMatchObject({ kind: 'refilling', periodSeconds: 2_592_000 });
    replies.push(json({ ...review, limits: { ...limits, budget: { ...refilling, periodSeconds: undefined } } }));
    await expect(getConnectionRequest({ identity, requestId: 'req_1' })).rejects.toMatchObject({ code: 'account_response_malformed' });
  });

  it('follows a grant that answers sending until its record confirms with the redirect', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 50 });
    try {
      replies.push(json(grantStep()), json({ operationId: 'op_grant-permission', status: 'sending', signature: null, next: null }, 202),
        json({ operationId: 'op_grant-permission', flow: 'connection', step: 'grant-permission', status: 'sending', signature: null, next: null }),
        json({ operationId: 'op_grant-permission', flow: 'connection', step: 'grant-permission', status: 'confirmed', signature: 'sigG', next: null,
          connectionId: 'conn_1', redirectUrl: 'https://chatgpt.com/cb?code=abc' }));
      const pending = grantConnection({ identity, request: review });
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pending).toMatchObject({ connectionId: 'conn_1', redirectUrl: 'https://chatgpt.com/cb?code=abc' });
      expect(calls[2].url).toBe('https://api.dexter.cash/api/account/v1/operations/op_grant-permission');
    } finally { vi.useRealTimers(); }
  });

  it('lets the next approval start when the page drops one that waits for a tap', async () => {
    const controller = new AbortController();
    replies.push(json(grantStep()));
    const first = grantConnection({ identity, request: review, signal: controller.signal, confirmStep: () => new Promise<void>(() => {}) });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: 'user_cancelled' });
    replies.push(json(grantStep()), json({
      operationId: 'op_grant-permission', status: 'confirmed', signature: 'sigG', next: null, connectionId: 'conn_1',
      redirectUrl: 'https://chatgpt.com/cb?code=abc',
    }));
    expect(await grantConnection({ identity, request: review })).toMatchObject({ connectionId: 'conn_1' });
  });

  it('leaves a grant unsettled when its reply is lost and the record still says sending', async () => {
    replies.push(json(grantStep()), new TypeError('network'), new TypeError('network'),
      json({ operationId: 'op_grant-permission', flow: 'connection', step: 'grant-permission', status: 'sending', signature: null, next: null }));
    await expect(grantConnection({ identity, request: review })).rejects.toMatchObject({ code: 'account_operation_unsettled', flow: 'connection' });
  });

  describe('stopping all agents', () => {
    const claude = { host: 'claude.ai', verified: true, name: 'Claude', kind: 'claude' as const };
    const stopStep = (ids: string[], stopped: number, remaining: number) => prepared('revoke-permissions', {
      stepsRemaining: remaining,
      details: { connections: ids.map(connectionId => ({ connectionId, client: connectionId === 'conn_9' ? null : claude })), stopped },
    });

    it('revokes every permission batch by batch, following next, with one passkey per batch', async () => {
      replies.push(
        json(stopStep(['conn_1', 'conn_2', 'conn_3', 'conn_4'], 5, 2)),
        json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: 'revoke-permissions',
          connectionId: 'conn_1', state: 'revoked', revoked: ['conn_1', 'conn_2', 'conn_3', 'conn_4'] }),
        json(stopStep(['conn_9'], 1, 1)),
        json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigB', next: null,
          connectionId: 'conn_9', state: 'revoked', revoked: ['conn_9'] }),
      );
      const shown: string[] = [];
      const result = await stopAllConnections({ identity, onStep: view => {
        if (view.phase === 'ready' || view.phase === 'passkey') shown.push(`${view.stepsRemaining}:${view.stopAll?.connections.map(c => c.client?.name ?? c.connectionId).join(',')}`);
      } });
      // An API from before the list form sends ids alone: they read as connections.
      expect(result).toMatchObject({ signatures: ['sigA', 'sigB'], stopped: 5, revoked: [{ kind: 'connection', id: 'conn_1' }, { kind: 'connection', id: 'conn_2' }, { kind: 'connection', id: 'conn_3' }, { kind: 'connection', id: 'conn_4' }, { kind: 'connection', id: 'conn_9' }] });
      expect(shown).toEqual(['2:Claude,Claude,Claude,Claude', '1:conn_9']);
      expect(calls.map(entry => entry.url.split('/v1')[1])).toEqual([
        '/connections/stop-all/prepare', '/connections/revoke/complete', '/connections/stop-all/prepare', '/connections/revoke/complete',
      ]);
      expect(calls[0]).toMatchObject({ method: 'POST', body: {} });
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(2);
    });

    it('finishes with no prompt when nothing is left to revoke on chain', async () => {
      replies.push(json({ status: 'complete', next: null, stopped: 3 }));
      expect(await stopAllConnections({ identity })).toMatchObject({ signatures: [], stopped: 3, revoked: [] });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });

    describe('what Stop all stopped and did not stop', () => {
      const done = (extra: Record<string, unknown>) => ({ status: 'complete', next: null, stopped: 1, ...extra });
      const told = { stoppedKinds: ['apps'], notStopped: { openTabs: 2 } };

      it('reads stoppedKinds and notStopped from the answer that says nothing is left, frozen', async () => {
        replies.push(json(done(told)));
        const result = await stopAllConnections({ identity });
        expect(result).toMatchObject({ signatures: [], stopped: 1, revoked: [], stoppedKinds: ['apps'], notStopped: { openTabs: 2 } });
        expect(Object.isFrozen(result.stoppedKinds)).toBe(true);
        expect(Object.isFrozen(result.notStopped)).toBe(true);
        expect(webauthn.startAuthentication).not.toHaveBeenCalled();
      });

      it('reads both as null from a store that sends neither (today\'s stores)', async () => {
        replies.push(json({ status: 'complete', next: null, stopped: 3 }));
        const result = await stopAllConnections({ identity });
        expect(result).toMatchObject({ stopped: 3, revoked: [] });
        expect(result.stoppedKinds).toBeNull();
        expect(result.notStopped).toBeNull();
      });

      it('reads the edges: a count of 0, 16 kinds, and a kind of 40 characters', async () => {
        const kinds = Array.from({ length: 16 }, (_, i) => `kind-${i}`);
        replies.push(json(done({ stoppedKinds: kinds, notStopped: { openTabs: 0 } })));
        expect(await stopAllConnections({ identity })).toMatchObject({ stoppedKinds: kinds, notStopped: { openTabs: 0 } });
        const long = 'a'.repeat(40);
        replies.push(json(done({ stoppedKinds: [long, 'Tab-2'] })));
        expect(await stopAllConnections({ identity })).toMatchObject({ stoppedKinds: [long, 'Tab-2'], notStopped: null });
      });

      it.each<[string, Record<string, unknown>]>([
        ['a string for the count', { notStopped: { openTabs: '2' } }],
        ['a negative count', { notStopped: { openTabs: -1 } }],
        ['a fractional count', { notStopped: { openTabs: 1.5 } }],
        ['a count that is not there', { notStopped: {} }],
        ['a notStopped that is a number', { notStopped: 2 }],
        ['a notStopped that is null', { notStopped: null }],
      ])('reads notStopped as null for %s, keeps stoppedKinds, and still resolves', async (_label, odd) => {
        replies.push(json(done({ ...told, ...odd })));
        const result = await stopAllConnections({ identity });
        expect(result).toMatchObject({ stopped: 1, stoppedKinds: ['apps'] });
        expect(result.notStopped).toBeNull();
      });

      it.each<[string, Record<string, unknown>]>([
        ['a list of numbers', { stoppedKinds: [1, 2] }],
        ['17 kinds', { stoppedKinds: Array.from({ length: 17 }, (_, i) => `kind-${i}`) }],
        ['a kind of 41 characters', { stoppedKinds: ['a'.repeat(41)] }],
        ['a kind with a space', { stoppedKinds: ['open tabs'] }],
        ['an empty kind', { stoppedKinds: [''] }],
        ['a string, not a list', { stoppedKinds: 'apps' }],
      ])('reads stoppedKinds as null for %s, keeps notStopped, and still resolves', async (_label, odd) => {
        replies.push(json(done({ ...told, ...odd })));
        const result = await stopAllConnections({ identity });
        expect(result).toMatchObject({ stopped: 1, notStopped: { openTabs: 2 } });
        expect(result.stoppedKinds).toBeNull();
      });

      it('reads both from the last complete when it carries them', async () => {
        replies.push(
          json(prepared('revoke-permissions', { stepsRemaining: 1, details: { connections: [{ connectionId: 'conn_1' }], stopped: 1 } })),
          json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: null, revoked: ['conn_1'], ...told }),
        );
        expect(await stopAllConnections({ identity })).toMatchObject({ signatures: ['sigA'], stopped: 1, ...told });
      });

      it('reads both as null when the last complete carries neither, or carries odd values', async () => {
        replies.push(
          json(prepared('revoke-permissions', { stepsRemaining: 1, details: { connections: [{ connectionId: 'conn_1' }], stopped: 1 } })),
          json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: null, revoked: ['conn_1'],
            stoppedKinds: ['a'.repeat(41)], notStopped: { openTabs: -2 } }),
        );
        expect(await stopAllConnections({ identity })).toMatchObject({ signatures: ['sigA'], stopped: 1, stoppedKinds: null, notStopped: null });
      });
    });

    describe('what a stop left standing', () => {
      const at = (seed: number) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();
      const unread = { tab: at(1), permission: at(2), cause: 'TAB_READ_FAILED' };
      const ended = { kind: 'tab' as const, permission: at(3), reason: 'owner-changed' as const, tab: at(4) };

      it('gathers every Tab it could not read and every permission it left out, once each, over all its approvals', async () => {
        replies.push(
          json(prepared('revoke-permissions', { stepsRemaining: 2, details: { connections: [{ connectionId: 'conn_1' }], stopped: 1, unread: [unread], leftOut: [] } })),
          json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: 'revoke-permissions', revoked: ['conn_1'] }),
          json({ status: 'complete', next: null, stopped: 1, unread: [unread], leftOut: [ended, { kind: 'connection', permission: at(5), reason: 'already-revoked' }] }),
        );
        const result = await stopAllConnections({ identity });
        expect(result.unread).toEqual([{ tab: unread.tab, permission: unread.permission }]);
        expect(result.leftOut).toEqual([ended, { kind: 'connection', permission: at(5), reason: 'already-revoked', tab: null }]);
      });

      it('says null, never an empty list, when the API does not say', async () => {
        replies.push(json({ status: 'complete', next: null, stopped: 0 }));
        expect(await stopAllConnections({ identity })).toMatchObject({ unread: null, leftOut: null });
      });

      it.each<[string, Record<string, unknown>]>([
        ['an unread Tab with no address', { unread: [{ tab: 'x', permission: at(2) }] }],
        ['a list that is not one', { unread: 'none' }],
        ['a reason it does not know', { leftOut: [{ ...ended, reason: 'busy' }] }],
        ['a kind it does not know', { leftOut: [{ ...ended, kind: 'loan' }] }],
      ])('refuses %s before the passkey, rather than drop it', async (_label, odd) => {
        replies.push(json(prepared('revoke-permissions', { stepsRemaining: 1, details: { connections: [{ connectionId: 'conn_1' }], stopped: 1, ...odd } })));
        await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
        expect(webauthn.startAuthentication).not.toHaveBeenCalled();
      });
    });

    // Dec 30, 2026: once the page's SDK reads the bytes itself, nothing the API lists beside a stop keeps a person from it.
    describe('a stop whose bytes the page reads for itself', () => {
      const at = (seed: number) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();
      const step = (details: unknown) => { const made = prepared('revoke-permissions', { stepsRemaining: 1, details }) as Record<string, any>;
        return json({ ...made, passkeyOperation: { authorizations: [{ challenge: { bytes: Buffer.from(made.publicKey.challenge, 'base64url').toString('hex') } }] } }); };
      const landed = () => json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: null, revoked: [] });
      const order = { tab: at(6), permission: at(7), seller: at(8), payee: at(9), asset: at(10), unearned: '20000000', earnedUncollected: '0', until: '1799000000' };

      it.each<[string, unknown]>([
        ['no details at all', undefined],
        ['nothing listed', { connections: [], stopped: 1 }],
        ['a kind it does not know', { permissions: [{ kind: 'swap', id: 'sw_1', permission: at(2) }], stopped: 1 }],
        ['one named twice', { connections: [{ connectionId: 'conn_1' }], permissions: [{ kind: 'connection', id: 'conn_1' }], stopped: 1 }],
        ['a count that is none', { connections: [{ connectionId: 'conn_1' }], stopped: 'all' }],
        ['lists in a form it can\'t read', { connections: [{ connectionId: 'conn_1' }], stopped: 1, unread: 'none', leftOut: [{ kind: 'tab', permission: at(3), reason: 'busy' }], promised: [{ tab: 'x' }] }],
      ])('%s: the passkey is asked all the same', async (_label, details) => {
        replies.push(step(details), landed());
        const result = await stopAllConnections({ identity });
        expect(result.signatures).toEqual(['sigA']);
        expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ unread: null, leftOut: null, promised: null });
      });

      it('one odd answer leaves the whole flow\'s list unsaid, whatever the others said', async () => {
        replies.push(step({ connections: [{ connectionId: 'conn_1' }], stopped: 1, unread: [], leftOut: 'odd', promised: [order] }),
          json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigA', next: 'revoke-permissions', revoked: [] }),
          json({ status: 'complete', next: null, stopped: 1, unread: [], leftOut: [] }));
        expect(await stopAllConnections({ identity })).toMatchObject({ unread: [], leftOut: null, promised: [{ tab: order.tab, seller: order.seller, mint: order.asset, unearned: '20000000' }] });
      });

      it('names what each permission is on the chain, for the page to read it back', async () => {
        replies.push(step({ connections: [{ connectionId: 'conn_1', permission: at(2) }], permissions: [{ kind: 'tab', id: at(4), permission: at(3) }], stopped: 1 }), landed());
        let view: AccountStepView | undefined;
        await stopAllConnections({ identity, onStep: next => { if (next.phase === 'passkey') view = next; } });
        expect(view?.stopAll?.permissions.map(({ kind, permission }) => [kind, permission])).toEqual([['connection', at(2)], ['tab', at(3)]]);
      });
    });

    it('sends the reader\'s time zone with each prepare when the page gives one, and refuses a made-up one', async () => {
      replies.push(json({ status: 'complete', next: null, stopped: 0 }));
      await stopAllConnections({ identity, timeZone: 'America/New_York' });
      expect(calls[0]).toMatchObject({ body: { timeZone: 'America/New_York' } });
      await expect(stopAllConnections({ identity, timeZone: 'Mars/Olympus' })).rejects.toMatchObject({ code: 'invalid_time_zone' });
      expect(calls).toHaveLength(1);
    });

    it('refuses to prompt for any step but revoke-permissions', async () => {
      replies.push(json(prepared('grant-permission', { details: { connectionId: 'conn_1' } })));
      await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
      replies.push(json(prepared('revoke-permissions', { details: { connections: [], stopped: 1 } })));
      await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });

    it('takes Stop all as one list of up to 56 permissions (connections, repayment grants, Tabs) under one prompt', async () => {
      const permissions = Array.from({ length: 56 }, (_, i) => i % 3 === 0 ? { kind: 'connection', id: `conn_${i}`, client: claude }
        : i % 3 === 1 ? { kind: 'repayment', id: `rep_${i}`, client: null }
        : { kind: 'tab', id: Keypair.fromSeed(new Uint8Array(32).fill(i)).publicKey.toBase58(), client: null });
      replies.push(
        json(prepared('revoke-permissions', { stepsRemaining: 1, details: { permissions, stopped: 19 } })),
        json({ operationId: 'op_revoke-permissions', status: 'confirmed', signature: 'sigAll', next: null,
          revoked: permissions.map(entry => ({ kind: entry.kind, id: entry.id })) }),
      );
      let view: AccountStepView | undefined;
      const result = await stopAllConnections({ identity, onStep: step => { if (step.phase === 'passkey') view = step; } });
      expect(webauthn.startAuthentication).toHaveBeenCalledTimes(1);
      expect(view?.stopAll?.permissions).toHaveLength(56);
      expect(view?.stopAll?.permissions.map(entry => entry.kind).slice(0, 3)).toEqual(['connection', 'repayment', 'tab']);
      // The connection entries still read as today's `connections`.
      expect(view?.stopAll?.connections).toHaveLength(19);
      expect(result).toMatchObject({ signatures: ['sigAll'], stopped: 19 });
      expect(result.revoked).toHaveLength(56);
      expect(result.revoked.slice(0, 3)).toEqual(permissions.slice(0, 3).map(entry => ({ kind: entry.kind, id: entry.id })));
    });

    it('refuses a one-list step naming a permission it does not know, or one twice, before the prompt', async () => {
      replies.push(json(prepared('revoke-permissions', { details: { permissions: [{ kind: 'swap', id: 'sw_1' }], stopped: 0 } })));
      await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
      replies.push(json(prepared('revoke-permissions', { details: {
        connections: [{ connectionId: 'conn_1' }], permissions: [{ kind: 'connection', id: 'conn_1' }], stopped: 1 } })));
      await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
      replies.push(json(prepared('revoke-permissions', { details: { permissions: [{ kind: 'tab', id: 'not-a-tab!' }], stopped: 0 } })));
      await expect(stopAllConnections({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });

    it('takes the revoked list from the operation record when the reply was lost', async () => {
      replies.push(json(stopStep(['conn_1'], 1, 1)), new TypeError('network'), new TypeError('network'),
        json({ operationId: 'op_revoke-permissions', flow: 'connection', step: 'revoke-permission', status: 'confirmed', signature: 'sigA',
          next: null, connectionId: 'conn_1', state: 'revoked', revoked: ['conn_1'] }));
      expect(await stopAllConnections({ identity })).toMatchObject({ signatures: ['sigA'], stopped: 1, revoked: [{ kind: 'connection', id: 'conn_1' }] });
    });
  });

  describe('a payment over the limits', () => {
    const waiting = { approvalId: 'apr_1', connectionId: 'conn_1', kind: 'budget', amount: usdc('80000000'),
      payee: { host: 'api.example.com', name: null, address: WALLET }, newBudget: usdc('550000000'),
      expiresAt: '2026-12-01T20:00:00Z', state: 'waiting' };
    const raised = { ...limits, budget: total('600000000') };

    it('reads it', async () => {
      replies.push(json(waiting));
      const read = await getConnectionApproval({ identity, connectionId: 'conn_1', approvalId: 'apr_1' });
      expect(read).toMatchObject({ kind: 'budget', state: 'waiting', payee: { host: 'api.example.com' } });
      expect(read.newBudget?.amount).toBe('550000000');
      expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/connections/conn_1/approvals/apr_1');
      replies.push(json({ ...waiting, approvalId: 'apr_2' }));
      await expect(getConnectionApproval({ identity, connectionId: 'conn_1', approvalId: 'apr_1' })).rejects.toMatchObject({ code: 'account_response_malformed' });
    });

    it('raises the budget to the amount the owner chose, with one passkey', async () => {
      replies.push(json(prepared('raise-budget', { details: { connectionId: 'conn_1', limits: raised } })),
        json({ operationId: 'op_raise-budget', status: 'confirmed', signature: 'sigB', next: null, connectionId: 'conn_1' }));
      const result = await approveConnectionPayment({ identity, connectionId: 'conn_1', approvalId: 'apr_1', budget: '600000000' });
      expect(result).toMatchObject({ signatures: ['sigB'], approvalId: 'apr_1' });
      expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/connections/conn_1/approvals/apr_1/prepare');
      expect(calls[0].body).toEqual({ decision: 'approve', budget: { amount: '600000000' } });
      expect(calls[1].url).toBe('https://api.dexter.cash/api/account/v1/connections/approvals/complete');
    });

    it('refuses a raise prepared for another budget or connection', async () => {
      replies.push(json(prepared('raise-budget', { details: { connectionId: 'conn_1', limits } })));
      await expect(approveConnectionPayment({ identity, connectionId: 'conn_1', approvalId: 'apr_1', budget: '600000000' }))
        .rejects.toMatchObject({ code: 'account_operation_mismatch' });
      replies.push(json(prepared('approve-payment', { details: { connectionId: 'conn_2' } })));
      await expect(approveConnectionPayment({ identity, connectionId: 'conn_1', approvalId: 'apr_1' }))
        .rejects.toMatchObject({ code: 'account_operation_mismatch' });
      expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    });

    it('declines it', async () => {
      replies.push(json({ state: 'declined' }));
      expect(await declineConnectionPayment({ identity, connectionId: 'conn_1', approvalId: 'apr_1' })).toEqual({ state: 'declined' });
      expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/connections/conn_1/approvals/apr_1/decline');
    });
  });
});

describe('tabs', () => {
  const usdc = (amount: string) => ({ amount, mint: MINT, decimals: 6, symbol: 'USDC', name: 'USD Coin', verified: true });
  const TAB = '7xTabAddressBase58aaaaaaaaaaaaaaaaaaaaa';
  const seller = { host: 'api.example-seller.com', name: 'Example Seller', address: WALLET };
  const open = { tabId: TAB, seller, cap: usdc('5000000'), used: usdc('1250000'), opensAt: '2026-11-30T21:04:00.000Z',
    endsAt: null, state: 'open', close: null, connectionId: null, actions: { canClose: true } };

  it('lists the owner\'s Tabs, closing ones with when the close takes effect', async () => {
    replies.push(json([open, { ...open, tabId: TAB.replace(/a$/, 'b'), state: 'closing', actions: { canClose: true },
      close: { requestedAt: '2026-11-30T22:00:00.000Z', closeAt: '2026-11-30T22:20:00.000Z', billedAtRequest: usdc('1250000') } }]));
    const tabs = await listTabs({ identity });
    expect(tabs[0]).toMatchObject({ state: 'open', canClose: true, seller: { host: 'api.example-seller.com', slug: null } });
    expect(tabs[1]).toMatchObject({ state: 'closing', canClose: false, close: { closeAt: '2026-11-30T22:20:00.000Z' } });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/tabs');
    // The seller's Indexter slug passes through untouched (the contract's { tabs: [...] } answer).
    replies.push(json({ tabs: [{ ...open, seller: { ...seller, slug: 'example-seller' } }] }));
    expect((await listTabs({ identity }))[0].seller).toEqual({ host: 'api.example-seller.com', name: 'Example Seller', address: WALLET, slug: 'example-seller' });
    replies.push(json([{ ...open, state: 'closing', close: null }]));
    await expect(listTabs({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
  });

  it('closes a Tab with one passkey', async () => {
    replies.push(json(prepared('close-tab', { details: { tabId: TAB, seller, used: usdc('1250000'), returning: usdc('3750000'),
      closeAt: '2026-11-30T22:20:00.000Z' } })),
      json({ status: 'confirmed', signature: 'sigT', next: null, tabId: TAB, closeAt: '2026-11-30T22:20:00.000Z', state: 'closing' }));
    const views: Array<string | undefined> = [];
    const result = await closeTab({ identity, tabId: TAB, onStep: view => views.push(view.tab?.returning?.amount) });
    expect(result).toMatchObject({ signatures: ['sigT'], tabId: TAB, closeAt: '2026-11-30T22:20:00.000Z', state: 'closing' });
    expect(calls[0].url).toBe(`https://api.dexter.cash/api/account/v1/tabs/${TAB}/close/prepare`);
    expect(calls[1].url).toBe(`https://api.dexter.cash/api/account/v1/tabs/${TAB}/close/complete`);
    expect(views[0]).toBe('3750000');
  });

  it('says whether an ended Tab has settled, and never for one still open', async () => {
    replies.push(json([{ ...open, state: 'ended', settled: true, actions: { canClose: false } }, { ...open, settled: true },
      { ...open, state: 'ended' }]));
    const tabs = await listTabs({ identity });
    expect(tabs.map(tab => tab.settled)).toEqual([true, false, false]);
  });

  it('refuses to prompt for closing a different Tab', async () => {
    replies.push(json(prepared('close-tab', { details: { tabId: TAB.replace(/a$/, 'c'), closeAt: '2026-11-30T22:20:00.000Z' } })));
    await expect(closeTab({ identity, tabId: TAB })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    // A close step that doesn't say until when the store can bill is refused: connect never works it out.
    replies.push(json(prepared('close-tab', { details: { tabId: TAB } })));
    await expect(closeTab({ identity, tabId: TAB })).rejects.toMatchObject({ code: 'account_response_malformed' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    await expect(closeTab({ identity, tabId: '../me' })).rejects.toMatchObject({ code: 'invalid_tab' });
  });

  describe('the seven standing fields', () => {
    // A transaction signature: base58, 88 characters here, 64 for the gone Tab.
    const SIG = '3Bxs4h24hBtQy9rw'.repeat(6).slice(0, 88);
    const BILLING_ENDS = '2026-12-22T21:04:00.000Z', CLOSED = '2026-12-22T22:00:00.000Z';
    // The open Tab as today's reader gives it.
    const today = {
      tabId: TAB, permission: null, seller: { host: 'api.example-seller.com', name: 'Example Seller', address: WALLET, slug: null },
      cap: usdc('5000000'), used: usdc('1250000'), opensAt: '2026-11-30T21:04:00.000Z', endsAt: null, state: 'open',
      cause: null, close: null, connectionId: null, canClose: true, endable: null, endableAt: null, settled: false, tail: null,
    };
    const none = { standing: null, canStillBill: null, billingEndsAt: null, held: null, released: null,
      releasedSignature: null, tabClosedAt: null };
    const standings = {
      open: { standing: 'open', canStillBill: usdc('3750000'), billingEndsAt: BILLING_ENDS, held: usdc('3750000'),
        released: null, releasedSignature: null, tabClosedAt: null },
      'in-effect': { standing: 'in-effect', canStillBill: usdc('0'), billingEndsAt: BILLING_ENDS, held: usdc('3750000'),
        released: null, releasedSignature: null, tabClosedAt: null },
      released: { standing: 'released', canStillBill: usdc('0'), billingEndsAt: BILLING_ENDS, held: usdc('0'),
        released: usdc('3750000'), releasedSignature: SIG, tabClosedAt: null },
      gone: { standing: 'gone', canStillBill: usdc('0'), billingEndsAt: null, held: usdc('0'),
        released: usdc('3750000'), releasedSignature: SIG.slice(0, 64), tabClosedAt: CLOSED },
    };

    it('reads all seven as null from a list that carries none of them, and the Tab reads as before', async () => {
      replies.push(json([open, { ...open, state: 'ended', settled: true, actions: { canClose: false } }]));
      const tabs = await listTabs({ identity });
      expect(tabs[0]).toEqual({ ...today, ...none });
      expect(tabs[1]).toEqual({ ...today, state: 'ended', canClose: false, settled: true, ...none });
    });

    it.each(Object.keys(standings) as Array<keyof typeof standings>)('reads all seven for a Tab whose standing is %s', async (name) => {
      replies.push(json([{ ...open, ...standings[name] }]));
      const [tab] = await listTabs({ identity });
      expect(tab).toEqual({ ...today, ...standings[name] });
    });

    it.each<[string, Record<string, unknown>]>([
      ['a standing that is not one of the four', { ...standings.released, standing: 'ended' }],
      ['a standing in other letters', { ...standings.open, standing: 'Open' }],
      ['a null standing beside the other six', { ...standings.open, standing: null }],
      ['a canStillBill that does not parse', { ...standings.open, canStillBill: { ...usdc('1'), amount: '1.5' } }],
      ['a canStillBill missing', { ...standings.open, canStillBill: null }],
      ['a held that does not parse', { ...standings.open, held: { ...usdc('1'), decimals: 19 } }],
      ['a held missing', { ...standings.open, held: undefined }],
      ['a held whose mint is not the cap\'s', { ...standings.open, held: { ...usdc('3750000'), mint: WALLET } }],
      ['a canStillBill whose mint is not the cap\'s', { ...standings['in-effect'], canStillBill: { ...usdc('0'), mint: 'SOL', decimals: 9 } }],
      ['a released whose mint is not the cap\'s', { ...standings.gone, released: { ...usdc('3750000'), mint: WALLET } }],
      ['a released that does not parse', { ...standings.released, released: { amount: '3750000' } }],
      ['released set while standing is open', { ...standings.open, released: usdc('0') }],
      ['released set while standing is in-effect', { ...standings['in-effect'], released: usdc('3750000') }],
      ['released missing while standing is released', { ...standings.released, released: null }],
      ['released missing while standing is gone', { ...standings.gone, released: undefined }],
      ['a billingEndsAt that does not parse', { ...standings.open, billingEndsAt: 'next Tuesday' }],
      ['a billingEndsAt that is not a string', { ...standings.open, billingEndsAt: 1766437440000 }],
      ['a tabClosedAt that does not parse', { ...standings.gone, tabClosedAt: 'when the store closed it' }],
      ['a releasedSignature of 63 characters', { ...standings.released, releasedSignature: SIG.slice(0, 63) }],
      ['a releasedSignature of 89 characters', { ...standings.released, releasedSignature: SIG + '1' }],
      ['a releasedSignature outside base58', { ...standings.released, releasedSignature: '0' + SIG.slice(1) }],
      ['a releasedSignature that is not a string', { ...standings.released, releasedSignature: 42 }],
    ])('reads all seven as null for %s, and the Tab still reads', async (_label, fields) => {
      replies.push(json([{ ...open, ...fields }]));
      const [tab] = await listTabs({ identity });
      expect(tab).toEqual({ ...today, ...none });
    });
  });

  describe('a Tab that carries its cause', () => {
    const ENDS = '2026-12-22T21:04:00.000Z';
    const CLOSE = { requestedAt: '2026-12-22T20:44:00.000Z', closeAt: ENDS, billedAtRequest: usdc('1250000') };
    const closing = (cause: unknown, extra: Record<string, unknown> = {}) =>
      ({ ...open, state: 'closing', cause, billingEndsAt: ENDS, close: null, ...extra });
    const ended = (cause: unknown, extra: Record<string, unknown> = {}) =>
      ({ ...open, state: 'ended', cause, billingEndsAt: ENDS, close: null, actions: { canClose: false }, ...extra });
    const read = async (...tabs: unknown[]) => { replies.push(json(tabs)); return listTabs({ identity }); };
    const refused = async (...tabs: unknown[]) => {
      replies.push(json(tabs));
      await expect(listTabs({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
    };
    // The six standing fields beside billingEndsAt, as a Tab still in effect carries them.
    const six = { standing: 'in-effect', canStillBill: usdc('0'), held: usdc('3750000'), released: null,
      releasedSignature: null, tabClosedAt: null };
    const noSix = { standing: null, canStillBill: null, held: null, released: null, releasedSignature: null, tabClosedAt: null };

    it.each(['revoke', 'stop'])('reads a Tab closing by a %s, with no close object and its billingEndsAt', async (cause) => {
      const [tab] = await read(closing(cause));
      expect(tab).toMatchObject({ state: 'closing', cause, close: null, billingEndsAt: ENDS });
    });

    it('reads a Tab closing by the owner\'s close with its close object, and refuses one without', async () => {
      const [tab] = await read(closing('close', { close: CLOSE }));
      expect(tab).toMatchObject({ state: 'closing', cause: 'close', close: { closeAt: ENDS }, billingEndsAt: ENDS });
      await refused(closing('close'));
    });

    it.each<[string, unknown]>([
      ['no billingEndsAt', undefined], ['a null billingEndsAt', null], ['a billingEndsAt that does not parse', 'next Tuesday'],
      ['a billingEndsAt that is not a string', 1766437440000],
    ])('refuses a closing Tab with %s, whatever its cause', async (_label, billingEndsAt) => {
      await refused(closing('revoke', { billingEndsAt }));
      await refused(closing('stop', { billingEndsAt }));
      await refused(closing('close', { billingEndsAt, close: CLOSE }));
    });

    it.each<[string, unknown]>([
      ['null', null], ['limit-used', 'limit-used'], ['a word not on the list', 'revoked'],
      ['a cause in other letters', 'Stop'], ['a cause that is not a string', 42],
    ])('refuses a closing Tab whose cause is %s', async (_label, cause) => {
      await refused(closing(cause, { close: CLOSE }));
    });

    it('reads a Tab closing because its permission ran out (cause expired), with its billingEndsAt and no close object', async () => {
      const tabs = await read(closing('expired', { actions: { canClose: true } }), closing('expired', { actions: { canClose: false } }),
        closing('expired', { close: CLOSE }));
      expect(tabs[0]).toMatchObject({ state: 'closing', cause: 'expired', close: null, billingEndsAt: ENDS, canClose: true });
      expect(tabs[1]).toMatchObject({ state: 'closing', cause: 'expired', close: null, billingEndsAt: ENDS, canClose: false });
      expect(tabs[2]).toMatchObject({ state: 'closing', cause: 'expired', close: CLOSE, billingEndsAt: ENDS });
    });

    it.each<[string, unknown]>([
      ['no billingEndsAt', undefined], ['a null billingEndsAt', null], ['a billingEndsAt that does not parse', 'next Tuesday'],
    ])('refuses a Tab closing with cause expired and %s', async (_label, billingEndsAt) => {
      await refused(closing('expired', { billingEndsAt }));
    });

    it('still refuses a closing Tab whose cause is limit-used, with or without a close object', async () => {
      await refused(closing('limit-used'));
      await refused(closing('limit-used', { close: CLOSE }));
    });

    it('reads the other two Tabs of a list of three beside one closing with cause expired', async () => {
      const tabs = await read({ ...open, cause: null }, closing('expired'), closing('revoke'));
      expect(tabs.map(tab => [tab.state, tab.cause])).toEqual([['open', null], ['closing', 'expired'], ['closing', 'revoke']]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['a Tab on today\'s list', open],
      ['a Tab that carries its cause', ended('revoke')],
    ])('reads endableAt for %s: a time when carried, null when absent or not a time, refusing nothing', async (_label, tab) => {
      const tabs = await read({ ...tab, endableAt: ENDS }, tab, { ...tab, endableAt: null }, { ...tab, endableAt: 'next Tuesday' },
        { ...tab, endableAt: 1766437440000 });
      expect(tabs.map(each => each.endableAt)).toEqual([ENDS, null, null, null, null]);
    });

    it('refuses an open Tab with a cause, and a cause not on the list for any state', async () => {
      await refused({ ...open, cause: 'stop' });
      await refused({ ...open, cause: 'close', close: CLOSE });
      await refused(ended('cancelled'));
      const [tab] = await read({ ...open, cause: null });
      expect(tab).toMatchObject({ state: 'open', cause: null, close: null });
    });

    it.each(['close', 'revoke', 'stop', 'expired', 'limit-used', null])('reads an ended Tab whose cause is %s', async (cause) => {
      const [tab] = await read(ended(cause, cause === 'close' ? { close: CLOSE } : {}));
      expect(tab).toMatchObject({ state: 'ended', cause, close: cause === 'close' ? { closeAt: ENDS } : null, billingEndsAt: ENDS });
    });

    it('refuses an ended Tab whose cause is close with no close object', async () => {
      await refused(ended('close'));
    });

    it('reads an ended, released Tab whose close has no requestedAt: the chain keeps none once the money is released', async () => {
      const [tab] = await read(ended('close', { close: { ...CLOSE, requestedAt: null }, standing: 'released', canStillBill: usdc('0'),
        held: usdc('0'), released: usdc('3750000'), releasedSignature: null, tabClosedAt: null }));
      expect(tab).toMatchObject({ state: 'ended', cause: 'close', standing: 'released', close: { requestedAt: null, closeAt: ENDS } });
    });

    it('reads an ended Tab revoked with no recorded time: cause revoke, billingEndsAt null', async () => {
      const [tab] = await read(ended('revoke', { billingEndsAt: null }));
      expect(tab).toMatchObject({ state: 'ended', cause: 'revoke', billingEndsAt: null, close: null });
    });

    it('keeps both a close request and the revoke that ended billing first', async () => {
      const [tab] = await read(closing('revoke', { close: CLOSE }));
      expect(tab).toMatchObject({ state: 'closing', cause: 'revoke', close: CLOSE, billingEndsAt: ENDS });
    });

    it('reads billingEndsAt on its own: a bad one among the six blanks the six and keeps billingEndsAt', async () => {
      const [bad] = await read(closing('revoke', { ...six, held: { ...usdc('3750000'), mint: WALLET } }));
      expect(bad).toMatchObject({ ...noSix, billingEndsAt: ENDS });
      const [good] = await read(closing('stop', six));
      expect(good).toMatchObject({ ...six, billingEndsAt: ENDS });
      // For an open or ended Tab a billingEndsAt that is not a time reads null and blanks nothing else.
      const [openTab, endedTab] = await read({ ...open, cause: null, ...six, standing: 'open', billingEndsAt: 'next Tuesday' },
        ended('expired', { ...six, billingEndsAt: 'next Tuesday' }));
      expect(openTab).toMatchObject({ ...six, standing: 'open', billingEndsAt: null });
      expect(endedTab).toMatchObject({ ...six, billingEndsAt: null });
    });

    it('reads canClose from the package alone for a Tab that carries its cause', async () => {
      const tabs = await read(closing('revoke', { actions: { canClose: true } }), ended(null, { actions: { canClose: true } }),
        closing('stop', { actions: { canClose: false } }), closing('stop', { actions: undefined }), { ...open, cause: null });
      expect(tabs.map(tab => tab.canClose)).toEqual([true, true, false, false, true]);
      // Today's list: a closing Tab never reads canClose, even when actions say so.
      const [todays] = await read({ ...open, state: 'closing', close: CLOSE, actions: { canClose: true } });
      expect(todays.canClose).toBe(false);
    });

    it('reads cause from today\'s list, which carries none: close for a closing Tab, null otherwise', async () => {
      const tabs = await read(open, { ...open, state: 'closing', close: CLOSE }, { ...open, state: 'ended', actions: { canClose: false } });
      expect(tabs.map(tab => tab.cause)).toEqual([null, 'close', null]);
    });

    it('reads a list mixing Tabs with and without cause, each by its own rule', async () => {
      const tabs = await read(closing('revoke'), { ...open, state: 'closing', close: CLOSE, billingEndsAt: 'next Tuesday' }, open);
      expect(tabs.map(tab => [tab.state, tab.cause, tab.close === null])).toEqual([
        ['closing', 'revoke', true], ['closing', 'close', false], ['open', null, true]]);
      // Without cause, a closing Tab still needs its close object, even beside one that carries cause.
      await refused(closing('revoke'), { ...open, state: 'closing', close: null });
    });

    it.each<[string, Record<string, unknown>]>([
      ['a Tab that carries its cause', ended('revoke', { ...six })],
      ['a Tab on today\'s list', { ...open, state: 'ended', actions: { canClose: false }, ...six, billingEndsAt: ENDS }],
    ])('reads endable for %s: true, false, and anything else as null, refusing nothing and blanking nothing', async (_label, tab) => {
      const tabs = await read({ ...tab, endable: true }, { ...tab, endable: false }, tab, { ...tab, endable: null },
        { ...tab, endable: 'true' }, { ...tab, endable: 1 });
      expect(tabs.map(each => each.endable)).toEqual([true, false, null, null, null, null]);
      for (const each of tabs) expect(each).toMatchObject({ state: 'ended', ...six, billingEndsAt: ENDS });
    });
  });
});

describe('token names', () => {
  it('names a verified token, and leaves anything else to be marked unverified', () => {
    expect(tokenLabel({ name: 'USD Coin', symbol: 'USDC', verified: true })).toEqual({ text: 'USD Coin', verified: true });
    expect(tokenLabel({ name: 'BONK2', symbol: null, verified: false })).toEqual({ text: 'BONK2', verified: false });
    expect(tokenLabel({ name: null, symbol: null, verified: true })).toEqual({ text: 'an unnamed token', verified: false });
  });
});

describe('the owner\'s name', () => {
  it('reads the owner and whether the Account takes money yet', async () => {
    replies.push(json({ account: null, owner: { name: 'Branch', kind: 'person' }, receiveReady: false }));
    expect(await getAccountOverview({ identity })).toMatchObject({ owner: { name: 'Branch', kind: 'person' }, receiveReady: false });
    replies.push(json({ account: null, owner: { name: null, kind: 'company' } }));
    expect(await getAccountOverview({ identity })).toMatchObject({ owner: { name: null, kind: 'company' }, receiveReady: true });
  });

  it('sets it with PATCH /me', async () => {
    replies.push(json({ owner: { name: 'Branch Manager', kind: 'person' } }));
    expect(await setOwnerName({ identity, name: '  Branch Manager ' })).toEqual({ owner: { name: 'Branch Manager', kind: 'person' } });
    expect(calls[0]).toMatchObject({ url: 'https://api.dexter.cash/api/account/v1/me', method: 'PATCH',
      body: { ownerName: 'Branch Manager', forCredentialId: identity.credential.credentialId },
      auth: 'Bearer token-abc' });
  });

  it('refuses a name the API would refuse, before asking, and carries the API\'s refusals', async () => {
    for (const name of ['', '   ', 'x'.repeat(81), 'tab\there']) {
      await expect(setOwnerName({ identity, name })).rejects.toMatchObject({ code: 'invalid_name' });
    }
    expect(calls).toHaveLength(0);
    replies.push(json({ error: 'wrong_step', message: 'Start setting up your Account first.' }, 409));
    await expect(setOwnerName({ identity, name: 'Branch' })).rejects.toMatchObject({ code: 'wrong_step' });
  });
});

describe('signing out', () => {
  it('ends this session, or every session of the passkey', async () => {
    replies.push(new Response(null, { status: 204 }), new Response(null, { status: 204 }));
    await signOutAccountIdentity({ identity });
    await signOutAccountIdentity({ identity, everywhere: true });
    expect(calls.map(c => [c.method, c.url, c.auth])).toEqual([
      ['DELETE', 'https://api.dexter.cash/api/connect/account-identity/session', 'Bearer token-abc'],
      ['DELETE', 'https://api.dexter.cash/api/connect/account-identity/session?scope=all', 'Bearer token-abc'],
    ]);
  });

  it('counts a session the API no longer accepts as signed out, except when signing out everywhere', async () => {
    replies.push(json({ error: 'account_identity_session_invalid' }, 401), json({ error: 'account_identity_session_invalid' }, 401));
    await expect(signOutAccountIdentity({ identity })).resolves.toBeUndefined();
    await expect(signOutAccountIdentity({ identity, everywhere: true })).rejects.toMatchObject({ code: 'account_identity_session_invalid' });
    replies.push(json({ error: 'temporarily_unavailable' }, 503));
    await expect(signOutAccountIdentity({ identity })).rejects.toMatchObject({ code: 'temporarily_unavailable' });
  });
});

describe('activity', () => {
  it('reads every kind exactly as the API answers it', async () => {
    replies.push(json(shapes.activity.every_kind));
    const page = await listActivity({ identity });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/activity');
    expect(page.next).toBeNull();
    expect(page.items.map(item => item.kind)).toEqual(['carry', 'agent_payment', 'tab_payment', 'trade', 'swap_fee', 'withdraw', 'receive', 'send']);
    expect(page.items[1]).toEqual({
      id: 'tx:2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT:0',
      at: '2025-12-01T11:54:44.000Z', kind: 'agent_payment', direction: 'out',
      amount: { amount: '10000', mint: 'AB3FQHskSYuWVw4M9EpGdxNzrAjBNiYGpbH4CVzLFene', decimals: 6, symbol: 'USDC', name: null, verified: false },
      counterparty: { host: 'api.weather-seller.example', name: null, address: 'FR5pWwinRBn35GNhg7bsvw8Q13kRept2pm561DwZCQzT', slug: null },
      connectionId: 'link-token-activity-0001',
      signature: '2gnkmWXXvJ5iqizCGVQxXWT4vr4k7yEUg9CNom4kMmHTCAq1gr99sh9XQCpXrzVrRy7h4UURVxp2xysg6sxdmttT', status: 'settled',
    });
    expect(page.items[4].counterparty).toEqual({ host: null, name: 'Dexter', address: null, slug: null });
    expect(page.items[6].direction).toBe('in');
  });

  it('reads the other side under the contract\'s name `seller` too, with its slug', async () => {
    replies.push(json({ items: [{ id: 'a1', at: '2026-12-06T07:00:00Z', kind: 'tab_payment', direction: 'out',
      amount: { amount: '10000', mint: MINT, decimals: 6, symbol: 'USDC' },
      seller: { host: 'books.example', name: 'Bookstore', address: WALLET, slug: 'bookstore' }, connectionId: null, signature: null, status: 'settled' }],
      next: null }));
    const page = await listActivity({ identity });
    expect(page.items[0].counterparty).toEqual({ host: 'books.example', name: 'Bookstore', address: WALLET, slug: 'bookstore' });
  });

  it('reads pending and failed agent payments', async () => {
    replies.push(json(shapes.activity.pending_agent_send), json(shapes.activity.failed_agent_send), json(shapes.activity.empty));
    expect((await listActivity({ identity })).items[0].status).toBe('pending');
    expect((await listActivity({ identity })).items[0].status).toBe('failed');
    expect(await listActivity({ identity })).toEqual({ items: [], notRead: [], next: null });
  });

  it('hands on what the API could not read, beside the rows; an entry without its time or its transaction is malformed', async () => {
    const unread = { id: 'tx:abc:not-read', at: '2026-12-30T15:00:00.000Z', signature: 'abc', connectionId: null };
    replies.push(json({ items: [], notRead: [unread], next: null }));
    expect((await listActivity({ identity })).notRead).toEqual([unread]);
    for (const bad of [[{ ...unread, at: null }], [{ ...unread, signature: null }], {}]) {
      replies.push(json({ items: [], notRead: bad, next: null }));
      await expect(listActivity({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
    }
  });

  it('pages with the opaque cursor, by connection and limit', async () => {
    replies.push(json(shapes.activity.page_with_next), json(shapes.activity.page_2));
    const first = await listActivity({ identity, connectionId: 'link-token-activity-0001', limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next).toBe(shapes.activity.page_with_next.next);
    await listActivity({ identity, cursor: first.next, limit: 2 });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/activity?connectionId=link-token-activity-0001&limit=2');
    expect(new URL(calls[1].url).searchParams.get('cursor')).toBe(first.next);
  });

  it('keeps an item of a kind it does not know, as other', async () => {
    const item = { ...shapes.activity.every_kind.items[0], kind: 'lend', status: 'settled' };
    replies.push(json({ items: [item], next: 'more' }));
    const page = await listActivity({ identity });
    expect(page.items[0].kind).toBe('other');
    expect(page.next).toBe('more');
  });

  it('refuses a request the API would refuse, and a malformed item', async () => {
    for (const request of [{ limit: 0 }, { limit: 101 }, { limit: 2.5 }, { connectionId: '../me' }]) {
      await expect(listActivity({ identity, ...request })).rejects.toMatchObject({ code: 'invalid_activity_request' });
    }
    expect(calls).toHaveLength(0);
    replies.push(json({ items: [{ ...shapes.activity.every_kind.items[0], direction: 'sideways' }], next: null }));
    await expect(listActivity({ identity })).rejects.toMatchObject({ code: 'account_response_malformed' });
  });
});

describe('priced balances', () => {
  it('reads the holdings and totals exactly as the API answers them, keeping the older fields', async () => {
    replies.push(json(shapes.balances));
    const balances = await getAccountBalances({ identity });
    expect(balances.tokens).toHaveLength(1);
    expect(balances.sol).toEqual({ lamports: '9109440' });
    expect(balances.holdings).toEqual([
      { amount: { amount: '2500000', mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', decimals: 6, symbol: 'USDC', name: 'USD Coin', verified: true },
        priceUsd: '1', valueUsd: '2.5' },
      { amount: { amount: '10000000', mint: 'SOL', decimals: 9, symbol: 'SOL', name: 'Solana', verified: true }, priceUsd: '150', valueUsd: '1.5' },
      { amount: { amount: '7', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 0, symbol: null, name: null, verified: false },
        priceUsd: null, valueUsd: null },
    ]);
    expect(balances).toMatchObject({ totalUsd: null, pricedTotalUsd: '4' });
  });

  it('reads an older API with no prices, leaving the new fields out', async () => {
    const { holdings: _h, totalUsd: _t, pricedTotalUsd: _p, ...older } = shapes.balances;
    replies.push(json(older));
    const balances = await getAccountBalances({ identity });
    expect('holdings' in balances).toBe(false);
    expect('totalUsd' in balances).toBe(false);
  });

  it('reads the portfolio history for a range', async () => {
    replies.push(json(shapes.portfolioHistory), json(shapes.portfolioHistoryPartial));
    const week = await getPortfolioHistory({ identity, range: '1W' });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/portfolio/history?range=1W');
    expect(week).toMatchObject({ range: '1W', status: 'complete', coverage: { historyComplete: true, reason: null },
      performance: { status: 'unavailable', changeUsd: '2.5', reason: 'unclassified_transfers' } });
    expect(week.points).toHaveLength(4);
    expect(week.points[2]).toEqual({ at: '2026-11-29T08:05:00.000Z', valueUsd: '2.5', pricedValueUsd: '2.5', holdings: [
      { mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', symbol: 'USDC', quantity: '2.5', priceUsd: '1', valueUsd: '2.5' }] });
    expect('walletAddress' in week).toBe(false);
    const day = await getPortfolioHistory({ identity, range: '1D' });
    expect(day).toMatchObject({ status: 'partial', coverage: { historyComplete: false, reason: 'history_source_unavailable' } });
    expect(day.points[0].valueUsd).toBeNull();
    await expect(getPortfolioHistory({ identity, range: '2W' as '1W' })).rejects.toMatchObject({ code: 'invalid_portfolio_range' });
  });
});
