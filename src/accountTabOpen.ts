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
export type AccountStepKind = 'register-device' | 'approve-tab' | 'custody-setup' | 'opener-signs';

/** A step's place among the steps the API sent: 1-based. */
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

/** What the opening committed to, as the API prepared it. */
export interface OpenTabTerms {
  readonly termsDigest: string;
  readonly offer: { readonly address: string; readonly version: number; readonly hash: string };
  readonly cap: { readonly mint: string; readonly amount: string };
  readonly expiresAt: string;
  readonly grace: number;
  readonly tail: string;
}

export interface OpenTabResult {
  readonly signatures: readonly string[];
  /** The Tab's address. */
  readonly tabId: string;
  /** Read back from the chain by the API. */
  readonly state: 'open';
  readonly terms: OpenTabTerms;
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
// The train's Account opening already sends "one prompt, two transactions" as ONE
// passkey step (operationId, step, summary, stepsRemaining, publicKey) named by the
// first instruction the approval covers; the kit's PasskeyApprovalStatement lists
// every covered instruction (`instructions[].action`, one `lines` entry each). A
// Tab step carries those as `members`, so the page can name each one and connect
// can check each one against what was asked before the prompt. Until the programs'
// lines are joined, register-device arrives as a step of its own (one member).
//
// PROVISIONAL until SERVERS' sealing/CONTRACT.md: the field names inside each
// member's `details` (TAB_MEMBER_FIELDS) and where `members` sits in the step.

/** One thing a passkey step approves: an instruction in the approval's ordered list. */
export interface AccountStepMember {
  readonly kind: Exclude<AccountStepKind, 'opener-signs'>;
  /** The instruction's name in its program, as the kit's statement gives it. */
  readonly action: string;
  /** The statement line shown for it. */
  readonly line: string;
}

/** The instructions a Tab-opening passkey step may cover, by the kit's action names. Anything else refuses the step. */
export const TAB_MEMBER_KIND_BY_ACTION: Readonly<Record<string, AccountStepMember['kind']>> = Object.freeze({
  create_actor: 'register-device',
  create_mandate: 'approve-tab',
  create_custody: 'custody-setup',
});

/** PROVISIONAL detail field names, in one place so SERVERS' names replace them without touching the checks. */
export const TAB_MEMBER_FIELDS = Object.freeze({
  /** register-device: the key becoming this device's Actor key. */
  actorKey: 'actorKey',
  /** approve-tab: the permission's opener, seller, cap and expiry. */
  opener: 'opener', seller: 'seller', cap: 'cap', expiresAt: 'expiresAt',
});

/** The programs' list approval covers up to nine named members (signing up at a store with a Tab's permission is nine). */
const MAX_MEMBERS = 9;

function mismatch(detail: string): never {
  throw new ConnectError('account_operation_mismatch', detail);
}

/**
 * Check a passkey step's members against what the page asked, before the
 * prompt. Every member must be a kind connect knows and say exactly what was
 * asked; one that doesn't refuses the whole step.
 */
export function tabStepMembersFrom(value: unknown, expected: { readonly opener: string; readonly request: OpenTabRequest }): readonly AccountStepMember[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEMBERS) mismatch('the step names no members');
  const F = TAB_MEMBER_FIELDS;
  return Object.freeze(value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') mismatch('a member is malformed');
    const member = entry as Record<string, unknown>;
    const kind = typeof member.action === 'string' ? TAB_MEMBER_KIND_BY_ACTION[member.action] : undefined;
    if (kind === undefined) mismatch(`the step covers an instruction connect does not know (${String(member.action).slice(0, 60)})`);
    if (typeof member.line !== 'string' || member.line.length === 0 || member.line.length > 1000) mismatch('a member has no statement line');
    const details = member.details && typeof member.details === 'object' ? member.details as Record<string, unknown> : {};
    if (kind === 'register-device' && details[F.actorKey] !== expected.opener) {
      mismatch('the device being registered is not this device\'s opener key');
    }
    if (kind === 'approve-tab') {
      const cap = details[F.cap] as Record<string, unknown> | undefined;
      const ends = typeof details[F.expiresAt] === 'string' ? Date.parse(details[F.expiresAt] as string) : Number.NaN;
      if (details[F.opener] !== expected.opener) mismatch('the permission is for another opener');
      if (expected.request.seller !== undefined && details[F.seller] !== expected.request.seller) mismatch('the permission is for another seller');
      if (!cap || cap.mint !== expected.request.cap.mint || cap.amount !== expected.request.cap.amount) mismatch('the permission\'s cap is not the one asked');
      if (ends !== Date.parse(expected.request.expiresAt)) mismatch('the permission does not end when the Tab ends');
    }
    return Object.freeze({ kind, action: member.action as string, line: member.line });
  }));
}

/** A step's place among the steps the API sent: the steps done in this call, plus this one and those after it. */
export function stepPosition(done: number, stepsRemainingIncludingThis: number | null): AccountStepPosition | null {
  if (stepsRemainingIncludingThis === null || !Number.isInteger(stepsRemainingIncludingThis) || stepsRemainingIncludingThis < 1) return null;
  return Object.freeze({ index: done + 1, of: done + stepsRemainingIncludingThis });
}
