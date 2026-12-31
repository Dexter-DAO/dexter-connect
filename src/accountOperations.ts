// Dexter Account operations: the one approval step every surface uses.
//
// The API prepares one exact on-chain operation and returns a 32-byte
// challenge. The owner approves it with the passkey their Account session is
// bound to, and the API sends the transaction. This module never talks to a
// chain and never decides how many approvals a flow takes: it follows the
// API's `next` until the API says the flow is finished.

import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import type { AccountIdentityResult } from './accountIdentity';
import { accountNameOccasion, accountNameOccasionsHeard, noteOverviewSessionPasskey } from './accountNameOccasions';
import { base64urlToBytes, bytesToBase64url } from './base64';
import { sessionTransport } from './storageNamespace';
import {
  ceremonyOptions, checkPrfRequest, deliverPrfOutput, takePrfOutput, wipePrfOutput,
  type DexterPrfRequest, type PrfOutputBytes,
} from './prf';
import {
  checkOpenTabRequest, checkQuotedTerms, checkSameTerms, isTimeZone, refuseTabOpenPrf, stepPosition, tabOpeningStepFrom, tabStepMembersFrom,
  tabTransactionFrom, termsFrom as tabTermsFrom,
  type AccountStepKind, type AccountStepMember, type AccountStepMembers, type AccountStepPosition, type OpenTabRaced, type OpenTabRequest,
  type OpenTabTermsJson,
} from './accountTabOpen';
import { forPasskeyHeader, namesAnotherPasskey, namesThisPasskey, stillThisPasskey, whoseAnswer } from './otherPasskey';
import { isAddress } from './base58';
import { deviceKeyFrom, requireDeviceKeyFunction, type DexterDeviceKeyFunction } from './deviceKey';
import { checkOpenerMessage, NATIVE_OPENING_PROGRAMS } from './openerMessage';
import { sdkApprovalFrom, type SdkApproval } from './approvalLines';
import {
  checkTabPrompt, isTabSigning, tabEarlyAnswerFrom, tabHeldUntil, tabPromptFrom, tabRecordedFrom, tabRefusalFrom, tabSigningBody,
  tabSigningFrom, type TabOpenEarly, type TabOpenRefused, type TabSdkRefused,
} from './tabOpenWire';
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
  /** The owner's own name for themselves, from /me. `null` before the API sends it. */
  readonly owner: AccountOwner | null;
  /**
   * Whether the Account can take money now. `false` while it cannot yet, so a
   * page shows no receive details until it is. Reads as `true` when the API
   * does not say.
   */
  readonly receiveReady: boolean;
}

/** Who owns the Account, as they named themselves. A company's name comes with company Accounts. */
export interface AccountOwner {
  /** `null` until the owner gives a name. */
  readonly name: string | null;
  readonly kind: 'person' | 'company';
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
  /**
   * Everything the Account holds, SOL included, with the API's dollar price.
   * Priced holdings come first, by value. Absent from an API that does not
   * price balances yet.
   */
  readonly holdings?: readonly AccountHolding[];
  /** The whole Account in dollars; `null` when any holding has no price. Absent with `holdings`. */
  readonly totalUsd?: string | null;
  /** The sum of the priced holdings in dollars. Absent with `holdings`. */
  readonly pricedTotalUsd?: string | null;
}

/** One thing the Account holds, with its dollar price when the API has one. */
export interface AccountHolding {
  /** `mint` is `SOL` for SOL itself. */
  readonly amount: AccountAmount;
  /** Dollars per whole token, as a decimal string; `null` when unpriced. */
  readonly priceUsd: string | null;
  /** Dollars for the amount held, as a decimal string; `null` when unpriced. */
  readonly valueUsd: string | null;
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
 * The app asking. Through the browser (`door: 'browser'`) it is known by the
 * host it returns to, and `name` is set only when Dexter has verified that
 * host. Started from a typed code (`door: 'code'`) it has no host: `name` is
 * the registered program's name, or `null` for an app Dexter doesn't
 * recognise, never the app's own claim, and `userCode` is the code typed.
 */
export type AccountConnectionClient = AccountBrowserClient | AccountCodeClient;

interface AccountClientBase {
  readonly name: string | null;
  readonly kind: 'chatgpt' | 'claude' | 'other';
  /**
   * The app's OAuth registration, as the API recorded it. Present only when
   * the API sends a well-formed one. Nothing in it changes `verified`, `name`
   * or `kind`.
   */
  readonly registered?: AccountConnectionClientRegistration;
}

export interface AccountBrowserClient extends AccountClientBase {
  readonly door: 'browser';
  readonly host: string;
  readonly verified: boolean;
}

export interface AccountCodeClient extends AccountClientBase {
  readonly door: 'code';
  readonly host: null;
  readonly verified: false;
  readonly kind: 'other';
  /** The code the person typed, e.g. `K7Q2-9F3M`. */
  readonly userCode: string;
}

/** An app's OAuth client registration, passed through from the API unchanged. */
export interface AccountConnectionClientRegistration {
  readonly clientId: string;
  /** How the client registered: a client ID metadata document, dynamic registration, or a static entry. */
  readonly clientKind: 'cimd' | 'dcr' | 'static';
  /** The full registered callback; `null` for a request started from a printed code. */
  readonly redirectUri: string | null;
  /** The name the client registered with: the app's own claim, not a name Dexter has verified. */
  readonly registeredClientName: string | null;
}

/** What a connection approval or stop is about, as the API prepared it. */
export interface AccountConnectionDetails {
  readonly connectionId: string;
  readonly limits: AccountConnectionLimits | null;
  readonly payee: { readonly name: string | null; readonly address: string } | null;
  /** The stores it may pay at, as the owner chose them. Empty for a connection of the older kind, which names a `payee`. */
  readonly stores: readonly AccountTabSeller[];
  /** The addresses a stop acts on, and the Tabs it closes beside the agent (none as a rule). `null` when the API does not say. */
  readonly permission: string | null;
  readonly agent: string | null;
  readonly closes: readonly string[];
  readonly client: AccountConnectionClient | null;
  readonly state: 'pending' | 'active' | 'stopped' | 'revoked' | null;
}

/** One approval, as the page should show it. */
export interface AccountStepView {
  /** The API's name for the step. The page words the steps it knows. */
  readonly step: string;
  /** The API's wording, for a step the page does not know yet. */
  readonly summary: string;
  /** The API's text for what the passkey signs, when it sends one: data, never the line a screen shows. */
  readonly statement: string | null;
  /**
   * The SDK's lines for this prompt as the API sent them (accountPasskeyStatement's output, in signing order),
   * untouched; `null` when the API sends none. The line a screen shows is the one the page's SDK computes from
   * `passkeyOperation`; connect writes and checks no sentence of its own.
   */
  readonly lines?: readonly string[] | null;
  /**
   * The SDK's prepared approval for this prompt, in the SDK's JSON, untouched, for the page's SDK to verify and word
   * (`accountPasskeyStatement`); its challenge is checked to be the one the passkey signs. `null` when the API sends none.
   */
  readonly passkeyOperation?: Readonly<Record<string, unknown>> | null;
  /**
   * The server's whole copy of the approval's statement (the SDK's `approvalServerCopy`), untouched, for the page's
   * `loadPasskeyApproval` to compare with what it computes itself. `null` when the API sends none.
   */
  readonly serverCopy?: Readonly<Record<string, unknown>> | null;
  /** Opening an Account with this device in the same approval: its key's address, a claim the page's SDK confirms in this
   * browser's own storage before any line says "this device" (`deviceClaims`). Absent when the approval carries none. */
  readonly deviceClaims?: readonly string[];
  readonly stepsRemaining: number | null;
  readonly details: AccountOperationDetails | null;
  /** Set for a connection's approval or stop. */
  readonly connection: AccountConnectionDetails | null;
  /** Set for closing a Tab. */
  readonly tab: AccountTabCloseDetails | null;
  /** Set for stopping all agents (`revoke-permissions`): the apps this one approval revokes. */
  readonly stopAll: AccountStopAllDetails | null;
  readonly phase: AccountStepPhase;
  /** Set once the step is confirmed. */
  readonly signature: string | null;
  /**
   * Opening a Tab: what the step is (a prompt's kind: `open-tab` when it holds
   * the opening, otherwise its first member's; `opener-cosigns` when this
   * device's key co-signs the list the passkey approved; `opener-signs` when
   * it signs the opening alone), its place among the prompts (`null` for the
   * two signing steps, which are not prompts), and every member the prompt
   * covers, in order (on `opener-cosigns`, the approved prompt's), with how
   * many members and how many numbered lines the screen shows. Screens compute
   * their words from the members' facts, never from `summary`, `statement` or
   * a member's `apiLine`.
   */
  readonly kind?: AccountStepKind;
  readonly position?: AccountStepPosition | null;
  readonly members?: readonly AccountStepMember[];
  readonly memberCount?: number;
  readonly lineCount?: number;
  /** Opening a Tab: the step's operation. Every Tab prompt is named `open-tab`, so the page matches it by this. */
  readonly operationId?: string;
  /**
   * Opening a Tab, on a signing step: what this device's key signs, as the SDK
   * shaped it, untouched: the opening step alone (`opens` and the rest), or
   * the transaction it co-signs (`steps`, `signers`, `opener`, `measured`).
   */
  readonly opening?: Readonly<Record<string, unknown>>;
}

export interface AccountOperationConfig {
  /** The Account session from `enrollAccountIdentity` or `signInAccountIdentity`. */
  readonly identity: AccountIdentityResult;
  readonly onStep?: (view: AccountStepView) => void;
  /**
   * Hold each prepared step until the owner taps. Resolve it inside the tap's
   * own handler: browsers that require a user gesture for a passkey prompt
   * then see the prompt as coming from that tap. Reject to cancel. Without
   * it, the prompt follows the prepare directly. A step that carries an
   * `operationId` (opening a Tab) may be confirmed with that id: a confirm
   * naming any other operation is refused before the passkey is asked.
   */
  readonly confirmStep?: (view: AccountStepView) => Promise<void | string>;
  readonly signal?: AbortSignal;
  /**
   * The reader's IANA time zone name, sent with each prepare so that the server's copy of the approval says every time
   * in it, as the page does. Sent only when given.
   */
  readonly timeZone?: string;
  /**
   * Opt in to PRF on this flow's approvals: the passkey evaluates the page's
   * `prf.inputs` in each approval of the flow, and the output reaches
   * `onOutput` in memory after the step is confirmed. Without it no approval
   * asks for PRF. A PRF input in the API's prepared step is never evaluated.
   * Don't pass it to a flow whose approval commits an on-chain operation that
   * must not share its assertion. The output is never sent to the API and
   * never part of the result.
   */
  readonly prf?: DexterPrfRequest;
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
  /** Stopping all agents: every permission this step revoked on chain, by kind. Present only when the answer carries them. */
  readonly revoked?: readonly AccountRevokedPermission[];
}

/** One permission a Stop all step revoked on chain. */
export interface AccountRevokedPermission {
  readonly kind: 'connection' | 'repayment' | 'tab';
  /** The connection's id, the repayment grant's id, or the Tab's address. */
  readonly id: string;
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
  readonly stopAll: AccountStopAllDetails | null;
  /** The SDK's prepared approval and its lines, as the API sent them (approvalLines.ts, W10 and W11). */
  readonly sdk: SdkApproval;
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
/** The step that revokes a batch of permissions when the owner stops all agents. */
const STOP_ALL_STEP = 'revoke-permissions';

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

/**
 * The session's token, or `null` for a cookie session: its calls go with the cookie and no header. A cookie session
 * is honoured only with `sessionTransport: 'cookie'`; without it, it is a session with no token.
 */
function bearer(identity: AccountIdentityResult): string | null {
  const session = identity?.session;
  const cookie = sessionTransport() === 'cookie';
  if (cookie && record(session) && session.transport === 'cookie') {
    if (!Number.isSafeInteger(session.expiresAt)) throw new ConnectError('account_session_required');
    if (session.expiresAt * 1000 <= Date.now()) throw new ConnectError('account_session_expired');
    return null;
  }
  if (!session || typeof session !== 'object' || !('accessToken' in session) ||
      session.tokenType !== 'Bearer' || !text(session.accessToken, 8192)) {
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

/**
 * An answer given to another passkey's session: nothing of it is used. `refused`: it is the store's own
 * `409 not_this_passkey` to a write that named this passkey (C18), so nothing was done.
 */
class OtherPasskey extends Error {
  constructor(readonly refused = false) { super('not_this_passkey'); }
}
/**
 * C18: the `not_this_passkey` errors that are the store's own refusal of a write made for this passkey: nothing was done.
 * A flow's `complete` refused so is a definite failure, never unsettled. Kept beside the error, which carries no details.
 */
const refusedByStore = new WeakSet<object>();

/**
 * THE ONE FUNCTION every read and every write of the Account API goes through. With the session cookie the browser may
 * have changed person since the page last asked, and an answer is then the other person's: their balance, their Tabs,
 * their name. So whose session an answer was given to is compared first (C16), by the header, or by `GET /me`'s own
 * `passkey.credentialId`. When it names another passkey the whole answer is dropped, whatever it was; Dexter is asked
 * whose session it is, so the tab follows or signs out; and `not_this_passkey` is thrown. Only a READ is made once more,
 * when the session is still, or again, this passkey's. A write is never repeated by itself.
 *
 * `plainWrite`: the request changes something by itself, outside a flow whose record says what became of it (C17). When
 * its answer is dropped nobody here knows whether it went through, so the error carries `details: { written: 'unknown' }`.
 * C18: every write names the passkey it is made for (FOR_PASSKEY_HEADER). When the answer is the store's own
 * `409 not_this_passkey` from another passkey's session, nothing was done: the error carries no details.
 */
async function call(identity: AccountIdentityResult, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string,
  body: unknown, uncertain: boolean, signal?: AbortSignal, plainWrite = false): Promise<unknown> {
  for (let again = false; ; again = true) {
    try { return await callOnce(identity, method, path, body, uncertain, signal); }
    catch (cause) {
      if (!(cause instanceof OtherPasskey)) throw cause;
      const still = await stillThisPasskey(identity.credential.credentialId);
      cancelled(signal);
      if (method !== 'GET' || again || !still) {
        const error = new ConnectError('not_this_passkey', undefined,
          plainWrite && !cause.refused ? Object.freeze({ written: 'unknown' }) : undefined);
        if (cause.refused) refusedByStore.add(error);
        throw error;
      }
    }
  }
}

async function callOnce(identity: AccountIdentityResult, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string,
  body: unknown, uncertain: boolean, signal?: AbortSignal): Promise<unknown> {
  const token = bearer(identity);
  const sendsBody = method === 'POST' || method === 'PATCH';
  let response: Response;
  try {
    response = await fetch(`${DEXTER_API_BASE}${ACCOUNT_API_PATH}${path}`, {
      method,
      // A cookie session: no header, and every call that is not a GET says it is JSON, the body-less ones too.
      headers: {
        ...(token === null
          ? { Accept: 'application/json', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }
          : {
            Accept: 'application/json', Authorization: `Bearer ${token}`,
            ...(sendsBody ? { 'Content-Type': 'application/json' } : {}),
          }),
        // C18: a write says whom it is for, by cookie and by token alike.
        ...(method === 'GET' ? {} : forPasskeyHeader(identity.credential.credentialId)),
      },
      ...(sendsBody ? { body: JSON.stringify(body) } : {}),
      credentials: token === null ? 'include' : 'omit', cache: 'no-store', redirect: 'error', signal,
    });
  } catch {
    cancelled(signal);
    // A lost reply to `complete` does not say whether the transaction went out.
    throw new ConnectError(uncertain ? 'account_operation_uncertain' : 'account_unavailable');
  }
  // Before anything of the answer is used, whatever its status.
  // The one comparison (C19): the one thing read of an answer given to another passkey is whether it is the store's
  // own refusal (C18).
  const whose = await whoseAnswer(response, identity.credential.credentialId);
  if (whose !== 'this') throw new OtherPasskey(whose === 'refused');
  if (response.status === 204) return null;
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
    // What the answer carries beside its code (`missing`, `state`), for the calls that turn it into a result.
    const { error: _error, message: _message, ...rest } = record(parsed) ? parsed : {};
    const refusal = new ConnectError(code, message, Object.keys(rest).length > 0 ? Object.freeze(rest) : undefined);
    httpStatusOf.set(refusal, response.status);
    throw refusal;
  }
  const passkey = method === 'GET' && path === '/me' && record(parsed) ? parsed.passkey : null;
  if (record(passkey) && text(passkey.credentialId, 1400) && namesAnotherPasskey(passkey.credentialId, identity.credential.credentialId)) throw new OtherPasskey();
  return parsed;
}

/** C13: the HTTP status of a refusal `call()` threw, for the fill's reader only; the error itself is unchanged. */
const httpStatusOf = new WeakMap<object, number>();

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
  if (!record(value) || !units(value.amount) || !(value.mint === 'SOL' || address(value.mint)) || typeof value.decimals !== 'number' ||
      !Number.isInteger(value.decimals) || value.decimals < 0 || value.decimals > 18 ||
      (value.symbol !== null && value.symbol !== undefined && !text(value.symbol, 20))) malformed();
  return Object.freeze({ amount: value.amount, mint: value.mint as string, decimals: value.decimals,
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

const nullableText = (value: unknown, max: number): value is string | null => value === null || text(value, max);

/** `client.registered` as the API sent it, or `undefined` when it is absent or malformed (dropped, never a throw). */
function registrationFrom(value: unknown): AccountConnectionClientRegistration | undefined {
  if (!record(value) || !text(value.clientId, 2048) ||
      (value.clientKind !== 'cimd' && value.clientKind !== 'dcr' && value.clientKind !== 'static') ||
      !nullableText(value.redirectUri, 2048) || !nullableText(value.registeredClientName, 200)) {
    return undefined;
  }
  return Object.freeze({
    clientId: value.clientId, clientKind: value.clientKind,
    redirectUri: value.redirectUri, registeredClientName: value.registeredClientName,
  });
}

const USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function clientFrom(value: unknown): AccountConnectionClient {
  if (record(value) && value.door === 'code') {
    // A code-started request has no host, is never verified, and is named only by the registered program.
    if ((value.host !== null && value.host !== undefined) || value.verified === true ||
        typeof value.userCode !== 'string' || !USER_CODE.test(value.userCode) ||
        (value.name !== null && value.name !== undefined && !text(value.name, 80))) malformed();
    const registered = registrationFrom(value.registered);
    return Object.freeze({
      door: 'code', host: null, verified: false, name: (value.name as string | null | undefined) ?? null, kind: 'other',
      userCode: value.userCode, ...(registered === undefined ? {} : { registered }),
    });
  }
  if (!record(value) || (value.door !== undefined && value.door !== 'browser') || !hostName(value.host) ||
      typeof value.verified !== 'boolean') malformed();
  const verified = value.verified;
  // An unverified host's claimed name is dropped here, so no page can show it.
  const name = verified && text(value.name, 80) ? value.name : null;
  const host = value.host.toLowerCase();
  const kind = !verified ? 'other' : value.kind === 'chatgpt' || value.kind === 'claude' ? value.kind
    : host === 'chatgpt.com' || host === 'chat.openai.com' ? 'chatgpt' : host === 'claude.ai' || host === 'claude.com' ? 'claude' : 'other';
  // The registration rides along for display and audit. `verified`, `name` and `kind` above never read it.
  const registered = registrationFrom(value.registered);
  return Object.freeze({ door: 'browser', host, verified, name, kind, ...(registered === undefined ? {} : { registered }) });
}

/**
 * How a page names the app: the verified name, or else the host itself. A
 * code-started app has no host: its registered program's name, or "an
 * unrecognized app" (the API's own words for it on the code page).
 */
export function connectionClientLabel(client: AccountConnectionClient): string {
  if (client.door === 'code') return client.name ?? 'an unrecognized app';
  return client.verified && client.name ? client.name : client.host;
}

function payeeFrom(value: unknown): AccountConnectionDetails['payee'] {
  if (value === null || value === undefined) return null;
  if (!record(value) || !address(value.address) || (value.name !== null && value.name !== undefined && !text(value.name, 80))) malformed();
  return Object.freeze({ name: (value.name as string | null | undefined) ?? null, address: value.address });
}

/** A connection's stores: an API of the older kind names none. More than a permission can hold, or one twice, is odd. */
const CONNECTION_MAX_STORES = 64;
function storesFrom(value: unknown): readonly AccountTabSeller[] {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > CONNECTION_MAX_STORES) malformed();
  const stores = value.map(sellerFrom);
  if (new Set(stores.map(store => store.address)).size !== stores.length) malformed();
  return Object.freeze(stores);
}

const CONNECTION_STATES = ['pending', 'active', 'stopped', 'revoked'] as const;
const connectionState = (value: unknown) =>
  (CONNECTION_STATES as readonly unknown[]).includes(value) ? value as AccountConnectionDetails['state'] : null;

/** The Tabs a stop closes beside its agent. One that can't be read would be closed unseen: the step is refused. */
function closesFrom(value: unknown): readonly string[] {
  if (value === undefined || value === null) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > STOP_ALL_MAX_PERMISSIONS || !value.every(address)) malformed();
  return Object.freeze([...value] as string[]);
}

function connectionDetailsFrom(value: unknown): AccountConnectionDetails {
  if (!record(value) || !connectionKey(value.connectionId)) malformed();
  return Object.freeze({
    connectionId: value.connectionId,
    limits: value.limits === undefined || value.limits === null ? null : limitsFrom(value.limits),
    payee: payeeFrom(value.payee),
    stores: storesFrom(value.stores),
    permission: address(value.permission) ? value.permission : null,
    agent: address(value.agent) ? value.agent : null,
    closes: closesFrom(value.closes),
    client: value.client === undefined || value.client === null ? null : clientFrom(value.client),
    state: connectionState(value.state),
  });
}

/** `null` when the API says the flow has nothing left to approve. */
function preparedFrom(value: unknown, identity: AccountIdentityResult, flow: Flow): PreparedStep | null {
  if (record(value) && value.status === 'complete' && (value.next === null || value.next === undefined)) return null;
  if (!record(value) || !text(value.operationId) || !text(value.step, 80) ||
      typeof value.summary !== 'string' || value.summary.length > 300 || !record(value.publicKey)) malformed();
  // The approval must be the session's own passkey, for this site, with user verification. Anything else
  // would not be accepted on chain, so it is refused before the owner is prompted.
  const publicKey = publicKeyFrom(value.publicKey, identity);
  // What the SDK says this prompt approves, carried untouched; its approval's challenge must be the one signed.
  const sdk = sdkApprovalFrom(value, base64urlToBytes(publicKey.challenge));
  const remaining = value.stepsRemaining;
  return Object.freeze({
    operationId: value.operationId, step: value.step, summary: value.summary,
    statement: text(value.statement, 1000) ? value.statement : null,
    stepsRemaining: typeof remaining === 'number' && Number.isInteger(remaining) && remaining >= 0 ? remaining : null,
    details: flow === 'connection' || flow === 'tab' ? null : detailsFrom(value.details),
    // Stopping all agents names a list of connections, not one; every other connection step names one.
    connection: flow === 'connection' && value.step !== STOP_ALL_STEP ? connectionDetailsFrom(value.details) : null,
    stopAll: flow === 'connection' && value.step === STOP_ALL_STEP ? stopAllDetailsFrom(value.details, sdk.passkeyOperation !== null) : null,
    tab: flow === 'tab' && value.step === 'close-tab' ? tabCloseFrom(value.details) : null,
    sdk,
    publicKey,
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

type Prepared =
  | { readonly kind: 'passkey'; readonly step: PreparedStep; readonly answer: Record<string, unknown> }
  | { readonly kind: 'done'; readonly step: null; readonly answer: Record<string, unknown> }
  | { readonly kind: 'early'; readonly step: null; readonly answer: Record<string, unknown> }
  | { readonly kind: 'signing'; readonly step: null; readonly answer: Record<string, unknown> };

/** The prepared step: a passkey prompt, a step this device's key signs, an early answer, or nothing left to approve. */
async function prepare(config: AccountOperationConfig, route: FlowRoute, body: unknown, watch?: FlowWatch): Promise<Prepared> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const answer = await call(config.identity, 'POST', route.prepare, body, false, config.signal);
      if (record(answer) && watch?.early?.(answer)) return { kind: 'early', step: null, answer };
      // A flow that signs with this device's key says which answers are its signing steps; elsewhere they are malformed.
      if (record(answer) && watch?.signing?.is(answer)) return { kind: 'signing', step: null, answer };
      const step = preparedFrom(answer, config.identity, route.flow);
      return step === null ? { kind: 'done', step: null, answer: answer as Record<string, unknown> }
        : { kind: 'passkey', step, answer: answer as Record<string, unknown> };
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
    try {
      return await call(config.identity, 'POST', route.complete, body, true);
    } catch (again) {
      // C21: the store refused the REPEAT for another passkey's session. That says nothing of the first, whose answer was
      // lost and which may have been applied: not a definite failure. The flow settles it, and since the operation's
      // record cannot be read under the other session either, it ends unsettled.
      if (again !== null && typeof again === 'object') refusedByStore.delete(again);
      throw again;
    }
  }
}

/**
 * A setup step can be confirmed with no signature: with lazy opening its
 * approval is checked and held, and nothing is sent until the first money.
 * A send always carries the signature of what it sent.
 */
type Confirmed = {
  signature: string | null; next: string | null; outcome: Readonly<Record<string, string>>;
  /** Stopping all agents: the permissions this step revoked, by kind. */
  revoked?: readonly AccountRevokedPermission[];
  /** Stopping all agents: what the answer says was stopped and was not, when it carries either. */
  stopAllReport?: StopAllReport;
};

/** What Stop all's final answer says it stopped and did not stop. */
interface StopAllReport {
  readonly stoppedKinds: readonly string[] | null;
  readonly notStopped: { readonly openTabs: number } | null;
}

const STOP_ALL_KIND = /^[A-Za-z0-9-]{1,40}$/;
const STOP_ALL_MAX_KINDS = 16;

/**
 * Read leniently: an odd value makes that one field `null` and never refuses the answer. The stop has already happened
 * on Dexter's servers, and refusing the answer would hide that.
 */
function stopAllReportFrom(value: Record<string, unknown>): StopAllReport {
  const kinds = value.stoppedKinds;
  const stoppedKinds = Array.isArray(kinds) && kinds.length <= STOP_ALL_MAX_KINDS &&
    kinds.every(kind => typeof kind === 'string' && STOP_ALL_KIND.test(kind)) ? Object.freeze([...kinds] as string[]) : null;
  const openTabs = record(value.notStopped) ? count(value.notStopped.openTabs) : null;
  return Object.freeze({ stoppedKinds, notStopped: openTabs === null ? null : Object.freeze({ openTabs }) });
}
const withStopAllReport = (value: Record<string, unknown>) =>
  value.stoppedKinds === undefined && value.notStopped === undefined ? {} : { stopAllReport: stopAllReportFrom(value) };

/**
 * A stop-all answer's `revoked` list, `[{ kind, id }]`; `undefined` when the
 * answer has none. An API from before the list form sends connection ids
 * alone, read as connections.
 */
function revokedFrom(value: Record<string, unknown>): readonly AccountRevokedPermission[] | undefined {
  if (value.revoked === undefined || value.revoked === null) return undefined;
  if (!Array.isArray(value.revoked)) malformed();
  return Object.freeze(value.revoked.map((entry: unknown): AccountRevokedPermission => {
    if (connectionKey(entry)) return Object.freeze({ kind: 'connection', id: entry });
    if (!record(entry) || (entry.kind !== 'connection' && entry.kind !== 'repayment' && entry.kind !== 'tab') ||
        !(entry.kind === 'tab' ? tabKey(entry.id) : connectionKey(entry.id))) malformed();
    return Object.freeze({ kind: entry.kind, id: entry.id as string });
  }));
}
const withRevoked = (revoked: readonly AccountRevokedPermission[] | undefined) => revoked === undefined ? {} : { revoked };

/** The string fields a step's answer carries beyond its signature (a connection's id, state or redirect). */
function outcomeFrom(value: Record<string, unknown>): Readonly<Record<string, string>> {
  const outcome: Record<string, string> = {};
  for (const key of ['connectionId', 'state', 'redirectUrl', 'tabId', 'closeAt', 'identityGrantId'] as const) {
    if (text(value[key], 2048)) outcome[key] = value[key] as string;
  }
  return Object.freeze(outcome);
}

/** A step whose approval the API may hold unsent until the step it names next (an issuer-form Tab list, until this device co-signs). */
type Holds = (next: string | null) => boolean;

function confirmedFrom(value: unknown, flow: Flow, holds?: Holds): Confirmed {
  // The API's own word that the step failed: nothing it sent landed or can land.
  if (record(value) && value.status === 'failed') {
    throw new ConnectError('account_operation_failed', text(value.message, 400) ? value.message : undefined);
  }
  if (!record(value) || value.status !== 'confirmed') malformed();
  if (value.next !== null && value.next !== undefined && !text(value.next, 80)) malformed();
  const next = (value.next as string | null | undefined) ?? null;
  const held = (flow === 'setup' || holds?.(next) === true) && (value.signature === null || value.signature === undefined);
  if (!held && !text(value.signature)) malformed();
  return { signature: held ? null : value.signature as string, next, outcome: outcomeFrom(value), ...withRevoked(revokedFrom(value)),
    ...withStopAllReport(value) };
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
  value: unknown, holds?: Holds): Promise<Confirmed> {
  // A send that answers `sending` stays unsettled at once: its page says so and offers Check again.
  if ((flow !== 'connection' && flow !== 'tab') || !record(value) || value.status !== 'sending') return confirmedFrom(value, flow, holds);
  const until = Date.now() + STILL_SENDING_WAIT_MS;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, STILL_SENDING_EVERY_MS));
    let state: AccountOperationState;
    try { state = await getAccountOperation({ identity: config.identity, operationId }); }
    catch { continue; }
    if (state.status === 'confirmed' && state.signature) {
      return { signature: state.signature, next: state.next, outcome: state.outcome, ...withRevoked(state.revoked) };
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
  cause: unknown, holds?: Holds): Promise<Confirmed> {
  let state: AccountOperationState;
  try { state = await getAccountOperation({ identity: config.identity, operationId }); }
  catch { throw new AccountOperationUnsettledError(operationId, flow, step); }
  if (state.status === 'confirmed' && (state.signature || flow === 'setup' || holds?.(state.next) === true)) {
    return { signature: state.signature, next: state.next, outcome: state.outcome, ...withRevoked(state.revoked) };
  }
  if (state.status === 'failed' || state.status === 'prepared' || state.status === 'expired') {
    throw cause instanceof ConnectError && cause.code !== 'account_operation_uncertain'
      ? cause : new ConnectError('account_operation_failed');
  }
  throw new AccountOperationUnsettledError(operationId, flow, step);
}

/** What a step this device's key signs gives the shared step: the complete body, already signed, and its view. */
interface DeviceSigning {
  readonly operationId: string;
  readonly step: string;
  readonly body: Record<string, unknown>;
  readonly view: Partial<AccountStepView>;
}

/** What a flow may watch or add beyond its passkey steps. */
interface FlowWatch {
  /** The API's answer when nothing is left. */
  readonly finished?: (answer: Record<string, unknown>) => void;
  readonly confirmed?: (step: Confirmed) => void;
  /** An answer that ends the flow before any step (a Tab already recorded): `true` to stop there. */
  readonly early?: (answer: Record<string, unknown>) => boolean;
  /** A passkey step's further parts, checked before its view is shown or the passkey asked: what the view adds. */
  readonly extend?: (answer: Record<string, unknown>, promptsDone: number, sdk: SdkApproval) => Partial<AccountStepView>;
  /** Steps this device's key signs, with no prompt: which answers they are, and each checked and signed before anything is sent. */
  readonly signing?: {
    readonly is: (answer: Record<string, unknown>) => boolean;
    readonly sign: (answer: Record<string, unknown>) => Promise<DeviceSigning>;
  };
  /** A passkey step whose approval the API holds unsent until the step it names next. */
  readonly holds?: Holds;
}

/**
 * The one passkey prompt every approval uses: the session's own passkey, for
 * dexter.cash, with user verification. Any PRF output is taken out of the
 * answer before anything else reads it; it is returned only to be handed to
 * the page that asked (`prf`), or wiped.
 */
async function askPasskey(config: Pick<AccountOperationConfig, 'identity'>, publicKey: PreparedStep['publicKey'],
  prf: DexterPrfRequest | undefined): Promise<{ readonly credential: Awaited<ReturnType<typeof startAuthentication>>; readonly output: PrfOutputBytes | null }> {
  let credential: Awaited<ReturnType<typeof startAuthentication>>;
  try {
    // The prepared step's extensions were dropped when it was read. A prompt asks for PRF only on the page's own
    // inputs, when the page opted in.
    credential = await startAuthentication({ optionsJSON: ceremonyOptions({
      ...publicKey, allowCredentials: [...publicKey.allowCredentials],
    }, prf, 'get') });
  } catch (cause) {
    throw new ConnectError(cause instanceof Error &&
      (cause.name === 'NotAllowedError' || cause.name === 'AbortError') ? 'user_cancelled' : 'webauthn_failed');
  }
  // Before anything else reads the answer. The assertions sent name their fields; this keeps the output out of the
  // credential object too.
  const output = takePrfOutput(credential);
  if (credential.id !== config.identity.credential.credentialId) {
    wipePrfOutput(output);
    throw new ConnectError('account_credential_mismatch');
  }
  return { credential, output };
}

/** A step's WebAuthn options, checked as every approval's are: 32-byte challenge, dexter.cash, the session's passkey, UV. */
function publicKeyFrom(options: unknown, identity: AccountIdentityResult): PreparedStep['publicKey'] {
  if (!record(options)) malformed();
  let challenge: Uint8Array;
  try { challenge = base64urlToBytes(String(options.challenge)); } catch { malformed(); }
  const allowed = options.allowCredentials;
  if (challenge.length !== 32 || bytesToBase64url(challenge) !== options.challenge ||
      options.rpId !== DEXTER_RP_ID || options.userVerification !== 'required' ||
      !Array.isArray(allowed) || allowed.length !== 1 || !record(allowed[0]) ||
      allowed[0].type !== 'public-key' || allowed[0].id !== identity.credential.credentialId) {
    throw new ConnectError('account_challenge_refused');
  }
  const timeout = typeof options.timeout === 'number' && options.timeout >= 10_000 && options.timeout <= 600_000
    ? options.timeout : 120_000;
  return Object.freeze({
    challenge: options.challenge as string, rpId: DEXTER_RP_ID,
    allowCredentials: [{ type: 'public-key', id: identity.credential.credentialId }] as const,
    userVerification: 'required', timeout,
  });
}

const preparingView = (step: string): AccountStepView => ({
  step, summary: '', statement: null, stepsRemaining: null, details: null, connection: null, tab: null,
  stopAll: null, signature: null, phase: 'preparing',
});

async function runFlow(config: AccountOperationConfig, route: FlowRoute, body: unknown,
  check?: (step: string, prepared: Pick<PreparedStep, 'details' | 'connection' | 'tab' | 'stopAll'>, answer: Record<string, unknown>) => void,
  watch?: FlowWatch,
): Promise<AccountFlowResult> {
  const { flow } = route;
  assertApprovalContext();
  if (config.timeZone !== undefined && !isTimeZone(config.timeZone)) {
    throw new ConnectError('invalid_time_zone', 'timeZone must be an IANA time zone name');
  }
  const prepareBody = config.timeZone === undefined ? body : { ...(body as Record<string, unknown>), timeZone: config.timeZone };
  const prf = checkPrfRequest(config.prf);
  if (approvalInProgress) throw new ConnectError('account_operation_in_progress');
  approvalInProgress = true;
  const signatures: string[] = [];
  let output: PrfOutputBytes | null = null;
  let promptsDone = 0;
  try {
    for (let count = 0; count < MAX_STEPS; count += 1) {
      cancelled(config.signal);
      const ready = await prepare(config, route, prepareBody, watch);
      if (ready.kind === 'done' || ready.kind === 'early') {
        if (ready.kind === 'done') watch?.finished?.(ready.answer);
        return Object.freeze({ signatures: Object.freeze(signatures), outcome: Object.freeze({}) });
      }
      if (ready.kind === 'signing') {
        // No prompt: this device's key signs exact bytes it has checked, then the API adds the fee payer and sends.
        const signing = await watch!.signing!.sign(ready.answer);
        const openerView: AccountStepView = { ...preparingView(signing.step), stepsRemaining: 0, ...signing.view, phase: 'sending' };
        config.onStep?.(openerView);
        let landedStep: Confirmed;
        try {
          landedStep = await landed(config, flow, signing.step, signing.operationId, await complete(config, route, signing.body));
        } catch (cause) {
          // C18: the store refused it for another passkey's session before doing anything: nothing was sent.
          if (refusedByStore.has(cause as object)) throw cause;
          landedStep = await settle(config, flow, signing.step, signing.operationId, cause);
        }
        if (landedStep.signature) signatures.push(landedStep.signature);
        watch?.confirmed?.(landedStep);
        config.onStep?.({ ...openerView, phase: 'confirmed', signature: landedStep.signature });
        if (landedStep.next === null) return Object.freeze({ signatures: Object.freeze(signatures), outcome: landedStep.outcome });
        config.onStep?.(preparingView(landedStep.next));
        continue;
      }
      const prepared = ready.step;
      check?.(prepared.step, { details: prepared.details, connection: prepared.connection, tab: prepared.tab, stopAll: prepared.stopAll }, ready.answer);
      const view = {
        step: prepared.step, summary: prepared.summary, statement: prepared.statement,
        lines: prepared.sdk.lines, passkeyOperation: prepared.sdk.passkeyOperation, serverCopy: prepared.sdk.serverCopy,
        stepsRemaining: prepared.stepsRemaining,
        details: prepared.details, connection: prepared.connection, tab: prepared.tab, stopAll: prepared.stopAll, signature: null,
        ...watch?.extend?.(ready.answer, promptsDone, prepared.sdk),
      };
      if (config.confirmStep) {
        config.onStep?.({ ...view, phase: 'ready' });
        // Waiting for the person's tap ends when the page lets go, so the next approval isn't locked out.
        let confirmed: void | string;
        try { confirmed = await untilAborted(config.confirmStep({ ...view, phase: 'ready' }), config.signal); }
        catch { throw new ConnectError('user_cancelled'); }
        cancelled(config.signal);
        // The page confirmed a different approval than the one about to be asked: never prompt for it.
        if (typeof confirmed === 'string' && confirmed !== (view as AccountStepView).operationId) {
          throw new ConnectError('account_operation_mismatch', 'The confirmed approval is not the one prepared');
        }
      }
      config.onStep?.({ ...view, phase: 'passkey' });
      const asked = await askPasskey(config, prepared.publicKey, prf);
      const credential = asked.credential;
      output = asked.output;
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
        }), watch?.holds);
      } catch (cause) {
        // C18: the store's own refusal for another passkey's session, before it did anything: nothing was sent, so this
        // is a definite failure. Asking the operation's record would be refused the same way and read as unsettled.
        if (refusedByStore.has(cause as object)) throw cause;
        result = await settle(config, flow, prepared.step, prepared.operationId, cause, watch?.holds);
      }
      if (result.signature) signatures.push(result.signature);
      promptsDone += 1;
      deliverPrfOutput(output, prf);
      output = null;
      watch?.confirmed?.(result);
      config.onStep?.({ ...view, phase: 'confirmed', signature: result.signature });
      const next = result.next;
      if (next === null) return Object.freeze({ signatures: Object.freeze(signatures), outcome: result.outcome });
      config.onStep?.(preparingView(next));
    }
    throw new ConnectError('account_flow_too_long');
  } finally {
    wipePrfOutput(output);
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
  const overview: AccountOverview = Object.freeze({ account, network, passkey, unsettled, owner: ownerFrom(body.owner), receiveReady: body.receiveReady !== false });
  // C14: the passkey the store says this session is, `passkey.credentialId` (C15: the store's owner names it so and sends
  // it with the fill route; an older store does not). Noted beside the overview (accountNameOccasions.ts), not on it.
  // C17: noted as the page writes it, so a store that writes it in another form still names the same passkey.
  if (record(raw) && text(raw.credentialId, 1400) && namesThisPasskey(raw.credentialId, config.identity.credential.credentialId)) {
    noteOverviewSessionPasskey(overview, config.identity.credential.credentialId);
  }
  // A later page load: the keeper sends a kept name when the store holds none (C4).
  nameOccasionNow(config.identity, overview);
  return overview;
}

/** C4: the typed name's keeper hears of each overview, each opening's end and its steps (accountNameOccasions.ts). */
const nameOccasionNow = accountNameOccasion;
/** The opening's config with the keeper's step occasions: the app's onStep sees every view first, exactly as before. */
function withNameOccasions<T extends AccountOperationConfig>(config: T): T {
  if (!accountNameOccasionsHeard()) return config;
  const taken = new Set<string>();
  return {
    ...config,
    onStep: (view: AccountStepView) => {
      config.onStep?.(view);
      if (view.phase === 'preparing') return;
      // Once per step once it is prepared, and again at its confirmation.
      if (view.phase !== 'confirmed' && taken.has(view.step)) return;
      taken.add(view.step);
      nameOccasionNow(config.identity);
    },
  };
}

function ownerFrom(value: unknown): AccountOwner | null {
  if (!record(value)) return null;
  const name = text(value.name, 200) ? value.name.trim() : '';
  return Object.freeze({ name: name && [...name].length <= OWNER_NAME_MAX ? name : null,
    kind: value.kind === 'company' ? 'company' as const : 'person' as const });
}

const OWNER_NAME_MAX = 80;

/**
 * Set the name the owner goes by. Dexter shows it on the Account instead of a
 * wallet nickname. 1 to 80 characters of plain text; refused before any
 * request otherwise (`invalid_name`). The API answers `wrong_step` (409)
 * before the Account's opening has started.
 *
 * Written only under the passkey `identity` names (C15): pass the sign-in the
 * name was typed under, not one read as it is sent. A browser with the session
 * cookie may be another person's by then. So the request carries
 * `forCredentialId`, and with a cookie session the Account is read first: when
 * Dexter names another passkey, there or in answer to the write, this throws
 * `not_this_passkey` and nothing is written. When that read fails, nothing is
 * sent and its error is thrown.
 */
export async function setOwnerName(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly name: string;
}): Promise<{ readonly owner: AccountOwner }> {
  const name = typeof config.name === 'string' ? config.name.normalize('NFC').trim() : '';
  if (!name || [...name].length > OWNER_NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    throw new ConnectError('invalid_name');
  }
  const forCredentialId = config.identity.credential.credentialId;
  // An older store ignores `forCredentialId` and writes, so whose session it is is read first: `call` refuses the read
  // when the store names another passkey (C16).
  if (!('accessToken' in config.identity.session)) await call(config.identity, 'GET', '/me', undefined, false, config.signal);
  const value = await call(config.identity, 'PATCH', '/me', { ownerName: name, forCredentialId }, false, config.signal);
  const owner = record(value) ? ownerFrom(value.owner) : null;
  if (owner === null) malformed();
  return Object.freeze({ owner });
}

/**
 * @internal C6: THE ONE PLACE for the route connect's OWN sends of a name typed at Create use (accountName.ts). It only
 * ever FILLS an empty owner name, and only when the session's own passkey is `forCredentialId`; the store changes
 * nothing otherwise and says which. A person's own rename stays `setOwnerName`'s plain `PATCH /me`. A store without this
 * route answers 404 and writes nothing, so the fill can never become a plain write by accident. The store's contract:
 * `200 { owner, filled: true }`; 409 `not_this_passkey`, `owner_name_already_set`, `wrong_step` (also for a signed-in
 * passkey with no Account, or one the store has not let in yet); 400 `invalid_name`, `invalid_credential_id`. Every
 * name here is a one-line change.
 */
export const OWNER_NAME_FILL = Object.freeze({
  path: '/me/owner-name-fill',
  nameMember: 'ownerName',
  passkeyMember: 'forCredentialId',
  /** A name is already set: nothing changed. */
  alreadySet: 'owner_name_already_set',
  /** The session's own passkey is not `forCredentialId`: nothing changed. */
  notThisPasskey: 'not_this_passkey',
  /** `forCredentialId` missing or not base64url: connect's own fault, never a refusal of the name. */
  badPasskeyId: 'invalid_credential_id',
  /** The session's passkey no longer owns its Account (403, as on every Account route; connect passes the code on). */
  formerOwner: 'not_current_owner',
});

/**
 * @internal What one fill answered. `filled`: the store set the name (proof: `filled: true` beside an `owner` with a
 * name). `unproven`: a success without that proof, a fault. `bad-passkey-id`: the store says connect sent no usable
 * passkey id (`invalid_credential_id`), connect's own fault. `already-set`, `not-this-passkey`: nothing changed.
 * `former-owner`: the session's passkey no longer owns its Account (`not_current_owner`), or any other 403; nothing
 * changed.
 * `not-yet`: the set-up has not begun, or the store has not let this passkey in yet (`wrong_step`; it can last days and
 * is never a failure). `no-route`: the store does not know the fill (404, 405, `not_found`). `refused`: the name itself
 * was turned down. `session-ended`: this session no longer counts. `failed`: anything else (the network, a 5xx, a
 * malformed reply).
 */
export type OwnerNameFillAnswer =
  | { readonly kind: 'filled'; readonly owner: AccountOwner }
  | { readonly kind: 'unproven' | 'bad-passkey-id' | 'already-set' | 'not-this-passkey' | 'former-owner' | 'not-yet'
    | 'no-route' | 'refused' | 'session-ended' | 'failed' };

/** @internal C6: reads every answer of the fill route, a success (`cause` null) or a failure. The only reader. */
export function ownerNameFillAnswer(value: unknown, cause: unknown): OwnerNameFillAnswer {
  if (cause === null) {
    const owner = record(value) && value.filled === true ? ownerFrom(value.owner) : null;
    return owner?.name ? Object.freeze({ kind: 'filled' as const, owner }) : Object.freeze({ kind: 'unproven' as const });
  }
  const code = (cause as { code?: unknown } | null)?.code;
  const kind: OwnerNameFillAnswer['kind'] =
    code === OWNER_NAME_FILL.alreadySet ? 'already-set'
      : code === OWNER_NAME_FILL.notThisPasskey ? 'not-this-passkey'
        // C13: every 403 ends quietly, whatever its code (the store sends `not_current_owner`).
        : code === OWNER_NAME_FILL.formerOwner || code === 'http_403'
          || (cause !== null && typeof cause === 'object' && httpStatusOf.get(cause) === 403) ? 'former-owner'
        : code === OWNER_NAME_FILL.badPasskeyId ? 'bad-passkey-id'
        : code === 'wrong_step' ? 'not-yet'
          : code === 'not_found' || code === 'http_404' || code === 'http_405' ? 'no-route'
            : code === 'invalid_name' || code === 'http_400' || code === 'http_409' ? 'refused'
              : code === 'unauthorized' || code === 'account_session_expired' || code === 'account_session_required' ? 'session-ended'
                : 'failed';
  return Object.freeze({ kind });
}

/** @internal C6: fill the owner name for one passkey, through OWNER_NAME_FILL's route. Never throws. */
export async function fillOwnerName(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly name: string;
  readonly forCredentialId: string;
}): Promise<OwnerNameFillAnswer> {
  const name = typeof config.name === 'string' ? config.name.normalize('NFC').trim() : '';
  if (!name || [...name].length > OWNER_NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    return ownerNameFillAnswer(undefined, new ConnectError('invalid_name'));
  }
  const body = { [OWNER_NAME_FILL.nameMember]: name, [OWNER_NAME_FILL.passkeyMember]: config.forCredentialId };
  try {
    return ownerNameFillAnswer(await call(config.identity, 'POST', OWNER_NAME_FILL.path, body, false, config.signal), null);
  } catch (cause) {
    return ownerNameFillAnswer(undefined, cause);
  }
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
      // Confirmed with no signature: a setup step held until the first money, or a Tab list held until this device co-signs.
      (value.status === 'confirmed' && value.flow !== 'setup' && !(value.flow === 'tab' && tabHeldUntil((value.next as string | null | undefined) ?? null)) &&
        !text(value.signature))) malformed();
  return Object.freeze({
    operationId: value.operationId, flow: value.flow, step: value.step, status: value.status as AccountOperationStatus,
    signature: (value.signature as string | null | undefined) ?? null, next: (value.next as string | null | undefined) ?? null,
    outcome: outcomeFrom(value), ...withRevoked(revokedFrom(value)),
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
    ...pricedFrom(value),
  });
}

/** A dollar figure as the API writes it: a plain non-negative decimal string. */
const usd = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{1,30}(\.[0-9]{1,30})?$/.test(value);
const optionalUsd = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (!usd(value)) malformed();
  return value;
};

/** The priced holdings and totals, when the API sends them; nothing at all from an API that does not. */
function pricedFrom(value: Record<string, unknown>): Pick<AccountBalances, 'holdings' | 'totalUsd' | 'pricedTotalUsd'> {
  if (value.holdings === undefined || value.holdings === null) return {};
  if (!Array.isArray(value.holdings)) malformed();
  const holdings = value.holdings.map((holding: unknown): AccountHolding => {
    if (!record(holding)) malformed();
    return Object.freeze({ amount: amountFrom(holding.amount), priceUsd: optionalUsd(holding.priceUsd), valueUsd: optionalUsd(holding.valueUsd) });
  });
  return { holdings: Object.freeze(holdings), totalUsd: optionalUsd(value.totalUsd), pricedTotalUsd: optionalUsd(value.pricedTotalUsd) };
}

/** The ranges the portfolio history reads. */
export type AccountPortfolioRange = '1D' | '1W' | '1M' | '3M' | '1Y' | 'MAX';
const PORTFOLIO_RANGES: readonly AccountPortfolioRange[] = ['1D', '1W', '1M', '3M', '1Y', 'MAX'];

/** One holding at one point of the history. `quantity` is in whole tokens. */
export interface AccountPortfolioPointHolding {
  readonly mint: string;
  readonly symbol: string | null;
  readonly quantity: string;
  readonly priceUsd: string | null;
  readonly valueUsd: string | null;
}

export interface AccountPortfolioPoint {
  readonly at: string;
  /** The whole Account in dollars; `null` when any holding lacked a price. */
  readonly valueUsd: string | null;
  /** The priced holdings in dollars; always set. */
  readonly pricedValueUsd: string;
  readonly holdings: readonly AccountPortfolioPointHolding[];
}

/**
 * The Account's value over a range, evenly spaced. `partial` means the chain
 * history was cut short (`coverage.historyComplete` false): the points then
 * come from recorded snapshots, or there are none.
 */
export interface AccountPortfolioHistory {
  readonly range: AccountPortfolioRange;
  readonly observedAt: string | null;
  readonly status: 'complete' | 'partial';
  readonly coverage: {
    readonly startAt: string | null;
    readonly endAt: string | null;
    readonly historyComplete: boolean;
    readonly reason: string | null;
  };
  readonly points: readonly AccountPortfolioPoint[];
  /** `unavailable` until the Account's deposits and withdrawals are told apart from gains. */
  readonly performance: {
    readonly status: 'available' | 'unavailable';
    readonly changeUsd: string | null;
    readonly reason: string | null;
  };
}

/** Read the Account's value over `range`. The API answers `wrong_step` (409) before the Account is set up. */
export async function getPortfolioHistory(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly range: AccountPortfolioRange;
}): Promise<AccountPortfolioHistory> {
  if (!PORTFOLIO_RANGES.includes(config.range)) throw new ConnectError('invalid_portfolio_range');
  const value = await call(config.identity, 'GET', `/portfolio/history?range=${config.range}`, undefined, false, config.signal);
  if (!record(value) || !Array.isArray(value.points) || !record(value.coverage)) malformed();
  if (value.period !== undefined && value.period !== config.range) malformed();
  const points = value.points.map((point: unknown): AccountPortfolioPoint => {
    const at = record(point) ? time(point.at) : null;
    if (!record(point) || at === null || !usd(point.pricedValueUsd) || !Array.isArray(point.holdings)) malformed();
    const holdings = point.holdings.map((holding: unknown): AccountPortfolioPointHolding => {
      if (!record(holding) || !(holding.mint === 'SOL' || address(holding.mint)) || !usd(holding.quantity) ||
          (holding.symbol !== null && holding.symbol !== undefined && !text(holding.symbol, 20))) malformed();
      return Object.freeze({ mint: holding.mint as string, symbol: (holding.symbol as string | null | undefined) ?? null,
        quantity: holding.quantity, priceUsd: optionalUsd(holding.priceUsd), valueUsd: optionalUsd(holding.valueUsd) });
    });
    return Object.freeze({ at, valueUsd: optionalUsd(point.valueUsd), pricedValueUsd: point.pricedValueUsd, holdings: Object.freeze(holdings) });
  });
  const coverage = value.coverage;
  const performance = record(value.performance) ? value.performance : {};
  return Object.freeze({
    range: config.range, observedAt: time(value.observedAt),
    status: value.status === 'complete' ? 'complete' as const : 'partial' as const,
    coverage: Object.freeze({ startAt: time(coverage.startAt), endAt: time(coverage.endAt),
      historyComplete: coverage.historyComplete === true, reason: text(coverage.reason, 80) ? coverage.reason : null }),
    points: Object.freeze(points),
    performance: Object.freeze({
      status: performance.status === 'available' ? 'available' as const : 'unavailable' as const,
      changeUsd: typeof performance.changeUsd === 'string' && /^-?[0-9]{1,30}(\.[0-9]{1,30})?$/.test(performance.changeUsd)
        ? performance.changeUsd : null,
      reason: text(performance.reason, 80) ? performance.reason : null,
    }),
  });
}

/** This device's key for an Account not open yet, by the address the API fixes for it before anything is on chain. `null`
 * when this browser can't keep one: the Account must still open. */
async function deviceForOpening(config: AccountOperationConfig, deviceKey: DexterDeviceKeyFunction, existing: DexterAccount | null): Promise<string | null> {
  const named = await call(config.identity, 'POST', '/setup/account', {}, false, config.signal);
  if (!record(named) || !address(named.account)) malformed();
  // One address for one passkey: another would leave the key kept under an Account that never opens.
  if (existing && existing.principal !== named.account) throw new ConnectError('account_operation_mismatch', 'The Account to open is not the one on record');
  try { return (await deviceKeyFrom(deviceKey, named.account, true))!.address; }
  catch (cause) {
    if (cause instanceof ConnectError && (cause.code === 'opener_key_unsupported' || cause.code === 'opener_key_unavailable')) return null;
    throw cause;
  }
}

/**
 * Open the owner's Account, or finish opening it. Each step the API asks for
 * is one passkey approval; the API decides how many there are. Resolves with
 * the Account once it is ready. Safe to call again after an interruption.
 *
 * `deviceKey` (the SDK's device key function, as `openTab` takes it): the same
 * approval then lets this device open Tabs, which a person's first Tab needs.
 * The API names the Account's address first (`/setup/account`), because the
 * browser keeps the key by it. A browser that can't keep a key opens the
 * Account without the device.
 */
export async function openAccount(config: AccountOperationConfig & {
  readonly deviceKey?: DexterDeviceKeyFunction;
}): Promise<DexterAccount> {
  const existing = await getAccount(config);
  if (existing?.status === 'ready' || existing?.status === 'held') return existing;
  config.onStep?.({
    step: existing?.nextStep ?? 'create-account', summary: '', statement: null, stepsRemaining: null, details: null, connection: null, tab: null,
    stopAll: null, signature: null, phase: 'preparing',
  });
  const device = config.deviceKey === undefined ? null : await deviceForOpening(config, config.deviceKey, existing);
  await runFlow(withNameOccasions(config), SETUP_ROUTE, device ? { device: { credential: device } } : {}, undefined,
    device ? { extend: () => ({ deviceClaims: Object.freeze([device]) }) } : undefined);
  const account = await getAccount(config);
  if (!account) malformed();
  // The Account is open: the keeper's occasion (C4), in case no step's own was taken; the opening has ended (C6).
  nameOccasionNow(config.identity, undefined, true);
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
  /** `code` for a request started from a typed code; `browser` for every other. Always `client.door`. */
  readonly door: 'browser' | 'code';
  /** Through the browser, `client.host` is where the person goes back to after approving. */
  readonly client: AccountConnectionClient;
  readonly scope: string;
  /** The starting figures. The owner may change them; see grantConnection. */
  readonly limits: AccountConnectionLimits;
  readonly payee: AccountConnectionDetails['payee'];
  /** The stores proposed for it. The owner approves all of them or some (`grantConnection`'s `stores`). Empty from an API
   * of the older kind, which names a `payee`. */
  readonly stores: readonly AccountTabSeller[];
  readonly expiresAt: string | null;
}

/** An agent connection on the owner's Account. */
export interface AccountConnection {
  readonly connectionId: string;
  /** The on-chain permission it pays under: what stopping it revokes, so the page can hold the approval to it. `null`
   * when the API does not say. */
  readonly permission: string | null;
  /** The agent's own record on chain: what stopping it ends. `null` for a connection of the older kind, whose stop revokes
   * its `permission`, and when the API does not say. */
  readonly agent: string | null;
  /** The stores it may pay at. Empty for a connection of the older kind. */
  readonly stores: readonly AccountTabSeller[];
  readonly client: AccountConnectionClient;
  readonly limits: AccountConnectionLimits;
  /**
   * `pending`: an approval that did not finish (stop it to abandon it); `stopped`: Dexter's servers no
   * longer sign for it; `revoked`: the permission is gone on chain.
   */
  readonly state: 'pending' | 'active' | 'stopped' | 'revoked';
  readonly createdAt: string | null;
  readonly stoppedAt: string | null;
  /**
   * Why it stopped: `owner`, the owner stopped it (alone or with Stop all);
   * `refresh_replayed`, Dexter stopped it because the agent's sign-in was
   * used twice, a sign that it may have been copied. `null` while it runs, or
   * when the API does not say.
   */
  readonly stoppedReason: 'owner' | 'refresh_replayed' | null;
  readonly revokedAt: string | null;
}


function connectionFrom(value: unknown): AccountConnection {
  if (!record(value) || !connectionKey(value.connectionId)) malformed();
  const state = connectionState(value.state);
  if (state === null) malformed();
  return Object.freeze({
    connectionId: value.connectionId, permission: address(value.permission) ? value.permission : null,
    agent: address(value.agent) ? value.agent : null, stores: storesFrom(value.stores), client: clientFrom(value.client), limits: limitsFrom(value.limits),
    state, createdAt: time(value.createdAt), stoppedAt: time(value.stoppedAt),
    stoppedReason: value.stoppedReason === 'owner' || value.stoppedReason === 'refresh_replayed' ? value.stoppedReason : null,
    revokedAt: time(value.revokedAt),
  });
}

/** Read an agent's OAuth request so the owner can review it before approving. */
export async function getConnectionRequest(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly requestId: string;
}): Promise<AccountConnectionReview> {
  if (!connectionKey(config.requestId)) throw new ConnectError('invalid_connection_request');
  const value = await call(config.identity, 'GET', `/connections/requests/${config.requestId}`, undefined, false, config.signal);
  if (!record(value) || value.requestId !== config.requestId || !text(value.scope, 80)) malformed();
  const client = clientFrom(value.client);
  // The top-level door and the client's must agree; an API from before doors sends neither (a browser request).
  if ((value.door ?? 'browser') !== client.door) malformed();
  return Object.freeze({
    requestId: value.requestId, door: client.door, client,
    scope: value.scope, limits: limitsFrom(value.limits), payee: payeeFrom(value.payee),
    stores: storesFrom(value.stores), expiresAt: time(value.expiresAt),
  });
}

/** Where the site's closing screen is: the code door's redirect after an approval or a no. */
const CODE_DOOR_DONE = 'https://dexter.cash/account/connect/done';

function codeDoorDone(value: unknown, result: 'connected' | 'denied'): string {
  let target: URL;
  try { target = new URL(String(value)); } catch { throw new ConnectError('connection_redirect_refused'); }
  if (`${target.origin}${target.pathname}` !== CODE_DOOR_DONE || target.searchParams.get('result') !== result) {
    throw new ConnectError('connection_redirect_refused');
  }
  return target.toString();
}

/**
 * Say no to a connection request (the review's "Don't connect"). Resolves with
 * the closing screen to go to; a code-started request's program learns of it
 * on its next poll. The API's refusals pass through: `request_used`,
 * `grant_sent` (the approval already went out: stop the connection instead),
 * `request_expired`, `unknown_request`.
 */
export async function denyConnectionRequest(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly requestId: string;
}): Promise<{ readonly state: 'denied'; readonly redirectUrl: string | null }> {
  if (!connectionKey(config.requestId)) throw new ConnectError('invalid_connection_request');
  const value = await call(config.identity, 'POST', `/connections/requests/${config.requestId}/deny`, {}, false, config.signal, true);
  if (!record(value) || value.state !== 'denied') malformed();
  const redirectUrl = value.redirectUrl === undefined || value.redirectUrl === null ? null : codeDoorDone(value.redirectUrl, 'denied');
  return Object.freeze({ state: 'denied' as const, redirectUrl });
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
 * person to, which must be on the host the reviewed request named. A request
 * started from a typed code has no host: its address is the site's closing
 * screen, and `redirectUrl` is `null` when the API sends none.
 *
 * `stores`: the addresses the owner chose among the request's, at least one;
 * left out, all of them. The approval the API prepares must name exactly those,
 * or it is refused before any passkey prompt. A person whose Account is not
 * open yet is answered `account_not_open` with nothing prepared: open it
 * (`openAccount`) and call this again; the request waits for it.
 */
export async function grantConnection(config: AccountOperationConfig & {
  readonly request: Pick<AccountConnectionReview, 'requestId' | 'client' | 'limits'> & Partial<Pick<AccountConnectionReview, 'stores'>>;
  readonly terms?: AccountConnectionTerms;
  readonly stores?: readonly string[];
}): Promise<AccountFlowResult & { readonly connectionId: string; readonly redirectUrl: string | null }> {
  const { request } = config;
  const fromCode = record(request) && record(request.client) && request.client.door === 'code';
  if (!record(request) || !connectionKey(request.requestId) || !record(request.client) ||
      !(fromCode ? request.client.host === null : hostName(request.client.host)) || !record(request.limits)) {
    throw new ConnectError('invalid_connection_request');
  }
  const mint = request.limits.perPayment.mint;
  const terms = termsFrom(config.terms ?? {
    perPayment: request.limits.perPayment.amount, budget: budgetCeiling(request.limits.budget).amount, endsAt: request.limits.endsAt,
  });
  // The stores chosen, all of them among those the owner reviewed; none on a request of the older kind.
  const proposed = (request.stores ?? []).map(store => store.address);
  const stores = config.stores === undefined ? proposed : [...config.stores];
  if (stores.some(store => !proposed.includes(store)) || new Set(stores).size !== stores.length || (proposed.length > 0 && stores.length === 0)) {
    throw new ConnectError('invalid_stores');
  }
  let promised: string | null = null;
  const result = await runFlow(config,
    { flow: 'connection', prepare: '/connections/grant/prepare', complete: '/connections/grant/complete' },
    { requestId: request.requestId, limits: {
      perPayment: { amount: terms.perPayment }, budget: { amount: terms.budget }, endsAt: terms.endsAt,
    }, ...(stores.length > 0 ? { stores } : {}) },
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
      // And exactly the stores.
      const named = connection.stores.map(store => store.address);
      if (named.length !== stores.length || stores.some(store => !named.includes(store))) throw new ConnectError('account_operation_mismatch');
      promised = connection.connectionId;
    });
  const connectionId = result.outcome.connectionId;
  const redirectUrl = result.outcome.redirectUrl;
  if (!connectionKey(connectionId) || (promised !== null && connectionId !== promised)) malformed();
  // Only a request the owner reviewed as code-started may end without an address, or on the site's closing screen.
  if (fromCode) {
    return Object.freeze({ ...result, connectionId, redirectUrl: redirectUrl === undefined ? null : codeDoorDone(redirectUrl, 'connected') });
  }
  if (!text(redirectUrl, 2048)) malformed();
  let target: URL;
  try { target = new URL(redirectUrl); } catch { throw new ConnectError('connection_redirect_refused'); }
  // The agent's code goes only back to the host the owner reviewed.
  if (target.protocol !== 'https:' || target.host.toLowerCase() !== (request.client.host as string).toLowerCase()) {
    throw new ConnectError('connection_redirect_refused');
  }
  return Object.freeze({ ...result, connectionId, redirectUrl: target.toString() });
}

/**
 * Stop an agent connection. Dexter's servers stop signing for it when the stop
 * is prepared; the owner's passkey then ends it on chain: the agent itself
 * (`agent`), or on a connection of the older kind its permission. Each step's
 * `connection` carries what it acts on, with any Tab it closes (`closes`), for
 * the SDK's loader (`asked`). More than one step where they do not fit one approval.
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

/** One permission a Stop all approval revokes on chain. */
export interface AccountStopAllPermission {
  /** `connection`: an agent connection's spending permission; `repayment`: a repayment grant; `tab`: a Tab's permission;
   * `other`: one this version has no name for, only on a step whose bytes the page's SDK reads (`passkeyOperation`). */
  readonly kind: 'connection' | 'repayment' | 'tab' | 'other';
  /** The connection's id, the repayment grant's id, or the Tab's address. */
  readonly id: string;
  /** The on-chain address of what is revoked, for the page to read back; `null` when the API does not say. */
  readonly permission: string | null;
  /** The app it belongs to, when the API has one on record. */
  readonly client: AccountConnectionClient | null;
}

/** What one Stop all approval revokes, as the API prepared it. */
export interface AccountStopAllDetails {
  /** The apps whose permissions this approval revokes on chain. `client` is `null` when the API has none on record. */
  readonly connections: readonly { readonly connectionId: string; readonly client: AccountConnectionClient | null }[];
  /**
   * Every permission this approval revokes, in order. Today's batches list
   * connections only; once the API sends Stop all as one list, it may also
   * name repayment grants and Tab permissions, all under one prompt.
   */
  readonly permissions: readonly AccountStopAllPermission[];
  /** How many connections Dexter's servers stopped when this step was prepared. */
  readonly stopped: number;
  /** Tabs under a stopped permission whose state the SDK could not read (`prepareStopAll`'s `unread`): the page shows each
   * as not closed. `null` when the API does not say. */
  readonly unread: readonly AccountStopAllUnread[] | null;
  /** What was named and not stopped, and why (`leftOut`). `null` when the API does not say. */
  readonly leftOut: readonly AccountStopAllLeftOut[] | null;
  /** The orders at a fixed price that no stop ends (`promised`). `null` when the API does not say. */
  readonly promised: readonly AccountPromisedOrder[] | null;
}

/** An order at a fixed price a seller has accepted: no stop undoes it. Amounts are in the token's smallest units. */
export interface AccountPromisedOrder {
  readonly tab: string;
  readonly permission: string;
  readonly seller: string;
  readonly mint: string;
  /** What the seller may still earn, until `until`; and what it earned and has not collected. */
  readonly unearned: string;
  readonly earnedUncollected: string;
  /** Unix seconds, as text. */
  readonly until: string;
}

/** A Tab whose permission is stopped and whose own state could not be read. */
export interface AccountStopAllUnread {
  readonly tab: string;
  readonly permission: string;
}

/** A permission Stop all named and did not revoke. `owner-changed`: it ended for new orders when the Account's owner key
 * changed, and the person closes its Tabs themselves (`tab`, when the permission was for one order). */
export interface AccountStopAllLeftOut {
  readonly kind: 'connection' | 'repayment' | 'tab';
  readonly permission: string;
  readonly reason: 'already-revoked' | 'not-on-chain' | 'owner-changed';
  readonly tab: string | null;
}

const LEFT_OUT_REASONS = ['already-revoked', 'not-on-chain', 'owner-changed'] as const;
type StillStanding = Pick<AccountStopAllDetails, 'unread' | 'leftOut' | 'promised'>;
/** The lists as an answer carries them. One that is there and odd is malformed: a Tab dropped here would be a Tab the
 * person is never told is still open. */
function stillStandingFrom(value: Record<string, unknown>): StillStanding {
  const listed = (entries: unknown): Record<string, unknown>[] | null => {
    if (entries === undefined || entries === null) return null;
    if (!Array.isArray(entries) || entries.length > STOP_ALL_MAX_PERMISSIONS || !entries.every(record)) malformed();
    return entries as Record<string, unknown>[];
  };
  const unread = listed(value.unread)?.map((entry): AccountStopAllUnread => {
    if (!address(entry.tab) || !address(entry.permission)) malformed();
    return Object.freeze({ tab: entry.tab, permission: entry.permission });
  });
  const leftOut = listed(value.leftOut)?.map((entry): AccountStopAllLeftOut => {
    if ((entry.kind !== 'connection' && entry.kind !== 'repayment' && entry.kind !== 'tab') || !address(entry.permission) ||
        !(LEFT_OUT_REASONS as readonly unknown[]).includes(entry.reason) ||
        (entry.tab !== undefined && entry.tab !== null && !address(entry.tab))) malformed();
    return Object.freeze({ kind: entry.kind, permission: entry.permission,
      reason: entry.reason as AccountStopAllLeftOut['reason'], tab: (entry.tab as string | null | undefined) ?? null });
  });
  const promised = listed(value.promised)?.map((entry): AccountPromisedOrder => {
    if (!address(entry.tab) || !address(entry.permission) || !address(entry.seller) || !address(entry.asset) ||
        !wholeUnits(entry.unearned) || !wholeUnits(entry.earnedUncollected) || !wholeUnits(entry.until)) malformed();
    return Object.freeze({ tab: entry.tab, permission: entry.permission, seller: entry.seller, mint: entry.asset,
      unearned: entry.unearned, earnedUncollected: entry.earnedUncollected, until: entry.until });
  });
  return { unread: unread ? Object.freeze(unread) : null, leftOut: leftOut ? Object.freeze(leftOut) : null,
    promised: promised ? Object.freeze(promised) : null };
}
const wholeUnits = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
/** The same, never refusing: an odd list reads as `null`, "not said", with `odd` for the flow to remember. NOTHING THE API
 * SAYS BESIDE A STOP KEEPS A PERSON FROM IT (Dec 30, 2026), once the page's SDK reads what the bytes stop. */
function stillStandingOr(value: Record<string, unknown>): StillStanding & { readonly odd: readonly (keyof StillStanding)[] } {
  const odd: (keyof StillStanding)[] = [];
  const one = <K extends keyof StillStanding>(key: K): StillStanding[K] => {
    try { return stillStandingFrom({ [key]: value[key] })[key]; } catch { odd.push(key); return null as StillStanding[K]; }
  };
  return { unread: one('unread'), leftOut: one('leftOut'), promised: one('promised'), odd };
}

/** PROVISIONAL until the API names it: the one-list form's field and its kinds. Today's `connections` batches keep working. */
const STOP_ALL_PERMISSIONS_FIELD = 'permissions';
/** A sanity bound only: the programs fit about 56 revokes in one approval; the final maximum is the API's to state. */
const STOP_ALL_MAX_PERMISSIONS = 256;

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

const optionalClient = (value: unknown) => value === undefined || value === null ? null : clientFrom(value);

/** `read`: the step carries the prepared approval, which the page's SDK reads and words for itself. What the API lists beside
 * it then only names things, so an entry that can't be read is left out and one of a new kind is `other`; the stop goes on. */
function stopAllDetailsFrom(value: unknown, read: boolean): AccountStopAllDetails {
  if (read) {
    const said = record(value) ? value : {}, list = (entries: unknown) => (Array.isArray(entries) ? entries.filter(record) : []);
    const named = new Map<string, AccountStopAllPermission>();
    const name = (kind: AccountStopAllPermission['kind'], id: unknown, entry: Record<string, unknown>) => {
      if (!text(id, 128)) return;
      let client: AccountConnectionClient | null = null;
      try { client = optionalClient(entry.client); } catch { /* named by its id alone */ }
      if (!named.has(`${kind}:${id}`)) named.set(`${kind}:${id}`, Object.freeze({ kind, id, permission: address(entry.permission) ? entry.permission : null, client }));
    };
    for (const entry of list(said.connections)) name('connection', entry.connectionId, entry);
    for (const entry of list(said[STOP_ALL_PERMISSIONS_FIELD])) {
      name(entry.kind === 'connection' || entry.kind === 'repayment' || entry.kind === 'tab' ? entry.kind : 'other', entry.id, entry);
    }
    const permissions = [...named.values()], { unread, leftOut, promised } = stillStandingOr(said);
    return Object.freeze({ connections: Object.freeze(permissions.filter(entry => entry.kind === 'connection').map(entry => Object.freeze({ connectionId: entry.id, client: entry.client }))),
      permissions: Object.freeze(permissions), stopped: count(said.stopped) ?? 0, unread, leftOut, promised });
  }
  if (!record(value) || count(value.stopped) === null) malformed();
  const listed = value[STOP_ALL_PERMISSIONS_FIELD];
  if ((value.connections !== undefined && !Array.isArray(value.connections)) || (listed !== undefined && !Array.isArray(listed))) malformed();
  const permissions: AccountStopAllPermission[] = [];
  for (const entry of (value.connections ?? []) as unknown[]) {
    if (!record(entry) || !connectionKey(entry.connectionId)) malformed();
    permissions.push(Object.freeze({ kind: 'connection', id: entry.connectionId, permission: address(entry.permission) ? entry.permission : null, client: optionalClient(entry.client) }));
  }
  for (const entry of (listed ?? []) as unknown[]) {
    if (!record(entry)) malformed();
    // A permission connect can't name would be revoked unseen: the whole step is refused before the prompt.
    if (entry.kind !== 'connection' && entry.kind !== 'repayment' && entry.kind !== 'tab') {
      throw new ConnectError('account_operation_mismatch', 'Stop all names a permission this version does not know');
    }
    if (entry.kind === 'tab' ? !tabKey(entry.id) : !connectionKey(entry.id)) malformed();
    permissions.push(Object.freeze({ kind: entry.kind, id: entry.id as string, permission: address(entry.permission) ? entry.permission : null, client: optionalClient(entry.client) }));
  }
  if (permissions.length === 0 || permissions.length > STOP_ALL_MAX_PERMISSIONS ||
      new Set(permissions.map(entry => `${entry.kind}:${entry.id}`)).size !== permissions.length) malformed();
  const connections = permissions.filter(entry => entry.kind === 'connection')
    .map(entry => Object.freeze({ connectionId: entry.id, client: entry.client }));
  return Object.freeze({ connections: Object.freeze(connections), permissions: Object.freeze(permissions), stopped: value.stopped as number,
    ...stillStandingFrom(value) });
}

/**
 * Stop every agent connection at once. Dexter's servers stop signing for all
 * of them when the first step is prepared, before any prompt. Each passkey
 * approval (`revoke-permissions`) then revokes the permissions its step lists
 * on chain: today a batch at a time, following `next` while the API says more
 * remain; once the API sends Stop all as one list (spending grants, repayment
 * grants and Tab permissions together), the same call takes it as one step and
 * one prompt. When nothing is left to revoke on chain, it finishes with no
 * prompt at all.
 *
 * `stopped` is how many connections this press stopped on Dexter's servers;
 * `revoked` lists every permission revoked on chain, by kind (`connection`,
 * `repayment` or `tab`). `stoppedKinds` and `notStopped` are what the flow's
 * final answer says it stopped and did not stop; each is `null` when that
 * answer carries none of it or anything odd, and never refuses the call.
 */
export async function stopAllConnections(config: AccountOperationConfig): Promise<AccountFlowResult & {
  readonly stopped: number;
  readonly revoked: readonly AccountRevokedPermission[];
  /** The kinds the store says it stopped (`apps` today), or `null`. */
  readonly stoppedKinds: readonly string[] | null;
  /** What it did not stop: `openTabs` is a count from Dexter's own records and names no Tab. `null` when not said. */
  readonly notStopped: { readonly openTabs: number } | null;
  /** Every Tab whose state could not be read, over the whole flow, once each; `null` when no answer said. */
  readonly unread: readonly AccountStopAllUnread[] | null;
  /** Every permission named and not revoked, over the whole flow, once each; `null` when no answer said. */
  readonly leftOut: readonly AccountStopAllLeftOut[] | null;
  /** The orders at a fixed price that no stop ends; `null` when no answer said. Each of the three is `null` too when any
   * answer said it in a form this version can't read: that is not the same as none. */
  readonly promised: readonly AccountPromisedOrder[] | null;
}> {
  const seen: { stopped: number | null; report: StopAllReport | null } = { stopped: null, report: null };
  // The last answer to speak of a Tab or a permission is the newest read of it; one named earlier and not since stays.
  const unread = new Map<string, AccountStopAllUnread>(), leftOut = new Map<string, AccountStopAllLeftOut>();
  const promised = new Map<string, AccountPromisedOrder>(), odd = new Set<keyof StillStanding>();
  let saidUnread = false, saidLeftOut = false, saidPromised = false;
  const standing = (answer: unknown) => {
    if (!record(answer)) return;
    const said = stillStandingOr(answer);
    for (const key of said.odd) odd.add(key);
    if (said.promised) { saidPromised = true; for (const entry of said.promised) promised.set(entry.tab, entry); }
    if (said.unread) { saidUnread = true; for (const entry of said.unread) unread.set(entry.tab, entry); }
    if (said.leftOut) { saidLeftOut = true; for (const entry of said.leftOut) leftOut.set(`${entry.kind}:${entry.permission}`, entry); }
  };
  const revoked: AccountRevokedPermission[] = [];
  const result = await runFlow(config,
    { flow: 'connection', prepare: '/connections/stop-all/prepare', complete: '/connections/revoke/complete' },
    {},
    (step, { stopAll }, answer) => {
      // The owner approves revoking the listed permissions and nothing else.
      if (step !== STOP_ALL_STEP || stopAll === null) throw new ConnectError('account_operation_mismatch');
      seen.stopped ??= stopAll.stopped;
      standing(answer.details);
    },
    {
      // The flow's final answer is either the prepare that says nothing is left or the last complete (`next` null).
      finished: answer => { seen.stopped ??= count(answer.stopped) ?? 0; seen.report = stopAllReportFrom(answer); standing(answer); },
      confirmed: step => {
        for (const entry of step.revoked ?? []) {
          if (!revoked.some(seen => seen.kind === entry.kind && seen.id === entry.id)) revoked.push(entry);
        }
        if (step.next === null) seen.report = step.stopAllReport ?? null;
      },
    });
  return Object.freeze({ ...result, stopped: seen.stopped ?? 0, revoked: Object.freeze(revoked),
    stoppedKinds: seen.report?.stoppedKinds ?? null, notStopped: seen.report?.notStopped ?? null,
    unread: saidUnread && !odd.has('unread') ? Object.freeze([...unread.values()]) : null,
    leftOut: saidLeftOut && !odd.has('leftOut') ? Object.freeze([...leftOut.values()]) : null,
    promised: saidPromised && !odd.has('promised') ? Object.freeze([...promised.values()]) : null });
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
    {}, false, config.signal, true);
  if (!record(value) || value.state !== 'declined') malformed();
  return Object.freeze({ state: 'declined' as const });
}

// ---- Tabs ------------------------------------------------------------------
// The owner's open Tabs with sellers, and closing one. A close takes effect
// after a grace period: until `closeAt` the seller can still bill work already
// done. The unused part stays held until the seller's end has run (`standing`).

/** A seller the Account has a Tab with. */
export interface AccountTabSeller {
  readonly host: string | null;
  readonly name: string | null;
  readonly address: string;
  /** The seller's Indexter provider slug, as the API sends it, or `null` when Indexter's record and the seller disagree. */
  readonly slug: string | null;
}

/** One of the owner's Tabs. */
export interface AccountTab {
  readonly tabId: string;
  /** The on-chain permission it opened under: what stopping it revokes. `null` when the API does not say. */
  readonly permission: string | null;
  readonly seller: AccountTabSeller;
  readonly cap: AccountAmount;
  readonly used: AccountAmount;
  readonly opensAt: string | null;
  readonly endsAt: string | null;
  readonly state: 'open' | 'closing' | 'ended';
  /**
   * Why billing on the Tab is ending or has ended: `close` (the owner asked to close it), `revoke` (the permission it
   * opened under was revoked), `stop` (a stop was recorded), `expired` (it ended after its end date), `limit-used`
   * (its limit was used, so nothing was freed). `null` for an open Tab, and for an ended Tab with none of these on
   * record. A closing Tab's cause is `close`, `revoke`, `stop` or `expired` (in the second where its permission and the
   * Tab end together). From a list that carries no cause, `close` for a closing Tab and `null` otherwise.
   */
  readonly cause: 'close' | 'revoke' | 'stop' | 'expired' | 'limit-used' | null;
  /**
   * Set when the owner asked to close the Tab: when it was asked for, when it takes effect, and what had been billed
   * then. `null` for a Tab closing by a revoke or a stop with no request: read `state`, not this, to know a Tab is closing.
   * `requestedAt` is the moment the owner asked while the Tab stands, and `null` once its money is released (the chain
   * then keeps no record of it) or when the list does not say: print it only when it is there. On a released Tab
   * `closeAt` is when billing closed.
   */
  readonly close: { readonly requestedAt: string | null; readonly closeAt: string; readonly billedAtRequest: AccountAmount | null } | null;
  /** Set when an agent connection opened the Tab. */
  readonly connectionId: string | null;
  /**
   * Whether the program would accept the owner's close request now, as the API says. It can be `true` for a Tab
   * closing by a revoke or a stop, or ended with its money still held: the owner's close frees that money before the
   * Tab's end date. From a list that carries no cause, only an open Tab reads `true`.
   */
  readonly canClose: boolean;
  /**
   * Whether the Tab can be ended now, by anyone, which is what frees its held money, as the package's call says.
   * `null` when the list does not carry it or carries anything but `true` or `false`: a page then says the more
   * careful sentence. It never refuses the list.
   */
  readonly endable: boolean | null;
  /** The first moment anyone may end the Tab, as the list says; `null` when absent or not a time. It never refuses the list. */
  readonly endableAt: string | null;
  /**
   * For an ended Tab: the API reports that nothing is owed. It does not say the
   * Tab's hold is released: `standing` does. Always `false` for a Tab that has not ended.
   */
  readonly settled: boolean;
  /** The Tab's tail in the token's smallest units, when the route carries it; `null` until then. */
  readonly tail: string | null;
  // The standing fields are read together: all are `null` when the list does not carry them, or when any one of them
  // is not as the API describes it. A page says released only when `standing` is released or gone. From a list that
  // carries no cause the group is seven; when the list carries `cause` it is the six other than `billingEndsAt`,
  // which is then read on its own.
  /** The chain's own standing: `open`, `in-effect` (the store's end has not run), `released` (it has), `gone` (closed, no longer on chain). */
  readonly standing: 'open' | 'in-effect' | 'released' | 'gone' | null;
  /** What the store may still bill until `billingEndsAt`; "0" for `released` and `gone`. */
  readonly canStillBill: AccountAmount | null;
  /**
   * When billing on the Tab ends or ended: after it nothing more can be billed and the Tab can be ended. Set for every
   * closing Tab, whatever its cause. `null` for `gone`, and for an ended Tab revoked with no recorded time. When the
   * list carries `cause` it is read on its own: a bad value among the other six does not blank it.
   */
  readonly billingEndsAt: string | null;
  /** What is still set aside; "0" for `released` and `gone`. */
  readonly held: AccountAmount | null;
  /** For `released` and `gone`: the cap less what was billed; `null` while `standing` is `open` or `in-effect`. */
  readonly released: AccountAmount | null;
  /** The signature of the store's end transaction, once it has landed. */
  readonly releasedSignature: string | null;
  /** When the store's last close landed and the Tab left the chain. */
  readonly tabClosedAt: string | null;
}

/** What closing a Tab does, as the API prepared it. */
export interface AccountTabCloseDetails {
  readonly tabId: string;
  readonly seller: AccountTabSeller | null;
  readonly used: AccountAmount | null;
  readonly returning: AccountAmount | null;
  /** Until when the store can still bill, as the step carries it (never computed here): the close takes effect then. */
  readonly closeAt: string;
  /** The Tab's tail in the token's smallest units, when the route carries it; `null` until then. */
  readonly tail: string | null;
}

const tabKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

function sellerFrom(value: unknown): AccountTabSeller {
  if (!record(value) || !address(value.address) ||
      (value.host !== null && value.host !== undefined && !hostName(value.host)) ||
      (value.name !== null && value.name !== undefined && !text(value.name, 80))) malformed();
  return Object.freeze({ host: value.host ? (value.host as string).toLowerCase() : null,
    name: (value.name as string | null | undefined) ?? null, address: value.address, slug: slugFrom(value.slug) });
}

/** The Indexter provider slug, passed through untouched; anything but a string reads as `null`. */
const slugFrom = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;

const optionalAmount = (value: unknown) => value === null || value === undefined ? null : amountFrom(value);

/** A transaction signature: base58, 64 to 88 characters. */
const transactionSignature = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);

const NO_STANDING = Object.freeze({
  standing: null, canStillBill: null, billingEndsAt: null, held: null, released: null, releasedSignature: null, tabClosedAt: null,
});

/**
 * The Tab list's seven standing fields, read together. No `standing` is a server that does not send them yet. Any of
 * the seven not as the API describes it makes all seven `null`, and the Tab still reads by its own rules. For a Tab
 * that carries `cause` (`alone`), `billingEndsAt` is read on its own and the other six are the group.
 */
function standingFrom(value: Record<string, unknown>, cap: AccountAmount, alone: boolean): Pick<AccountTab, keyof typeof NO_STANDING> {
  const billingEndsAt = time(value.billingEndsAt);
  const blank = alone ? Object.freeze({ ...NO_STANDING, billingEndsAt }) : NO_STANDING;
  const { standing } = value;
  if (standing !== 'open' && standing !== 'in-effect' && standing !== 'released' && standing !== 'gone') return blank;
  const given = (field: unknown) => field !== null && field !== undefined;
  // An amount in the cap's token, or null: a refusal from amountFrom is caught here, so these never refuse the Tab.
  const amount = (field: unknown) => {
    try { const read = amountFrom(field); return read.mint === cap.mint ? read : null; } catch { return null; }
  };
  const canStillBill = amount(value.canStillBill), held = amount(value.held);
  const released = given(value.released) ? amount(value.released) : null;
  const tabClosedAt = time(value.tabClosedAt);
  if (canStillBill === null || held === null || (given(value.released) && released === null) ||
      // Released money is named for released and gone, and only for them.
      (released !== null) !== (standing === 'released' || standing === 'gone') ||
      (!alone && given(value.billingEndsAt) && billingEndsAt === null) || (given(value.tabClosedAt) && tabClosedAt === null) ||
      (given(value.releasedSignature) && !transactionSignature(value.releasedSignature))) return blank;
  return Object.freeze({ standing, canStillBill, billingEndsAt, held, released,
    releasedSignature: transactionSignature(value.releasedSignature) ? value.releasedSignature : null, tabClosedAt });
}

function tabFrom(value: unknown): AccountTab {
  if (!record(value) || !tabKey(value.tabId) || (value.state !== 'open' && value.state !== 'closing' && value.state !== 'ended')) malformed();
  let close: AccountTab['close'] = null;
  if (value.close !== null && value.close !== undefined) {
    const c = value.close;
    const closeAt = record(c) ? time(c.closeAt) : null;
    if (!record(c) || closeAt === null) malformed();
    close = Object.freeze({ requestedAt: time(c.requestedAt), closeAt, billedAtRequest: optionalAmount(c.billedAtRequest) });
  }
  // A list from a store that sends no cause is read as it always was: a closing Tab is one the owner asked to close.
  const carriesCause = value.cause !== undefined;
  if (!carriesCause && value.state === 'closing' && close === null) malformed();
  const cause = carriesCause ? causeFrom(value, close) : value.state === 'closing' ? 'close' : null;
  const cap = amountFrom(value.cap);
  const used = amountFrom(value.used);
  if (cap.mint !== used.mint) malformed();
  const canClose = record(value.actions) && value.actions.canClose === true;
  return Object.freeze({
    tabId: value.tabId, permission: address(value.permission) ? value.permission : null, seller: sellerFrom(value.seller), cap, used,
    opensAt: time(value.opensAt), endsAt: time(value.endsAt), state: value.state as AccountTab['state'], cause, close,
    connectionId: connectionKey(value.connectionId) ? value.connectionId : null,
    // With a cause on the Tab, the package's answer alone: a close may be asked for a Tab that is not open.
    canClose: carriesCause ? canClose : canClose && value.state === 'open',
    endable: typeof value.endable === 'boolean' ? value.endable : null,
    endableAt: time(value.endableAt),
    settled: value.state === 'ended' && value.settled === true,
    tail: optionalUnits(value.tail),
    ...standingFrom(value, cap, carriesCause),
  });
}

const TAB_CAUSES = ['close', 'revoke', 'stop', 'expired', 'limit-used'] as const;

/**
 * The cause of a Tab that carries one, checked against its state. A closing Tab is closing by the owner's close, a
 * revoke, a stop, or its permission running out (`expired`), and always says when its billing ends. `close` is said only where the owner's request is on the Tab.
 */
function causeFrom(value: Record<string, unknown>, close: AccountTab['close']): AccountTab['cause'] {
  const { cause, state } = value;
  if (cause !== null && !(TAB_CAUSES as readonly unknown[]).includes(cause)) malformed();
  if (state === 'open' && cause !== null) malformed();
  // `expired`: in the second where a Tab's permission and the Tab end together, the store reads it as closing.
  if (state === 'closing' && cause !== 'close' && cause !== 'revoke' && cause !== 'stop' && cause !== 'expired') malformed();
  if (state === 'closing' && time(value.billingEndsAt) === null) malformed();
  if (cause === 'close' && close === null) malformed();
  return cause as AccountTab['cause'];
}

const optionalUnits = (value: unknown): string | null => units(value) ? value : null;

function tabCloseFrom(value: unknown): AccountTabCloseDetails {
  const closeAt = record(value) ? time(value.closeAt) : null;
  // The close step must say until when the store can bill: the screen shows it, and connect never works it out.
  if (!record(value) || !tabKey(value.tabId) || closeAt === null) malformed();
  return Object.freeze({
    tabId: value.tabId,
    seller: value.seller === null || value.seller === undefined ? null : sellerFrom(value.seller),
    used: optionalAmount(value.used), returning: optionalAmount(value.returning), closeAt, tail: optionalUnits(value.tail),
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

// ---- Opening a Tab -----------------------------------------------------------
// The API calls the SDK's prepareOpenTab (contract section 5); the page never
// talks to a chain. A quote fixes the terms before anything is signed; the
// opening then runs its steps through the shared approval step. A passkey
// owner's opening (the SDK's issuer form) is one prompt over one list, the
// opening its last member, checked member by member before it is shown; this
// device's key then co-signs that same transaction, checked before it signs.
// Under a permission that already stands (the SDK's permission form) this
// device's key signs the opening alone, with no prompt. The routes' envelope
// is read in tabOpenWire.ts.

const TAB_OPEN_ROUTE: FlowRoute = { flow: 'tab', prepare: '/tabs/open/prepare', complete: '/tabs/open/complete' };
/** Quotes this page made, by id, until they lapse: `openTab({ quoteId })` sends the quote's own fields again. */
const quotesMade = new Map<string, TabOpenQuote>();
const GRANT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * A quote: the terms the opening will commit to, fixed for ten minutes. Fields
 * the API adds for the first screen pass through untouched (whether the store
 * asks for identity, its grant recipient key, the seller, `prompts`).
 */
export interface TabOpenQuote {
  readonly [extra: string]: unknown;
  readonly status: 'quoted';
  readonly quoteId: string;
  /** When the quote lapses (ISO 8601). */
  readonly expiresAt: string;
  /** What the opening commits to; the identity grant names `terms.tab` and `terms.termsDigest`. */
  readonly terms: OpenTabTermsJson;
  /** What was asked, as checked: `openTab` sends it again with the quote. */
  readonly request: OpenTabRequest;
  /** This device's opener PUBLIC key (its base58 address), which the quote named; check `registers.credential` against it. */
  readonly opener: string;
  /** How many passkey prompts the opening will take as prepared now, and 1 when the page will make an identity grant (contract 13). */
  readonly prompts?: { readonly tab: number; readonly identityGrant: number };
}

/** What `openTab` tells the page as each prompt is about to be shown. */
export interface TabOpenPrompt {
  readonly operationId: string;
  /** `open-tab` when the prompt holds the opening (the issuer form); otherwise its first member's kind. */
  readonly kind: AccountStepMembers['kind'];
  readonly position: AccountStepPosition | null;
  readonly members: readonly AccountStepMember[];
  readonly memberCount: number;
  readonly lineCount: number;
  /** The SDK's lines as the API sent them, untouched (`null` when none): see `AccountStepView.lines`. */
  readonly lines: readonly string[] | null;
  /** The SDK's prepared approval, untouched (`null` when none): the page's SDK words the prompt from it. */
  readonly passkeyOperation: Readonly<Record<string, unknown>> | null;
  /** The server's whole copy of the statement, untouched (`null` when none): see `AccountStepView.serverCopy`. */
  readonly serverCopy: Readonly<Record<string, unknown>> | null;
}

export type { TabOpenEarly, TabOpenRefused, TabSdkRefused } from './tabOpenWire';

export type TabQuoteResult = TabOpenQuote | TabOpenEarly | TabSdkRefused;

export type OpenTabOutcome =
  | {
      readonly status: 'open';
      readonly signatures: readonly string[];
      /** The Tab's address, read back from the chain by the API. */
      readonly tabId: string;
      readonly state: 'open';
      readonly terms: OpenTabTermsJson;
      readonly identityGrantId: string | null;
    }
  /** The Tab already exists (a retry after it landed): nothing to sign. */
  | Extract<TabOpenEarly, { status: 'recorded' }>
  /** Refused before anything was signed (setup missing, a paused Account, a stale or lapsed quote, a grant for other terms), or raced: nothing landed. */
  | TabOpenRefused;

function opening(detail: string): never {
  throw new ConnectError('account_operation_mismatch', detail);
}

async function principalOf(config: Pick<AccountOperationConfig, 'identity' | 'signal'>): Promise<string> {
  const account = await getAccount(config);
  if (!account) throw new ConnectError('account_not_open', 'Open the Account before opening a Tab');
  return account.principal;
}

/**
 * Ask for an opening's terms before anything is signed: the store's offer,
 * the cap and the end the page chose (`expiresAt` from the offer's range).
 * `deviceKey` is the SDK's device key function (`@dexterai/account/device-key`):
 * this device's key is made through it if it has none, and only its public
 * key goes to the API. Without it the quote is refused
 * (`device_key_function_missing`). Make the identity grant against
 * `terms.tab` and `terms.termsDigest`, then pass the quote to `openTab`.
 */
export async function quoteTab(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly open: OpenTabRequest;
  readonly deviceKey: DexterDeviceKeyFunction;
}): Promise<TabQuoteResult> {
  const request = checkOpenTabRequest(config.open);
  // Refused before any request: connect never makes a key of its own.
  requireDeviceKeyFunction(config.deviceKey);
  const key = (await deviceKeyFrom(config.deviceKey, await principalOf(config), true))!;
  let value: unknown;
  try {
    value = await call(config.identity, 'POST', '/tabs/open/quote', { ...request, opener: { credential: key.address } }, false, config.signal);
  } catch (cause) {
    const early = tabRefusalFrom(cause, null);
    if (early && (early.status === 'unavailable' || early.status === 'principal-not-active' || early.status === 'sdk-refused')) return early;
    throw cause;
  }
  if (record(value) && value.status === 'recorded') return tabRecordedFrom(value);
  if (!record(value) || !text(value.quoteId, 200) || time(value.expiresAt) === null) malformed();
  const terms = tabTermsFrom(value.terms);
  checkQuotedTerms(terms, request);
  // The quote reaches the page whole: what the API adds for the first screen passes through, beside the checked fields.
  const { quoteId: _q, expiresAt: _e, terms: _t, status: _s, request: _r, opener: _o, ...extra } = value;
  const quote: TabOpenQuote = Object.freeze({
    ...extra, status: 'quoted', quoteId: value.quoteId, expiresAt: value.expiresAt as string, terms, request, opener: key.address,
  });
  for (const [id, made] of quotesMade) if (Date.parse(made.expiresAt) <= Date.now()) quotesMade.delete(id);
  quotesMade.set(quote.quoteId, quote);
  return quote;
}

/** Check a quote the page hands back, as `quoteTab` returned it. */
function quoteFrom(value: unknown): TabOpenQuote {
  if (!record(value) || value.status !== 'quoted' || !text(value.quoteId, 200) || !isAddress(value.opener)) {
    throw new ConnectError('invalid_tab_open', 'openTab needs the quote quoteTab returned');
  }
  const request = checkOpenTabRequest(value.request);
  const terms = tabTermsFrom(value.terms);
  checkQuotedTerms(terms, request);
  return value as unknown as TabOpenQuote;
}

/**
 * Open a Running Tab from a quote. A passkey owner's opening is one prompt
 * (register this device, the own-money setup on a first Tab, the Tab's
 * budget, its permission and the opening itself), checked member by member
 * against the quote before it is shown, through the shared approval step;
 * this device's key then checks the message of that same transaction and
 * co-signs it, with no second prompt. Under a permission that already stands,
 * this device's key checks and signs the opening alone. Never asks for PRF
 * output. A race with another approval on the Account answers `raced`:
 * nothing landed; quote again and approve once more.
 *
 * `programs` are the program addresses of the SDK build the page ships (its
 * ClaimsCore and PrincipalRegistry, from `@dexterai/account`): a message this
 * device signs may call only those, compute budget, and the secp256r1 check
 * that carries the passkey's proof. connect pins no Dexter program address of
 * its own. `deviceKey` is the same SDK device key function the quote used;
 * nothing is signed except by the key it reports, and only when that is the
 * quote's.
 */
export async function openTab(config: AccountOperationConfig & ({
  /** The quote `quoteTab` returned. */
  readonly quote: TabOpenQuote; readonly quoteId?: never;
} | {
  /** Or its id: a quote this page made with `quoteTab`, not yet lapsed. */
  readonly quoteId: string; readonly quote?: never;
}) & {
  readonly identityGrantId?: string;
  readonly programs: readonly string[];
  /** The SDK's device key function (`@dexterai/account/device-key`). */
  readonly deviceKey: DexterDeviceKeyFunction;
  /** Each prompt as it is about to be shown, after its members are checked: match the screen's approval by `operationId`. */
  readonly onPrompt?: (prompt: TabOpenPrompt) => void;
}): Promise<OpenTabOutcome> {
  refuseTabOpenPrf(config);
  const made = config.quote ?? (typeof config.quoteId === 'string' ? quotesMade.get(config.quoteId) : undefined);
  if (made === undefined) throw new ConnectError('invalid_tab_open', 'No quote with that id was made on this page: quote again');
  const quote = quoteFrom(made);
  const { identityGrantId } = config;
  if (identityGrantId !== undefined && (typeof identityGrantId !== 'string' || !GRANT_ID.test(identityGrantId))) {
    throw new ConnectError('invalid_tab_open', 'identityGrantId must be an identifier');
  }
  const programs = config.programs;
  if (!Array.isArray(programs) || programs.length === 0 || !programs.every(isAddress)) {
    throw new ConnectError('invalid_tab_open', 'programs must be the SDK build\'s program addresses');
  }
  requireDeviceKeyFunction(config.deviceKey);
  const key = await deviceKeyFrom(config.deviceKey, await principalOf(config), false);
  if (!key || key.address !== quote.opener) {
    throw new ConnectError('opener_key_unavailable', 'This device\'s opener key is not the one the quote named: quote again');
  }
  const expected = { opener: key.address, request: quote.request, terms: quote.terms };
  // The prompt shown and not yet approved, and the one the passkey approved: the co-signature is for that list only.
  const seen: { early?: Extract<TabOpenEarly, { status: 'recorded' }> | OpenTabRaced; shown?: AccountStepMembers; approved?: AccountStepMembers } = {};
  const body = { ...quote.request, opener: { credential: key.address }, quoteId: quote.quoteId, ...(identityGrantId ? { identityGrantId } : {}) };
  try {
    const result = await runFlow(withNameOccasions(config), TAB_OPEN_ROUTE, body,
      (step, _prepared, answer) => checkTabPrompt(step, answer),
      {
        early: answer => {
          const early = tabEarlyAnswerFrom(answer, quote.terms.tab);
          if (early === null) return false;
          seen.early = early;
          return true;
        },
        extend: (answer, promptsDone, sdk) => {
          const wire = tabPromptFrom(answer);
          if (wire.terms !== undefined) checkSameTerms(tabTermsFrom(wire.terms), quote.terms);
          const shown = tabStepMembersFrom(wire.members, expected);
          seen.shown = shown;
          const { kind, members, memberCount, lineCount } = shown;
          const position = stepPosition(promptsDone, wire.stepsRemaining);
          config.onPrompt?.(Object.freeze({ operationId: wire.operationId, kind, position, members, memberCount, lineCount,
            lines: sdk.lines, passkeyOperation: sdk.passkeyOperation, serverCopy: sdk.serverCopy }));
          return { kind, position, members, memberCount, lineCount, operationId: wire.operationId };
        },
        confirmed: step => {
          // Only a list the passkey approved and the API holds unsent (no signature yet) may be co-signed next.
          seen.approved = step.signature === null ? seen.shown : undefined;
          seen.shown = undefined;
        },
        holds: tabHeldUntil,
        signing: {
          is: isTabSigning,
          sign: async answer => {
            const wire = tabSigningFrom(answer);
            if (wire.terms !== undefined) checkSameTerms(tabTermsFrom(wire.terms), quote.terms);
            if (wire.signer !== key.address) opening('the step to sign is not for this device\'s key');
            let signed: { readonly feePayer: string };
            let view: Partial<AccountStepView>;
            if (wire.form === 'cosign') {
              // The issuer form: the same transaction the passkey just approved, its steps that prompt's members.
              const approved = seen.approved;
              if (!approved || approved.kind !== 'open-tab') opening('there is no approved list for this device to co-sign');
              const transaction = tabTransactionFrom(wire.transaction, { opener: key.address, approved: approved.members.map(member => member.name) });
              signed = transaction;
              view = { kind: 'opener-cosigns', position: null, members: approved.members, memberCount: approved.memberCount,
                lineCount: approved.lineCount, operationId: wire.operationId, opening: Object.freeze({ ...(wire.transaction as Record<string, unknown>) }) };
            } else {
              // The permission form: the opening alone, under a permission that already stands.
              signed = tabOpeningStepFrom(wire.opening, expected);
              view = { kind: 'opener-signs', position: null, members: Object.freeze([]), memberCount: 0, lineCount: 0,
                operationId: wire.operationId, opening: Object.freeze({ ...(wire.opening as Record<string, unknown>) }) };
            }
            if (wire.feePayer !== signed.feePayer) opening('the stated fee payer is not the first signer');
            if (wire.programs.some(program => !NATIVE_OPENING_PROGRAMS.includes(program) && !programs.includes(program))) {
              opening('the message calls a program the page\'s SDK build does not have');
            }
            checkOpenerMessage(wire.message, { feePayer: wire.feePayer, opener: key.address, tabId: quote.terms.tab, programs: wire.programs });
            seen.approved = undefined;
            const signature = await key.sign(wire.message);
            return { operationId: wire.operationId, step: wire.step, body: tabSigningBody(wire.operationId, signature), view };
          },
        },
      });
    if (seen.early) return seen.early;
    if (result.outcome.tabId !== quote.terms.tab || result.outcome.state !== 'open') malformed();
    const grant = result.outcome.identityGrantId ?? null;
    if (identityGrantId !== undefined && grant !== identityGrantId) malformed();
    // The Tab is open, so the Account's set-up has been done: the keeper's occasion (C4); the opening has ended (C6).
    nameOccasionNow(config.identity, undefined, true);
    return Object.freeze({
      status: 'open', signatures: result.signatures, tabId: quote.terms.tab, state: 'open', terms: quote.terms, identityGrantId: grant,
    });
  } catch (cause) {
    const refused = tabRefusalFrom(cause, quote.terms.tab);
    if (refused) return refused;
    throw cause;
  }
}

// ---- Identity grants -----------------------------------------------------------
// A grant lets one recipient (a store at a Tab's opening, or a case's reader)
// open the person's sealed identity. The page builds the request and the
// sealed envelope with the SDK; connect carries them and runs the owner's one
// prompt through the shared passkey step (contract sections 1 and 2). Only the
// owner's passkey approves a grant; revoking needs no prompt.

/** A grant as the API created it: the whole binding (the API's four fields added) and the approval's WebAuthn options. */
export interface AccountGrantCreated {
  readonly status: 'created';
  readonly binding: Readonly<Record<string, unknown>> & { readonly id: string; readonly scope: 'case' | 'tab' };
  /** The approval challenge's options; the page recomputes the challenge with the SDK and passes it to `approveGrant`. */
  readonly publicKey: { readonly challenge: string; readonly rpId: string; readonly timeout: number };
}

/** A grant answer that is not a success, as a result. */
export type AccountGrantRefusal =
  | { readonly status: 'principal-not-active'; readonly state: 'paused' | 'exiting' | null }
  /** The Account's owner authority changed since the grant was made: make and approve a new one. */
  | { readonly status: 'generation-stale' }
  /** Create: the store's offer carries no grant recipient term with this key. */
  | { readonly status: 'recipient-term-missing' }
  /** Create: the binding's Tab or terms are not the offer's. */
  | { readonly status: 'terms-mismatch' }
  /** Approve: the grant was already approved or revoked. */
  | { readonly status: 'already'; readonly state: 'approved' | 'revoked' };

export interface AccountGrantRecord {
  readonly binding: Readonly<Record<string, unknown>>;
  readonly state: string;
  readonly approvedAt: string | null;
  readonly revokedAt: string | null;
}

const GRANT_KEY = /^[A-Za-z0-9_-]{1,128}$/;

function grantRefusalFrom(cause: unknown): AccountGrantRefusal | null {
  if (!(cause instanceof ConnectError)) return null;
  const state = cause.details?.state;
  switch (cause.code) {
    case 'principal_not_active':
      return Object.freeze({ status: 'principal-not-active', state: state === 'paused' || state === 'exiting' ? state : null });
    case 'grant_generation_stale': return Object.freeze({ status: 'generation-stale' });
    case 'grant_recipient_term_missing': return Object.freeze({ status: 'recipient-term-missing' });
    case 'grant_terms_mismatch': return Object.freeze({ status: 'terms-mismatch' });
    case 'grant_approved': return Object.freeze({ status: 'already', state: 'approved' });
    case 'grant_revoked': return Object.freeze({ status: 'already', state: 'revoked' });
    default: return null;
  }
}

/**
 * Create a grant from the request fields of one scope (contract section 1),
 * with `offer: { address, version }` for a tab grant. The SDK checks the
 * returned binding (`checkGrantBinding`) and computes its challenge.
 */
export async function createGrant(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly request: Readonly<Record<string, unknown>>;
  readonly offer?: { readonly address: string; readonly version: number };
}): Promise<AccountGrantCreated | AccountGrantRefusal> {
  const { request, offer } = config;
  if (!record(request) || (request.scope !== 'case' && request.scope !== 'tab') ||
      (request.scope === 'tab' && (!record(offer) || !isAddress(offer.address) || !Number.isInteger(offer.version)))) {
    throw new ConnectError('invalid_grant_request');
  }
  let value: unknown;
  try {
    value = await call(config.identity, 'POST', '/grants', { ...request, ...(offer === undefined ? {} : { offer }) }, false, config.signal, true);
  } catch (cause) {
    const refusal = grantRefusalFrom(cause);
    if (refusal) return refusal;
    throw cause;
  }
  if (!record(value) || !record(value.binding) || !text(value.binding.id, 128) || value.binding.scope !== request.scope) malformed();
  const options = publicKeyFrom(value.publicKey, config.identity);
  return Object.freeze({
    status: 'created', binding: Object.freeze({ ...value.binding }) as AccountGrantCreated['binding'],
    publicKey: Object.freeze({ challenge: options.challenge, rpId: options.rpId, timeout: options.timeout }),
  });
}

/**
 * Approve a grant with the owner's passkey. `challenge` is the approval
 * challenge the page computed with the SDK from the binding; a different one
 * in the API's options refuses the prompt. `envelope` is the SDK's sealed
 * envelope for the recipient. `secret` is the grant's one-time 32 bytes: sent
 * once, zeroed here after the call, never logged and never in an error.
 */
export async function approveGrant(config: Pick<AccountOperationConfig, 'identity' | 'signal' | 'onStep' | 'confirmStep'> & {
  readonly grant: AccountGrantCreated;
  readonly challenge: Uint8Array;
  readonly envelope: unknown;
  readonly secret: Uint8Array;
}): Promise<{ readonly status: 'approved'; readonly grantId: string; readonly approvedAt: string } | AccountGrantRefusal> {
  const secret = config.secret instanceof Uint8Array ? new Uint8Array(config.secret) : null;
  try {
    const { grant } = config;
    if (!secret || secret.length !== 32) throw new ConnectError('invalid_grant_request', 'secret must be 32 bytes');
    if (!record(grant) || grant.status !== 'created' || !record(grant.binding) || typeof grant.binding.id !== 'string' ||
        !GRANT_KEY.test(grant.binding.id) || config.envelope === undefined) {
      throw new ConnectError('invalid_grant_request');
    }
    const publicKey = publicKeyFrom({ ...grant.publicKey, userVerification: 'required',
      allowCredentials: [{ type: 'public-key', id: config.identity.credential.credentialId }] }, config.identity);
    // The page computed the challenge from the binding with the SDK: a different one is never put to the passkey.
    if (!(config.challenge instanceof Uint8Array) || bytesToBase64url(config.challenge) !== publicKey.challenge) {
      throw new ConnectError('account_challenge_refused', 'The approval challenge is not the one the binding gives');
    }
    assertApprovalContext();
    if (approvalInProgress) throw new ConnectError('account_operation_in_progress');
    approvalInProgress = true;
    try {
      const view: AccountStepView = { ...preparingView('approve-grant'), stepsRemaining: 1, phase: 'ready' };
      if (config.confirmStep) {
        config.onStep?.(view);
        try { await untilAborted(config.confirmStep(view), config.signal); }
        catch { throw new ConnectError('user_cancelled'); }
        cancelled(config.signal);
      }
      config.onStep?.({ ...view, phase: 'passkey' });
      const { credential, output } = await askPasskey(config, publicKey, undefined);
      wipePrfOutput(output);
      config.onStep?.({ ...view, phase: 'sending' });
      let value: unknown;
      try {
        value = await call(config.identity, 'POST', `/grants/${grant.binding.id}/approve`, {
          // The four assertion fields the contract names.
          assertion: {
            credentialId: credential.id, authenticatorData: credential.response.authenticatorData,
            clientDataJSON: credential.response.clientDataJSON, signature: credential.response.signature,
          },
          envelope: config.envelope, secret: bytesToBase64url(secret),
        }, true, undefined, true);
      } catch (cause) {
        const refusal = grantRefusalFrom(cause);
        if (refusal) return refusal;
        // Never the secret, in a message or in details: the API's own code, and whether the outcome is unknown (C17).
        throw cause instanceof ConnectError ? new ConnectError(cause.code, undefined, cause.details?.written === 'unknown' ? Object.freeze({ written: 'unknown' }) : undefined) : new ConnectError('account_unavailable');
      }
      if (!record(value) || value.state !== 'approved' || value.grantId !== grant.binding.id || time(value.approvedAt) === null) malformed();
      config.onStep?.({ ...view, phase: 'confirmed' });
      return Object.freeze({ status: 'approved', grantId: value.grantId as string, approvedAt: value.approvedAt as string });
    } finally {
      approvalInProgress = false;
    }
  } finally {
    secret?.fill(0);
  }
}

/** Revoke a grant: the owner's session is enough, no prompt, because revoking only narrows. */
export async function revokeGrant(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly grantId: string;
}): Promise<{ readonly status: 'revoked'; readonly grantId: string; readonly revokedAt: string } | { readonly status: 'already'; readonly state: 'revoked' } | AccountGrantRefusal> {
  if (!GRANT_KEY.test(String(config.grantId))) throw new ConnectError('invalid_grant_request');
  let value: unknown;
  try {
    value = await call(config.identity, 'POST', `/grants/${config.grantId}/revoke`, {}, false, config.signal, true);
  } catch (cause) {
    if (cause instanceof ConnectError && cause.code === 'grant_already_revoked') return Object.freeze({ status: 'already', state: 'revoked' });
    const refusal = grantRefusalFrom(cause);
    if (refusal) return refusal;
    throw cause;
  }
  if (!record(value) || value.state !== 'revoked' || value.grantId !== config.grantId || time(value.revokedAt) === null) malformed();
  return Object.freeze({ status: 'revoked', grantId: config.grantId, revokedAt: value.revokedAt as string });
}

/** The owner's grants for one case or one Tab. */
export async function listGrants(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & (
  { readonly caseId: string; readonly tab?: never } | { readonly tab: string; readonly caseId?: never }
)): Promise<readonly AccountGrantRecord[]> {
  const query = 'tab' in config && config.tab !== undefined
    ? (isAddress(config.tab) ? `tab=${config.tab}` : null)
    : (typeof config.caseId === 'string' && /^[0-9a-f-]{36}$/i.test(config.caseId) ? `caseId=${config.caseId}` : null);
  if (query === null) throw new ConnectError('invalid_grant_request');
  const value = await call(config.identity, 'GET', `/grants?${query}`, undefined, false, config.signal);
  if (!record(value) || !Array.isArray(value.grants)) malformed();
  return Object.freeze(value.grants.map((entry: unknown): AccountGrantRecord => {
    if (!record(entry) || !record(entry.binding) || !text(entry.state, 40)) malformed();
    return Object.freeze({ binding: Object.freeze({ ...entry.binding }), state: entry.state, approvedAt: time(entry.approvedAt), revokedAt: time(entry.revokedAt) });
  }));
}

// ---- Activity ----------------------------------------------------------------
// What moved in and out of the Account, newest first: sends, receipts, trades,
// Tab payments, agents' purchases. Read one page at a time with an opaque cursor.

/** What an activity item was. A kind this version does not know reads as `other`. */
export type AccountActivityKind =
  | 'receive' | 'send' | 'trade' | 'tab_payment' | 'agent_payment' | 'carry' | 'withdraw' | 'swap_fee' | 'other';

const ACTIVITY_KINDS: readonly AccountActivityKind[] =
  ['receive', 'send', 'trade', 'tab_payment', 'agent_payment', 'carry', 'withdraw', 'swap_fee'];

/** One movement on the Account. */
export interface AccountActivityItem {
  /** Stable across pages; use it as a list key. */
  readonly id: string;
  readonly at: string;
  readonly kind: AccountActivityKind;
  readonly direction: 'in' | 'out';
  /** For a trade, the amount that went in to the swap. */
  readonly amount: AccountAmount;
  /** Who was on the other side. `host` is a seller's host for an agent's purchase; any field may be `null`. */
  readonly counterparty: { readonly host: string | null; readonly name: string | null; readonly address: string | null; readonly slug: string | null };
  /** Set when an agent connection made it. */
  readonly connectionId: string | null;
  readonly signature: string | null;
  /**
   * `settled`: read from the chain. `pending`: an agent's payment sent but not
   * proven yet. `failed`: one that provably cannot land. A status this version
   * does not know reads as `pending`.
   */
  readonly status: 'settled' | 'pending' | 'failed';
}

/** A transaction of the Account that recorded an event the API has no reading for yet: said, never dropped, since money
 * may have moved in it. It has no amount and no direction; the rows that could be read of the same transaction stand in
 * `items` as always. */
export interface AccountActivityNotRead {
  /** Stable across pages; use it as a list key. */
  readonly id: string;
  readonly at: string;
  /** The transaction to look it up by. */
  readonly signature: string;
  readonly connectionId: string | null;
}

export interface AccountActivityPage {
  readonly items: readonly AccountActivityItem[];
  /** What happened within this page's stretch of time that could not be read, newest first; empty as a rule, and from an
   * API that does not send the list. */
  readonly notRead: readonly AccountActivityNotRead[];
  /** Pass back as `cursor` for the next page; `null` when there are no more. */
  readonly next: string | null;
}

function activityItemFrom(value: unknown): AccountActivityItem {
  const at = record(value) ? time(value.at) : null;
  // The contract calls the other side `seller` on this route; the API today sends `counterparty`. Either is read.
  const other = record(value) ? (value.counterparty ?? value.seller) : undefined;
  if (!record(value) || !text(value.id, 256) || at === null || typeof value.kind !== 'string' ||
      (value.direction !== 'in' && value.direction !== 'out') || !record(other)) malformed();
  const party = other;
  if ((party.host !== null && party.host !== undefined && !hostName(party.host)) ||
      (party.name !== null && party.name !== undefined && !text(party.name, 80)) ||
      (party.address !== null && party.address !== undefined && !address(party.address)) ||
      (value.signature !== null && value.signature !== undefined && !text(value.signature))) malformed();
  return Object.freeze({
    id: value.id, at,
    kind: (ACTIVITY_KINDS as readonly unknown[]).includes(value.kind) ? value.kind as AccountActivityKind : 'other',
    direction: value.direction, amount: amountFrom(value.amount),
    counterparty: Object.freeze({ host: party.host ? (party.host as string).toLowerCase() : null,
      name: (party.name as string | null | undefined) ?? null, address: (party.address as string | null | undefined) ?? null,
      slug: slugFrom(party.slug) }),
    connectionId: connectionKey(value.connectionId) ? value.connectionId : null,
    signature: (value.signature as string | null | undefined) ?? null,
    status: value.status === 'settled' || value.status === 'failed' ? value.status : 'pending',
  });
}

function activityNotReadFrom(value: unknown): AccountActivityNotRead {
  const at = record(value) ? time(value.at) : null;
  if (!record(value) || !text(value.id, 256) || at === null || !text(value.signature)) malformed();
  return Object.freeze({ id: value.id, at, signature: value.signature, connectionId: connectionKey(value.connectionId) ? value.connectionId : null });
}

/**
 * Read one page of the Account's activity, newest first. A page can be
 * shorter than `limit`, even empty, while `next` is still set: the API walked
 * chain transactions that recorded nothing for this Account. Keep paging
 * until `next` is `null`. `connectionId` narrows it to one agent connection.
 * `limit` is 1 to 100 (the API's default is 50).
 */
export async function listActivity(config: Pick<AccountOperationConfig, 'identity' | 'signal'> & {
  readonly cursor?: string | null;
  readonly connectionId?: string | null;
  readonly limit?: number;
}): Promise<AccountActivityPage> {
  const { cursor, connectionId, limit } = config;
  if ((cursor !== undefined && cursor !== null && !text(cursor, 4096)) ||
      (connectionId !== undefined && connectionId !== null && !connectionKey(connectionId)) ||
      (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))) {
    throw new ConnectError('invalid_activity_request');
  }
  const query = new URLSearchParams();
  if (cursor) query.set('cursor', cursor);
  if (connectionId) query.set('connectionId', connectionId);
  if (limit !== undefined) query.set('limit', String(limit));
  const search = query.toString();
  const value = await call(config.identity, 'GET', `/activity${search ? `?${search}` : ''}`, undefined, false, config.signal);
  if (!record(value) || !Array.isArray(value.items) || (value.notRead !== undefined && !Array.isArray(value.notRead)) ||
      (value.next !== null && value.next !== undefined && !text(value.next, 4096))) malformed();
  return Object.freeze({ items: Object.freeze(value.items.map(activityItemFrom)),
    notRead: Object.freeze((value.notRead as unknown[] | undefined ?? []).map(activityNotReadFrom)), next: (value.next as string | null | undefined) ?? null });
}
