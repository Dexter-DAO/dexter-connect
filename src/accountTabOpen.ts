// @dexterai/connect: opening a Running Tab (openTab), the parts that do not
// depend on the API's wire names. openTab itself lands when SERVERS'
// sealing/CONTRACT.md names the routes and the step format; until then these
// pieces are internal (the package entry does not export them).
//
// Agreed shape (account-programs/TAB-OPEN-SDK-CONTRACT.md and the coordinator's
// ruling): the API runs the kit's prepareOpenTab and hands connect the steps.
// Each step is a passkey approval through the shared approval step (register
// this device's opener key, approve the Tab's permission, a custody setup), or
// the opener key's own signature of the opening (no prompt). openTab runs the
// steps it is given, in the same lock as closeTab, and tells the page each
// step's kind and its position among the steps the API sent.

import { isAddress } from './base58';
import { ConnectError } from './types';

/** What a Tab-opening step is, for the screen. */
export type AccountStepKind = 'register-device' | 'budget' | 'approve-tab' | 'custody-setup' | 'opener-signs';

/** A prompt's place among the prompts the API counts (`stepsRemaining` counts prompts only): 1-based. */
export interface AccountStepPosition {
  readonly index: number;
  readonly of: number;
}

/** What the page asks to open. */
export interface OpenTabRequest {
  /** The store's standing offer address. */
  readonly offer: string;
  /** Pin the offer's version: refused if the offer has moved on. */
  readonly offerVersion?: number;
  /** Cross-check of the offer's seller principal. */
  readonly seller?: string;
  /** The Tab's cap, in the token's smallest units. */
  readonly cap: { readonly mint: string; readonly amount: string };
  /** When the Tab ends (from the store's offer); the permission expires at the same time. */
  readonly expiresAt: string;
  /** Pin the terms digest (64 hex characters): refused if the prepared one differs. */
  readonly termsDigest?: string;
  /** The identity grant, approved in its own earlier prompt. Off chain, bound by the Tab's address and the offer's hash. */
  readonly identityGrantId?: string;
}

/**
 * What the opening committed to: the kit's `OpenTabTerms` as JSON (bigint as a
 * decimal string, bytes as lowercase hex), the fields the page shows and the
 * identity grant names. Matched to the kit's own types by a type test.
 */
export interface OpenTabTermsJson {
  readonly termsDigest: string;
  /** The Tab's address. */
  readonly tab: string;
  readonly mandate: string;
  readonly order: string;
  /** The store's standing offer; its `hash` is what an identity grant names. */
  readonly offer: { readonly address: string; readonly version: number; readonly hash: string } | null;
  readonly seller: string;
  readonly tariffHash: string;
  readonly graceSeconds: number;
  readonly tail: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly maximumInterest: string;
  readonly sellerFeeBps: number;
}

/** Why an opening can't be prepared yet: the kit's `OpenTabMissing`, matched by a type test. */
export type OpenTabMissing = 'offer' | 'price-list' | 'principal' | 'facility' | 'own-line' | 'standing-terms' | 'custody' | 'actor'
  | 'budget' | 'permission' | 'cash' | 'seller' | 'receiving-custody' | 'revenue-terms';

export interface OpenTabResult {
  readonly signatures: readonly string[];
  /** The Tab's address. */
  readonly tabId: string;
  /** Read back from the chain by the API. */
  readonly state: 'open';
  readonly terms: OpenTabTermsJson;
  readonly identityGrantId: string | null;
}

const U64_MAX = 18446744073709551615n;

function invalid(detail: string): never {
  throw new ConnectError('invalid_tab_open', detail);
}

/** Check and copy the page's request before any request is made. */
export function checkOpenTabRequest(value: unknown, now: number = Date.now()): OpenTabRequest {
  if (!value || typeof value !== 'object') invalid('open must be an object');
  const open = value as Record<string, unknown>;
  for (const key of Object.keys(open)) {
    if (!['offer', 'offerVersion', 'seller', 'cap', 'expiresAt', 'termsDigest', 'identityGrantId'].includes(key)) invalid(`unknown field ${key}`);
  }
  if (!isAddress(open.offer)) invalid('offer must be the store\'s standing offer address');
  if (open.offerVersion !== undefined &&
      (typeof open.offerVersion !== 'number' || !Number.isInteger(open.offerVersion) || open.offerVersion < 0 || open.offerVersion > 0xffffffff)) {
    invalid('offerVersion must be a whole number');
  }
  if (open.seller !== undefined && !isAddress(open.seller)) invalid('seller must be an address');
  const cap = open.cap as Record<string, unknown> | undefined;
  if (!cap || typeof cap !== 'object' || !isAddress(cap.mint) || typeof cap.amount !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(cap.amount) || BigInt(cap.amount) > U64_MAX) {
    invalid('cap must be a token mint and a positive amount in smallest units');
  }
  const ends = typeof open.expiresAt === 'string' ? Date.parse(open.expiresAt) : Number.NaN;
  if (Number.isNaN(ends) || ends <= now) invalid('expiresAt must be a time in the future');
  if (open.termsDigest !== undefined && (typeof open.termsDigest !== 'string' || !/^[0-9a-f]{64}$/.test(open.termsDigest))) {
    invalid('termsDigest must be 64 lowercase hex characters');
  }
  if (open.identityGrantId !== undefined &&
      (typeof open.identityGrantId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(open.identityGrantId))) {
    invalid('identityGrantId must be an identifier');
  }
  return Object.freeze({
    offer: open.offer as string,
    ...(open.offerVersion === undefined ? {} : { offerVersion: open.offerVersion as number }),
    ...(open.seller === undefined ? {} : { seller: open.seller as string }),
    cap: Object.freeze({ mint: cap.mint as string, amount: cap.amount as string }),
    expiresAt: new Date(ends).toISOString(),
    ...(open.termsDigest === undefined ? {} : { termsDigest: open.termsDigest as string }),
    ...(open.identityGrantId === undefined ? {} : { identityGrantId: open.identityGrantId as string }),
  });
}

/** A Tab opening goes into a Solana transaction, which the sealing ruling keeps PRF off. */
export function refuseTabOpenPrf(config: { readonly prf?: unknown }): void {
  if (config.prf !== undefined) {
    throw new ConnectError('prf_not_allowed', 'A Tab opening never asks the passkey for PRF output');
  }
}

// ---- Steps and their members ---------------------------------------------------
// The kit's prepareOpenTab (@dexterai/account/tabs, OpenTabStep) returns the
// opening's transactions in order, each named: 'prerequisites' (no prompt, the
// API sends it), 'register-opener', 'budget' and 'permission' (each carries an
// owner `approval`; steps sharing a `group` are covered by ONE approval), and
// 'opening' (the `opener` signs it). The API hands connect each prompt as one
// passkey step whose `members` are the kit steps of that group, as JSON, and the
// opening as an opener step. On this line every approval is its own group; on
// the trunk register-opener, budget and permission share one prompt.
//
// PROVISIONAL until SERVERS' sealing/CONTRACT.md: the envelope around the kit
// steps (operationId, publicKey, stepsRemaining, members, message) and the
// fields the kit doesn't carry yet, which the API adds from its own input:
// `registers` on register-opener and `budget` on budget (see TAB_STEP_EXTRA).

/** The kit's step names (OpenTabStep['name']), matched by a type test. */
export type TabStepName = 'prerequisites' | 'register-opener' | 'budget' | 'permission' | 'opening';

/** The kit's `grants` on the permission step, as JSON. Fields the kit adds later (its one-order limit) pass through. */
export interface TabGrantsJson {
  readonly seller: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly graceCeilingSeconds: number;
  readonly tailCeiling: string;
  readonly meterKey?: { readonly keyKind: number; readonly key: string };
  readonly tab: string;
}

/** The kit's `OpenTabStep` as JSON: no instructions (the API keeps them); a passkey approval without its operation. */
export interface TabStepJson {
  readonly name: TabStepName;
  readonly signers: readonly string[];
  readonly approval?: { readonly by: 'passkey' } | { readonly by: 'key'; readonly owner: string };
  readonly group?: number;
  readonly grants?: TabGrantsJson;
  readonly opener?: string;
  readonly measured: { readonly wireBytes: number; readonly addresses: number; readonly signatures: number };
}

/** PROVISIONAL: what the API adds beside a kit step until the kit carries it. */
export const TAB_STEP_EXTRA = Object.freeze({
  /** On register-opener: `{ credential }`, the key becoming this device's Actor key. */
  registers: 'registers',
  /** On budget: `{ asset, ceiling }`, the budget the permission spends from. */
  budget: 'budget',
});

/** One thing a passkey prompt approves: a kit step of the prompt's group. */
export interface AccountStepMember {
  readonly kind: Exclude<AccountStepKind, 'opener-signs'>;
  /** The kit's step name. */
  readonly name: TabStepName;
  /** The statement line shown for it, when the API sends one. */
  readonly line: string | null;
  /**
   * On approve-tab: the kit's `grants`, every field it sends, so the screen can
   * check what connect does not know yet (the permission's one-order limit once
   * the kit sets it).
   */
  readonly grants: Readonly<Record<string, unknown>> & TabGrantsJson | null;
}

const KIND_BY_STEP: Readonly<Partial<Record<TabStepName, AccountStepMember['kind']>>> = Object.freeze({
  'register-opener': 'register-device',
  budget: 'budget',
  permission: 'approve-tab',
});

/** The programs' list approval covers up to nine named members (signing up at a store with a Tab's permission is nine). */
const MAX_MEMBERS = 9;
const UNITS = /^(0|[1-9][0-9]{0,19})$/;

function mismatch(detail: string): never {
  throw new ConnectError('account_operation_mismatch', detail);
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function grantsFrom(value: unknown): AccountStepMember['grants'] {
  if (!plain(value) || !isAddress(value.seller) || typeof value.cap !== 'string' || !UNITS.test(value.cap) ||
      typeof value.expiresAt !== 'string' || !UNITS.test(value.expiresAt) || typeof value.graceCeilingSeconds !== 'number' ||
      typeof value.tailCeiling !== 'string' || !UNITS.test(value.tailCeiling) || !isAddress(value.tab)) {
    mismatch('the permission does not say what it grants');
  }
  // Every field, the known ones checked: the screen reads the rest (the one-order limit) when the kit adds it.
  return Object.freeze({ ...value }) as AccountStepMember['grants'];
}

/** Unix seconds as the kit writes `expiresAt`, from the request's ISO time. */
const unixSeconds = (iso: string) => String(Math.floor(Date.parse(iso) / 1000));

/**
 * Check one passkey prompt's members against what the page asked, before the
 * prompt. Every member is a kit step of the same approval group, a kind connect
 * knows, saying exactly what was asked; one that doesn't refuses the whole step.
 */
export function tabStepMembersFrom(value: unknown, expected: {
  readonly opener: string;
  readonly request: OpenTabRequest;
  /** The Tab's address from the prepared terms. */
  readonly tab: string;
}): readonly AccountStepMember[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEMBERS) mismatch('the step names no members');
  let group: number | undefined;
  return Object.freeze(value.map((entry: unknown, index: number) => {
    if (!plain(entry)) mismatch('a member is malformed');
    const kind = typeof entry.name === 'string' ? KIND_BY_STEP[entry.name as TabStepName] : undefined;
    if (kind === undefined) mismatch(`the step covers something connect does not know (${String(entry.name).slice(0, 60)})`);
    const approval = entry.approval;
    if (!plain(approval) || approval.by !== 'passkey') mismatch('a member is not approved by the passkey');
    if (index === 0) group = entry.group as number | undefined;
    else if (entry.group === undefined || entry.group !== group) mismatch('the members are not one approval');
    const line = entry.line === undefined || entry.line === null ? null
      : typeof entry.line === 'string' && entry.line.length > 0 && entry.line.length <= 1000 ? entry.line : mismatch('a member\'s line is malformed');
    let grants: AccountStepMember['grants'] = null;
    if (kind === 'register-device') {
      const registers = entry[TAB_STEP_EXTRA.registers];
      if (!plain(registers) || registers.credential !== expected.opener) mismatch('the device being registered is not this device\'s opener key');
    }
    if (kind === 'budget') {
      const budget = entry[TAB_STEP_EXTRA.budget];
      if (!plain(budget) || budget.asset !== expected.request.cap.mint || budget.ceiling !== expected.request.cap.amount) {
        mismatch('the budget is not the Tab\'s token and cap');
      }
    }
    if (kind === 'approve-tab') {
      grants = grantsFrom(entry.grants);
      if (expected.request.seller !== undefined && grants!.seller !== expected.request.seller) mismatch('the permission is for another seller');
      if (grants!.cap !== expected.request.cap.amount) mismatch('the permission\'s cap is not the one asked');
      if (grants!.expiresAt !== unixSeconds(expected.request.expiresAt)) mismatch('the permission does not end when the Tab ends');
      if (grants!.tab !== expected.tab) mismatch('the permission is for another Tab');
    }
    return Object.freeze({ kind, name: entry.name as TabStepName, line, grants });
  }));
}

/**
 * Check the step the opener signs (the kit's 'opening') before the message
 * check: this device's key is its opener and a signer, after the fee payer.
 */
export function tabOpeningStepFrom(value: unknown, expected: { readonly opener: string }): TabStepJson & { readonly feePayer: string } {
  if (!plain(value) || value.name !== 'opening' || value.approval !== undefined) mismatch('the step to sign is not the opening');
  if (value.opener !== expected.opener) mismatch('the opening is not for this device\'s opener key');
  const signers = value.signers;
  if (!Array.isArray(signers) || signers.length < 2 || !signers.every(isAddress) || !signers.includes(expected.opener) ||
      signers[0] === expected.opener) {
    mismatch('the opening\'s signers are not the fee payer and this device');
  }
  return Object.freeze({ ...(value as unknown as TabStepJson), feePayer: signers[0] as string });
}

/** A prompt's place among the prompts: those done in this call, plus this one and those after it (`stepsRemaining`). */
export function stepPosition(promptsDone: number, stepsRemainingIncludingThis: number | null): AccountStepPosition | null {
  if (stepsRemainingIncludingThis === null || !Number.isInteger(stepsRemainingIncludingThis) || stepsRemainingIncludingThis < 1) return null;
  return Object.freeze({ index: promptsDone + 1, of: promptsDone + stepsRemainingIncludingThis });
}
