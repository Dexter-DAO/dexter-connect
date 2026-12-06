// @dexterai/connect: opening a Running Tab, the checks openTab and quoteTab
// (accountOperations.ts) run: the request, the terms, a prompt's members and the
// opening step, against SERVERS' sealing/CONTRACT.md section 5 and the SDK's
// OpenTabStep (src/__tests__/kitTabOpenTypes.ts).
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
export type AccountStepKind = 'register-device' | 'budget' | 'approve-tab' | 'own-money-setup' | 'opener-signs';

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


const U64_MAX = 18446744073709551615n;
const HEX32 = /^[0-9a-f]{64}$/;

/** The quote's or a step's `terms`, checked field by field (contract encodings: hex digests, decimal units, unix seconds). */
export function termsFrom(value: unknown): OpenTabTermsJson {
  const t = plain(value) ? value : mismatch('the opening has no terms');
  const offer = t.offer === null ? null : plain(t.offer) ? t.offer : mismatch('the terms name no offer');
  if (typeof t.termsDigest !== 'string' || !HEX32.test(t.termsDigest) || !isAddress(t.tab) || !isAddress(t.mandate) ||
      typeof t.order !== 'string' || !UNITS.test(t.order) || !isAddress(t.seller) ||
      typeof t.tariffHash !== 'string' || !HEX32.test(t.tariffHash) ||
      typeof t.graceSeconds !== 'number' || !Number.isSafeInteger(t.graceSeconds) || t.graceSeconds < 0 ||
      typeof t.tail !== 'string' || !UNITS.test(t.tail) || typeof t.cap !== 'string' || !UNITS.test(t.cap) ||
      typeof t.expiresAt !== 'string' || !UNITS.test(t.expiresAt) ||
      typeof t.maximumInterest !== 'string' || !UNITS.test(t.maximumInterest) ||
      typeof t.sellerFeeBps !== 'number' || !Number.isInteger(t.sellerFeeBps) || t.sellerFeeBps < 0 || t.sellerFeeBps > 10_000 ||
      (offer !== null && (!isAddress(offer.address) || typeof offer.version !== 'number' || !Number.isInteger(offer.version) ||
        offer.version < 0 || typeof offer.hash !== 'string' || !HEX32.test(offer.hash)))) {
    mismatch('the opening\'s terms are malformed');
  }
  return Object.freeze({
    termsDigest: t.termsDigest, tab: t.tab, mandate: t.mandate, order: t.order,
    offer: offer === null ? null : Object.freeze({ address: offer.address as string, version: offer.version as number, hash: offer.hash as string }),
    seller: t.seller, tariffHash: t.tariffHash, graceSeconds: t.graceSeconds, tail: t.tail, cap: t.cap, expiresAt: t.expiresAt,
    maximumInterest: t.maximumInterest, sellerFeeBps: t.sellerFeeBps,
  });
}

/** The quote's terms must be what the page asked: the offer, its version and seller when pinned, the cap, the end, the digest when pinned. */
export function checkQuotedTerms(terms: OpenTabTermsJson, request: OpenTabRequest): void {
  if (terms.offer === null || terms.offer.address !== request.offer) mismatch('the terms are not this store\'s offer');
  if (request.offerVersion !== undefined && terms.offer.version !== request.offerVersion) mismatch('the offer has moved on');
  if (request.seller !== undefined && terms.seller !== request.seller) mismatch('the terms name another seller');
  if (terms.cap !== request.cap.amount) mismatch('the terms\' cap is not the one asked');
  if (terms.expiresAt !== unixSeconds(request.expiresAt)) mismatch('the terms do not end when asked');
  if (request.termsDigest !== undefined && terms.termsDigest !== request.termsDigest) mismatch('the terms digest is not the one pinned');
}

/** A later step's terms must be the quote's, field for field: the Tab does not move between the quote and the opening. */
export function checkSameTerms(step: OpenTabTermsJson, quoted: OpenTabTermsJson): void {
  for (const key of Object.keys(quoted) as (keyof OpenTabTermsJson)[]) {
    if (JSON.stringify(step[key]) !== JSON.stringify(quoted[key])) mismatch(`the step's terms differ from the quote's (${key})`);
  }
}

function invalid(detail: string): never {
  throw new ConnectError('invalid_tab_open', detail);
}

/** Check and copy the page's request before any request is made. */
export function checkOpenTabRequest(value: unknown, now: number = Date.now()): OpenTabRequest {
  if (!value || typeof value !== 'object') invalid('open must be an object');
  const open = value as Record<string, unknown>;
  for (const key of Object.keys(open)) {
    if (!['offer', 'offerVersion', 'seller', 'cap', 'expiresAt', 'termsDigest'].includes(key)) invalid(`unknown field ${key}`);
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
  return Object.freeze({
    offer: open.offer as string,
    ...(open.offerVersion === undefined ? {} : { offerVersion: open.offerVersion as number }),
    ...(open.seller === undefined ? {} : { seller: open.seller as string }),
    cap: Object.freeze({ mint: cap.mint as string, amount: cap.amount as string }),
    expiresAt: new Date(ends).toISOString(),
    ...(open.termsDigest === undefined ? {} : { termsDigest: open.termsDigest as string }),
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

/**
 * One thing a passkey prompt approves: an SDK step of the prompt's approval
 * group, in the order the approval covers them. Screens compute their own words
 * from the member's facts (`kind`, `name`, `grants`, `facts`); `apiLine` is the
 * API's sentence, carried as data only and never what a screen shows.
 */
export interface AccountStepMember {
  readonly kind: Exclude<AccountStepKind, 'opener-signs'>;
  /** The SDK step's name, or an owner action's name for own-money setup. */
  readonly name: string;
  /** The SDK's approval group (one prompt covers one group). */
  readonly group: number | null;
  /**
   * The SDK's mark that a set of steps is ONE purchase (its figures checked
   * equal, with the names of its parts), untouched: the screen shows the
   * members sharing a mark as one numbered line. `null` when the member
   * stands alone.
   */
  readonly purchase: unknown;
  /** The API's statement line for this member: data only. */
  readonly apiLine: string | null;
  /** On approve-tab: the SDK's `grants`, every field it sends (the one-order limit when the SDK sets it). */
  readonly grants: Readonly<Record<string, unknown>> & TabGrantsJson | null;
  /**
   * The member's own facts beyond `grants`, every field the step sends,
   * untouched: `registers` (`credential`, and `validUntil` when present),
   * `budget` (`asset`, `ceiling`), and whatever the SDK or the API adds (the
   * fact fields of own-money setup members once their names are ruled).
   */
  readonly facts: Readonly<Record<string, unknown>>;
}

/** A prompt's members, with how many there are and how many lines the screen shows once purchases are grouped. */
export interface AccountStepMembers {
  readonly members: readonly AccountStepMember[];
  readonly memberCount: number;
  readonly lineCount: number;
}

const KIND_BY_NAME: Readonly<Record<string, AccountStepMember['kind']>> = Object.freeze({
  'register-opener': 'register-device',
  budget: 'budget',
  permission: 'approve-tab',
  // HOLD: the own-money setup's owner action names (APPROVAL-LISTS.md L2/L3) map to 'own-money-setup' once ruled.
});

/** The screen's display rule: at most nine lines a person sees in one prompt, after grouping one purchase's members. */
const MAX_LINES = 9;
/** A sanity bound on raw members: one prompt fits at most 64 addresses, so far fewer members. */
const MAX_MEMBERS = 64;
/** The SDK's one-purchase mark on a member (its name is the API's and the SDK's to confirm). */
const PURCHASE_FIELD = 'purchase';
/** PROVISIONAL: the SDK's name for the permission's one-order limit in `grants` (kit TODO(only_order)). */
const ONLY_ORDER_FIELD = 'onlyOrder';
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
 * Check one passkey prompt's members against what the page asked and the
 * quote's terms, before the prompt. Every member is an SDK step of one
 * approval group, a kind connect knows, saying exactly what was asked; one
 * that doesn't refuses the whole prompt. Members are kept in the order sent.
 */
export function tabStepMembersFrom(value: unknown, expected: {
  readonly opener: string;
  readonly request: OpenTabRequest;
  /** The quote's terms (the Tab's address, the seller, the cap, the end, the grace and tail it carries). */
  readonly terms: OpenTabTermsJson;
}): AccountStepMembers {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEMBERS) mismatch('the step names no members');
  const { request, terms } = expected;
  let group: number | null = null;
  const members = value.map((entry: unknown, index: number): AccountStepMember => {
    if (!plain(entry)) mismatch('a member is malformed');
    const name = typeof entry.name === 'string' ? entry.name : '';
    const kind = Object.prototype.hasOwnProperty.call(KIND_BY_NAME, name) ? KIND_BY_NAME[name] : undefined;
    if (kind === undefined) mismatch(`the step covers something connect does not know (${name.slice(0, 60)})`);
    if (!plain(entry.approval) || entry.approval.by !== 'passkey') mismatch('a member is not approved by the passkey');
    const memberGroup = typeof entry.group === 'number' && Number.isInteger(entry.group) ? entry.group : null;
    if (index === 0) group = memberGroup;
    else if (memberGroup === null || memberGroup !== group) mismatch('the members are not one approval');
    const apiLine = entry.line === undefined || entry.line === null ? null
      : typeof entry.line === 'string' && entry.line.length <= 1000 ? entry.line : mismatch('a member\'s line is malformed');
    const purchase = entry[PURCHASE_FIELD] === undefined ? null : entry[PURCHASE_FIELD];
    let grants: AccountStepMember['grants'] = null;
    if (kind === 'register-device') {
      const registers = entry[TAB_STEP_EXTRA.registers];
      if (!plain(registers) || registers.credential !== expected.opener) mismatch('the device being registered is not this device\'s opener key');
    }
    if (kind === 'budget') {
      const budget = entry[TAB_STEP_EXTRA.budget];
      if (!plain(budget) || budget.asset !== request.cap.mint || budget.ceiling !== terms.cap) mismatch('the budget is not the Tab\'s token and cap');
    }
    if (kind === 'approve-tab') {
      grants = grantsFrom(entry.grants)!;
      if (grants.seller !== terms.seller || (request.seller !== undefined && grants.seller !== request.seller)) mismatch('the permission is for another seller');
      if (grants.cap !== terms.cap || grants.cap !== request.cap.amount) mismatch('the permission\'s cap is not the one asked');
      if (grants.expiresAt !== terms.expiresAt) mismatch('the permission does not end when the Tab ends');
      if (grants.tab !== terms.tab) mismatch('the permission is for another Tab');
      if (grants.graceCeilingSeconds < terms.graceSeconds) mismatch('the Tab\'s grace is above the permission\'s ceiling');
      if (BigInt(grants.tailCeiling) < BigInt(terms.tail)) mismatch('the Tab\'s tail is above the permission\'s ceiling');
      const onlyOrder = grants[ONLY_ORDER_FIELD];
      if (onlyOrder !== undefined && onlyOrder !== terms.order) mismatch('the permission\'s one order is not this Tab\'s');
    }
    const { name: _n, signers: _s, approval: _a, group: _g, measured: _m, line: _l, grants: _gr, [PURCHASE_FIELD]: _p, ...facts } = entry;
    return Object.freeze({ kind, name, group: memberGroup, purchase, apiLine, grants, facts: Object.freeze(facts) });
  });
  // One numbered line per purchase group (in the order first seen) and per member standing alone.
  const lines = new Set(members.map((member, index) => member.purchase === null ? `#${index}` : `p:${JSON.stringify(member.purchase)}`));
  if (lines.size > MAX_LINES) mismatch('the prompt covers more lines than the screen shows');
  return Object.freeze({ members: Object.freeze(members), memberCount: members.length, lineCount: lines.size });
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
