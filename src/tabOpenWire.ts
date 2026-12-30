// @dexterai/connect: the API's wire around the SDK's Tab opening, read in one place.
//
// accountTabOpen.ts checks the SDK's own shapes (the steps and their facts,
// the transaction this device co-signs) and never reads a route's envelope.
// This file reads the envelope the API's routes put around them (sealing
// CONTRACT.md section 5) and, where the contract does not yet say it for the
// issuer form ruled on Dec 6, what connect assumes, each marked W1 to W12 (the
// list is in PR #30's body; W10 and W11 hold for every flow's prompt and are
// read in approvalLines.ts). When the API's routes settle, this is the one
// file that changes.
//
//   The request body (accountTabOpen.ts `OpenTabRequest`): contract 5.2's
//       fields, plus `timeZone`, the reader's IANA time zone name for the
//       times in the approval's lines (agreed with the API, Dec 16; absent
//       means UTC; an unknown name is refused 400). The quote and the prepare
//       send the same request, `timeZone` included, exactly as the page gave it.
//   W1  A prompt keeps contract 5.3's envelope (`approval-needed`, step
//       `open-tab`, kind `passkey`, `members`, `terms`, `stepsRemaining`); its
//       members are the SDK's steps as JSON (the own-money setup's too, with
//       its `setupGroup`, not 5.4's `{ ownMoneySetup: true }` form), each
//       member's passkey approval without its operation. The operation itself
//       travels once, beside the members, as `passkeyOperation` (W10, in
//       approvalLines.ts), with the SDK's `lines` (W11) when the API sends
//       them. `statement` and `summary` stay the API's text, never shown.
//   W2  In the issuer form the opening is the list's last member, carrying the
//       SDK's `opens` and `opener`. The opening alone (contract 5.3 item 4)
//       carries the SDK's whole step too, `opens` included.
//   W3  After the passkey approves an issuer-form list, complete answers
//       `{ status: "confirmed", signature: null, next: "open-tab-cosign" }`
//       (the approval held, nothing sent). Prepare then answers
//       `{ status: "signature-needed", flow: "tab", step: "open-tab-cosign",
//       kind: "cosign", operationId, stepsRemaining: 0, terms?, transaction,
//       message, signer, feePayer, programs }`: `transaction` is the SDK's
//       OpenTabTransaction as JSON without instructions, `message` the
//       assembled transaction's message (proof pairs included) as base64url.
//       Complete takes `{ operationId, signature }` and answers as after the
//       opening alone (contract 5.5).
//   W4  The opening alone keeps contract 5.3 item 4 and 5.5 for the SDK's
//       `permission` form: a permission that already stands, or an API that
//       asks for that form.
//   W5  A race comes as a prepare answer `{ status: "raced", reason:
//       "permission-number-taken", tab }` (the SDK's OpenTabRaced), or as
//       409 `tab_permission_raced` from prepare or complete.
//   W6  Bytes inside the SDK's JSON are lowercase hex (contract 13 item 12),
//       bigint is a decimal string; connect checks the formats it compares.
//   W7  The quote's and every step's `terms` carry the SDK's `cluster` and
//       `token`.
//   W8  A signing step's `programs` lists every program its message calls,
//       the passkey proof's secp256r1 check included; connect allows the
//       page's SDK build's programs plus compute budget and secp256r1.
//   W9  `stepsRemaining` counts prompts only; the signing steps carry 0.
//   W10, W11  The SDK's prepared approval and its lines beside a prompt:
//       approvalLines.ts.
//   W12 An SDK refusal comes as a 4xx whose body names the SDK's code in
//       `sdk`, as `CODE` or `CODE:target` (`PASSKEY_NO_STATEMENT_LINE:<target>`
//       included). A step the fee payer sends alone ('prerequisites',
//       'order-terms', 'migrate-authority-deployment') never reaches connect.

import { isAddress } from './base58';
import { base64urlToBytes, bytesToBase64url } from './base64';
import type { OpenTabMissing, OpenTabRaced } from './accountTabOpen';
import { ConnectError } from './types';

/** The step names the API uses for an opening. */
export const TAB_OPEN_STEPS = Object.freeze({
  /** Every prompt (contract 5.3 item 3). */
  prompt: 'open-tab',
  /** The opening alone, which this device's key signs with no prompt (contract 5.3 item 4). */
  opening: 'open-tab-opening',
  /** W3: this device's co-signature of the list the passkey approved. */
  cosign: 'open-tab-cosign',
});

/** The answers a quote or an opening can give before anything is signed. */
export type TabOpenEarly =
  /** The Tab already exists (a retry after it landed): nothing to sign. */
  | { readonly status: 'recorded'; readonly tabId: string; readonly state: 'open' | 'closing' | 'ended' }
  /** Setup is missing, by the SDK's names. */
  | { readonly status: 'unavailable'; readonly missing: readonly OpenTabMissing[] }
  /** The Account is paused or being exited. */
  | { readonly status: 'principal-not-active'; readonly state: 'paused' | 'exiting' | null };

/** The API's refusals of an opening: nothing was signed, or (a race) nothing landed. */
export type TabOpenRefused =
  | Exclude<TabOpenEarly, { status: 'recorded' }>
  /** The chain no longer matches the quote: quote again. Nothing was signed. */
  | { readonly status: 'quote-stale' }
  /** The quote lapsed: quote again. Nothing was signed. */
  | { readonly status: 'quote-expired' }
  /** A first Tab from a device the Account has not connected (`tab_connect_device_first`): its approval can't hold both. */
  | { readonly status: 'connect-device-first' }
  /** The identity grant does not name this quote's Tab and terms. Nothing was signed. */
  | { readonly status: 'grant-terms-mismatch' }
  /** Another approval on the Account took the permission's number first: quote again and approve once more. Nothing landed. */
  | OpenTabRaced
  | TabSdkRefused;

/**
 * The SDK refused the opening by name (W12), before any prompt or, at complete, with nothing landed. `code` is the
 * SDK's own (`TAB_LIST_TOO_LARGE`, `TAB_LIST_UNDER_FLOOR`, `PASSKEY_STATEMENT_LINE`, `PASSKEY_NO_STATEMENT_LINE`,
 * `TAB_SETUP_NOT_NEVER_BINDING`, `TAB_PURCHASE_FIGURES_DIFFER`, ...), `target` the program function it names when it
 * names one (`PASSKEY_NO_STATEMENT_LINE:<target>`: a money-moving approval with no approved line). The page words it.
 */
export interface TabSdkRefused {
  readonly status: 'sdk-refused';
  readonly code: string;
  readonly target: string | null;
}

/** A prompt's parts beyond the shared approval envelope (W1). */
export interface TabPromptWire {
  readonly operationId: string;
  readonly stepsRemaining: number | null;
  readonly members: unknown;
  /** The step's terms, when it carries them: checked equal to the quote's. */
  readonly terms: unknown;
}

/** A step this device's key signs, with no prompt: the opening alone, or the co-signature of an approved list. */
export interface TabSigningWire {
  readonly form: 'opening' | 'cosign';
  readonly step: string;
  readonly operationId: string;
  readonly terms: unknown;
  /** The opening alone: the SDK's opening step as JSON. */
  readonly opening: unknown;
  /** The co-signature (W3): the SDK's OpenTabTransaction as JSON, without its instructions. */
  readonly transaction: unknown;
  /** The message bytes exactly as signed. */
  readonly message: Uint8Array;
  readonly signer: string;
  readonly feePayer: string;
  /** Every program the message calls (W8). */
  readonly programs: readonly string[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const text = (value: unknown, max = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

function wrong(detail: string): never {
  throw new ConnectError('account_operation_mismatch', detail);
}

function malformed(): never {
  throw new ConnectError('account_response_malformed');
}

/** A prompt must be the opening's (contract 5.3 item 3). */
export function checkTabPrompt(step: string, answer: Record<string, unknown>): void {
  if (step !== TAB_OPEN_STEPS.prompt || answer.kind !== 'passkey' || answer.flow !== 'tab') wrong('the prompt is not a Tab opening\'s');
}

/** A prompt's operation, its count of prompts left, its members and its terms (W1, W9). */
export function tabPromptFrom(answer: Record<string, unknown>): TabPromptWire {
  const remaining = answer.stepsRemaining;
  return Object.freeze({
    operationId: answer.operationId as string,
    stepsRemaining: typeof remaining === 'number' && Number.isInteger(remaining) ? remaining : null,
    members: answer.members, terms: answer.terms,
  });
}

/** Whether a prepare answer is a step this device's key signs (contract 5.3 item 4; W3). */
export function isTabSigning(answer: Record<string, unknown>): boolean {
  return answer.status === 'signature-needed' && (answer.kind === 'opener' || answer.kind === 'cosign');
}

/** Read a signing step's envelope: the step, its operation, the message as bytes, the signer, the fee payer and the programs. */
export function tabSigningFrom(answer: Record<string, unknown>): TabSigningWire {
  const form = answer.kind === 'cosign' ? 'cosign' as const : 'opening' as const;
  const step = form === 'cosign' ? TAB_OPEN_STEPS.cosign : TAB_OPEN_STEPS.opening;
  if (answer.status !== 'signature-needed' || answer.flow !== 'tab' || answer.step !== step ||
      answer.stepsRemaining !== 0 || !text(answer.operationId)) {
    wrong('the step to sign is not this Tab\'s opening');
  }
  if (!isAddress(answer.signer) || !isAddress(answer.feePayer)) wrong('the step to sign does not name its signer and fee payer');
  const programs = answer.programs;
  if (!Array.isArray(programs) || programs.length === 0 || programs.length > 64 || !programs.every(isAddress)) {
    wrong('the step to sign does not list its programs');
  }
  let message: Uint8Array;
  try { message = base64urlToBytes(String(answer.message)); } catch { wrong('the message to sign is not base64url'); }
  if (bytesToBase64url(message) !== answer.message) wrong('the message to sign is not canonical base64url');
  return Object.freeze({
    form, step, operationId: answer.operationId, terms: answer.terms,
    opening: form === 'opening' ? answer.opening : undefined,
    transaction: form === 'cosign' ? answer.transaction : undefined,
    message, signer: answer.signer, feePayer: answer.feePayer, programs: Object.freeze([...programs]) as readonly string[],
  });
}

/** The complete body after a signing step: the operation and this device's 64-byte Ed25519 signature (contract 5.5). */
export function tabSigningBody(operationId: string, signature: Uint8Array): Record<string, unknown> {
  return { operationId, signature: bytesToBase64url(signature) };
}

/** W3: the API holds an issuer-form approval unsent until this device co-signs: the passkey step's complete names the co-sign step next, with no signature. */
export function tabHeldUntil(next: string | null): boolean {
  return next === TAB_OPEN_STEPS.cosign;
}

/** A Tab already recorded (contract 5.3 item 1). */
export function tabRecordedFrom(value: Record<string, unknown>): Extract<TabOpenEarly, { status: 'recorded' }> {
  if (!isAddress(value.tabId) || (value.state !== 'open' && value.state !== 'closing' && value.state !== 'ended')) malformed();
  return Object.freeze({ status: 'recorded', tabId: value.tabId, state: value.state });
}

/** The SDK's OpenTabRaced for this opening's Tab (W5): a `tab` the API names must be the quote's. */
function racedFrom(details: Readonly<Record<string, unknown>>, tab: string): OpenTabRaced {
  if (details.reason !== undefined && details.reason !== 'permission-number-taken') malformed();
  if (details.tab !== undefined && details.tab !== tab) malformed();
  return Object.freeze({ status: 'raced', reason: 'permission-number-taken', tab });
}

/** A prepare answer that ends the opening before any step: the Tab recorded, or a race (W5). `null` for any other answer. */
export function tabEarlyAnswerFrom(answer: Record<string, unknown>, tab: string): Extract<TabOpenEarly, { status: 'recorded' }> | OpenTabRaced | null {
  if (answer.status === 'recorded') return tabRecordedFrom(answer);
  if (answer.status === 'raced') return racedFrom(answer, tab);
  return null;
}

/**
 * The API's refusals as results, by error code. `tab` is the quote's Tab, for
 * a race; `null` where no opening was prepared (a quote), and there a race
 * code stays an error.
 */
export function tabRefusalFrom(cause: unknown, tab: string | null): TabOpenRefused | null {
  if (!(cause instanceof ConnectError)) return null;
  const details = cause.details ?? {};
  switch (cause.code) {
    case 'tab_open_unavailable': {
      const missing = Array.isArray(details.missing) ? details.missing.filter((name): name is OpenTabMissing => text(name, 40)) : [];
      return Object.freeze({ status: 'unavailable', missing: Object.freeze(missing) });
    }
    case 'principal_not_active':
      return Object.freeze({ status: 'principal-not-active',
        state: details.state === 'paused' || details.state === 'exiting' ? details.state : null });
    case 'tab_connect_device_first': return Object.freeze({ status: 'connect-device-first' });
    case 'tab_quote_stale': return Object.freeze({ status: 'quote-stale' });
    case 'tab_quote_expired': return Object.freeze({ status: 'quote-expired' });
    case 'grant_terms_mismatch': return Object.freeze({ status: 'grant-terms-mismatch' });
    case 'tab_permission_raced': return tab === null ? null : racedFrom(details, tab);
    default: return sdkRefusedFrom(details);
  }
}

/** W12: an SDK refusal the API passes on names the SDK's code in `sdk`, `CODE` or `CODE:target`. */
function sdkRefusedFrom(details: Readonly<Record<string, unknown>>): TabSdkRefused | null {
  const named = typeof details.sdk === 'string' ? /^([A-Z][A-Z0-9_]{2,79})(?::([a-z][a-z0-9_]{0,79}))?$/.exec(details.sdk) : null;
  return named === null ? null : Object.freeze({ status: 'sdk-refused', code: named[1]!, target: named[2] ?? null });
}
