// TEST SUPPORT ONLY, never shipped (tsup's entries don't reach it): a stand-in for the SDK's device key
// function (`@dexterai/account/device-key`), which the page hands to connect. It keeps the same storage shape the
// SDK's entry is matched to: IndexedDB database `dexter-connect-opener-keys` version 1, store `keys`, keyed by the
// Account principal's address, records { privateKey, publicKey, address, createdAt }, an Ed25519 key made
// non-extractable, and the two refusals `opener_key_unsupported` and `opener_key_unavailable`. connect itself has
// no key of its own: it calls the function it is given (`DexterDeviceKeyFunction`).
//
// What follows was connect's own module until the packaging ruling (b); it stays as the interface's test double and
// as the code the three-browser proof runs.

import { base58Encode, isAddress } from '../base58';
import { ConnectError } from '../types';

export const OPENER_KEY_DB = 'dexter-connect-opener-keys';
const DB_VERSION = 1;
const STORE = 'keys';
const REDACTED = 'DexterOpenerKey';

/** What is stored per Account: key objects (never bytes) and the public address. */
export interface StoredOpenerKey {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly address: string;
  readonly createdAt: number;
}

/** Where opener keys are kept. The default is connect's own IndexedDB. */
export interface OpenerKeyStore {
  get(account: string): Promise<StoredOpenerKey | undefined>;
  /** Store `value` unless the Account already has a key; resolve with the one kept. */
  putIfAbsent(account: string, value: StoredOpenerKey): Promise<StoredOpenerKey>;
  delete(account: string): Promise<void>;
}

/**
 * This device's opener key for one Account. It can sign and say its address;
 * nothing on it reads the private key, and it serialises to its address only.
 */
export class DexterOpenerKey {
  readonly #privateKey: CryptoKey;
  readonly address: string;

  constructor(stored: StoredOpenerKey) {
    this.#privateKey = stored.privateKey;
    this.address = stored.address;
  }

  /** Sign exact message bytes (a Solana transaction message): a 64-byte Ed25519 signature. */
  async sign(message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    if (!(message instanceof Uint8Array) || message.length === 0) throw new ConnectError('opener_message_refused');
    // A copy: the bytes signed are the bytes checked, whatever the caller does to its array meanwhile.
    const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', this.#privateKey, new Uint8Array(message)));
    if (signature.length !== 64) throw new ConnectError('opener_key_unsupported');
    return signature;
  }

  toJSON(): { address: string } { return { address: this.address }; }
  toString(): string { return `${REDACTED}(${this.address})`; }
  get [Symbol.toStringTag](): string { return REDACTED; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return this.toString(); }
}

function unsupported(): never {
  throw new ConnectError('opener_key_unsupported',
    'This browser cannot keep a non-extractable Ed25519 key, which opening a Tab needs');
}

function unavailable(): never {
  throw new ConnectError('opener_key_unavailable', 'This browser would not keep the opener key (storage is blocked)');
}

function subtle(): SubtleCrypto {
  const value = typeof crypto === 'undefined' ? undefined : crypto.subtle;
  if (!value || typeof value.generateKey !== 'function' ||
      (typeof isSecureContext === 'boolean' && !isSecureContext)) unsupported();
  return value;
}

async function addressOf(publicKey: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await subtle().exportKey('raw', publicKey));
  if (raw.length !== 32) unsupported();
  return base58Encode(raw);
}

/** A stored record still fit to use: Ed25519, private half non-extractable and able to sign, address matching. */
async function usable(value: unknown): Promise<boolean> {
  if (!value || typeof value !== 'object') return false;
  const { privateKey, publicKey, address } = value as Partial<StoredOpenerKey>;
  if (!privateKey || !publicKey || typeof privateKey !== 'object' || typeof publicKey !== 'object') return false;
  if (privateKey.algorithm?.name !== 'Ed25519' || privateKey.type !== 'private' || privateKey.extractable !== false ||
      !privateKey.usages.includes('sign') || publicKey.type !== 'public' || !isAddress(address)) return false;
  try { return (await addressOf(publicKey)) === address; } catch { return false; }
}

/**
 * This device's opener key for `account` (the Account's principal address),
 * or `null` when there is none and `create` is not set. With `create`, a
 * missing or unusable key is replaced by a new one; the new key is unknown to
 * the chain until a register step makes it this device's Actor key.
 */
export async function openerKeyFor(account: string, options: { create?: boolean; store?: OpenerKeyStore } = {}): Promise<DexterOpenerKey | null> {
  if (!isAddress(account)) throw new ConnectError('invalid_opener_account');
  const webcrypto = subtle();
  const store = options.store ?? indexedDbStore();
  let current: StoredOpenerKey | undefined;
  try { current = await store.get(account); } catch { unavailable(); }
  if (current !== undefined && await usable(current)) return new DexterOpenerKey(current);
  if (!options.create) return null;
  if (current !== undefined) {
    try { await store.delete(account); } catch { unavailable(); }
  }
  let pair: CryptoKeyPair;
  try { pair = await webcrypto.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair; }
  catch { unsupported(); }
  if (pair.privateKey.extractable !== false) unsupported();
  const fresh: StoredOpenerKey = {
    privateKey: pair.privateKey, publicKey: pair.publicKey, address: await addressOf(pair.publicKey), createdAt: Date.now(),
  };
  let kept: StoredOpenerKey;
  try { kept = await store.putIfAbsent(account, fresh); } catch { unavailable(); }
  // Another tab may have made one first: use the key that was kept.
  if (!await usable(kept)) unsupported();
  return new DexterOpenerKey(kept);
}

/** Forget this device's opener key for `account` (its Actor revoked, the Account's owner changed). */
export async function forgetOpenerKey(account: string, options: { store?: OpenerKeyStore } = {}): Promise<void> {
  if (!isAddress(account)) throw new ConnectError('invalid_opener_account');
  try { await (options.store ?? indexedDbStore()).delete(account); } catch { unavailable(); }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('no IndexedDB'));
  const open = indexedDB.open(OPENER_KEY_DB, DB_VERSION);
  open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE); };
  return request(open);
}

/** connect's own IndexedDB: the key objects are stored by structured clone, so they stay non-extractable. */
export function indexedDbStore(): OpenerKeyStore {
  async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const db = await database();
    try {
      const tx = db.transaction(STORE, mode);
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      const result = await work(tx.objectStore(STORE));
      await done;
      return result;
    } finally {
      db.close();
    }
  }
  return {
    get: account => run('readonly', store => request(store.get(account)) as Promise<StoredOpenerKey | undefined>),
    putIfAbsent: (account, value) => run('readwrite', async store => {
      const existing = await request(store.get(account)) as StoredOpenerKey | undefined;
      if (existing !== undefined) return existing;
      await request(store.add(value, account));
      return value;
    }),
    delete: account => run('readwrite', store => request(store.delete(account)).then(() => undefined)),
  };
}
