// @vitest-environment happy-dom
//
// The storage namespace: unset, every store connect writes keeps today's name byte for byte; set, every store carries
// it and reads look only there, both ways; an invalid one is refused; the API pin is untouched.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acceptAccountSession, clearAccountSession, resetAccountSessionForTests } from './accountSession';
import type { AccountIdentityResult } from './accountIdentity';
import { readPendingCreation, savePendingCreation, type PendingCreation } from './pendingCreation';
import { configureDexterConnect, resetConnectSettingsForTests, storageNamespace } from './storageNamespace';
import { DEXTER_API_BASE } from './trust';
import { createWalletProofSessionStore, type WalletProofSessionStorage } from './walletProofSession';
import { getActiveHandle, setActiveHandle } from './walletStore';

// Today's names, written out: the test that unset means unchanged.
const TODAY = {
  session: 'dexter.account.credential-session.v1',
  // C12: the passkey id of the stored token's sign-in, beside it.
  sessionPasskey: 'dexter.account.credential-session-passkey.v1',
  active: 'dexter:passkey:userHandle',
  roster: 'dexter:passkey:wallets',
  pending: 'dexter:pending-wallet-creation:v1',
  proofPrefix: 'dexter:wallet-identity-proof-session:',
};
const HANDLE = 'AAAAAAAAAAAAAAAAAAAAAA', OTHER = 'AQEBAQEBAQEBAQEBAQEBAQ';
const identity = (token: string): AccountIdentityResult => ({
  profile: 'account-identity-v1',
  session: { accessToken: token, tokenType: 'Bearer', expiresAt: Math.floor(Date.now() / 1000) + 600, expiresIn: 600 },
  credential: { userHandle: HANDLE, credentialId: 'Y3JlZGVudGlhbC1pZA', publicKey: 'A'.repeat(44) },
});
const pending = (credentialId: string): PendingCreation => ({
  version: 1, credentialId, name: 'Fieldnote', registration: { id: credentialId } as PendingCreation['registration'],
});
class MemoryStorage implements WalletProofSessionStorage {
  readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
const proof = (token: string) => ({ token, tokenType: 'Bearer' as const, expiresAt: 4_000, expiresIn: 3_600 });
const keysOf = (storage: Storage) => Array.from({ length: storage.length }, (_, index) => storage.key(index)!).sort();
const proofStore = (storage: MemoryStorage) => createWalletProofSessionStore({ storage, nowEpochSeconds: () => 1_000 });

beforeEach(() => {
  resetConnectSettingsForTests();
  resetAccountSessionForTests();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  resetAccountSessionForTests();
  resetConnectSettingsForTests();
});

describe('storage namespace unset', () => {
  it('writes every store under exactly today\'s name', () => {
    expect(storageNamespace()).toBeNull();
    acceptAccountSession(identity('token-live'));
    setActiveHandle(HANDLE, 'Fieldnote');
    savePendingCreation(pending('cred-live'));
    const proofs = new MemoryStorage();
    proofStore(proofs).save(HANDLE, proof('proof-live'));
    expect(keysOf(sessionStorage)).toEqual([TODAY.sessionPasskey, TODAY.session]);
    expect(sessionStorage.getItem(TODAY.session)).toBe('token-live');
    expect(sessionStorage.getItem(TODAY.sessionPasskey)).toBe('Y3JlZGVudGlhbC1pZA');
    expect(keysOf(localStorage)).toEqual([TODAY.active, TODAY.pending, TODAY.roster].sort());
    expect(localStorage.getItem(TODAY.active)).toBe(HANDLE);
    expect([...proofs.values.keys()]).toEqual([`${TODAY.proofPrefix}${HANDLE}`]);
    clearAccountSession();
    expect(keysOf(sessionStorage)).toEqual([]);
  });

  it('accepts configuring with no namespace, again and again', () => {
    configureDexterConnect({});
    setActiveHandle(HANDLE);
    expect(() => configureDexterConnect({ storageNamespace: undefined })).not.toThrow();
    expect(getActiveHandle()).toBe(HANDLE);
  });
});

describe('storage namespace set', () => {
  it('writes every store under the namespace and leaves the usual names alone', () => {
    // A live visitor's stores, already there.
    sessionStorage.setItem(TODAY.session, 'token-live');
    localStorage.setItem(TODAY.active, OTHER);
    configureDexterConnect({ storageNamespace: 'purchase-run' });
    expect(storageNamespace()).toBe('purchase-run');
    acceptAccountSession(identity('token-run'));
    setActiveHandle(HANDLE, 'Fieldnote');
    savePendingCreation(pending('cred-run'));
    const proofs = new MemoryStorage();
    proofStore(proofs).save(HANDLE, proof('proof-run'));
    expect(sessionStorage.getItem('dexter-ns:purchase-run:dexter.account.credential-session.v1')).toBe('token-run');
    expect(sessionStorage.getItem('dexter-ns:purchase-run:dexter.account.credential-session-passkey.v1')).toBe('Y3JlZGVudGlhbC1pZA');
    expect(sessionStorage.getItem(TODAY.sessionPasskey)).toBeNull();
    expect(localStorage.getItem('dexter-ns:purchase-run:dexter:passkey:userHandle')).toBe(HANDLE);
    expect(localStorage.getItem('dexter-ns:purchase-run:dexter:passkey:wallets')).toContain(HANDLE);
    expect(localStorage.getItem('dexter-ns:purchase-run:dexter:pending-wallet-creation:v1')).toContain('cred-run');
    expect([...proofs.values.keys()]).toEqual([`dexter-ns:purchase-run:${TODAY.proofPrefix}${HANDLE}`]);
    // The live visitor's stores: neither read nor replaced.
    expect(sessionStorage.getItem(TODAY.session)).toBe('token-live');
    expect(localStorage.getItem(TODAY.active)).toBe(OTHER);
    expect(localStorage.getItem(TODAY.roster)).toBeNull();
    clearAccountSession();
    expect(sessionStorage.getItem(TODAY.session)).toBe('token-live');
  });

  it('reads only the namespaced stores: a value written without the namespace is not read with it', () => {
    localStorage.setItem(TODAY.active, OTHER);
    localStorage.setItem(TODAY.pending, JSON.stringify(pending('cred-live')));
    const proofs = new MemoryStorage();
    proofStore(proofs).save(OTHER, proof('proof-live'));
    resetConnectSettingsForTests();
    configureDexterConnect({ storageNamespace: 'purchase-run' });
    expect(getActiveHandle()).toBeNull();
    expect(readPendingCreation()).toBeNull();
    expect(proofStore(proofs).load(OTHER)).toBeNull();
  });

  it('and the reverse: a value written with the namespace is not read without it', () => {
    configureDexterConnect({ storageNamespace: 'purchase-run' });
    setActiveHandle(HANDLE);
    savePendingCreation(pending('cred-run'));
    const proofs = new MemoryStorage();
    proofStore(proofs).save(HANDLE, proof('proof-run'));
    resetConnectSettingsForTests();
    expect(getActiveHandle()).toBeNull();
    expect(readPendingCreation()).toBeNull();
    expect(proofStore(proofs).load(HANDLE)).toBeNull();
    // Nor under another namespace.
    resetConnectSettingsForTests();
    configureDexterConnect({ storageNamespace: 'purchase-run-2' });
    expect(getActiveHandle()).toBeNull();
  });

  it('is fixed once a store was used, and never touches the API pin', () => {
    getActiveHandle();
    expect(() => configureDexterConnect({ storageNamespace: 'late' })).toThrow(expect.objectContaining({ code: 'storage_namespace_fixed' }));
    resetConnectSettingsForTests();
    configureDexterConnect({ storageNamespace: 'run' });
    getActiveHandle();
    expect(() => configureDexterConnect({ storageNamespace: 'run' })).not.toThrow();
    expect(() => configureDexterConnect({})).toThrow(expect.objectContaining({ code: 'storage_namespace_fixed' }));
    expect(DEXTER_API_BASE).toBe('https://api.dexter.cash');
  });
});

describe('an invalid storage namespace', () => {
  it.each<[string, unknown]>([
    ['an empty one', ''],
    ['capitals', 'Purchase'],
    ['an underscore', 'run_1'],
    ['a colon', 'run:1'],
    ['a dot', 'run.1'],
    ['a slash', 'run/1'],
    ['a leading hyphen', '-run'],
    ['a trailing hyphen', 'run-'],
    ['33 characters', 'a'.repeat(33)],
    ['a number', 7],
    ['null', null],
  ])('is refused when configured: %s', (_label, value) => {
    expect(() => configureDexterConnect({ storageNamespace: value as string })).toThrow(expect.objectContaining({ code: 'invalid_storage_namespace' }));
    expect(storageNamespace()).toBeNull();
  });

  it('refuses settings it does not know, and takes the edges of the form', () => {
    expect(() => configureDexterConnect({ apiBase: 'https://example.test' } as never)).toThrow(expect.objectContaining({ code: 'invalid_connect_settings' }));
    expect(() => configureDexterConnect(null as never)).toThrow(expect.objectContaining({ code: 'invalid_connect_settings' }));
    configureDexterConnect({ storageNamespace: 'a' });
    resetConnectSettingsForTests();
    configureDexterConnect({ storageNamespace: `a${'-0'.repeat(15)}1` });
    expect(storageNamespace()).toHaveLength(32);
  });
});
