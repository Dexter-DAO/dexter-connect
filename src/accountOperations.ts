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
  readonly flow: AccountFlowName;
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
  /** The token's own name from its on-chain metadata, as the kit read it; `null` when it has none. */
  readonly name: string | null;
  /** On Jupiter's verified list or Dexter's listed tokens. Only then may a page tick the name. */
  readonly verified: boolean;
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
  /** The token's own name from its on-chain metadata, as the kit read it; `null` when it has none. */
  readonly name: string | null;
  /** On Jupiter's verified list or Dexter's listed tokens. Only then may a page tick the name. */
  readonly verified: boolean;
  readonly decimals: number;
  readonly amount: string | null;
  readonly to: string | null;
}

export type AccountStepPhase = 'preparing' | 'ready' | 'passkey' | 'sending' | 'confirmed';

/** The operations an Account approval belongs to. */
export type AccountFlowName = 'setup' | 'send' | 'connection' | 'tab';

/** An amount in a token's smallest unit, with what it takes to show it. */
export interface AccountAmount {
  readonly amount: string;
  readonly mint: string;
  readonly decimals: number;
  readonly symbol: string | null;
  /** The token's own name from its on-chain metadata, as the kit read it; `null` when it has none. */
  readonly name: string | null;
  /** On Jupiter's verified list or Dexter's listed tokens. Only then may a page tick the name. */
  readonly verified: boolean;
}

/**
 * What an agent connection may spend. The API proposes starting figures; the
 * owner may change them before approving, with no maximum.
 */
export interface AccountConnectionLimits {
  readonly perPayment: AccountAmount;
  /** What the chain enforces beyond each payment: a total, or an amount that refills each period. */
  readonly budget: AccountConnectionBudget;
  /** `null`: until the owner stops it. */
  readonly endsAt: string | null;
}

/**
 * `total`: up to this much in all; when it is used, the owner is asked to
 * approve more. `refilling`: up to `amount` each `periodSeconds`. Pages word
 * them differently, and never show a period for a total. `remaining` is the
 * chain's read, `null` before there is a connection.
 */
export type AccountConnectionBudget =
  | { readonly kind: 'total'; readonly total: AccountAmount; readonly remaining: AccountAmount | null }
  | { readonly kind: 'refilling'; readonly periodSeconds: number; readonly amount: AccountAmount;
      readonly remaining: AccountAmount | null; readonly refillsAt: string | null };

/** The budget's ceiling: the total, or the amount each period. */
export const budgetCeiling = (budget: AccountConnectionBudget): AccountAmount =>
  budget.kind === 'total' ? budget.total : budget.amount;

/**
 * The app asking, known by the host it returns to. `name` is set only when
 * Dexter has verified that host; an app's own claim about its name never shows.
 */
export interface AccountConnectionClient {
  readonly host: string;
  readonly verified: boolean;
  readonly name: string | null;
  readonly kind: 'chatgpt' | 'claude' | 'other';
}

/** What a connection approval or stop is about, as the API prepared it. */
export interface AccountConnectionDetails {
  readonly connectionId: string;
  readonly limits: AccountConnectionLimits | null;
  readonly payee: { readonly name: string | null; readonly address: string } | null;
  readonly client: AccountConnectionClient | null;
  readonly state: 'pending' | 'active' | 'stopped' | 'revoked' | null;
}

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
  /** Set for a connection's approval or stop. */
  readonly connection: AccountConnectionDetails | null;
  /** Set for closing a Tab. */
  readonly tab: AccountTabCloseDetails | null;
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
  /** The last step's own answer, for flows that return more than a signature. */
  readonly outcome: Readonly<Record<string, string>>;
}

/**
 * Where one operation stands, from the API's own record and the chain.
 * `failed` means none of its transactions landed or can still land;
 * `sending` means that is not known yet.
 */
export type AccountOperationStatus = 'prepared' | 'sending' | 'confirmed' | 'failed' | 'expired';

export interface AccountOperationState {
  readonly operationId: string;
  readonly flow: AccountFlowName;
  readonly step: string;
  readonly status: AccountOperationStatus;
  readonly signature: string | null;
  readonly next: string | null;
  /** A connection's id, state or redirect, when the operation's answer carries them. */
  readonly outcome: Readonly<Record<string, string>>;
}

/**
 * An approved step whose outcome is not known: the reply was lost, slow, or
 * the API could not say. Its transaction may still land, so the page must not
 * say nothing was sent, and must not offer the same send again until
 * `getAccountOperation` settles it.
 */
export class AccountOperationUnsettledError extends ConnectError {
  readonly operationId: string;
  readonly flow: AccountFlowName;
  readonly step: string;
  constructor(operationId: string, flow: AccountFlowName, step: string) {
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
  readonly connection: AccountConnectionDetails | null;
  readonly tab: AccountTabCloseDetails | null;
  readonly publicKey: {
    readonly challenge: string;
    readonly rpId: typeof DEXTER_RP_ID;
    readonly allowCredentials: readonly [{ readonly type: 'public-key'; readonly id: string }];
    readonly userVerification: 'required';
    readonly timeout: number;
  };
}

type Flow = AccountFlowName;

/** Where one flow's prepare and complete live under /api/account/v1. */
interface FlowRoute {
  readonly flow: Flow;
  readonly prepare: string;
  readonly complete: string;
}
const SETUP_ROUTE: FlowRoute = { flow: 'setup', prepare: '/setup/prepare', complete: '/setup/complete' };
const SEND_ROUTE: FlowRoute = { flow: 'send', prepare: '/send/prepare', complete: '/send/complete' };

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

function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new ConnectError('user_cancelled'));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new ConnectError('user_cancelled'));
    signal.addEventListener('abort', stop, { once: true });
    promise.then(value => { signal.removeEventListener('abort', stop); resolve(value); },
      cause => { signal.removeEventListener('abort', stop); reject(cause); });
  });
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
    mint: value.mint as string, symbol: (value.symbol as string | null | undefined) ?? null, ...namingFrom(value),
    decimals: value.decimals, amount: (value.amount as string | null | undefined) ?? null,
    to: (value.to as string | null | undefined) ?? null,
  });
}

const isFlowName = (value: unknown): value is AccountFlowName =>
  value === 'setup' || value === 'send' || value === 'connection' || value === 'tab';

const connectionKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** A token's name and whether Dexter vouches for it. Missing fields read as unverified. */
function namingFrom(value: Record<string, unknown>): { name: string | null; verified: boolean } {
  return { name: text(value.name, 64) ? value.name.trim() || null : null, verified: value.verified === true };
}

/**
 * How a page names a token, per CREDIT SEAT 2's ruling: a verified token by
 * its name (the page adds a tick); otherwise the name, or "an unnamed token",
 * which the page marks unverified. The mint is never part of the sentence.
 */
export function tokenLabel(token: { readonly name: string | null; readonly symbol: string | null; readonly verified: boolean }):
  { readonly text: string; readonly verified: boolean } {
  const name = token.name ?? token.symbol;
  return { text: name ?? 'an unnamed token', verified: token.verified && name !== null };
}

function amountFrom(value: unknown): AccountAmount {
  if (!record(value) || !units(value.amount) || !address(value.mint) || typeof value.decimals !== 'number' ||
      !Number.isInteger(value.decimals) || value.decimals < 0 || value.decimals > 18 ||
      (value.symbol !== null && value.symbol !== undefined && !text(value.symbol, 20))) malformed();
  return Object.freeze({ amount: value.amount, mint: value.mint, decimals: value.decimals,
    symbol: (value.symbol as string | null | undefined) ?? null, ...namingFrom(value) });
}

function limitsFrom(value: unknown): AccountConnectionLimits {
  if (!record(value)) malformed();
  const endsAt = value.endsAt === null || value.endsAt === undefined ? null : time(value.endsAt);
  if (endsAt === null && value.endsAt !== null && value.endsAt !== undefined) malformed();
  const perPayment = amountFrom(value.perPayment);
  const budget = budgetFrom(value.budget);
  if (budgetCeiling(budget).mint !== perPayment.mint) malformed();
  return Object.freeze({ perPayment, budget, endsAt });
}

function budgetFrom(value: unknown): AccountConnectionBudget {
  if (!record(value)) malformed();
  const remaining = value.remaining === null || value.remaining === undefined ? null : amountFrom(value.remaining);
  if (value.kind === 'total') {
    const total = amountFrom(value.total);
    if (remaining && remaining.mint !== total.mint) malformed();
    return Object.freeze({ kind: 'total' as const, total, remaining });
  }
  if (value.kind === 'refilling') {
    if (typeof value.periodSeconds !== 'number' || !Number.isInteger(value.periodSeconds) || value.periodSeconds < 60) malformed();
    const amount = amountFrom(value.amount);
    if (remaining && remaining.mint !== amount.mint) malformed();
    const refillsAt = value.refillsAt === null || value.refillsAt === undefined ? null : time(value.refillsAt);
    return Object.freeze({ kind: 'refilling' as const, periodSeconds: value.periodSeconds, amount, remaining, refillsAt });
  }
  return malformed();
}

const time = (value: unknown) => text(value, 40) && !Number.isNaN(Date.parse(value as string)) ? value as string : null;

const hostName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/i.test(value) && value.includes('.');

function clientFrom(value: unknown): AccountConnectionClient {
  if (!record(value) || !hostName(value.host) || typeof value.verified !== 'boolean') malformed();
  const verified = value.verified;
  // An unverified host's claimed name is dropped here, so no page can show it.
  const name = verified && text(value.name, 80) ? value.name : null;
  const host = value.host.toLowerCase();
  const kind = !verified ? 'other' : value.kind === 'chatgpt' || value.kind === 'claude' ? value.kind
    : host === 'chatgpt.com' || host === 'chat.openai.com' ? 'chatgpt' : host === 'claude.ai' || host === 'claude.com' ? 'claude' : 'other';
  return Object.freeze({ host, verified, name, kind });
}

/** How a page names the app: the verified name, or else the host itself. */
export function connectionClientLabel(client: AccountConnectionClient): string {
  return client.verified && client.name ? client.name : client.host;
}

function payeeFrom(value: unknown): AccountConnectionDetails['payee'] {
  if (value === null || value === undefined) return null;
  if (!record(value) || !address(value.address) || (value.name !== null && value.name !== undefined && !text(value.name, 80))) malformed();
  return Object.freeze({ name: (value.name as string | null | undefined) ?? null, address: value.address });
}

const CONNECTION_STATES = ['pending', 'active', 'stopped', 'revoked'] as const;
const connectionState = (value: unknown) =>
  (CONNECTION_STATES as readonly unknown[]).includes(value) ? value as AccountConnectionDetails['state'] : null;

function connectionDetailsFrom(value: unknown): AccountConnectionDetails {
  if (!record(value) || !connectionKey(value.connectionId)) malformed();
  return Object.freeze({
    connectionId: value.connectionId,
    limits: value.limits === undefined || value.limits === null ? null : limitsFrom(value.limits),
    payee: payeeFrom(value.payee),
    client: value.client === undefined || value.client === null ? null : clientFrom(value.client),
    state: connectionState(value.state),
  });
}

/** `null` when the API says the flow has nothing left to approve. */
function preparedFrom(value: unknown, identity: AccountIdentityResult, flow: Flow): PreparedStep | null {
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
    details: flow === 'connection' || flow === 'tab' ? null : detailsFrom(value.details),
    connection: flow === 'connection' ? connectionDetailsFrom(value.details) : null,
    tab: flow === 'tab' ? tabCloseFrom(value.details) : null,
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

async function prepare(config: AccountOperationConfig, route: FlowRoute, body: unknown): Promise<PreparedStep | null> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return preparedFrom(await call(config.identity, 'POST', route.prepare, body, false, config.signal),
        config.identity, route.flow);
    } catch (cause) {
      if (!(cause instanceof ConnectError) || cause.code !== 'chain_not_ready' || attempt >= NOT_READY_RETRIES) throw cause;
      cancelled(config.signal);
    }
  }
}

// Once the assertion is on its way the step may land, so nothing here listens
// to the caller's abort signal: leaving the page must not turn an unknown
// outcome into a reported failure.
async function complete(config: AccountOperationConfig, route: FlowRoute, body: unknown): Promise<unknown> {
  try {
    return await call(config.identity, 'POST', route.complete, body, true);
  } catch (cause) {
    if (!(cause instanceof ConnectError) || cause.code !== 'account_operation_uncertain') throw cause;
    // The API stores each operation's result and answers a repeat with the
    // first result, so asking once more cannot send the transaction twice.
    return call(config.identity, 'POST', route.complete, body, true);
  }
}

/**
 * A setup step can be confirmed with no signature: with lazy opening its
 * approval is checked and held, and nothing is sent until the first money.
 * A send always carries the signature of what it sent.
 */
type Confirmed = { signature: string | null; next: string | null; outcome: Readonly<Record<string, string>> };

/** The string fields a step's answer carries beyond its signature (a connection's id, state or redirect). */
function outcomeFrom(value: Record<string, unknown>): Readonly<Record<string, string>> {
  const outcome: Record<string, string> = {};
  for (const key of ['connectionId', 'state', 'redirectUrl', 'tabId', 'closeAt'] as const) {
    if (text(value[key], 2048)) outcome[key] = value[key] as string;
  }
  return Object.freeze(outcome);
}

function confirmedFrom(value: unknown, flow: Flow): Confirmed {
  if (!record(value) || value.status !== 'confirmed') malformed();
  const held = flow === 'setup' && (value.signature === null || value.signature === undefined);
  if (!held && !text(value.signature)) malformed();
  if (value.next !== null && value.next !== undefined && !text(value.next, 80)) malformed();
  return { signature: held ? null : value.signature as string, next: (value.next as string | null | undefined) ?? null,
    outcome: outcomeFrom(value) };
}

const STILL_SENDING_WAIT_MS = 90_000;
const STILL_SENDING_EVERY_MS = 1_500;

/**
 * A connection's `complete` may answer `sending` when the step is on its way
 * but not yet read back (a grant waits for the chain before its redirect).
 * Follow the operation's record until it settles, for a bounded time; past
 * that the step stays unsettled, the same as a lost reply.
 */
async function landed(config: AccountOperationConfig, flow: Flow, step: string, operationId: string,
  value: unknown): Promise<Confirmed> {
  // A send that answers `sending` stays unsettled at once: its page says so and offers Check again.
  if ((flow !== 'connection' && flow !== 'tab') || !record(value) || value.status !== 'sending') return confirmedFrom(value, flow);
  const until = Date.now() + STILL_SENDING_WAIT_MS;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, STILL_SENDING_EVERY_MS));
    let state: AccountOperationState;
    try { state = await getAccountOperation({ identity: config.identity, operationId }); }
    catch { continue; }
    if (state.status === 'confirmed' && state.signature) {
      return { signature: state.signature, next: state.next, outcome: state.outcome };
    }
    if (state.status === 'failed' || state.status === 'expired') throw new ConnectError('account_operation_failed');
  }
  throw new AccountOperationUnsettledError(operationId, flow, step);
}

/**
 * `complete` failed after the assertion went out. Only the API's record can
 * say whether the step landed: a confirmed step carries on, a failed or
 * never-claimed one is a real failure, anything else stays unsettled.
 */
async function settle(config: AccountOperationConfig, flow: Flow, step: string, operationId: string,
  cause: unknown): Promise<Confirmed> {
  let state: AccountOperationState;
  try { state = await getAccountOperation({ identity: config.identity, operationId }); }
  catch { throw new AccountOperationUnsettledError(operationId, flow, step); }
  if (state.status === 'confirmed' && (state.signature || flow === 'setup')) {
    return { signature: state.signature, next: state.next, outcome: state.outcome };
  }
  if (state.status === 'failed' || state.status === 'prepared' || state.status === 'expired') {
    throw cause instanceof ConnectError && cause.code !== 'account_operation_uncertain'
      ? cause : new ConnectError('account_operation_failed');
  }
  throw new AccountOperationUnsettledError(operationId, flow, step);
}

async function runFlow(config: AccountOperationConfig, route: FlowRoute, body: unknown,
  check?: (step: string, prepared: { details: AccountOperationDetails | null; connection: AccountConnectionDetails | null; tab: AccountTabCloseDetails | null }) => void,
): Promise<AccountFlowResult> {
  const { flow } = route;
  assertApprovalContext();
  if (approvalInProgress) throw new ConnectError('account_operation_in_progress');
  approvalInProgress = true;
  const signatures: string[] = [];
  try {
    for (let count = 0; count < MAX_STEPS; count += 1) {
      cancelled(config.signal);
      const prepared = await prepare(config, route, body);
      if (prepared === null) return Object.freeze({ signatures: Object.freeze(signatures), outcome: Object.freeze({}) });
      check?.(prepared.step, { details: prepared.details, connection: prepared.connection, tab: prepared.tab });
      const view = {
        step: prepared.step, summary: prepared.summary, statement: prepared.statement,
        stepsRemaining: prepared.stepsRemaining,
        details: prepared.details, connection: prepared.connection, tab: prepared.tab, signature: null,
      };
      if (config.confirmStep) {
        config.onStep?.({ ...view, phase: 'ready' });
        // Waiting for the person's tap ends when the page lets go, so the next approval isn't locked out.
        try { await untilAborted(config.confirmStep({ ...view, phase: 'ready' }), config.signal); }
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
      let result: Confirmed;
      try {
        result = await landed(config, flow, prepared.step, prepared.operationId, await complete(config, route, {
          operationId: prepared.operationId,
          assertion: {
            credentialId: credential.id,
            authenticatorData: credential.response.authenticatorData,
            clientDataJSON: credential.response.clientDataJSON,
            signature: credential.response.signature,
            userHandle: credential.response.userHandle ?? null,
          },
        }));
      } catch (cause) {
        result = await settle(config, flow, prepared.step, prepared.operationId, cause);
      }
      if (result.signature) signatures.push(result.signature);
      config.onStep?.({ ...view, phase: 'confirmed', signature: result.signature });
      const next = result.next;
      if (next === null) return Object.freeze({ signatures: Object.freeze(signatures), outcome: result.outcome });
      config.onStep?.({
        step: next, summary: '', statement: null, stepsRemaining: null, details: null, connection: null, tab: null,
        signature: null, phase: 'preparing',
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
  const unsettled = record(pending) && text(pending.operationId) && isFlowName(pending.flow) &&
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
  if (!record(value) || value.operationId !== config.operationId || !isFlowName(value.flow) ||
      !text(value.step, 80) || typeof value.status !== 'string' || !statuses.includes(value.status) ||
      (value.signature !== null && value.signature !== undefined && !text(value.signature)) ||
      (value.next !== null && value.next !== undefined && !text(value.next, 80)) ||
      (value.status === 'confirmed' && value.flow !== 'setup' && !text(value.signature))) malformed();
  return Object.freeze({
    operationId: value.operationId, flow: value.flow, step: value.step, status: value.status as AccountOperationStatus,
    signature: (value.signature as string | null | undefined) ?? null, next: (value.next as string | null | undefined) ?? null,
    outcome: outcomeFrom(value),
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
      mint: token.mint, symbol: (token.symbol as string | null | undefined) ?? null, ...namingFrom(token),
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
    step: existing?.nextStep ?? 'create-account', summary: '', statement: null, stepsRemaining: null, details: null, connection: null, tab: null,
    signature: null, phase: 'preparing',
  });
  await runFlow(config, SETUP_ROUTE, {});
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
  return runFlow(config, SEND_ROUTE, request, (step, { details }) => {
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

// ---- Agent connections ----------------------------------------------------
// An agent (ChatGPT, Claude, …) asks through OAuth to pay on the owner's behalf.
// The owner reviews the request, approves one exact spending permission with
// their passkey, and can stop it later. The API holds the figures; pages only
// show what it returns, and every approval runs through the same step as setup
// and send.

/** An OAuth request for an agent connection, as the owner reviews it. */
export interface AccountConnectionReview {
  readonly requestId: string;
  /** `client.host` is where the person goes back to after approving. */
  readonly client: AccountConnectionClient;
  readonly scope: string;
  /** The starting figures. The owner may change them; see grantConnection. */
  readonly limits: AccountConnectionLimits;
  readonly payee: AccountConnectionDetails['payee'];
  readonly expiresAt: string | null;
}

/** An agent connection on the owner's Account. */
export interface AccountConnection {
  readonly connectionId: string;
  readonly client: AccountConnectionClient;
  readonly limits: AccountConnectionLimits;
  /**
   * `pending`: an approval that did not finish (stop it to abandon it); `stopped`: Dexter's servers no
   * longer sign for it; `revoked`: the permission is gone on chain.
   */
  readonly state: 'pending' | 'active' | 'stopped' | 'revoked';
  readonly createdAt: string | null;
  readonly stoppedAt: string | null;
  readonly revokedAt: string | null;
}


function connectionFrom(value: unknown): AccountConnection {
  if (!record(value) || !connectionKey(value.connectionId)) malformed();
  const state = connectionState(value.state);
  if (state === null) malformed();
  return Object.freeze({
    connectionId: value.connectionId, client: clientFrom(value.client), limits: limitsFrom(value.limits),
    state, createdAt: time(value.createdAt), stoppedAt: time(value.stoppedAt), revokedAt: time(value.revokedAt),
  });
}

/** Read an agent's OAuth request so the owner can review it before approving. */
export async function getConnectionRequest(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly requestId: string;
}): Promise<AccountConnectionReview> {
  if (!connectionKey(config.requestId)) throw new ConnectError('invalid_connection_request');
  const value = await call(config.identity, 'GET', `/connections/requests/${config.requestId}`, undefined, false, config.signal);
  if (!record(value) || value.requestId !== config.requestId || !text(value.scope, 80)) malformed();
  return Object.freeze({
    requestId: value.requestId, client: clientFrom(value.client),
    scope: value.scope, limits: limitsFrom(value.limits), payee: payeeFrom(value.payee), expiresAt: time(value.expiresAt),
  });
}

/** List the owner's agent connections. */
export async function listConnections(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<readonly AccountConnection[]> {
  const value = await call(config.identity, 'GET', '/connections', undefined, false, config.signal);
  if (!record(value) || !Array.isArray(value.connections)) malformed();
  return Object.freeze(value.connections.map(connectionFrom));
}

/** Read one of the owner's agent connections. */
export async function getConnection(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly connectionId: string;
}): Promise<AccountConnection> {
  if (!connectionKey(config.connectionId)) throw new ConnectError('invalid_connection');
  const value = connectionFrom(await call(config.identity, 'GET', `/connections/${config.connectionId}`, undefined, false, config.signal));
  if (value.connectionId !== config.connectionId) malformed();
  return value;
}

/** The limits the owner approves: amounts in the request's smallest units, and an end or none. */
export interface AccountConnectionTerms {
  readonly perPayment: string;
  /** The budget's ceiling (its total, or its amount each period); the API decides the kind. */
  readonly budget: string;
  /** `null`: until the owner stops it. */
  readonly endsAt: string | null;
}

function termsFrom(terms: AccountConnectionTerms): AccountConnectionTerms {
  if (!record(terms) || !units(terms.perPayment) || !units(terms.budget) ||
      BigInt(terms.perPayment) <= 0n || BigInt(terms.budget) <= 0n ||
      BigInt(terms.perPayment) > BigInt(terms.budget)) {
    throw new ConnectError('invalid_connection_limits');
  }
  let endsAt: string | null = null;
  if (terms.endsAt !== null) {
    const at = typeof terms.endsAt === 'string' ? Date.parse(terms.endsAt) : Number.NaN;
    if (Number.isNaN(at) || at <= Date.now()) throw new ConnectError('invalid_connection_limits');
    // The chain keeps whole seconds.
    endsAt = new Date(Math.floor(at / 1000) * 1000).toISOString();
  }
  return Object.freeze({ perPayment: terms.perPayment, budget: terms.budget, endsAt });
}

const sameEnd = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

/**
 * Approve an agent's spending permission with the owner's passkey, at the
 * limits the owner chose (the request's starting figures when `terms` is
 * left out). Resolves with the new connection and the address to return the
 * person to, which must be on the host the reviewed request named.
 */
export async function grantConnection(config: AccountOperationConfig & {
  readonly request: Pick<AccountConnectionReview, 'requestId' | 'client' | 'limits'>;
  readonly terms?: AccountConnectionTerms;
}): Promise<AccountFlowResult & { readonly connectionId: string; readonly redirectUrl: string }> {
  const { request } = config;
  if (!record(request) || !connectionKey(request.requestId) || !record(request.client) || !hostName(request.client.host) ||
      !record(request.limits)) {
    throw new ConnectError('invalid_connection_request');
  }
  const mint = request.limits.perPayment.mint;
  const terms = termsFrom(config.terms ?? {
    perPayment: request.limits.perPayment.amount, budget: budgetCeiling(request.limits.budget).amount, endsAt: request.limits.endsAt,
  });
  let promised: string | null = null;
  const result = await runFlow(config,
    { flow: 'connection', prepare: '/connections/grant/prepare', complete: '/connections/grant/complete' },
    { requestId: request.requestId, limits: {
      perPayment: { amount: terms.perPayment }, budget: { amount: terms.budget }, endsAt: terms.endsAt,
    } },
    (step, { connection }) => {
      // The owner approves a permission for this request's connection, never a stop or another connection.
      if (step !== 'grant-permission' || connection === null || (promised !== null && connection.connectionId !== promised)) {
        throw new ConnectError('account_operation_mismatch');
      }
      // And exactly the limits they chose, in the request's token, before any passkey prompt.
      const limits = connection.limits;
      if (limits === null || limits.perPayment.mint !== mint || budgetCeiling(limits.budget).mint !== mint ||
          limits.budget.kind !== request.limits.budget.kind ||
          limits.perPayment.amount !== terms.perPayment || budgetCeiling(limits.budget).amount !== terms.budget ||
          !sameEnd(limits.endsAt, terms.endsAt)) {
        throw new ConnectError('account_operation_mismatch');
      }
      promised = connection.connectionId;
    });
  const connectionId = result.outcome.connectionId;
  const redirectUrl = result.outcome.redirectUrl;
  if (!connectionKey(connectionId) || (promised !== null && connectionId !== promised) || !text(redirectUrl, 2048)) malformed();
  let target: URL;
  try { target = new URL(redirectUrl); } catch { throw new ConnectError('connection_redirect_refused'); }
  // The agent's code goes only back to the host the owner reviewed.
  if (target.protocol !== 'https:' || target.host.toLowerCase() !== request.client.host.toLowerCase()) {
    throw new ConnectError('connection_redirect_refused');
  }
  return Object.freeze({ ...result, connectionId, redirectUrl: target.toString() });
}

/**
 * Stop an agent connection. Dexter's servers stop signing for it when the stop
 * is prepared; the owner's passkey then revokes the permission on chain.
 */
export async function revokeConnection(config: AccountOperationConfig & {
  readonly connectionId: string;
}): Promise<AccountFlowResult & { readonly state: 'revoked' }> {
  const { connectionId } = config;
  if (!connectionKey(connectionId)) throw new ConnectError('invalid_connection');
  const result = await runFlow(config,
    { flow: 'connection', prepare: `/connections/${connectionId}/revoke/prepare`, complete: '/connections/revoke/complete' },
    {},
    (step, { connection }) => {
      if (step !== 'revoke-permission' || connection?.connectionId !== connectionId) {
        throw new ConnectError('account_operation_mismatch');
      }
    });
  if (result.outcome.connectionId !== connectionId || result.outcome.state !== 'revoked') malformed();
  return Object.freeze({ ...result, state: 'revoked' as const });
}

// ---- Needs approval -------------------------------------------------------
// An agent that goes over a limit is never at a dead end: the API holds the
// payment and gives the agent a link for the owner, where one passkey approves
// that payment or raises the 30-day budget.

/** A payment an agent asked for that its limits don't cover. */
export interface AccountConnectionApproval {
  readonly approvalId: string;
  readonly connectionId: string;
  /** `payment`: this one payment is over the per-payment limit; `budget`: it would go past the budget. */
  readonly kind: 'payment' | 'budget';
  readonly amount: AccountAmount;
  readonly payee: { readonly host: string | null; readonly name: string | null; readonly address: string } | null;
  /** For `budget`: the budget ceiling the API proposes so this payment fits. */
  readonly newBudget: AccountAmount | null;
  readonly expiresAt: string | null;
  readonly state: 'waiting' | 'approved' | 'declined' | 'expired';
}

const APPROVAL_STATES = ['waiting', 'approved', 'declined', 'expired'] as const;

function approvalFrom(value: unknown, connectionId: string, approvalId: string): AccountConnectionApproval {
  if (!record(value) || value.approvalId !== approvalId || (value.connectionId !== undefined && value.connectionId !== connectionId) ||
      (value.kind !== 'payment' && value.kind !== 'budget') ||
      !(APPROVAL_STATES as readonly unknown[]).includes(value.state)) malformed();
  let payee: AccountConnectionApproval['payee'] = null;
  if (value.payee !== null && value.payee !== undefined) {
    const p = value.payee;
    if (!record(p) || !address(p.address) || (p.host !== null && p.host !== undefined && !hostName(p.host)) ||
        (p.name !== null && p.name !== undefined && !text(p.name, 80))) malformed();
    payee = Object.freeze({ host: p.host ? (p.host as string).toLowerCase() : null,
      name: (p.name as string | null | undefined) ?? null, address: p.address });
  }
  const amount = amountFrom(value.amount);
  const newBudget = value.newBudget === null || value.newBudget === undefined ? null : amountFrom(value.newBudget);
  if (newBudget !== null && newBudget.mint !== amount.mint) malformed();
  return Object.freeze({
    approvalId, connectionId, kind: value.kind, amount, payee, newBudget,
    expiresAt: time(value.expiresAt), state: value.state as AccountConnectionApproval['state'],
  });
}

/** Read a payment waiting for the owner's approval. */
export async function getConnectionApproval(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly connectionId: string;
  readonly approvalId: string;
}): Promise<AccountConnectionApproval> {
  const { connectionId, approvalId } = config;
  if (!connectionKey(connectionId) || !connectionKey(approvalId)) throw new ConnectError('invalid_connection_approval');
  return approvalFrom(await call(config.identity, 'GET', `/connections/${connectionId}/approvals/${approvalId}`,
    undefined, false, config.signal), connectionId, approvalId);
}

/**
 * Approve a waiting payment with the owner's passkey. For a `budget` approval,
 * `budget` (smallest units) sets the new ceiling (a new total, or a new amount
 * each period); left out, the API's proposed budget applies.
 */
export async function approveConnectionPayment(config: AccountOperationConfig & {
  readonly connectionId: string;
  readonly approvalId: string;
  readonly budget?: string;
}): Promise<AccountFlowResult & { readonly approvalId: string }> {
  const { connectionId, approvalId, budget } = config;
  if (!connectionKey(connectionId) || !connectionKey(approvalId)) throw new ConnectError('invalid_connection_approval');
  if (budget !== undefined && (!units(budget) || BigInt(budget) <= 0n)) throw new ConnectError('invalid_connection_limits');
  const result = await runFlow(config,
    { flow: 'connection', prepare: `/connections/${connectionId}/approvals/${approvalId}/prepare`,
      complete: '/connections/approvals/complete' },
    budget === undefined ? { decision: 'approve' } : { decision: 'approve', budget: { amount: budget } },
    (step, { connection }) => {
      if ((step !== 'approve-payment' && step !== 'raise-budget') || connection?.connectionId !== connectionId) {
        throw new ConnectError('account_operation_mismatch');
      }
      // A raised budget must be the one the owner chose.
      if (step === 'raise-budget' && budget !== undefined &&
          (!connection.limits || budgetCeiling(connection.limits.budget).amount !== budget)) {
        throw new ConnectError('account_operation_mismatch');
      }
    });
  if (result.outcome.connectionId !== undefined && result.outcome.connectionId !== connectionId) malformed();
  return Object.freeze({ ...result, approvalId });
}

/** Turn a waiting payment down. The agent is told it was declined. */
export async function declineConnectionPayment(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly connectionId: string;
  readonly approvalId: string;
}): Promise<{ readonly state: 'declined' }> {
  const { connectionId, approvalId } = config;
  if (!connectionKey(connectionId) || !connectionKey(approvalId)) throw new ConnectError('invalid_connection_approval');
  const value = await call(config.identity, 'POST', `/connections/${connectionId}/approvals/${approvalId}/decline`,
    {}, false, config.signal);
  if (!record(value) || value.state !== 'declined') malformed();
  return Object.freeze({ state: 'declined' as const });
}

// ---- Tabs ------------------------------------------------------------------
// The owner's open Tabs with sellers, and closing one. A close takes effect
// after a grace period: until `closeAt` the seller can still bill work already
// done, and the unused part then comes back to the Account.

/** A seller the Account has a Tab with. */
export interface AccountTabSeller {
  readonly host: string | null;
  readonly name: string | null;
  readonly address: string;
}

/** One of the owner's Tabs. */
export interface AccountTab {
  readonly tabId: string;
  readonly seller: AccountTabSeller;
  readonly cap: AccountAmount;
  readonly used: AccountAmount;
  readonly opensAt: string | null;
  readonly endsAt: string | null;
  readonly state: 'open' | 'closing' | 'ended';
  /** Set while closing: when it was asked for, when it takes effect, and what had been billed then. */
  readonly close: { readonly requestedAt: string | null; readonly closeAt: string; readonly billedAtRequest: AccountAmount | null } | null;
  /** Set when an agent connection opened the Tab. */
  readonly connectionId: string | null;
  readonly canClose: boolean;
}

/** What closing a Tab does, as the API prepared it. */
export interface AccountTabCloseDetails {
  readonly tabId: string;
  readonly seller: AccountTabSeller | null;
  readonly used: AccountAmount | null;
  readonly returning: AccountAmount | null;
  readonly closeAt: string | null;
}

const tabKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

function sellerFrom(value: unknown): AccountTabSeller {
  if (!record(value) || !address(value.address) ||
      (value.host !== null && value.host !== undefined && !hostName(value.host)) ||
      (value.name !== null && value.name !== undefined && !text(value.name, 80))) malformed();
  return Object.freeze({ host: value.host ? (value.host as string).toLowerCase() : null,
    name: (value.name as string | null | undefined) ?? null, address: value.address });
}

const optionalAmount = (value: unknown) => value === null || value === undefined ? null : amountFrom(value);

function tabFrom(value: unknown): AccountTab {
  if (!record(value) || !tabKey(value.tabId) || (value.state !== 'open' && value.state !== 'closing' && value.state !== 'ended')) malformed();
  let close: AccountTab['close'] = null;
  if (value.close !== null && value.close !== undefined) {
    const c = value.close;
    const closeAt = record(c) ? time(c.closeAt) : null;
    if (!record(c) || closeAt === null) malformed();
    close = Object.freeze({ requestedAt: time(c.requestedAt), closeAt, billedAtRequest: optionalAmount(c.billedAtRequest) });
  }
  if (value.state === 'closing' && close === null) malformed();
  const cap = amountFrom(value.cap);
  const used = amountFrom(value.used);
  if (cap.mint !== used.mint) malformed();
  return Object.freeze({
    tabId: value.tabId, seller: sellerFrom(value.seller), cap, used,
    opensAt: time(value.opensAt), endsAt: time(value.endsAt), state: value.state as AccountTab['state'], close,
    connectionId: connectionKey(value.connectionId) ? value.connectionId : null,
    canClose: record(value.actions) && value.actions.canClose === true && value.state === 'open',
  });
}

function tabCloseFrom(value: unknown): AccountTabCloseDetails {
  if (!record(value) || !tabKey(value.tabId)) malformed();
  return Object.freeze({
    tabId: value.tabId,
    seller: value.seller === null || value.seller === undefined ? null : sellerFrom(value.seller),
    used: optionalAmount(value.used), returning: optionalAmount(value.returning), closeAt: time(value.closeAt),
  });
}

/** The owner's Tabs: open, closing, and recently ended. */
export async function listTabs(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<readonly AccountTab[]> {
  const value = await call(config.identity, 'GET', '/tabs', undefined, false, config.signal);
  const items = Array.isArray(value) ? value : record(value) && Array.isArray(value.tabs) ? value.tabs : malformed();
  return Object.freeze(items.map(tabFrom));
}

/**
 * Close a Tab with one passkey approval. The close takes effect at `closeAt`:
 * until then the seller can bill work already done, and the unused part then
 * returns to the Account.
 */
export async function closeTab(config: AccountOperationConfig & {
  readonly tabId: string;
}): Promise<AccountFlowResult & { readonly tabId: string; readonly closeAt: string | null; readonly state: 'closing' }> {
  const { tabId } = config;
  if (!tabKey(tabId)) throw new ConnectError('invalid_tab');
  const result = await runFlow(config,
    { flow: 'tab', prepare: `/tabs/${tabId}/close/prepare`, complete: `/tabs/${tabId}/close/complete` },
    {},
    (step, { tab }) => {
      // The owner approves closing this Tab and nothing else.
      if (step !== 'close-tab' || tab?.tabId !== tabId) throw new ConnectError('account_operation_mismatch');
    });
  if (result.outcome.tabId !== undefined && result.outcome.tabId !== tabId) malformed();
  const closeAt = result.outcome.closeAt && !Number.isNaN(Date.parse(result.outcome.closeAt)) ? result.outcome.closeAt : null;
  return Object.freeze({ ...result, tabId, closeAt, state: 'closing' as const });
}
