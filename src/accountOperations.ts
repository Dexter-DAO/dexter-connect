// Dexter Account operations: the one approval step every surface uses.
//
// The API prepares one exact on-chain operation and returns a 32-byte
// challenge. The owner approves it with the passkey their Account session is
// bound to, and the API sends the transaction. This module never talks to a
// chain and never decides how many approvals a flow takes: it follows the
// API's `next` until the API says the flow is finished.

import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import type { AccountIdentityResult } from './accountIdentity';
import { base64urlToBytes, bytesToBase64url } from './base64';
import { DEXTER_API_BASE, DEXTER_RP_ID } from './trust';
import { ConnectError } from './types';

export const ACCOUNT_API_PATH = '/api/account/v1';

/** A flow may not ask for more approvals than this in one run. */
const MAX_STEPS = 8;
/** `prepare` waits for the chain itself; these are extra tries after it gives up. */
const NOT_READY_RETRIES = 2;

export interface DexterAccount {
  readonly principal: string;
  readonly wallet: string | null;
  /**
   * `held`: the Account's address is real and takes money now; it opens on the
   * chain by itself on the first money or the first action. Show it as `ready`.
   */
  readonly status: 'ready' | 'held' | 'setting-up';
  readonly nextStep: string | null;
}

/** The passkey the session is bound to, as its owner would recognise it. */
export interface AccountPasskey {
  /** The label given when the passkey was created, if one was stored. */
  readonly name: string | null;
  /** ISO time the passkey was created. */
  readonly createdAt: string | null;
}

/** An operation whose last step was approved and whose outcome the API does not know yet. */
export interface AccountUnsettled {
  readonly operationId: string;
  readonly flow: 'setup' | 'send';
  readonly step: string;
}

export interface AccountOverview {
  readonly account: DexterAccount | null;
  /**
   * Set while an approved step may still land. Offer no new send until it is
   * settled: read it with `getAccountOperation`.
   */
  readonly unsettled: AccountUnsettled | null;
  /** Which chain the API is using. Anything but `mainnet` is a rehearsal and must be shown as one. */
  readonly network: 'mainnet' | 'test' | null;
  readonly passkey: AccountPasskey | null;
}

export interface AccountTokenBalance {
  readonly mint: string;
  readonly symbol: string | null;
  readonly decimals: number;
  /** Smallest unit, as a decimal string. */
  readonly amount: string;
}

export interface AccountBalances {
  readonly wallet: string;
  readonly sol: { readonly lamports: string };
  readonly tokens: readonly AccountTokenBalance[];
  readonly slot: number;
  readonly commitment: string;
}

export interface AccountSendRequest {
  /** A mint address, or `SOL`. */
  readonly mint: string;
  /** Smallest unit, as a decimal string. */
  readonly amount: string;
  readonly to: string;
}

/**
 * What the API actually prepared. Shown to the owner before the prompt.
 * `approve-send` carries the amount and recipient; `prepare-token`, the
 * one-time setup of a token for sending, carries the token only.
 */
export interface AccountOperationDetails {
  readonly mint: string;
  readonly symbol: string | null;
  readonly decimals: number;
  readonly amount: string | null;
  readonly to: string | null;
}

export type AccountStepPhase = 'preparing' | 'ready' | 'passkey' | 'sending' | 'confirmed';

/** One approval, as the page should show it. */
export interface AccountStepView {
  /** The API's name for the step. The page words the steps it knows. */
  readonly step: string;
  /** The API's wording, for a step the page does not know yet. */
  readonly summary: string;
  /** The kit's own text for what the passkey signs, when the API sends it. */
  readonly statement: string | null;
  readonly stepsRemaining: number | null;
  readonly details: AccountOperationDetails | null;
  readonly phase: AccountStepPhase;
  /** Set once the step is confirmed. */
  readonly signature: string | null;
}

export interface AccountOperationConfig {
  /** The Account session from `enrollAccountIdentity` or `signInAccountIdentity`. */
  readonly identity: AccountIdentityResult;
  readonly onStep?: (view: AccountStepView) => void;
  /**
   * Hold each prepared step until the owner taps. Resolve it inside the tap's
   * own handler: browsers that require a user gesture for a passkey prompt
   * then see the prompt as coming from that tap. Reject to cancel. Without
   * it, the prompt follows the prepare directly.
   */
  readonly confirmStep?: (view: AccountStepView) => Promise<void>;
  readonly signal?: AbortSignal;
}

export interface AccountFlowResult {
  /** Signatures of the transactions the flow sent, in order. A held setup step sends none. */
  readonly signatures: readonly string[];
}

/**
 * Where one operation stands, from the API's own record and the chain.
 * `failed` means none of its transactions landed or can still land;
 * `sending` means that is not known yet.
 */
export type AccountOperationStatus = 'prepared' | 'sending' | 'confirmed' | 'failed' | 'expired';

export interface AccountOperationState {
  readonly operationId: string;
  readonly flow: 'setup' | 'send';
  readonly step: string;
  readonly status: AccountOperationStatus;
  readonly signature: string | null;
  readonly next: string | null;
}

/**
 * An approved step whose outcome is not known: the reply was lost, slow, or
 * the API could not say. Its transaction may still land, so the page must not
 * say nothing was sent, and must not offer the same send again until
 * `getAccountOperation` settles it.
 */
export class AccountOperationUnsettledError extends ConnectError {
  readonly operationId: string;
  readonly flow: 'setup' | 'send';
  readonly step: string;
  constructor(operationId: string, flow: 'setup' | 'send', step: string) {
    super('account_operation_unsettled');
    this.name = 'AccountOperationUnsettledError';
    this.operationId = operationId;
    this.flow = flow;
    this.step = step;
  }
}

interface PreparedStep {
  readonly operationId: string;
  readonly step: string;
  readonly summary: string;
  readonly statement: string | null;
  readonly stepsRemaining: number | null;
  readonly details: AccountOperationDetails | null;
  readonly publicKey: {
    readonly challenge: string;
    readonly rpId: typeof DEXTER_RP_ID;
    readonly allowCredentials: readonly [{ readonly type: 'public-key'; readonly id: string }];
    readonly userVerification: 'required';
    readonly timeout: number;
  };
}

type Flow = 'setup' | 'send';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const text = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const address = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
const units = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);

function malformed(): never {
  throw new ConnectError('account_response_malformed');
}

function bearer(identity: AccountIdentityResult): string {
  const session = identity?.session;
  if (!session || session.tokenType !== 'Bearer' || !text(session.accessToken, 8192)) {
    throw new ConnectError('account_session_required');
  }
  if (session.expiresAt * 1000 <= Date.now()) throw new ConnectError('account_session_expired');
  return session.accessToken;
}

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ConnectError('user_cancelled');
}

async function call(identity: AccountIdentityResult, method: 'GET' | 'POST', path: string,
  body: unknown, uncertain: boolean, signal?: AbortSignal): Promise<unknown> {
  const token = bearer(identity);
  let response: Response;
  try {
    response = await fetch(`${DEXTER_API_BASE}${ACCOUNT_API_PATH}${path}`, {
      method,
      headers: {
        Accept: 'application/json', Authorization: `Bearer ${token}`,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
    });
  } catch {
    cancelled(signal);
    // A lost reply to `complete` does not say whether the transaction went out.
    throw new ConnectError(uncertain ? 'account_operation_uncertain' : 'account_unavailable');
  }
  let parsed: unknown;
  try { parsed = await response.json(); }
  catch {
    throw new ConnectError(response.ok
      ? (uncertain ? 'account_operation_uncertain' : 'account_response_malformed')
      : `http_${response.status}`);
  }
  if (!response.ok) {
    const code = record(parsed) && text(parsed.error, 80) ? parsed.error : `http_${response.status}`;
    const message = record(parsed) && text(parsed.message, 400) ? parsed.message : undefined;
    throw new ConnectError(code, message);
  }
  return parsed;
}

function accountFrom(value: unknown): DexterAccount | null {
  if (!record(value) || !('account' in value)) malformed();
  const account = value.account;
  if (account === null) return null;
  if (!record(account) || !address(account.principal) ||
      (account.wallet !== null && account.wallet !== undefined && !address(account.wallet)) ||
      (account.status !== 'ready' && account.status !== 'held' && account.status !== 'setting-up') ||
      (account.nextStep !== null && account.nextStep !== undefined && !text(account.nextStep, 80))) malformed();
  return Object.freeze({
    principal: account.principal, wallet: (account.wallet as string | null | undefined) ?? null,
    status: account.status, nextStep: (account.nextStep as string | null | undefined) ?? null,
  });
}

function detailsFrom(value: unknown): AccountOperationDetails | null {
  if (value === undefined || value === null) return null;
  const absent = (field: unknown) => field === undefined || field === null;
  if (!record(value) || !(value.mint === 'SOL' || address(value.mint)) ||
      !(absent(value.amount) || units(value.amount)) || !(absent(value.to) || address(value.to)) ||
      typeof value.decimals !== 'number' || !Number.isInteger(value.decimals) ||
      value.decimals < 0 || value.decimals > 18 ||
      (value.symbol !== null && value.symbol !== undefined && !text(value.symbol, 20))) malformed();
  return Object.freeze({
    mint: value.mint as string, symbol: (value.symbol as string | null | undefined) ?? null,
    decimals: value.decimals, amount: (value.amount as string | null | undefined) ?? null,
    to: (value.to as string | null | undefined) ?? null,
  });
}

/** `null` when the API says the flow has nothing left to approve. */
function preparedFrom(value: unknown, identity: AccountIdentityResult): PreparedStep | null {
  if (record(value) && value.status === 'complete' && (value.next === null || value.next === undefined)) return null;
  if (!record(value) || !text(value.operationId) || !text(value.step, 80) ||
      typeof value.summary !== 'string' || value.summary.length > 300 || !record(value.publicKey)) malformed();
  const options = value.publicKey;
  let challenge: Uint8Array;
  try { challenge = base64urlToBytes(String(options.challenge)); } catch { malformed(); }
  const allowed = options.allowCredentials;
  // The approval must be the session's own passkey, for this site, with user
  // verification. Anything else would not be accepted on chain, so refuse it
  // before the owner is prompted.
  if (challenge.length !== 32 || bytesToBase64url(challenge) !== options.challenge ||
      options.rpId !== DEXTER_RP_ID || options.userVerification !== 'required' ||
      !Array.isArray(allowed) || allowed.length !== 1 || !record(allowed[0]) ||
      allowed[0].type !== 'public-key' || allowed[0].id !== identity.credential.credentialId) {
    throw new ConnectError('account_challenge_refused');
  }
  const timeout = typeof options.timeout === 'number' && options.timeout >= 10_000 && options.timeout <= 600_000
    ? options.timeout : 120_000;
  const remaining = value.stepsRemaining;
  return Object.freeze({
    operationId: value.operationId, step: value.step, summary: value.summary,
    statement: text(value.statement, 1000) ? value.statement : null,
    stepsRemaining: typeof remaining === 'number' && Number.isInteger(remaining) && remaining >= 0 ? remaining : null,
    details: detailsFrom(value.details),
    publicKey: Object.freeze({
      challenge: options.challenge as string, rpId: DEXTER_RP_ID,
      allowCredentials: [{ type: 'public-key', id: identity.credential.credentialId }] as const,
      userVerification: 'required', timeout,
    }),
  });
}

function assertApprovalContext(): void {
  if (typeof window === 'undefined' || window.top !== window.self ||
      window.location.origin !== 'https://dexter.cash') {
    throw new ConnectError('hosted_ceremony_origin_required');
  }
  if (!browserSupportsWebAuthn()) throw new ConnectError('webauthn_unsupported');
}

let approvalInProgress = false;

async function prepare(config: AccountOperationConfig, flow: Flow, body: unknown): Promise<PreparedStep | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return preparedFrom(await call(config.identity, 'POST', `/${flow}/prepare`, body, false, config.signal),
        config.identity);
    } catch (cause) {
      if (!(cause instanceof ConnectError) || cause.code !== 'chain_not_ready' || attempt >= NOT_READY_RETRIES) throw cause;
      cancelled(config.signal);
    }
  }
}

// Once the assertion is on its way the step may land, so nothing here listens
// to the caller's abort signal: leaving the page must not turn an unknown
// outcome into a reported failure.
async function complete(config: AccountOperationConfig, flow: Flow, body: unknown): Promise<unknown> {
  try {
    return await call(config.identity, 'POST', `/${flow}/complete`, body, true);
  } catch (cause) {
    if (!(cause instanceof ConnectError) || cause.code !== 'account_operation_uncertain') throw cause;
    // The API stores each operation's result and answers a repeat with the
    // first result, so asking once more cannot send the transaction twice.
    return call(config.identity, 'POST', `/${flow}/complete`, body, true);
  }
}

/**
 * A setup step can be confirmed with no signature: with lazy opening its
 * approval is checked and held, and nothing is sent until the first money.
 * A send always carries the signature of what it sent.
 */
function confirmedFrom(value: unknown, flow: Flow): { signature: string | null; next: string | null } {
  if (!record(value) || value.status !== 'confirmed') malformed();
  const held = flow === 'setup' && (value.signature === null || value.signature === undefined);
  if (!held && !text(value.signature)) malformed();
  if (value.next !== null && value.next !== undefined && !text(value.next, 80)) malformed();
  return { signature: held ? null : value.signature as string, next: (value.next as string | null | undefined) ?? null };
}

/**
 * `complete` failed after the assertion went out. Only the API's record can
 * say whether the step landed: a confirmed step carries on, a failed or
 * never-claimed one is a real failure, anything else stays unsettled.
 */
async function settle(config: AccountOperationConfig, flow: Flow, step: string, operationId: string,
  cause: unknown): Promise<{ signature: string | null; next: string | null }> {
  let state: AccountOperationState;
  try { state = await getAccountOperation({ identity: config.identity, operationId }); }
  catch { throw new AccountOperationUnsettledError(operationId, flow, step); }
  if (state.status === 'confirmed' && (state.signature || flow === 'setup')) return { signature: state.signature, next: state.next };
  if (state.status === 'failed' || state.status === 'prepared' || state.status === 'expired') {
    throw cause instanceof ConnectError && cause.code !== 'account_operation_uncertain'
      ? cause : new ConnectError('account_operation_failed');
  }
  throw new AccountOperationUnsettledError(operationId, flow, step);
}

async function runFlow(config: AccountOperationConfig, flow: Flow, body: unknown,
  check?: (step: string, details: AccountOperationDetails | null) => void): Promise<AccountFlowResult> {
  assertApprovalContext();
  if (approvalInProgress) throw new ConnectError('account_operation_in_progress');
  approvalInProgress = true;
  const signatures: string[] = [];
  try {
    for (let count = 0; count < MAX_STEPS; count += 1) {
      cancelled(config.signal);
      const prepared = await prepare(config, flow, body);
      if (prepared === null) return Object.freeze({ signatures: Object.freeze(signatures) });
      check?.(prepared.step, prepared.details);
      const view = {
        step: prepared.step, summary: prepared.summary, statement: prepared.statement,
        stepsRemaining: prepared.stepsRemaining,
        details: prepared.details, signature: null,
      };
      if (config.confirmStep) {
        config.onStep?.({ ...view, phase: 'ready' });
        try { await config.confirmStep({ ...view, phase: 'ready' }); }
        catch { throw new ConnectError('user_cancelled'); }
        cancelled(config.signal);
      }
      config.onStep?.({ ...view, phase: 'passkey' });
      let credential;
      try { credential = await startAuthentication({ optionsJSON: { ...prepared.publicKey, allowCredentials: [...prepared.publicKey.allowCredentials] } }); }
      catch (cause) {
        throw new ConnectError(cause instanceof Error &&
          (cause.name === 'NotAllowedError' || cause.name === 'AbortError') ? 'user_cancelled' : 'webauthn_failed');
      }
      if (credential.id !== config.identity.credential.credentialId) {
        throw new ConnectError('account_credential_mismatch');
      }
      cancelled(config.signal);
      config.onStep?.({ ...view, phase: 'sending' });
      let result: { signature: string | null; next: string | null };
      try {
        result = confirmedFrom(await complete(config, flow, {
          operationId: prepared.operationId,
          assertion: {
            credentialId: credential.id,
            authenticatorData: credential.response.authenticatorData,
            clientDataJSON: credential.response.clientDataJSON,
            signature: credential.response.signature,
            userHandle: credential.response.userHandle ?? null,
          },
        }), flow);
      } catch (cause) {
        result = await settle(config, flow, prepared.step, prepared.operationId, cause);
      }
      if (result.signature) signatures.push(result.signature);
      config.onStep?.({ ...view, phase: 'confirmed', signature: result.signature });
      const next = result.next;
      if (next === null) return Object.freeze({ signatures: Object.freeze(signatures) });
      config.onStep?.({
        step: next, summary: '', statement: null, stepsRemaining: null, details: null, signature: null, phase: 'preparing',
      });
    }
    throw new ConnectError('account_flow_too_long');
  } finally {
    approvalInProgress = false;
  }
}

/** Read the signed-in owner's Account, or `null` when none is open yet. */
export async function getAccount(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<DexterAccount | null> {
  return accountFrom(await call(config.identity, 'GET', '/me', undefined, false, config.signal));
}

/**
 * Read the Account together with what the owner should see around it: the
 * chain in use and the passkey that owns, or is about to own, the Account.
 * Fields the API does not send come back as `null`.
 */
export async function getAccountOverview(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<AccountOverview> {
  const value = await call(config.identity, 'GET', '/me', undefined, false, config.signal);
  const account = accountFrom(value);
  const body = value as Record<string, unknown>;
  const network = body.network === 'mainnet' ? 'mainnet' : text(body.network, 40) ? 'test' : null;
  const raw = body.passkey;
  const created = record(raw) && text(raw.createdAt, 40) && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : null;
  const passkey = record(raw) ? Object.freeze({ name: text(raw.name, 80) ? raw.name : null, createdAt: created }) : null;
  const pending = body.unsettled;
  const unsettled = record(pending) && text(pending.operationId) && (pending.flow === 'setup' || pending.flow === 'send') &&
    text(pending.step, 80)
    ? Object.freeze({ operationId: pending.operationId, flow: pending.flow, step: pending.step }) : null;
  return Object.freeze({ account, network, passkey, unsettled });
}

/** Read where one operation stands. See `AccountOperationUnsettledError`. */
export async function getAccountOperation(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly operationId: string;
}): Promise<AccountOperationState> {
  if (!text(config.operationId) || !/^[A-Za-z0-9_-]+$/.test(config.operationId)) throw new ConnectError('invalid_account_operation');
  const value = await call(config.identity, 'GET', `/operations/${config.operationId}`, undefined, false, config.signal);
  const statuses: readonly string[] = ['prepared', 'sending', 'confirmed', 'failed', 'expired'];
  if (!record(value) || value.operationId !== config.operationId || (value.flow !== 'setup' && value.flow !== 'send') ||
      !text(value.step, 80) || typeof value.status !== 'string' || !statuses.includes(value.status) ||
      (value.signature !== null && value.signature !== undefined && !text(value.signature)) ||
      (value.next !== null && value.next !== undefined && !text(value.next, 80)) ||
      (value.status === 'confirmed' && value.flow === 'send' && !text(value.signature))) malformed();
  return Object.freeze({
    operationId: value.operationId, flow: value.flow, step: value.step, status: value.status as AccountOperationStatus,
    signature: (value.signature as string | null | undefined) ?? null, next: (value.next as string | null | undefined) ?? null,
  });
}

/** Read the Account wallet's balances. Amounts are smallest-unit strings. */
export async function getAccountBalances(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<AccountBalances> {
  const value = await call(config.identity, 'GET', '/balances', undefined, false, config.signal);
  if (!record(value) || !address(value.wallet) || !record(value.sol) || !units(value.sol.lamports) ||
      !Array.isArray(value.tokens) || typeof value.slot !== 'number' || typeof value.commitment !== 'string') malformed();
  const tokens = value.tokens.map((token: unknown) => {
    if (!record(token) || !address(token.mint) || !units(token.amount) ||
        typeof token.decimals !== 'number' || !Number.isInteger(token.decimals) ||
        token.decimals < 0 || token.decimals > 18 ||
        (token.symbol !== null && token.symbol !== undefined && !text(token.symbol, 20))) malformed();
    return Object.freeze({
      mint: token.mint, symbol: (token.symbol as string | null | undefined) ?? null,
      decimals: token.decimals, amount: token.amount,
    });
  });
  return Object.freeze({
    wallet: value.wallet, sol: Object.freeze({ lamports: value.sol.lamports }),
    tokens: Object.freeze(tokens), slot: value.slot, commitment: value.commitment,
  });
}

/**
 * Open the owner's Account, or finish opening it. Each step the API asks for
 * is one passkey approval; the API decides how many there are. Resolves with
 * the Account once it is ready. Safe to call again after an interruption.
 */
export async function openAccount(config: AccountOperationConfig): Promise<DexterAccount> {
  const existing = await getAccount(config);
  if (existing?.status === 'ready' || existing?.status === 'held') return existing;
  config.onStep?.({
    step: existing?.nextStep ?? 'create-account', summary: '', statement: null, stepsRemaining: null, details: null,
    signature: null, phase: 'preparing',
  });
  await runFlow(config, 'setup', {});
  const account = await getAccount(config);
  if (!account) malformed();
  return account;
}

/**
 * Send from the Account wallet. The owner approves one exact amount and
 * recipient (`approve-send`). The first send of a token is preceded by its
 * one-time setup (`prepare-token`), which is its own approval.
 */
export async function sendFromAccount(config: AccountOperationConfig & {
  readonly send: AccountSendRequest;
}): Promise<AccountFlowResult> {
  const { send } = config;
  if (!record(send) || !(send.mint === 'SOL' || address(send.mint)) || !units(send.amount) ||
      send.amount === '0' || !address(send.to)) {
    throw new ConnectError('invalid_account_send');
  }
  const request = { mint: send.mint, amount: send.amount, to: send.to };
  return runFlow(config, 'send', request, (step, details) => {
    // The owner is about to approve what the API prepared. It must be what was asked:
    // the same token for its one-time setup, and the exact amount and recipient for the send.
    const sameToken = details !== null && details.mint === request.mint;
    if (step === 'prepare-token' ? !sameToken || details.amount !== null || details.to !== null
      : !sameToken || details.amount !== request.amount || details.to !== request.to) {
      throw new ConnectError('account_operation_mismatch');
    }
  });
}

/** Turn a smallest-unit amount into a plain decimal string, without rounding. */
export function formatAccountAmount(amount: string, decimals: number): string {
  if (!units(amount) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new ConnectError('invalid_account_amount');
  }
  if (decimals === 0) return amount;
  const padded = amount.padStart(decimals + 1, '0');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? `${padded.slice(0, -decimals)}.${fraction}` : padded.slice(0, -decimals);
}

/** Turn what a person typed ("2.5") into a smallest-unit string, or `null` if it is not an amount. */
export function parseAccountAmount(input: string, decimals: number): string | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const match = /^([0-9]{0,20})(?:\.([0-9]*))?$/.exec(typeof input === 'string' ? input.trim() : '');
  if (!match || (match[1] === '' && !match[2])) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > decimals) return null;
  const value = BigInt(`${match[1] || '0'}${fraction.padEnd(decimals, '0')}`);
  return value > 0n && value < (1n << 64n) ? value.toString() : null;
}
