// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import {
  AccountOperationUnsettledError, formatAccountAmount, getAccount, getAccountBalances, getAccountOperation, getAccountOverview,
  openAccount, parseAccountAmount, sendFromAccount, type AccountStepView,
} from './accountOperations';
import { bytesToBase64url } from './base64';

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
    });
    replies.push(json({ account: null, network: 'mainnet' }));
    expect(await getAccountOverview({ identity })).toEqual({ account: null, network: 'mainnet', passkey: null, unsettled: null });
    replies.push(json({ account: null }));
    expect(await getAccountOverview({ identity })).toEqual({ account: null, network: null, passkey: null, unsettled: null });
  });

  it('reads an operation whose outcome is not known yet', async () => {
    replies.push(json({ account: null, network: 'test', unsettled: { operationId: 'op_9', flow: 'send', step: 'approve-send' } }));
    expect((await getAccountOverview({ identity })).unsettled).toEqual({ operationId: 'op_9', flow: 'send', step: 'approve-send' });
  });

  it('reads where one operation stands', async () => {
    replies.push(json({ operationId: 'op_9', flow: 'send', step: 'approve-send', status: 'confirmed', signature: 'sig9', next: null }));
    expect(await getAccountOperation({ identity, operationId: 'op_9' })).toEqual({
      operationId: 'op_9', flow: 'send', step: 'approve-send', status: 'confirmed', signature: 'sig9', next: null,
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
    expect(balances.tokens[0]).toEqual({ mint: MINT, symbol: 'USDC', decimals: 6, amount: '2500000' });
  });
});

describe('opening an Account', () => {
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
    expect(await sendFromAccount({ identity, send })).toEqual({ signatures: ['sig9'] });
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
    expect(await sendFromAccount({ identity, send })).toEqual({ signatures: ['sig9'] });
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
    expect(await result).toEqual({ signatures: ['sig9'] });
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
