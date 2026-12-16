// @dexterai/connect: opening a Running Tab, the checks openTab and quoteTab
// (accountOperations.ts) run: the request, the terms, a prompt's members and the
// opening step, against SERVERS' sealing/CONTRACT.md section 5 and the SDK's
// OpenTabStep (src/__tests__/kitTabOpenTypes.ts).
//
// Agreed shape (the one SDK's prepareOpenTab, shape.1, and the coordinator's
// rulings): the API runs the SDK's prepareOpenTab and hands connect the steps.
// A passkey owner's opening is ONE list under one approval and one transaction
// (issuer mode): register this device, the own-money setup, the Tab's budget,
// its permission and the opening itself are its members, and this device's
// key co-signs that same transaction after the passkey approves it. An opening
// under a permission that already exists is the device key's own signature of
// the opening alone, with no prompt. openTab runs the steps it is given, in the
// same lock as closeTab, and tells the page each step's kind and its position
// among the prompts. The API's wire shape around the SDK's steps is read in one
// place: tabOpenWire.ts.

import { isAddress } from './base58';
import { ConnectError } from './types';

/**
 * What a Tab-opening step is, for the screen. A prompt's members are one of the
 * first five; a prompt that holds the opening is itself `open-tab`. The two
 * signing steps are not prompts: `opener-cosigns` is this device's key
 * co-signing the list the passkey just approved (issuer mode), `opener-signs`
 * is this device's key signing the opening alone under a permission that
 * already stands.
 */
export type AccountStepKind = 'register-device' | 'own-money-setup' | 'budget' | 'approve-tab' | 'open-tab' | 'opener-cosigns' | 'opener-signs';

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
  /**
   * The reader's IANA time zone (`America/New_York`), so the times in the approval's lines read the same on the
   * server's copy as in the browser; absent means UTC. A display claim only: it changes no instruction. Sent on both
   * the quote and the opening, exactly as given.
   */
  readonly timeZone?: string;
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
  /** The cluster the terms were read on (its genesis hash, and its name when the SDK knows it). Passed through. */
  readonly cluster: TabClusterJson;
  /** The token, as the SDK's known-mint lookup proves it. Passed through. */
  readonly token: TabTokenJson;
}

/** The SDK's `TabClusterFact` as JSON. */
export interface TabClusterJson {
  readonly genesisHash: string;
  readonly name: 'mainnet' | 'devnet' | null;
}

/** The SDK's `TabTokenFact` as JSON. */
export interface TabTokenJson {
  readonly mint: string;
  readonly decimals: number;
  readonly known: {
    readonly name: string;
    readonly kind: 'cash' | 'test';
    readonly money: boolean;
    readonly currencySign: '$' | null;
    readonly source: string;
  } | null;
}

/** Why an opening can't be prepared yet: the kit's `OpenTabMissing`, matched by a type test. */
export type OpenTabMissing = 'offer' | 'price-list' | 'principal' | 'facility' | 'own-line' | 'standing-terms' | 'custody' | 'actor'
  | 'budget' | 'permission' | 'cash' | 'seller' | 'receiving-custody' | 'revenue-terms' | 'order-terms' | 'wallet-binding' | 'custody-token';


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
    // Passed through as the SDK proved them: the screen names the cluster and the token from these.
    cluster: clusterFrom(t.cluster), token: tokenFrom(t.token),
  });
}

/** The SDK's `TabClusterFact`, checked for shape and copied: the cluster's genesis hash, and its name when the SDK knows it. */
function clusterFrom(value: unknown): TabClusterJson {
  if (!plain(value) || !isAddress(value.genesisHash) || (value.name !== 'mainnet' && value.name !== 'devnet' && value.name !== null)) {
    mismatch('the opening does not say which cluster it was read on');
  }
  return Object.freeze({ genesisHash: value.genesisHash, name: value.name });
}

/** The SDK's `TabTokenFact`, checked for shape and copied: the mint, its decimals, and its known name when the SDK proved one. */
function tokenFrom(value: unknown): TabTokenJson {
  if (!plain(value) || !isAddress(value.mint) || typeof value.decimals !== 'number' || !Number.isInteger(value.decimals) ||
      value.decimals < 0 || value.decimals > 255) {
    mismatch('the opening does not say its token');
  }
  const known = value.known;
  if (known !== null && (!plain(known) || typeof known.name !== 'string' || known.name.length > 100 ||
      (known.kind !== 'cash' && known.kind !== 'test') || typeof known.money !== 'boolean' ||
      (known.currencySign !== '$' && known.currencySign !== null) || typeof known.source !== 'string' || known.source.length > 200)) {
    mismatch('the opening\'s token name is malformed');
  }
  return Object.freeze({
    mint: value.mint, decimals: value.decimals,
    known: known === null ? null : Object.freeze({ name: known.name as string, kind: known.kind as 'cash' | 'test', money: known.money as boolean,
      currencySign: known.currencySign as '$' | null, source: known.source as string }),
  });
}

/** The quote's terms must be what the page asked: the offer, its version and seller when pinned, the token, the cap, the end, the digest when pinned. */
export function checkQuotedTerms(terms: OpenTabTermsJson, request: OpenTabRequest): void {
  if (terms.offer === null || terms.offer.address !== request.offer) mismatch('the terms are not this store\'s offer');
  if (terms.token.mint !== request.cap.mint) mismatch('the terms name another token');
  if (request.offerVersion !== undefined && terms.offer.version !== request.offerVersion) mismatch('the offer has moved on');
  if (request.seller !== undefined && terms.seller !== request.seller) mismatch('the terms name another seller');
  if (terms.cap !== request.cap.amount) mismatch('the terms\' cap is not the one asked');
  if (terms.expiresAt !== unixSeconds(request.expiresAt)) mismatch('the terms do not end when asked');
  if (request.termsDigest !== undefined && terms.termsDigest !== request.termsDigest) mismatch('the terms digest is not the one pinned');
}

/** A later step's terms must be the quote's, field for field: the Tab does not move between the quote and the opening. */
export function checkSameTerms(step: OpenTabTermsJson, quoted: OpenTabTermsJson): void {
  for (const key of Object.keys(quoted) as (keyof OpenTabTermsJson)[]) {
    if (canonical(step[key]) !== canonical(quoted[key])) mismatch(`the step's terms differ from the quote's (${key})`);
  }
}

/** JSON with object keys sorted, so two copies of the same facts compare equal whatever order the API wrote them in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => plain(inner)
    ? Object.fromEntries(Object.keys(inner).sort().map(name => [name, inner[name]])) : inner);
}

function invalid(detail: string): never {
  throw new ConnectError('invalid_tab_open', detail);
}

/** Check and copy the page's request before any request is made. */
export function checkOpenTabRequest(value: unknown, now: number = Date.now()): OpenTabRequest {
  if (!value || typeof value !== 'object') invalid('open must be an object');
  const open = value as Record<string, unknown>;
  for (const key of Object.keys(open)) {
    if (!['offer', 'offerVersion', 'seller', 'cap', 'expiresAt', 'termsDigest', 'timeZone'].includes(key)) invalid(`unknown field ${key}`);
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
  if (open.timeZone !== undefined && !isTimeZone(open.timeZone)) invalid('timeZone must be an IANA time zone name');
  return Object.freeze({
    offer: open.offer as string,
    ...(open.offerVersion === undefined ? {} : { offerVersion: open.offerVersion as number }),
    ...(open.seller === undefined ? {} : { seller: open.seller as string }),
    cap: Object.freeze({ mint: cap.mint as string, amount: cap.amount as string }),
    expiresAt: new Date(ends).toISOString(),
    ...(open.termsDigest === undefined ? {} : { termsDigest: open.termsDigest as string }),
    ...(open.timeZone === undefined ? {} : { timeZone: open.timeZone as string }),
  });
}

/** A time zone name this browser's Intl knows (`America/New_York`, `UTC`), 1 to 64 characters, carried exactly as given. */
function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** A Tab opening goes into a Solana transaction, which the sealing ruling keeps PRF off. */
export function refuseTabOpenPrf(config: { readonly prf?: unknown }): void {
  if (config.prf !== undefined) {
    throw new ConnectError('prf_not_allowed', 'A Tab opening never asks the passkey for PRF output');
  }
}

// ---- Steps and their members ---------------------------------------------------
// The one SDK's prepareOpenTab (@dexterai/account/tabs, shape.1) returns the
// opening's steps and its transactions in sending order. A passkey owner's
// steps are ONE list (every owner step has `group` 0 and the same `approval`):
// register this device ('register-opener'), the own-money setup ('custody',
// 'facility', 'line', 'standing-terms', sharing one `setupGroup` line), the
// Tab's own budget ('budget'), its permission ('permission'), the order's term
// record ('order-terms') and, in issuer mode, the opening itself ('opening',
// with `opens` and the `opener` that co-signs the same transaction). Steps the
// SDK marks with one `purchase` are one line on the screen. The API hands
// connect each prompt with its members as JSON (bigint as a decimal string,
// bytes as text); tabOpenWire.ts reads the envelope around them.

/** The SDK's step names (OpenTabStep['name']), matched by a type test. */
export type TabStepName = 'prerequisites' | 'register-opener' | 'custody' | 'facility' | 'line' | 'standing-terms' | 'budget'
  | 'permission' | 'order-terms' | 'opening' | 'close-tab' | 'end' | 'close-offer-link' | 'close-key-record' | 'migrate-authority-deployment';

type Measured = { readonly wireBytes: number; readonly addresses: number; readonly signatures: number };
type KeyJson = { readonly keyKind: number; readonly key: string };

/** The SDK's `grants` on the permission step, as JSON: the token, the store, the cap, the end, the ceilings, the Tab, its one order and the opener. */
export interface TabGrantsJson {
  readonly asset: string;
  readonly seller: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly graceCeilingSeconds: number;
  readonly tailCeiling: string;
  readonly meterKey?: KeyJson;
  readonly tab: string;
  /** The ORDER NUMBER the permission allows, nothing else: must be the Tab's own order. */
  readonly onlyOrder: string;
  readonly opener: { readonly credential: string; readonly actor: string };
}

/** The SDK's `opens` on the opening step, as JSON: every one a signed term of the opening. */
export interface TabOpensJson {
  readonly tab: string;
  readonly termsDigest: string;
  readonly asset: string;
  readonly seller: string;
  readonly cap: string;
  readonly expiresAt: string;
  readonly graceSeconds: number;
  readonly tail: string;
  readonly meterKey?: KeyJson;
  readonly counter: { readonly kind: number; readonly keyKind: number; readonly key: string; readonly inOfferList: boolean };
  readonly closeLimitsBilling: boolean;
}

/** The SDK's `OpenTabStep` as JSON: no instructions (the API keeps them); a passkey approval without its operation. */
export interface TabStepJson {
  readonly name: TabStepName;
  readonly action?: string;
  readonly cluster?: TabClusterJson;
  readonly token?: TabTokenJson;
  readonly signers: readonly string[];
  readonly approval?: { readonly by: 'passkey' } | { readonly by: 'key'; readonly owner: string };
  readonly group?: number;
  readonly orderTerms?: { readonly record: string; readonly terms: readonly { readonly name: string; readonly value: string; readonly number: string | null }[] };
  readonly grants?: TabGrantsJson;
  readonly setupGroup?: { readonly parts: readonly TabStepName[]; readonly neverBinds: true };
  readonly registers?: { readonly credential: string; readonly actor: string; readonly actorId: string; readonly validUntil: string };
  readonly budget?: { readonly asset: string; readonly ceiling: string; readonly address: string };
  readonly purchase?: { readonly tab: string; readonly asset: string; readonly amount: string; readonly seller: string; readonly parts: readonly TabStepName[] };
  readonly opens?: TabOpensJson;
  readonly opener?: string;
  readonly order?: { readonly sequence: number; readonly of: number; readonly counter: string };
  readonly deferred?: { readonly reason: 'counter-follows-previous-proof' };
  readonly measured: Measured;
}

/** The SDK's `OpenTabTransaction` as JSON, without its instructions: which steps it carries, its signers, its approval and co-signer. */
export interface TabTransactionJson {
  readonly steps: readonly TabStepName[];
  readonly signers: readonly string[];
  readonly approval?: { readonly by: 'passkey' } | { readonly by: 'key'; readonly owner: string };
  readonly opener?: string;
  readonly measured: Measured;
}

/** The SDK's `OpenTabRaced`: another approval on the Account took the permission's number first. Nothing landed: quote again and approve once more. */
export interface OpenTabRaced {
  readonly status: 'raced';
  readonly reason: 'permission-number-taken';
  /** The Tab that was being opened. */
  readonly tab: string;
}

/** The SDK's two forms of an opening: `issuer` (a person's list, the opening inside it) or `permission` (the opening later, alone). */
export type OpenTabMode = 'permission' | 'issuer';

/** A prompt member's kind: the two signing steps are not members. */
export type AccountStepMemberKind = Exclude<AccountStepKind, 'opener-cosigns' | 'opener-signs'>;

/**
 * One thing a passkey prompt approves: an SDK step of the prompt's one list,
 * in the order the approval covers them. Screens compute their own words from
 * the member's facts (`kind`, `name`, `grants`, `opens`, `purchase`,
 * `setupGroup`, `facts`); `apiLine` is the API's sentence, carried as data only
 * and never what a screen shows.
 */
export interface AccountStepMember {
  readonly kind: AccountStepMemberKind;
  /** The SDK step's name. */
  readonly name: TabStepName;
  /** The program function the step calls, as the program names it (the SDK's `action`); `null` when not sent. */
  readonly action: string | null;
  /** The SDK's approval group (one prompt covers one group). */
  readonly group: number | null;
  /**
   * The SDK's mark that this member is part of ONE purchase (the Tab's budget,
   * its permission and its opening), its figures checked against the quote's
   * terms: the screen shows the members sharing it as one numbered line. Its
   * `parts` may name a step outside this prompt (the opening, when it comes
   * later). `null` when the member stands alone.
   */
  readonly purchase: NonNullable<TabStepJson['purchase']> | null;
  /** The SDK's mark that the own-money setup's records (custody, facility, line) are one line, checked by the SDK never to bind. */
  readonly setupGroup: NonNullable<TabStepJson['setupGroup']> | null;
  /** The API's statement line for this member: data only. */
  readonly apiLine: string | null;
  /** On approve-tab: the SDK's `grants`, every field it sends, the known ones checked (`onlyOrder` is the Tab's own order). */
  readonly grants: (Readonly<Record<string, unknown>> & TabGrantsJson) | null;
  /** On open-tab: the SDK's `opens`, every signed term of the opening, checked against the quote's terms. */
  readonly opens: TabOpensJson | null;
  /**
   * The member's other facts, every field the step sends, untouched:
   * `registers` (its key checked to be this device's), `budget` (its token
   * and ceiling checked), `cluster` and `token` (checked to be the terms'),
   * `orderTerms`, `opener`, `order`, `deferred`, the permission's `seller`
   * object, and whatever the SDK adds.
   */
  readonly facts: Readonly<Record<string, unknown>>;
}

/** A prompt's members, the prompt's kind, and how many members and how many lines the screen shows once the purchase and the setup are grouped. */
export interface AccountStepMembers {
  /** `open-tab` when the prompt holds the opening (the issuer form); otherwise its first member's kind. */
  readonly kind: AccountStepMemberKind;
  readonly members: readonly AccountStepMember[];
  readonly memberCount: number;
  readonly lineCount: number;
}

/**
 * The SDK step names a prompt may hold, and their kinds. 'prerequisites',
 * 'order-terms' and 'migrate-authority-deployment' (the Registry's deployment
 * record brought up to the upgraded programs, sent ahead of everything) are
 * never members: the fee payer sends them alone, with no prompt. Nor are the
 * four closing steps. Any of them refuses the prompt.
 */
const KIND_BY_NAME: Readonly<Partial<Record<string, AccountStepMemberKind>>> = Object.freeze({
  'register-opener': 'register-device',
  custody: 'own-money-setup',
  facility: 'own-money-setup',
  line: 'own-money-setup',
  'standing-terms': 'own-money-setup',
  budget: 'budget',
  permission: 'approve-tab',
  opening: 'open-tab',
});
/** The steps the SDK may mark as one own-money setup line, and as one purchase. */
const SETUP_PARTS: readonly string[] = ['custody', 'facility', 'line'];
const PURCHASE_PARTS: readonly string[] = ['budget', 'permission', 'opening'];
/** The fields a member's checks read; every other field passes through in `facts`. */
const MEMBER_FIELDS = ['name', 'action', 'signers', 'approval', 'group', 'measured', 'line', 'grants', 'opens', 'purchase', 'setupGroup'];

/** The screen's display rule: at most nine lines a person sees in one prompt, after grouping. */
const MAX_LINES = 9;
/** A sanity bound on raw members: one prompt fits at most 64 addresses, so far fewer members. */
const MAX_MEMBERS = 64;
const UNITS = /^(0|[1-9][0-9]{0,19})$/;
/** Bytes inside SDK-shaped JSON are lowercase hex (contract 13, item 12). */
const HEX = /^(?:[0-9a-f]{2})+$/;

function mismatch(detail: string): never {
  throw new ConnectError('account_operation_mismatch', detail);
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const units = (value: unknown): value is string => typeof value === 'string' && UNITS.test(value);
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const hex = (value: unknown, bytes?: number): value is string =>
  typeof value === 'string' && HEX.test(value) && (bytes === undefined || value.length === bytes * 2);
const keyShape = (value: unknown): boolean => plain(value) && count(value.keyKind) && value.keyKind <= 255 && hex(value.key);

/** What a member, the opening alone, or a transaction to co-sign is checked against. */
interface Expected {
  /** This device's key (its base58 address), which the quote named. */
  readonly opener: string;
  readonly request: OpenTabRequest;
  /** The quote's terms. */
  readonly terms: OpenTabTermsJson;
}

/** The SDK's `grants`: every figure the permission allows, checked against what was asked and the quote's terms. */
function grantsFrom(value: unknown, { opener, request, terms }: Expected): NonNullable<AccountStepMember['grants']> {
  const named = plain(value) ? value.opener : undefined;
  if (!plain(value) || !isAddress(value.asset) || !isAddress(value.seller) || !units(value.cap) || !units(value.expiresAt) ||
      !count(value.graceCeilingSeconds) || !units(value.tailCeiling) || !isAddress(value.tab) || !units(value.onlyOrder) ||
      (value.meterKey !== undefined && !keyShape(value.meterKey)) ||
      !plain(named) || !isAddress(named.credential) || !isAddress(named.actor)) {
    mismatch('the permission does not say what it grants');
  }
  if (value.asset !== request.cap.mint || value.asset !== terms.token.mint) mismatch('the permission is for another token');
  if (value.seller !== terms.seller || (request.seller !== undefined && value.seller !== request.seller)) mismatch('the permission is for another seller');
  if (value.cap !== terms.cap || value.cap !== request.cap.amount) mismatch('the permission\'s cap is not the one asked');
  if (value.expiresAt !== terms.expiresAt) mismatch('the permission does not end when the Tab ends');
  if (value.tab !== terms.tab) mismatch('the permission is for another Tab');
  if (value.graceCeilingSeconds < terms.graceSeconds) mismatch('the Tab\'s grace is above the permission\'s ceiling');
  if (BigInt(value.tailCeiling) < BigInt(terms.tail)) mismatch('the Tab\'s tail is above the permission\'s ceiling');
  // The one order the permission admits is a NUMBER: it must be this Tab's own order, from the quote's terms.
  if (value.onlyOrder !== terms.order) mismatch('the permission\'s one order is not this Tab\'s');
  if (named.credential !== opener) mismatch('the permission names another device\'s key as its opener');
  // Every field, the known ones checked: the screen reads the rest.
  return Object.freeze({ ...value, opener: Object.freeze({ ...named }) }) as unknown as NonNullable<AccountStepMember['grants']>;
}

/** The SDK's `opens`: every signed term of the opening, each one the quote's. */
function opensFrom(value: unknown, { request, terms }: Expected): TabOpensJson {
  const counter = plain(value) ? value.counter : undefined;
  if (!plain(value) || !isAddress(value.tab) || !hex(value.termsDigest, 32) || !isAddress(value.asset) || !isAddress(value.seller) ||
      !units(value.cap) || !units(value.expiresAt) || !count(value.graceSeconds) || !units(value.tail) ||
      typeof value.closeLimitsBilling !== 'boolean' || (value.meterKey !== undefined && !keyShape(value.meterKey)) ||
      !plain(counter) || !count(counter.kind) || !count(counter.keyKind) || !hex(counter.key) || typeof counter.inOfferList !== 'boolean') {
    mismatch('the opening does not say its terms');
  }
  if (value.tab !== terms.tab) mismatch('the opening is for another Tab');
  if (value.termsDigest !== terms.termsDigest) mismatch('the opening\'s terms digest is not the quote\'s');
  if (value.asset !== request.cap.mint || value.asset !== terms.token.mint) mismatch('the opening is in another token');
  if (value.seller !== terms.seller) mismatch('the opening is for another seller');
  if (value.cap !== terms.cap || value.expiresAt !== terms.expiresAt) mismatch('the opening\'s cap or end is not the quote\'s');
  if (value.graceSeconds !== terms.graceSeconds || value.tail !== terms.tail) mismatch('the opening\'s grace or tail is not the quote\'s');
  // The SDK's own rule: closing limits billing during the grace only when the tail is below the cap.
  if (value.closeLimitsBilling !== BigInt(value.tail) < BigInt(value.cap)) mismatch('the opening misstates what closing limits');
  return Object.freeze({ ...value, counter: Object.freeze({ ...counter }) }) as unknown as TabOpensJson;
}

/** The SDK's one-purchase mark: the Tab, its token, its amount (the cap) and its store, naming its parts. */
function purchaseFrom(value: unknown, name: string, { request, terms }: Expected): NonNullable<AccountStepMember['purchase']> {
  const parts = plain(value) ? value.parts : undefined;
  if (!plain(value) || !isAddress(value.tab) || !isAddress(value.asset) || !units(value.amount) || !isAddress(value.seller) ||
      !Array.isArray(parts) || parts.length === 0 || new Set(parts).size !== parts.length ||
      !parts.every(part => typeof part === 'string' && PURCHASE_PARTS.includes(part)) || !parts.includes(name)) {
    mismatch('a purchase mark is malformed');
  }
  if (value.tab !== terms.tab || value.asset !== request.cap.mint || value.amount !== terms.cap || value.seller !== terms.seller) {
    mismatch('the purchase is not the quote\'s Tab, token, cap and store');
  }
  return Object.freeze({ ...value, parts: Object.freeze([...parts]) }) as unknown as NonNullable<AccountStepMember['purchase']>;
}

/** The SDK's own-money setup mark: its parts, and its word that the setup never binds. */
function setupGroupFrom(value: unknown, name: string): NonNullable<AccountStepMember['setupGroup']> {
  const parts = plain(value) ? value.parts : undefined;
  if (!plain(value) || value.neverBinds !== true || !Array.isArray(parts) || parts.length === 0 || new Set(parts).size !== parts.length ||
      !parts.every(part => typeof part === 'string' && SETUP_PARTS.includes(part)) || !parts.includes(name)) {
    mismatch('the own-money setup mark is malformed');
  }
  return Object.freeze({ parts: Object.freeze([...parts]), neverBinds: true }) as unknown as NonNullable<AccountStepMember['setupGroup']>;
}

/** A step's own cluster and token, when it carries them, must be the terms'. */
function checkReadOn(entry: Record<string, unknown>, terms: OpenTabTermsJson): void {
  if (entry.cluster !== undefined && clusterFrom(entry.cluster).genesisHash !== terms.cluster.genesisHash) mismatch('a step was read on another cluster');
  if (entry.token !== undefined && tokenFrom(entry.token).mint !== terms.token.mint) mismatch('a step names another token');
}

/** A step's signers: the fee payer first, then this device's key among the others. Answers the fee payer. */
function feePayerOf(signers: unknown, opener: string, what: string): string {
  if (!Array.isArray(signers) || signers.length < 2 || !signers.every(isAddress) || !signers.includes(opener) || signers[0] === opener) {
    mismatch(`${what}'s signers are not the fee payer and this device`);
  }
  return signers[0] as string;
}

/** Unix seconds as the SDK writes `expiresAt`, from the request's ISO time. */
const unixSeconds = (iso: string) => String(Math.floor(Date.parse(iso) / 1000));

/** One member's checks, by its kind, against what was asked and the quote's terms. */
function memberFrom(entry: unknown, expected: Expected): AccountStepMember {
  const { opener, request, terms } = expected;
  if (!plain(entry)) mismatch('a member is malformed');
  const name = typeof entry.name === 'string' ? entry.name : '';
  const kind = Object.prototype.hasOwnProperty.call(KIND_BY_NAME, name) ? KIND_BY_NAME[name] : undefined;
  if (kind === undefined) mismatch(`the step covers something connect does not know (${name.slice(0, 60)})`);
  if (!plain(entry.approval) || entry.approval.by !== 'passkey') mismatch('a member is not approved by the passkey');
  if (entry.action !== undefined && (typeof entry.action !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(entry.action))) mismatch('a member\'s action is malformed');
  const apiLine = entry.line === undefined || entry.line === null ? null
    : typeof entry.line === 'string' && entry.line.length <= 1000 ? entry.line : mismatch('a member\'s line is malformed');
  checkReadOn(entry, terms);
  if (kind === 'register-device') {
    const registers = entry.registers;
    if (!plain(registers) || registers.credential !== opener) mismatch('the device being registered is not this device\'s key');
    if (!isAddress(registers.actor) || !hex(registers.actorId, 32) || !units(registers.validUntil)) mismatch('the registration is malformed');
  }
  if (kind === 'budget') {
    const budget = entry.budget;
    if (!plain(budget) || budget.asset !== request.cap.mint || budget.ceiling !== terms.cap || !isAddress(budget.address)) {
      mismatch('the budget is not the Tab\'s token and cap');
    }
  }
  if (kind === 'own-money-setup' && name !== 'standing-terms' && entry.setupGroup === undefined) mismatch('the own-money setup is not marked as one');
  if (kind === 'open-tab' && entry.opener !== opener) mismatch('the opening is not for this device\'s key');
  const grants = kind === 'approve-tab' ? grantsFrom(entry.grants, expected) : null;
  const opens = kind === 'open-tab' ? opensFrom(entry.opens, expected) : null;
  const purchase = entry.purchase === undefined ? null : purchaseFrom(entry.purchase, name, expected);
  const setupGroup = entry.setupGroup === undefined ? null : setupGroupFrom(entry.setupGroup, name);
  const facts = Object.fromEntries(Object.entries(entry).filter(([field]) => !MEMBER_FIELDS.includes(field)));
  return Object.freeze({
    kind, name: name as TabStepName, action: (entry.action as string | undefined) ?? null,
    group: typeof entry.group === 'number' && Number.isInteger(entry.group) ? entry.group : null,
    purchase, setupGroup, apiLine, grants, opens, facts: Object.freeze(facts),
  });
}

/**
 * Check one passkey prompt's members against what the page asked and the
 * quote's terms, before the prompt. Every member is an SDK step of one
 * approval, a kind connect knows, saying exactly what was asked; one that
 * doesn't refuses the whole prompt. Members are kept in the order sent. In
 * the issuer form the opening is the list's last member, for this device's
 * key, and the prompt's kind is `open-tab`.
 */
export function tabStepMembersFrom(value: unknown, expected: Expected): AccountStepMembers {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEMBERS) mismatch('the step names no members');
  const members = value.map(entry => memberFrom(entry, expected));
  if (members.some(member => member.group === null || member.group !== members[0].group)) mismatch('the members are not one approval');
  const opening = members.findIndex(member => member.kind === 'open-tab');
  if (opening >= 0 && opening !== members.length - 1) mismatch('the opening is not the last thing the prompt approves');
  // The device the list registers is the opener the permission names.
  const registered = members.find(member => member.kind === 'register-device')?.facts.registers as { actor: string } | undefined;
  const permitted = members.find(member => member.kind === 'approve-tab')?.grants?.opener;
  if (registered && permitted && registered.actor !== permitted.actor) mismatch('the permission names another device than the one registered');
  // One numbered line per purchase and per setup (in the order first seen), and per member standing alone.
  const lines = new Set(members.map((member, index) => member.purchase !== null ? `p:${canonical(member.purchase)}`
    : member.setupGroup !== null ? `s:${canonical(member.setupGroup)}` : `#${index}`));
  if (lines.size > MAX_LINES) mismatch('the prompt covers more lines than the screen shows');
  return Object.freeze({
    kind: opening >= 0 ? 'open-tab' : members[0].kind,
    members: Object.freeze(members), memberCount: members.length, lineCount: lines.size,
  });
}

/**
 * Check the opening alone, the step this device's key signs with no prompt
 * under a permission that already stands (the SDK's `permission` form):
 * not an approval, for this device's key, its signers the fee payer and this
 * device, and its `opens` the quote's terms.
 */
export function tabOpeningStepFrom(value: unknown, expected: Expected): TabStepJson & { readonly feePayer: string } {
  if (!plain(value) || value.name !== 'opening' || value.approval !== undefined) mismatch('the step to sign is not the opening');
  if (value.opener !== expected.opener) mismatch('the opening is not for this device\'s key');
  const feePayer = feePayerOf(value.signers, expected.opener, 'the opening');
  opensFrom(value.opens, expected);
  if (value.purchase !== undefined) purchaseFrom(value.purchase, 'opening', expected);
  checkReadOn(value, expected.terms);
  return Object.freeze({ ...(value as unknown as TabStepJson), feePayer });
}

/**
 * Check the transaction this device's key co-signs in the issuer form: the
 * SDK's `OpenTabTransaction` for the list the passkey just approved, its
 * steps exactly that prompt's members in order (ending with the opening),
 * under the passkey's approval, co-signed by this device's key, its signers
 * the fee payer first and this device among the others.
 */
export function tabTransactionFrom(value: unknown, expected: {
  readonly opener: string;
  /** The names of the members of the prompt the passkey approved, in order. */
  readonly approved: readonly TabStepName[];
}): TabTransactionJson & { readonly feePayer: string } {
  const { approved } = expected;
  if (!plain(value) || !Array.isArray(value.steps) || value.steps.length !== approved.length ||
      value.steps.some((name, index) => name !== approved[index])) {
    mismatch('the transaction to co-sign is not the list the passkey approved');
  }
  if (approved[approved.length - 1] !== 'opening') mismatch('the approved list does not open the Tab');
  if (!plain(value.approval) || value.approval.by !== 'passkey') mismatch('the transaction to co-sign is not the passkey\'s approval');
  if (value.opener !== expected.opener) mismatch('the transaction to co-sign is not for this device\'s key');
  const feePayer = feePayerOf(value.signers, expected.opener, 'the transaction');
  return Object.freeze({ ...(value as unknown as TabTransactionJson), feePayer });
}

/** A prompt's place among the prompts: those done in this call, plus this one and those after it (`stepsRemaining`). */
export function stepPosition(promptsDone: number, stepsRemainingIncludingThis: number | null): AccountStepPosition | null {
  if (stepsRemainingIncludingThis === null || !Number.isInteger(stepsRemainingIncludingThis) || stepsRemainingIncludingThis < 1) return null;
  return Object.freeze({ index: promptsDone + 1, of: promptsDone + stepsRemainingIncludingThis });
}
