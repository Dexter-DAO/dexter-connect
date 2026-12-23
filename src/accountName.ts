'use client';

/**
 * The Account's name: the owner's own name from the Account, else the name of
 * its passkey, as the phone's or browser's passkey chooser shows it. Read
 * through getAccountOverview and saved through setOwnerName; this store only
 * remembers it so every part of the page shows the same one.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { AccountIdentityResult } from './accountIdentity';
import { getAccountOverview, setOwnerName, type AccountOverview, type AccountStepView } from './accountOperations';
import { listenForAccountNameOccasions } from './accountNameOccasions';
import { clearAccountSession, currentAccountSession, useAccountSessionStore } from './accountSession';
import { storageName } from './storageNamespace';

/** The name Create suggests, and the one the passkey gets when the field is left empty. */
export const DEFAULT_ACCOUNT_NAME = 'Dexter Account';
/** The longest name Dexter keeps for an Account. */
export const ACCOUNT_NAME_MAX = 80;

/** Names that say nothing about whose Account it is: the old product name and connect's bare fallback. */
const generic = /^(dexter|dexter wallet)$/i;
const usable = (value: unknown) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && !generic.test(name) ? name.slice(0, ACCOUNT_NAME_MAX) : null;
};

/** `owner.name` from the overview, else the passkey's name. Null when neither says whose Account it is. */
export function accountNameFrom(overview: Pick<AccountOverview, 'owner' | 'passkey'> | null | undefined): string | null {
  return usable(overview?.owner?.name) ?? usable(overview?.passkey?.name);
}

/**
 * `stored`: Dexter keeps the name. `passkey-only`: the API doesn't keep names
 * (404/405), so only the passkey carries it. `refused`: the API turned the
 * name down (invalid_name, or wrong_step before opening has started).
 * `failed`: no answer.
 */
export type AccountNameSave = 'stored' | 'passkey-only' | 'refused' | 'failed';

const codeOf = (cause: unknown) => (cause as { code?: string } | null)?.code ?? '';

/** Save the owner's name on the Account with setOwnerName. Never throws. */
export async function saveAccountName(identity: AccountIdentityResult, name: string): Promise<AccountNameSave> {
  try {
    await setOwnerName({ identity, name });
    // A rename the store took: any name kept from Create for this passkey is settled (C4).
    dropKept(identity.credential.credentialId);
    return 'stored';
  } catch (cause) {
    const code = codeOf(cause);
    if (code === 'not_found' || code === 'http_404' || code === 'http_405') return 'passkey-only';
    if (code === 'invalid_name' || code === 'wrong_step' || code === 'http_400' || code === 'http_409') return 'refused';
    return 'failed';
  }
}

const names = new Map<string, string | null>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Record a name the page already knows: from an overview, a create, or a rename. */
export function rememberAccountName(credentialId: string, name: string | null) {
  const next = usable(name);
  if (names.has(credentialId) && names.get(credentialId) === next) return;
  names.set(credentialId, next);
  version++;
  for (const listener of listeners) listener();
}

/** A page that read the overview for its own reasons hands the name over, unless one is already known. */
export function rememberOverviewName(credentialId: string, overview: Pick<AccountOverview, 'owner' | 'passkey'>) {
  const name = accountNameFrom(overview);
  if (name || !names.has(credentialId)) rememberAccountName(credentialId, name);
}

/*
 * C4 (0.43.1): the name typed at Create is KEPT until the store has it.
 * - Where: this browser's localStorage, one entry per passkey, `dexter.account.typed-name.v1:<credentialId>` under
 *   connect's storage namespace rule (storageName: `dexter-ns:<namespace>:…` when one is set), as `{ v: 1, name }`, with
 *   `refused: true` once the store turned it down. A build under another namespace never reads it.
 * - Removed only when the store answered that it holds that name (the PATCH stored it, or an overview carries an owner
 *   name), or a Rename stored another.
 * - Sent by connect itself, never by the app: after each step of `openAccount` and of `openTab` once it is prepared (and
 *   at its confirmation), at the end of either, and after each `getAccountOverview` with no owner name and an Account
 *   (accountOperations.ts, listenForAccountNameOccasions). `saveNameAfterOpeningStep` still works for an app that calls it.
 * - One send at a time per passkey: in this page, and across this browser's tabs by a 15-second lease in localStorage.
 * - Each try's outcome: stored (removed; the store's name is remembered); not yet (kept, nothing said, no timer, the next
 *   occasion tries: `wrong_step`; a store with no name door, `not_found`, `http_404`, `http_405`; and a session that
 *   ended, `unauthorized`, `account_session_expired`, `account_session_required`, whose next sign-in's occasion sends it
 *   with its own session); refused (`invalid_name`, `http_400`, `http_409`: kept, not tried again by itself, said);
 *   failed (the network, a 5xx, anything else: kept, tried again at the next occasion and after 10 s, 30 s, 2 minutes,
 *   then every 5 minutes while the page is open, said). "Said" is useDexterAccountNameStatus's `problem`.
 * - Sign-out leaves it: it is the person's own label for their Account, not a secret, and the store can still get it at
 *   the next sign-in on this device.
 */
const KEPT_PREFIX = 'dexter.account.typed-name.v1:';
const LEASE_MS = 15_000;
const RETRY_AFTER_MS = [10_000, 30_000, 120_000, 300_000];
type Kept = { v: 1; name: string; refused?: true };
type KeptProblem = 'refused' | 'failed';
/** What the keeper knows of a passkey's typed name: kept or not, and the last try's problem. */
export interface AccountNameStatus { readonly kept: boolean; readonly problem: KeptProblem | null }

const keptKey = (credentialId: string) => storageName(`${KEPT_PREFIX}${credentialId}`);
const leaseKey = (credentialId: string) => storageName(`${KEPT_PREFIX}${credentialId}:sending`);
const failedNow = new Set<string>();
const sending = new Set<string>();
const retries = new Map<string, { timer: ReturnType<typeof setTimeout> | null; tries: number }>();
const statusCache = new Map<string, AccountNameStatus>();

function readKept(credentialId: string): Kept | null {
  try {
    const raw = localStorage.getItem(keptKey(credentialId));
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<Kept> | null;
    return value && value.v === 1 && typeof value.name === 'string' && usable(value.name)
      ? { v: 1, name: value.name, ...(value.refused === true ? { refused: true as const } : {}) } : null;
  } catch { return null; }
}
function writeKept(credentialId: string, kept: Kept) {
  try { localStorage.setItem(keptKey(credentialId), JSON.stringify(kept)); } catch { /* No storage: kept in this page only. */ }
}
function changed() { version++; for (const listener of listeners) listener(); }
function stopRetry(credentialId: string) {
  const retry = retries.get(credentialId);
  if (retry?.timer) clearTimeout(retry.timer);
  retries.delete(credentialId);
}
/** The store holds a name for this passkey: nothing is kept, nothing is said. */
function dropKept(credentialId: string) {
  try { localStorage.removeItem(keptKey(credentialId)); } catch { /* Nothing to remove. */ }
  failedNow.delete(credentialId);
  stopRetry(credentialId);
  changed();
}
/** One send at a time across this browser's tabs: a lease that lapses after 15 seconds. */
function takeLease(credentialId: string): string | null {
  const token = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
  try {
    const held = localStorage.getItem(leaseKey(credentialId));
    if (held && Date.now() - Number(held.split(':')[0]) < LEASE_MS) return null;
    localStorage.setItem(leaseKey(credentialId), token);
    return localStorage.getItem(leaseKey(credentialId)) === token ? token : null;
  } catch { return token; }
}
function releaseLease(credentialId: string, token: string) {
  try { if (localStorage.getItem(leaseKey(credentialId)) === token) localStorage.removeItem(leaseKey(credentialId)); } catch { /* Lapses by itself. */ }
}

/** @internal The keeper's status for one passkey (useDexterAccountNameStatus reads it). */
export function accountNameStatus(credentialId: string): AccountNameStatus {
  const kept = readKept(credentialId);
  const next: AccountNameStatus = { kept: kept !== null, problem: kept?.refused ? 'refused' : kept && failedNow.has(credentialId) ? 'failed' : null };
  const last = statusCache.get(credentialId);
  if (last && last.kept === next.kept && last.problem === next.problem) return last;
  statusCache.set(credentialId, next);
  return next;
}

/** One try of the kept name, for this passkey's session. Its PATCH leaves before the first await. Never throws. */
function sendKept(identity: AccountIdentityResult, byItself = true): Promise<void> {
  const id = identity.credential.credentialId;
  const kept = readKept(id);
  if (!kept || (kept.refused && byItself) || sending.has(id)) return Promise.resolve();
  const lease = takeLease(id);
  if (!lease) return Promise.resolve();
  sending.add(id);
  return setOwnerName({ identity, name: kept.name }).then(({ owner }) => {
    if (owner.name) rememberAccountName(id, owner.name);
    dropKept(id);
  }, (cause: unknown) => {
    const code = codeOf(cause);
    // Not yet, kept and nothing said, no timer: the set-up has not begun (wrong_step); the store has no name door
    // (not_found, http_404, http_405: not a refusal of the name); or this session ended (C5: a timer would only resend
    // with the dead session; the next sign-in's occasion sends it, with its own).
    if (code === 'wrong_step' || code === 'not_found' || code === 'http_404' || code === 'http_405' || sessionEnded(code)) {
      failedNow.delete(id);
      stopRetry(id);
      changed();
      return;
    }
    if (code === 'invalid_name' || code === 'http_400' || code === 'http_409') {
      writeKept(id, { v: 1, name: kept.name, refused: true });
      failedNow.delete(id);
      stopRetry(id);
      changed();
      return;
    }
    failedNow.add(id);
    changed();
    retryLater(identity);
  }).finally(() => { sending.delete(id); releaseLease(id, lease); });
}
/** A failed try is tried again by itself while the page is open, after a growing wait. */
function retryLater(identity: AccountIdentityResult) {
  const id = identity.credential.credentialId;
  const retry = retries.get(id) ?? { timer: null, tries: 0 };
  if (retry.timer) return;
  const wait = RETRY_AFTER_MS[Math.min(retry.tries, RETRY_AFTER_MS.length - 1)];
  retry.tries += 1;
  retry.timer = setTimeout(() => { retry.timer = null; void sendKept(identity); }, wait);
  retries.set(id, retry);
}

// connect's own occasions (accountOperations.ts): an opening's prepared step, its end, and each overview read.
listenForAccountNameOccasions((identity, overview) => {
  const id = identity.credential.credentialId;
  if (overview) {
    if (overview.owner?.name) { if (readKept(id)) dropKept(id); return; }
    if (!overview.account) return;
  }
  void sendKept(identity);
});

/** @internal Create hands its name over here: kept until the store has it, and shown as the Account's name meanwhile. */
export function nameAtCreate(credentialId: string, name: string) {
  const typed = usable(name);
  if (typed) {
    writeKept(credentialId, { v: 1, name: typed });
    failedNow.delete(credentialId);
    stopRetry(credentialId);
    changed();
  }
  rememberAccountName(credentialId, name);
}

/**
 * Call from `openAccount`'s `onStep` if you like: since 0.43.1 connect's own openAccount, openTab and
 * getAccountOverview send the name typed at Create by themselves, once the Account's set-up has begun. Before a step is
 * prepared the API refuses it, so nothing is sent then. Nothing waits on it.
 */
export function saveNameAfterOpeningStep(identity: AccountIdentityResult, view: Pick<AccountStepView, 'phase'>) {
  if (view.phase === 'preparing') return;
  void sendKept(identity);
}

const sessionEnded = (code: string) =>
  code === 'unauthorized' || code === 'account_session_expired' || code === 'account_session_required';

/**
 * The signed-in Account's name, or null when none is known. Reads the
 * overview once per sign-in when nothing has told the page the name yet.
 * Pass an identity to name a sign-in the host keeps itself; pass null to
 * read nothing.
 */
export function useDexterAccountName(identity?: AccountIdentityResult | null): string | null {
  const own = useAccountSessionStore(identity === undefined);
  const subject = identity === undefined ? own.identity : identity;
  const id = subject?.credential.credentialId ?? null;
  useSyncExternalStore(subscribe, () => version, () => 0);
  useEffect(() => {
    if (!subject || !id || names.has(id) || asked.has(id)) return;
    asked.add(id);
    getAccountOverview({ identity: subject })
      .then(overview => { if (!names.has(id)) rememberAccountName(id, accountNameFrom(overview)); })
      .catch(cause => {
        asked.delete(id);
        // The Account no longer accepts this sign-in: the page's own session is over.
        if (sessionEnded(codeOf(cause)) && currentAccountSession() === subject) clearAccountSession();
      });
  }, [subject, id]);
  return id ? names.get(id) ?? null : null;
}

/** The Account's name with what connect knows of the name typed at Create: kept until the store has it, and why not yet. */
export interface DexterAccountNameStatus {
  /** As useDexterAccountName: the name to show, the typed one while it is kept. */
  readonly name: string | null;
  /** The name typed at Create is kept in this browser because the store does not hold it yet. */
  readonly kept: boolean;
  /** The last try's problem: `refused` (the store turned it down; not tried again by itself), `failed` (no answer, a
   * server error or an ended session; tried again by itself), or null. The words are the app's. */
  readonly problem: 'refused' | 'failed' | null;
}

/** useDexterAccountName, with whether the typed name is still kept and the last try's problem. Same arguments. */
export function useDexterAccountNameStatus(identity?: AccountIdentityResult | null): DexterAccountNameStatus {
  const name = useDexterAccountName(identity);
  const own = useAccountSessionStore(identity === undefined);
  const subject = identity === undefined ? own.identity : identity;
  const id = subject?.credential.credentialId ?? null;
  useSyncExternalStore(subscribe, () => version, () => 0);
  const status = id ? accountNameStatus(id) : null;
  return { name, kept: status?.kept ?? false, problem: status?.problem ?? null };
}

/** @internal Tests only: forget every remembered name, and every name kept from Create in this browser. */
export function resetAccountNamesForTests() {
  names.clear();
  asked.clear();
  failedNow.clear();
  sending.clear();
  for (const id of [...retries.keys()]) stopRetry(id);
  statusCache.clear();
  try {
    for (const key of Object.keys(localStorage)) if (key.includes(KEPT_PREFIX)) localStorage.removeItem(key);
  } catch { /* No storage. */ }
  version++;
}
