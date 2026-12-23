// @dexterai/connect: one setting that names every store connect writes apart from another site process's.
//
// Pages served by a separate site process on the live site's own origin (https://dexter.cash: passkeys sign the
// origin) share that origin's storage with the live site. With `storageNamespace` set, every store connect writes
// carries the namespace and every read looks only there, so such a page can never read or replace a live visitor's
// stores, nor the reverse. Nothing is migrated or copied across. Unset, every name is exactly as it has always been.
//
// The stores connect writes, all named through `storageName` below:
//   sessionStorage  dexter.account.credential-session.v1     the Account sign-in's session token (accountSession.ts)
//   localStorage    dexter:passkey:userHandle                 the active Wallet's handle (walletStore.ts)
//   localStorage    dexter:passkey:wallets                    the Wallet roster (walletStore.ts)
//   localStorage    dexter:wallet-identity-proof-session:<h>  one Wallet's proof session (walletProofSession.ts)
//   localStorage    dexter:pending-wallet-creation:v1         a Wallet creation to retry (pendingCreation.ts)
// connect sets no cookie, uses no Cache Storage and opens no IndexedDB. This device's opener key is kept by the SDK's
// device key function the page passes in (`@dexterai/account/device-key`, database "dexter-connect-opener-keys"): the
// page names that store through the SDK, not through this setting.
//
// This is not an API base: connect stays pinned to https://api.dexter.cash (trust.ts).

import { ConnectError } from './types';

/** Settings for every connect surface on the page, the React pieces and the plain functions alike. */
export interface DexterConnectSettings {
  /**
   * Names every store connect writes apart: 1 to 32 characters of a-z, 0-9 and "-", starting and ending with a
   * letter or digit. Unset: the stores keep their usual names. Set it once, before connect reads or writes any store.
   */
  readonly storageNamespace?: string;
}

const NAMESPACE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
let namespace: string | null = null;
/** Set once a store's name has been used: from then on the namespace cannot change. */
let used = false;

/**
 * Configure connect for this page. Call it once, before any connect surface reads or writes a store; calling it
 * again with the same settings is harmless. Refused: a namespace outside the allowed form
 * (`invalid_storage_namespace`), or a change after a store was already used (`storage_namespace_fixed`).
 */
export function configureDexterConnect(settings: DexterConnectSettings): void {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.keys(settings).some(key => key !== 'storageNamespace')) {
    throw new ConnectError('invalid_connect_settings', 'configureDexterConnect takes { storageNamespace? }');
  }
  const next = settings.storageNamespace;
  if (next !== undefined && (typeof next !== 'string' || !NAMESPACE.test(next))) {
    throw new ConnectError('invalid_storage_namespace',
      'storageNamespace must be 1 to 32 characters of a-z, 0-9 and "-", starting and ending with a letter or digit');
  }
  const value = next ?? null;
  if (value === namespace) return;
  if (used) {
    throw new ConnectError('storage_namespace_fixed', 'Set storageNamespace before connect reads or writes any store');
  }
  namespace = value;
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
}
