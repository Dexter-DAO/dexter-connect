// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({ startAuthentication: vi.fn(), browserSupportsWebAuthn: vi.fn(() => true) }));
vi.mock('@simplewebauthn/browser', () => webauthn);

import type { AccountIdentityResult } from './accountIdentity';
import {
  AccountOperationUnsettledError, getConnection, getConnectionRequest, grantConnection, connectionClientLabel, getConnectionApproval, approveConnectionPayment, declineConnectionPayment, listTabs, closeTab, tokenLabel, listConnections, revokeConnection, formatAccountAmount, getAccount, getAccountBalances, getAccountOperation, getAccountOverview,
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
    requestId: 'req_1', client: { host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt' as const },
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
    expect(read.client).toEqual({ host: 'chatgpt.com', verified: true, name: 'ChatGPT', kind: 'chatgpt' });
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

  it('never shows a name for a host Dexter has not verified', async () => {
    replies.push(json({ ...review, client: { host: 'ChatGPT.Example', verified: false, name: 'ChatGPT', kind: 'chatgpt' } }));
    const read = await getConnectionRequest({ identity, requestId: 'req_1' });
    expect(read.client).toEqual({ host: 'chatgpt.example', verified: false, name: null, kind: 'other' });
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
    replies.push(json({ connections: [connection] }), json(connection));
    expect((await listConnections({ identity }))[0].state).toBe('active');
    const read = await getConnection({ identity, connectionId: 'conn_1' });
    expect(read.limits.budget).toMatchObject({ kind: 'total', remaining: { amount: '497000000' } });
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
    expect(tabs[0]).toMatchObject({ state: 'open', canClose: true, seller: { host: 'api.example-seller.com' } });
    expect(tabs[1]).toMatchObject({ state: 'closing', canClose: false, close: { closeAt: '2026-11-30T22:20:00.000Z' } });
    expect(calls[0].url).toBe('https://api.dexter.cash/api/account/v1/tabs');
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

  it('refuses to prompt for closing a different Tab', async () => {
    replies.push(json(prepared('close-tab', { details: { tabId: TAB.replace(/a$/, 'c') } })));
    await expect(closeTab({ identity, tabId: TAB })).rejects.toMatchObject({ code: 'account_operation_mismatch' });
    expect(webauthn.startAuthentication).not.toHaveBeenCalled();
    await expect(closeTab({ identity, tabId: '../me' })).rejects.toMatchObject({ code: 'invalid_tab' });
  });
});

describe('token names', () => {
  it('names a verified token, and leaves anything else to be marked unverified', () => {
    expect(tokenLabel({ name: 'USD Coin', symbol: 'USDC', verified: true })).toEqual({ text: 'USD Coin', verified: true });
    expect(tokenLabel({ name: 'BONK2', symbol: null, verified: false })).toEqual({ text: 'BONK2', verified: false });
    expect(tokenLabel({ name: null, symbol: null, verified: true })).toEqual({ text: 'an unnamed token', verified: false });
  });
});
