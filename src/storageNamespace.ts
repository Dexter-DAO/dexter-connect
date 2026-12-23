// @dexterai/connect: one setting that names every store connect writes apart from another site process's.
//
// Pages served by a separate site process on the live site's own origin (https://dexter.cash: passkeys sign the
// origin) share that origin's storage with the live site. With `storageNamespace` set, every store connect writes
// carries the namespace and every read looks only there, so such a page can never read or replace a live visitor's
// stores, nor the reverse. Nothing is migrated or copied across. Unset, every name is exactly as it has always been.
//
// The stores connect writes, all named through `storageName` below:
//   sessionStorage  dexter.account.credential-session.v1     the Account sign-in's session token (accountSession.ts)
//   sessionStorage  dexter.account.credential-session-passkey.v1
//                                                            the passkey id of that token's sign-in, written and removed
//                                                            with it, so a refused token says whose it was (accountSession.ts)
//   localStorage    dexter:passkey:userHandle                 the active Wallet's handle (walletStore.ts)
//   localStorage    dexter:passkey:wallets                    the Wallet roster (walletStore.ts)
//   localStorage    dexter:wallet-identity-proof-session:<h>  one Wallet's proof session (walletProofSession.ts)
//   localStorage    dexter:pending-wallet-creation:v1         a Wallet creation to retry (pendingCreation.ts)
//   localStorage    dexter.account.typed-name.v1:<credential> the name typed at Create for one passkey, until the store
//                                                            has it: { v: 1, name, at, refused?, unproven? } (accountName.ts)
//   localStorage    dexter.account.typed-name.v1:<credential>:sending
//                                                            a 15-second lease, "<ms>:<random>", so one tab sends it at a
//                                                            time (accountName.ts)
// And one channel, named the same way, opened only with sessionTransport 'cookie':
//   BroadcastChannel dexter.account.session-changed.v1       a ping { v: 1, ns } that tells other tabs to ask Dexter
//                                                            who is signed in; it carries nothing else (accountSession.ts)
// connect sets no cookie (with sessionTransport 'cookie', Dexter's API sets one this page cannot read), uses no Cache
// Storage and opens no IndexedDB. This device's opener key is kept by the SDK's
// device key function the page passes in (`@dexterai/account/device-key`, database "dexter-connect-opener-keys"): the
// page names that store through the SDK, not through this setting.
//
// This is not an API base: connect stays pinned to https://api.dexter.cash (trust.ts).

import { ConnectError } from './types';

/** How the Account sign-in's session travels between this page and Dexter. */
export type DexterSessionTransport = 'token' | 'cookie';

/** Settings for every connect surface on the page, the React pieces and the plain functions alike. */
export interface DexterConnectSettings {
  /**
   * Names every store connect writes apart: 1 to 32 characters of a-z, 0-9 and "-", starting and ending with a
   * letter or digit. Unset: the stores keep their usual names. Set it once, before connect reads or writes any store.
   */
  readonly storageNamespace?: string;
  /**
   * `'cookie'`: the Account sign-in asks Dexter to keep the session in a cookie this page's script cannot read, so
   * every tab of the browser is signed in and no token is in the page. For dexter.cash's own pages. Unset or
   * `'token'`: the session token is kept in this tab, as always. Set it once, before connect reads or writes any
   * store or calls Dexter.
   */
  readonly sessionTransport?: DexterSessionTransport;
  /**
   * Called, synchronously, when a session connect KNEW ends, BEFORE anything is changed, always with whose it was:
   * `{ credentialId, reason }`. Never for a tab that never had one, in either mode, and never with an unknown passkey.
   * `reason: 'ended'`, for the sign-in connect held (all through the session store's one `forget()`):
   * - a 401 for a cookie session this tab held, when the page becomes visible or another tab pings;
   * - the session's expiry, by its timer;
   * - `clear()`, `signOut()` and `signOutEverywhere()` of `useDexterAccountSession`, the account control's own sign-out
   *   and its forgetting of a session the Account API no longer accepts, and connect's own clears (accountName.ts);
   * - a token this tab stored that Dexter refuses (401) at load, with the passkey id connect stored beside it.
   * `reason: 'replaced'`: another passkey's sign-in took the place of the one held (`keep()`).
   * NOT called: a cookie tab whose first ask finds no session (a 401 at load is "no session found", not an ending); a
   * token tab with no sign-in and no stored token, whoever calls (its start, an app's `clear()`, an expired sign-in
   * handed to `accept`); a stored token with no passkey id beside it (an older connect wrote it) that is refused; the
   * same passkey's session confirmed or renewed. It runs after a sign-out's request to Dexter, never before it: an app
   * that must act before that request uses its own step, or the account control's `onBeforeSignOut`. A hook that
   * throws never stops the ending; one that itself clears the session is not called again from inside itself.
   */
  readonly onSessionForgotten?: (ended: DexterSessionForgotten) => void;
}

/** The one form every session-ending hook is told: whose session (its passkey id) and why. */
export interface DexterSessionEnding<Reason extends string> {
  readonly credentialId: string;
  readonly reason: Reason;
}
/** What `onSessionForgotten` is told: `'ended'` (the sign-in connect held ended) or `'replaced'` (another passkey's took its place). */
export type DexterSessionForgotten = DexterSessionEnding<'ended' | 'replaced'>;
/**
 * What the account control's `onBeforeSignOut` is told: `'pressed'` (the person pressed Sign out) or `'ended'` (the
 * Account API stopped accepting the session).
 */
export type DexterSignOutStarting = DexterSessionEnding<'pressed' | 'ended'>;

const NAMESPACE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
let namespace: string | null = null;
/** Set once a store's name has been used: from then on the namespace cannot change. */
let used = false;
let transport: DexterSessionTransport = 'token';
/** Set once a sign-in or an Account call has read the transport: from then on it cannot change. */
let transportRead = false;
/** Above 0 while the hosted ceremony runs: its result goes to another origin, so it always asks for a token. */
let tokenOnly = 0;
let sessionForgotten: ((ended: DexterSessionForgotten) => void) | null = null;

/**
 * Configure connect for this page. Call it once, before any connect surface reads or writes a store or calls Dexter;
 * calling it again with the same settings is harmless. A setting left out takes its default. Refused: a namespace
 * outside the allowed form (`invalid_storage_namespace`), a session transport other than `'token'` or `'cookie'`
 * (`invalid_session_transport`), a namespace change after a store was used (`storage_namespace_fixed`), or a
 * transport change after a store was used or Dexter was called (`session_transport_fixed`). A refused call changes
 * nothing.
 */
export function configureDexterConnect(settings: DexterConnectSettings): void {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.keys(settings).some(key => key !== 'storageNamespace' && key !== 'sessionTransport' && key !== 'onSessionForgotten')) {
    throw new ConnectError('invalid_connect_settings',
      'configureDexterConnect takes { storageNamespace?, sessionTransport?, onSessionForgotten? }');
  }
  const hook = settings.onSessionForgotten;
  if (hook !== undefined && typeof hook !== 'function') {
    throw new ConnectError('invalid_connect_settings', 'onSessionForgotten must be a function');
  }
  const next = settings.storageNamespace;
  if (next !== undefined && (typeof next !== 'string' || !NAMESPACE.test(next))) {
    throw new ConnectError('invalid_storage_namespace',
      'storageNamespace must be 1 to 32 characters of a-z, 0-9 and "-", starting and ending with a letter or digit');
  }
  const nextTransport = settings.sessionTransport;
  if (nextTransport !== undefined && nextTransport !== 'token' && nextTransport !== 'cookie') {
    throw new ConnectError('invalid_session_transport', "sessionTransport must be 'token' or 'cookie'");
  }
  const value = next ?? null;
  const transportValue = nextTransport ?? 'token';
  if (value !== namespace && used) {
    throw new ConnectError('storage_namespace_fixed', 'Set storageNamespace before connect reads or writes any store');
  }
  if (transportValue !== transport && (used || transportRead)) {
    throw new ConnectError('session_transport_fixed',
      'Set sessionTransport before connect reads or writes any store or calls Dexter');
  }
  namespace = value;
  transport = transportValue;
  sessionForgotten = hook ?? null;
}

/** @internal The app's `onSessionForgotten`, or null (accountSession.ts calls it). */
export function sessionForgottenHook(): ((ended: DexterSessionForgotten) => void) | null {
  return sessionForgotten;
}

/**
 * @internal The session transport for a sign-in, an Account call or the session store. Once read it cannot change.
 * Inside `withTokenTransport` it is always `'token'`.
 */
export function sessionTransport(): DexterSessionTransport {
  transportRead = true;
  return tokenOnly > 0 ? 'token' : transport;
}

/**
 * @internal With `sessionTransport: 'cookie'` Dexter keeps the session in its cookie, so a session token in an answer is
 * a server fault: connect drops it unread and says so, naming the route, never the token or its length.
 */
export function warnSessionTokenIgnored(path: string): void {
  console.warn(`@dexterai/connect: ${path} answered with a session token while sessionTransport is 'cookie'; the token was ignored and nothing was kept.`);
}

/**
 * @internal Run `run` asking Dexter for a token whatever the setting: the hosted ceremony hands its result to another
 * origin, which can use only a token. A sign-in reads the transport before its first await, so the whole of it is
 * covered.
 */
export function withTokenTransport<T>(run: () => T): T {
  tokenOnly++;
  try { return run(); }
  finally { tokenOnly--; }
}

/** The namespace in force, or `null` when none is set. */
export function storageNamespace(): string | null {
  return namespace;
}

/**
 * A store's name under the namespace: exactly `name` when none is set; otherwise `dexter-ns:<namespace>:<name>`.
 * A namespace holds no ":", so no namespaced name can equal another namespace's or an unset one.
 */
export function storageName(name: string): string {
  used = true;
  return namespace === null ? name : `dexter-ns:${namespace}:${name}`;
}

/** @internal Tests only: forget the setting. */
export function resetConnectSettingsForTests(): void {
  namespace = null;
  used = false;
  transport = 'token';
  transportRead = false;
  tokenOnly = 0;
  sessionForgotten = null;
}
