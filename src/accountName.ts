'use client';

/**
 * The Account's name: the owner's own name from the Account, else the name of
 * its passkey, as the phone's or browser's passkey chooser shows it. Read
 * through getAccountOverview and saved through setOwnerName; this store only
 * remembers it so every part of the page shows the same one.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { AccountIdentityResult } from './accountIdentity';
import { fillOwnerName, getAccountOverview, setOwnerName, type AccountOverview, type AccountStepView } from './accountOperations';
import { listenForAccountNameOccasions, overviewSessionPasskey } from './accountNameOccasions';
import { samePasskey } from './otherPasskey';
import { askWhoseSession, clearAccountSession, currentAccountSession, useAccountSessionStore } from './accountSession';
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
 * name itself down (invalid_name, a bare 400 or 409). `not-yet` (0.44.0): the
 * Account's set-up has not begun, or Dexter has not let this passkey in yet
 * (wrong_step); not the name's fault, and connect keeps this name, in place of
 * any it kept before, and fills it in when Dexter takes it (C10).
 * `not-this-passkey` (0.44.0): this browser is signed in with another passkey
 * now, so nothing was written; the page forgets what was typed (C15).
 * `failed`: no answer, or any other error.
 */
export type AccountNameSave = 'stored' | 'passkey-only' | 'refused' | 'not-yet' | 'not-this-passkey' | 'failed';

const codeOf = (cause: unknown) => (cause as { code?: string } | null)?.code ?? '';

/**
 * Save the owner's name on the Account with setOwnerName. Never throws. `identity` is the sign-in the name was typed
 * under: it is written only under that passkey (C15).
 */
export async function saveAccountName(identity: AccountIdentityResult, name: string): Promise<AccountNameSave> {
  try {
    await setOwnerName({ identity, name });
    // A rename the store took: any name kept from Create for this passkey is settled (C4), and a fill still in flight
    // does not replace the name this page shows (C6).
    const id = identity.credential.credentialId;
    renames.set(id, (renames.get(id) ?? 0) + 1);
    dropKept(id);
    return 'stored';
  } catch (cause) {
    const code = codeOf(cause);
    if (code === 'not_found' || code === 'http_404' || code === 'http_405') { keepNewest(identity.credential.credentialId, name, false); return 'passkey-only'; }
    if (code === 'wrong_step') { keepNewest(identity.credential.credentialId, name, true); return 'not-yet'; }
    // C15: another person's session. The typed name is kept nowhere, and the tab asks again whose session it is.
    if (code === 'not_this_passkey') { void askWhoseSession(identity.credential.credentialId); return 'not-this-passkey'; }
    if (code === 'invalid_name' || code === 'http_400' || code === 'http_409') return 'refused';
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

/**
 * A page that read the overview for its own reasons hands the name over, unless one is already known. Since 0.44.0 it
 * goes through the same rule as connect's own reads (C14, `nameFromOverview`): while a name typed at Create is kept, a
 * name read by cookie (or by a read connect cannot tell from one) is not taken as this passkey's.
 */
export function rememberOverviewName(credentialId: string, overview: Pick<AccountOverview, 'owner' | 'passkey'>) {
  nameFromOverview(credentialId, overview, undefined, 'app');
}

/*
 * C4 (0.44.0): the name typed at Create is KEPT until the store has it. C6: connect's own sends only ever FILL an empty
 * name, and only for their own passkey.
 * - Where: this browser's localStorage, one entry per passkey, `dexter.account.typed-name.v1:<credentialId>` under
 *   connect's storage namespace rule (storageName: `dexter-ns:<namespace>:…` when one is set), as `{ v: 1, name, at }`
 *   (`at`: when Create kept it, ms since 1970), with `refused: true` once the store turned the name down and
 *   `unproven: true` once a try ended in a fault a repeat would not mend (a success without proof of a fill, or the
 *   store's `invalid_credential_id`, connect's own fault; C8 uses the one mark for both). A build under another
 *   namespace never reads it.
 *   When the browser refuses storage it is kept in this page's memory instead, and the status says so (`keptIn: 'page'`).
 * - The default "Dexter Account", the suggestion left as it was, is not a name: it is not kept and not sent.
 * - Removed when the store answered that it filled the name, that a name is already set (`owner_name_already_set`), an
 *   overview read with this passkey's own Bearer token carries an owner name, or a Rename stored another. An overview
 *   read by cookie never removes it (C8): it answers for whoever the browser's cookie is, which this tab may not know
 *   yet, so connect asks the store with a fill instead, and the store says which.
 * - Sent by connect itself, never by the app: after each step of `openAccount` and of `openTab` once it is prepared (and
 *   at its confirmation), at the end of either, and after each `getAccountOverview` with no owner name and an Account
 *   (accountOperations.ts, listenForAccountNameOccasions). `saveNameAfterOpeningStep` still works for an app that calls
 *   it. Every such send uses the FILL route (accountOperations.ts, OWNER_NAME_FILL), never `PATCH /me`.
 * - Under whose session: the one current at the instant of sending (`currentAccountSession()`), and only when its
 *   passkey is the entry's. An occasion's identity only names the passkey; a cookie session names nobody, so it is never
 *   used. One exception: with no sign-in in connect's session store (a host that keeps its own sign-in), the occasion's
 *   own Bearer identity for that passkey is used, since its token is that passkey's own. A timer holds only the passkey
 *   id and looks the session up when it fires.
 * - One send at a time per passkey: in this page, and across this browser's tabs by a 15-second lease in localStorage.
 * - Each answer (OwnerNameFillAnswer): filled (removed; the store's name is remembered unless a Rename in this page came
 *   after the send left); already set (removed, nothing said); not this passkey, and a former owner or any other 403
 *   (kept, nothing said at any age, no timer, nothing more sent for it under that session); not yet, `wrong_step` (the
 *   set-up has not begun, or the store has not let this passkey in yet, which can last days: kept, no timer, sent again
 *   at each opening step and each overview that shows an Account, never given up, never a failure); no route, 404 or
 *   405 (kept, no timer, said as `waiting`); session ended (kept, no
 *   timer, the same passkey's next sign-in sends it); refused (`invalid_name`, `http_400`, `http_409`: kept, not tried
 *   again by itself, said); unproven or `invalid_credential_id` (kept, not tried again by itself, said as `failed`).
 *   A refused or unproven name gives way, and says nothing, once connect has read the store's owner name for this
 *   passkey; by cookie connect then asks the store once per session with a fill, so `owner_name_already_set` clears it;
 *   failed (the network, a 5xx, anything else: kept, tried again at the next occasion and after 10 s, 30 s, 2 minutes,
 *   then every 5 minutes while the page is open, said).
 * - `waiting` is also said once an opening this page ran FOR THIS PASSKEY has ended and the store still answers not
 *   yet, and once the entry is older than WAIT_MS with nothing else to say: a name that has not arrived is never silent
 *   for good. `waiting` is NOT a failure: it means "not there yet", and connect keeps trying at every occasion.
 * - Sign-out leaves it: it is the person's own label for their Account, not a secret, and the store can still get it at
 *   the same passkey's next sign-in on this browser.
 */
const KEPT_PREFIX = 'dexter.account.typed-name.v1:';
const LEASE_MS = 15_000;
const RETRY_AFTER_MS = [10_000, 30_000, 120_000, 300_000];
/**
 * A kept name older than this is said as `waiting`: ten minutes is how long an opening's prepared step stays good, so a
 * set-up begun right after Create has had every chance to take the name by then.
 */
const WAIT_MS = 10 * 60_000;
type Kept = { v: 1; name: string; at: number; refused?: true; unproven?: true };
type KeptProblem = 'refused' | 'failed' | 'waiting';
/** What the keeper knows of a passkey's typed name: kept or not, where, and the problem to say. */
export interface AccountNameStatus {
  readonly kept: boolean;
  readonly keptIn: 'browser' | 'page' | null;
  readonly problem: KeptProblem | null;
}

const keptKey = (credentialId: string) => storageName(`${KEPT_PREFIX}${credentialId}`);
const leaseKey = (credentialId: string) => storageName(`${KEPT_PREFIX}${credentialId}:sending`);
const failedNow = new Set<string>();
const waitingNow = new Set<string>();
const sending = new Set<string>();
const retries = new Map<string, { timer: ReturnType<typeof setTimeout> | null; tries: number }>();
const statusCache = new Map<string, AccountNameStatus>();
/** Kept in this page's memory because the browser refused storage (B3). */
const pageKept = new Map<string, Kept>();
/** The session under which the store answered `not_this_passkey`: nothing more is sent for that entry under it. */
const notUnder = new Map<string, string>();
/** The session under which a refused or unproven entry was asked once more, on a cookie overview's owner name (C13). */
const stuckAskedUnder = new Map<string, string>();
/**
 * Passkeys whose owner name connect has read for certain (C13: a refused or unproven name then gives way): by Bearer, or
 * by cookie once the fill's owner_name_already_set proved the session was this passkey's (C14).
 */
const ownerRead = new Set<string>();
/** C14: an owner name read by cookie while a name is kept, held aside with the fill that went out with it. */
const heldAside = new Map<string, { name: string; mark: string; ticket: number }>();
let fillTickets = 0;
/** Renames this page stored, per passkey. */
const renames = new Map<string, number>();
/** The passkeys for which an opening this page ran has ended (C8: per passkey, not per page). */
const openingsEnded = new Set<string>();
const ageTimers = new Map<string, ReturnType<typeof setTimeout>>();

function parseKept(raw: string): Kept | null {
  const value = JSON.parse(raw) as Partial<Kept> | null;
  return value && value.v === 1 && typeof value.name === 'string' && usable(value.name)
    ? {
      v: 1, name: value.name, at: typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : 0,
      ...(value.refused === true ? { refused: true as const } : {}),
      ...(value.unproven === true ? { unproven: true as const } : {}),
    } : null;
}
function readKept(credentialId: string): Kept | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(keptKey(credentialId)); } catch { /* No storage: the page's own copy below. */ }
  try { if (raw !== null) return parseKept(raw); } catch { return null; }
  return pageKept.get(credentialId) ?? null;
}
function writeKept(credentialId: string, kept: Kept) {
  try {
    localStorage.setItem(keptKey(credentialId), JSON.stringify(kept));
    pageKept.delete(credentialId);
  } catch {
    pageKept.set(credentialId, kept);
    // A browser that reads but will not write (a full quota): an older stored copy must not stand in for this one.
    try { localStorage.removeItem(keptKey(credentialId)); } catch { /* No storage at all. */ }
  }
}
/**
 * C10: a Rename the store could not take yet is the person's latest word, so it takes the place of the name kept from
 * Create: otherwise the store would later be given the older one. `notYet` (the store said wrong_step): kept even when
 * nothing was, and said as waiting at once. Otherwise (a store that keeps no names) only a name already kept is
 * replaced. The entry keeps its first time, and starts clean of the old name's refusal or fault.
 */
function keepNewest(credentialId: string, name: string, notYet: boolean) {
  const typed = usable(name), before = readKept(credentialId);
  if (!typed || typed === DEFAULT_ACCOUNT_NAME || (!before && !notYet)) return;
  writeKept(credentialId, { v: 1, name: typed, at: before?.at ?? Date.now() });
  failedNow.delete(credentialId);
  notUnder.delete(credentialId);
  stopRetry(credentialId);
  if (notYet) waitingNow.add(credentialId);
  changed();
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
  pageKept.delete(credentialId);
  failedNow.delete(credentialId);
  waitingNow.delete(credentialId);
  notUnder.delete(credentialId);
  stuckAskedUnder.delete(credentialId);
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
  let problem: KeptProblem | null = null;
  if (kept) {
    const age = Date.now() - kept.at;
    // C13: a refused or unproven name gives way, and says nothing, once connect has read the store's owner name (D1); an
    // entry the store said is not this session's passkey's, or a former owner's, says nothing at any age (D2).
    const givesWay = (kept.refused || kept.unproven) && ownerRead.has(credentialId);
    const quiet = notUnder.has(credentialId);
    problem = givesWay ? null
      : kept.refused ? 'refused'
        : kept.unproven || failedNow.has(credentialId) ? 'failed'
          : waitingNow.has(credentialId) || (age >= WAIT_MS && !quiet) ? 'waiting' : null;
    // Said when the entry comes of age, with nothing else to change meanwhile. The timer holds only the passkey id.
    if (problem === null && !givesWay && !quiet && !ageTimers.has(credentialId)) {
      ageTimers.set(credentialId, setTimeout(() => { ageTimers.delete(credentialId); changed(); }, WAIT_MS - age));
    }
  }
  const keptIn = kept ? (kept === pageKept.get(credentialId) ? 'page' : 'browser') : null;
  const next: AccountNameStatus = { kept: kept !== null, keptIn, problem };
  const last = statusCache.get(credentialId);
  if (last && last.kept === next.kept && last.keptIn === next.keptIn && last.problem === next.problem) return last;
  statusCache.set(credentialId, next);
  return next;
}

/** A session's own mark, to tell one sign-in from the next. Held in this page's memory only. */
const sessionMark = (identity: AccountIdentityResult) => {
  const session = identity.session as { accessToken?: unknown; expiresAt?: unknown };
  return typeof session.accessToken === 'string' ? `t:${session.accessToken}` : `c:${String(session.expiresAt)}`;
};
const isBearer = (identity: AccountIdentityResult | undefined) => {
  const session = identity?.session as { accessToken?: unknown; tokenType?: unknown } | undefined;
  return typeof session?.accessToken === 'string' && session.tokenType === 'Bearer';
};
/**
 * The session a send for this passkey goes under, looked up NOW: the current session when its passkey is this one.
 * With no sign-in in connect's session store, an occasion's own Bearer identity for this passkey (a host that keeps its
 * own sign-in: the token is that passkey's). Otherwise none: a cookie identity names nobody, a stale one is not used.
 */
function senderFor(credentialId: string, offered?: AccountIdentityResult): AccountIdentityResult | null {
  const current = currentAccountSession();
  if (current) return samePasskey(current.credential.credentialId, credentialId) ? current : null;
  return offered && samePasskey(offered.credential.credentialId, credentialId) && isBearer(offered) ? offered : null;
}

/**
 * One try of the kept name for this passkey, through the fill route, under the session current at this instant
 * (senderFor). Its request leaves before the first await. Never throws. `heldOwner`: an owner name a cookie overview
 * carried, held aside with this very fill (C14): only this fill's `owner_name_already_set`, under the same session,
 * makes it this passkey's; any other answer drops it, and so does a fill that does not go out.
 */
function sendKept(id: string, offered?: AccountIdentityResult, stuckToo = false, heldOwner?: string): Promise<void> {
  const kept = readKept(id);
  const stuck = Boolean(kept?.refused || kept?.unproven);
  // A refused or unproven name is never sent again by itself, except once per session when a cookie overview carries
  // an owner name (C13, D1): the store's owner_name_already_set can then clear it.
  if (!kept || (stuck && !stuckToo) || sending.has(id)) return Promise.resolve();
  const sender = senderFor(id, offered);
  if (!sender) return Promise.resolve();
  const mark = sessionMark(sender);
  if (notUnder.get(id) === mark) return Promise.resolve();
  if (stuck && stuckAskedUnder.get(id) === mark) return Promise.resolve();
  const lease = takeLease(id);
  if (!lease) return Promise.resolve();
  if (stuck) stuckAskedUnder.set(id, mark);
  sending.add(id);
  const renamesBefore = renames.get(id) ?? 0;
  const endedBefore = openingsEnded.has(id);
  const ticket = ++fillTickets;
  if (heldOwner) heldAside.set(id, { name: heldOwner, mark, ticket });
  return fillOwnerName({ identity: sender, name: kept.name, forCredentialId: id }).then(answer => {
    // The name held aside with this fill, if it is still this fill's: released only on owner_name_already_set below.
    const held = heldAside.get(id);
    const mine = held && held.ticket === ticket && held.mark === mark ? held : null;
    if (held?.ticket === ticket) heldAside.delete(id);
    // A Rename stored meanwhile settled it already; nothing here may undo that.
    if (!readKept(id)) return;
    const settle = () => { failedNow.delete(id); waitingNow.delete(id); stopRetry(id); changed(); };
    switch (answer.kind) {
      case 'filled':
        if ((renames.get(id) ?? 0) === renamesBefore && answer.owner.name) rememberAccountName(id, answer.owner.name);
        dropKept(id);
        return;
      case 'already-set':
        // The store answers not_this_passkey before it reads anything else, so this answer proves the session is this
        // passkey's: the owner name read by cookie with this fill is this Account's (C14).
        if (mine) { ownerRead.add(id); rememberAccountName(id, mine.name); dropKept(id); return; }
        dropKept(id);
        // No name came with this fill: read the store's now, so the name shown is the Account's, not the one kept. That is
        // a second request, and the browser's cookie may be another person's by then, so only a proven name is taken (C15).
        void getAccountOverview({ identity: sender }).then(overview => nameFromOverview(id, overview, sender, 'settled'), () => undefined);
        return;
      case 'not-this-passkey':
      case 'former-owner':
        // Kept (the same passkey could own an Account again), nothing said, no timer, nothing more under this session.
        notUnder.set(id, mark);
        settle();
        return;
      case 'not-yet':
        settle();
        // Not yet, after an opening this page ran for this passkey has ended: said as waiting, which is not a failure
        // (N6). Before one, silent. Never a timer: the next sign-in and each set-up step send it again.
        if (endedBefore || openingsEnded.has(id)) { waitingNow.add(id); changed(); }
        return;
      case 'no-route':
        // The store does not know the fill yet: kept, no timer, said as waiting; never a refusal of the name.
        settle();
        waitingNow.add(id);
        changed();
        return;
      case 'session-ended':
        // C5: a timer would only resend with the dead session; the same passkey's next sign-in sends it, with its own.
        settle();
        return;
      case 'refused':
        writeKept(id, { ...kept, refused: true });
        settle();
        return;
      case 'unproven':
      case 'bad-passkey-id':
        // A success that does not prove the store honoured the fill, or the store's `invalid_credential_id` (connect's
        // own fault, never a refusal of the name): said as failed, never repeated by itself. One mark for both.
        writeKept(id, { ...kept, unproven: true });
        stopRetry(id);
        failedNow.add(id);
        changed();
        return;
      default:
        failedNow.add(id);
        changed();
        retryLater(id);
    }
  }).finally(() => { sending.delete(id); releaseLease(id, lease); });
}
/** A failed try is tried again by itself while the page is open, after a growing wait. The timer holds only the id. */
function retryLater(id: string) {
  const retry = retries.get(id) ?? { timer: null, tries: 0 };
  if (retry.timer) return;
  const wait = RETRY_AFTER_MS[Math.min(retry.tries, RETRY_AFTER_MS.length - 1)];
  retry.tries += 1;
  retry.timer = setTimeout(() => { retry.timer = null; void sendKept(id); }, wait);
  retries.set(id, retry);
}

/** Whether an overview was read with this passkey's own Bearer token: `read`'s, else (no identity given) connect's own session's. */
function readByToken(id: string, read: AccountIdentityResult | undefined): boolean {
  const by = read ?? currentAccountSession() ?? undefined;
  return by !== undefined && samePasskey(by.credential.credentialId, id) && isBearer(by);
}

/**
 * C14: THE ONE ROAD by which a name read from an overview becomes this passkey's: connect's overview occasion
 * (`road: 'occasion'`), the hook's own first read (`'hook'`), an app's rememberOverviewName (`'app'`) and connect's
 * read after an `owner_name_already_set` that brought no name (`'settled'`, C15).
 * - An overview the store says it answered for another passkey (GET /me's `passkey.credentialId`) gives no name.
 * - Proof that it is this passkey's: the store says so, or it was read with this passkey's own Bearer token.
 * - While a name typed at Create is kept, an overview without that proof (read by cookie, or by a read connect cannot
 *   tell from one) gives this passkey NO name: the cookie may already be another person's. The occasion asks the store
 *   with a fill and holds the owner name aside with it (sendKept); only that fill's `owner_name_already_set` makes it
 *   this passkey's. With proof, an owner name is remembered and settles the kept name.
 * - With nothing kept, the hook and an app remember as before; the occasion remembers nothing; the read after an
 *   `owner_name_already_set` remembers only with proof (C15).
 */
function nameFromOverview(id: string, overview: Pick<AccountOverview, 'owner' | 'passkey'>, read: AccountIdentityResult | undefined,
  road: 'occasion' | 'hook' | 'app' | 'settled'): void {
  const said = overviewSessionPasskey(overview);
  if (said !== null && !samePasskey(said, id)) return;
  const proven = (said !== null && samePasskey(said, id)) || readByToken(id, read);
  const owner = usable(overview.owner?.name);
  const hasAccount = Boolean((overview as { account?: unknown }).account);
  if (readKept(id)) {
    if (!proven) {
      if (road === 'occasion' && (owner || hasAccount)) void sendKept(id, read, Boolean(owner), owner ?? undefined);
      return;
    }
    if (owner) { ownerRead.add(id); rememberAccountName(id, owner); dropKept(id); return; }
    if (road === 'occasion') { if (hasAccount) void sendKept(id, read); return; }
  }
  if (road === 'occasion' || (road === 'settled' && !proven)) return;
  const name = accountNameFrom(overview);
  if (road === 'hook') { if (!names.has(id)) rememberAccountName(id, name); return; }
  if (name || !names.has(id)) rememberAccountName(id, name);
}

// connect's own occasions (accountOperations.ts): an opening's prepared step, its end, and each overview read. The
// identity only names the passkey. An overview goes through nameFromOverview: an owner name settles the kept entry
// only with proof it is this passkey's (Bearer, or the store saying so); by cookie the store is asked with a fill, and
// answers `owner_name_already_set` (cleared, and the name held aside is this Account's) or `not_this_passkey` (kept).
listenForAccountNameOccasions((identity, overview, ended) => {
  const id = identity.credential.credentialId;
  if (ended) openingsEnded.add(id);
  if (overview) { nameFromOverview(id, overview as unknown as AccountOverview, identity, 'occasion'); return; }
  void sendKept(id, identity);
});

/**
 * @internal Create hands its name over here: kept until the store has it, and shown as the Account's name meanwhile.
 * The default left as it was is not a name: not kept, not sent (the passkey still carries it).
 */
export function nameAtCreate(credentialId: string, name: string) {
  const typed = usable(name);
  if (typed && typed !== DEFAULT_ACCOUNT_NAME) {
    writeKept(credentialId, { v: 1, name: typed, at: Date.now() });
    failedNow.delete(credentialId);
    waitingNow.delete(credentialId);
    notUnder.delete(credentialId);
    stopRetry(credentialId);
    changed();
  }
  rememberAccountName(credentialId, name);
}

/**
 * Call from `openAccount`'s `onStep` if you like: since 0.44.0 connect's own openAccount, openTab and
 * getAccountOverview send the name typed at Create by themselves, once the Account's set-up has begun. Before a step is
 * prepared the API refuses it, so nothing is sent then. Nothing waits on it. Like every send connect starts itself, it
 * only fills an empty name, for this passkey, under the session current when it is sent.
 */
export function saveNameAfterOpeningStep(identity: AccountIdentityResult, view: Pick<AccountStepView, 'phase'>) {
  if (view.phase === 'preparing') return;
  void sendKept(identity.credential.credentialId, identity);
}

const sessionEnded = (code: string) =>
  code === 'unauthorized' || code === 'account_session_expired' || code === 'account_session_required';

/**
 * The signed-in Account's name, or null when none is known. In this order: the
 * owner name the store holds, once connect has read one for this passkey; else
 * the name typed at Create while it is kept (a refused one too, and the page's
 * own copy when storage is refused), after a reload as well; else the
 * passkey's label; else null. An owner name read by cookie while a name is
 * kept is not proof of whose it is, so the kept name shows until the store has
 * answered connect's fill. Reads the overview once per sign-in when nothing
 * has told the page the name yet. Pass an identity to name a sign-in the host
 * keeps itself; pass null to read nothing.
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
      // Through the one road (C14): by cookie while a name is kept, nothing is taken as this passkey's.
      .then(overview => { nameFromOverview(id, overview, subject, 'hook'); })
      .catch(cause => {
        asked.delete(id);
        // The Account no longer accepts this sign-in: the page's own session is over.
        if (sessionEnded(codeOf(cause)) && currentAccountSession() === subject) clearAccountSession();
      });
  }, [subject, id]);
  if (!id) return null;
  // A kept name still waiting shows first: the fill settles it (C9). A refused or unproven one gives way to the store's
  // owner name once connect has read one for this passkey (C13).
  const kept = readKept(id);
  if (kept && !((kept.refused || kept.unproven) && ownerRead.has(id))) return kept.name;
  return names.get(id) ?? kept?.name ?? null;
}

/** The Account's name with what connect knows of the name typed at Create: kept until the store has it, and why not yet. */
export interface DexterAccountNameStatus {
  /** As useDexterAccountName, the same name: the store's owner name once read, else the typed one while it is kept
   * (after a reload too), else the passkey's label. */
  readonly name: string | null;
  /** The name typed at Create is kept because the store does not hold it yet. */
  readonly kept: boolean;
  /** Where it is kept: `'browser'` (this browser's storage, for the same passkey's next sign-in here), `'page'` (the
   * browser refused storage: kept for this page only, gone when it closes), or null when nothing is kept. */
  readonly keptIn: 'browser' | 'page' | null;
  /** What to say: `refused` (the store turned the name down; not tried again by itself), `failed` (no answer, a server
   * error, or a success that did not prove the name was filled; tried again by itself only after no answer or a server
   * error), `waiting` (not arrived yet and no longer just early: an opening this page ran has ended, the store does not
   * take it yet, or it was kept more than ten minutes ago), or null (kept and early, or nothing kept). The words are
   * the app's. */
  readonly problem: 'refused' | 'failed' | 'waiting' | null;
}

/** useDexterAccountName, with whether the typed name is still kept and the last try's problem. Same arguments. */
export function useDexterAccountNameStatus(identity?: AccountIdentityResult | null): DexterAccountNameStatus {
  const name = useDexterAccountName(identity);
  const own = useAccountSessionStore(identity === undefined);
  const subject = identity === undefined ? own.identity : identity;
  const id = subject?.credential.credentialId ?? null;
  useSyncExternalStore(subscribe, () => version, () => 0);
  const status = id ? accountNameStatus(id) : null;
  return { name, kept: status?.kept ?? false, keptIn: status?.keptIn ?? null, problem: status?.problem ?? null };
}

/** @internal Tests only: forget every remembered name, and every name kept from Create in this browser. */
export function resetAccountNamesForTests() {
  names.clear();
  asked.clear();
  failedNow.clear();
  waitingNow.clear();
  sending.clear();
  for (const id of [...retries.keys()]) stopRetry(id);
  for (const timer of ageTimers.values()) clearTimeout(timer);
  ageTimers.clear();
  statusCache.clear();
  pageKept.clear();
  stuckAskedUnder.clear();
  ownerRead.clear();
  heldAside.clear();
  notUnder.clear();
  renames.clear();
  openingsEnded.clear();
  try {
    for (const key of Object.keys(localStorage)) if (key.includes(KEPT_PREFIX)) localStorage.removeItem(key);
  } catch { /* No storage. */ }
  version++;
}
