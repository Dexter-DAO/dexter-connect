// @vitest-environment happy-dom
//
// The device key stand-in (test support, the storage shape the SDK's device key
// entry is matched to): Ed25519, non-extractable, kept only as key objects, only
// its address leaves. Real browsers' IndexedDB is covered by the browser run
// (Chromium, WebKit, Firefox); here a store that structured-clones like
// IndexedDB records exactly what would be written.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';

import { base58Decode, base58Encode } from '../base58';
import { bytesToBase64, bytesToBase64url } from '../base64';
import { DexterOpenerKey, forgetOpenerKey, openerKeyFor, type OpenerKeyStore, type StoredOpenerKey } from './deviceKeyStandIn';

const ACCOUNT = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const OTHER = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';

function memoryStore() {
  const rows = new Map<string, StoredOpenerKey>();
  const writes: unknown[] = [];
  const store: OpenerKeyStore = {
    get: async account => rows.has(account) ? structuredClone(rows.get(account)) : undefined,
    putIfAbsent: async (account, value) => {
      if (rows.has(account)) return structuredClone(rows.get(account)!);
      writes.push(value);
      rows.set(account, structuredClone(value));
      return value;
    },
    delete: async account => { rows.delete(account); },
  };
  return { store, rows, writes };
}

const realGenerate = crypto.subtle.generateKey.bind(crypto.subtle) as (...args: unknown[]) => Promise<CryptoKeyPair>;
let generate: ReturnType<typeof vi.spyOn>;
beforeEach(() => { generate = vi.spyOn(crypto.subtle, 'generateKey'); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the device key stand-in', () => {
  it('makes one non-extractable Ed25519 key per Account and keeps using it', async () => {
    const { store, rows } = memoryStore();
    expect(await openerKeyFor(ACCOUNT, { store })).toBeNull();
    const key = await openerKeyFor(ACCOUNT, { store, create: true });
    expect(key).toBeInstanceOf(DexterOpenerKey);
    expect(generate).toHaveBeenCalledWith({ name: 'Ed25519' }, false, ['sign', 'verify']);
    const row = rows.get(ACCOUNT)!;
    expect(row.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', row.privateKey)).rejects.toThrow();
    expect(base58Decode(key!.address)?.length).toBe(32);
    expect(key!.address).toBe(base58Encode(new Uint8Array(await crypto.subtle.exportKey('raw', row.publicKey))));
    // The same key on the next call: nothing new is made.
    generate.mockClear();
    expect((await openerKeyFor(ACCOUNT, { store, create: true }))!.address).toBe(key!.address);
    expect(generate).not.toHaveBeenCalled();
    // Another Account on this device gets its own key.
    expect((await openerKeyFor(OTHER, { store, create: true }))!.address).not.toBe(key!.address);
  });

  it('signs exact bytes with a signature the public key verifies', async () => {
    const { store, rows } = memoryStore();
    const key = (await openerKeyFor(ACCOUNT, { store, create: true }))!;
    const message = new TextEncoder().encode('a Tab opening message');
    const signature = await key.sign(message);
    expect(signature.length).toBe(64);
    expect(await crypto.subtle.verify('Ed25519', rows.get(ACCOUNT)!.publicKey, signature, message)).toBe(true);
    await expect(key.sign(new Uint8Array(0))).rejects.toMatchObject({ code: 'opener_message_refused' });
  });

  it('shows only its address in JSON, text, inspection and a structured clone', async () => {
    const key = (await openerKeyFor(ACCOUNT, { store: memoryStore().store, create: true }))!;
    expect(JSON.parse(JSON.stringify(key))).toEqual({ address: key.address });
    expect(`${key}`).toBe(`DexterOpenerKey(${key.address})`);
    expect(inspect(key)).toBe(`DexterOpenerKey(${key.address})`);
    expect(structuredClone(key)).toEqual({ address: key.address });
  });

  it('refuses a browser that cannot hold the key non-extractable, with no software fallback', async () => {
    generate.mockRejectedValueOnce(Object.assign(new Error('Ed25519'), { name: 'NotSupportedError' }));
    await expect(openerKeyFor(ACCOUNT, { store: memoryStore().store, create: true })).rejects.toMatchObject({ code: 'opener_key_unsupported' });
    // A key that comes back extractable is refused too, and nothing is stored.
    generate.mockImplementationOnce(() => realGenerate({ name: 'Ed25519' }, true, ['sign', 'verify']));
    const { store, writes } = memoryStore();
    await expect(openerKeyFor(ACCOUNT, { store, create: true })).rejects.toMatchObject({ code: 'opener_key_unsupported' });
    expect(writes).toEqual([]);
    vi.stubGlobal('isSecureContext', false);
    await expect(openerKeyFor(ACCOUNT, { store, create: true })).rejects.toMatchObject({ code: 'opener_key_unsupported' });
  });

  it('says so when storage is blocked, and replaces an unusable stored key only when asked to create', async () => {
    const blocked: OpenerKeyStore = { get: () => Promise.reject(new Error('blocked')), putIfAbsent: () => Promise.reject(new Error('blocked')), delete: () => Promise.reject(new Error('blocked')) };
    await expect(openerKeyFor(ACCOUNT, { store: blocked, create: true })).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    const { store, rows } = memoryStore();
    const extractable = await realGenerate({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', extractable.publicKey));
    rows.set(ACCOUNT, { privateKey: extractable.privateKey, publicKey: extractable.publicKey, address: base58Encode(raw), createdAt: 1 });
    expect(await openerKeyFor(ACCOUNT, { store })).toBeNull();
    const replaced = (await openerKeyFor(ACCOUNT, { store, create: true }))!;
    expect(replaced.address).not.toBe(base58Encode(raw));
    expect(rows.get(ACCOUNT)!.privateKey.extractable).toBe(false);
    await forgetOpenerKey(ACCOUNT, { store });
    expect(rows.has(ACCOUNT)).toBe(false);
    await expect(openerKeyFor('not-an-address', { store })).rejects.toMatchObject({ code: 'invalid_opener_account' });
  });

  it('never lets the private key out: not in a request, a message, a log line or a storage write', async () => {
    // Make a key whose private bytes this test knows, then hand the module the same key, non-extractable.
    const known = await realGenerate({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', known.privateKey));
    const seed = pkcs8.slice(-32);
    generate.mockImplementationOnce(async () => ({
      privateKey: await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']),
      publicKey: known.publicKey,
    }));
    const records: unknown[] = [];
    const record = (where: string) => (...args: unknown[]) => { records.push([where, args]); };
    vi.stubGlobal('fetch', vi.fn(async (...args: unknown[]) => { records.push(['fetch', args]); return new Response('{}'); }));
    vi.spyOn(window, 'postMessage').mockImplementation(record('postMessage'));
    for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) vi.spyOn(console, method).mockImplementation(record(method));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { store, writes } = memoryStore();
    const key = (await openerKeyFor(ACCOUNT, { store, create: true }))!;
    await key.sign(new TextEncoder().encode('opening'));
    // What the page might do with the key object by mistake.
    console.log(key); console.log(JSON.stringify(key)); window.postMessage({ key }, '*');
    await fetch('https://api.dexter.cash/x', { method: 'POST', body: JSON.stringify({ opener: key }) });
    // Storage writes hold key objects only, never bytes.
    expect(setItem).not.toHaveBeenCalled();
    expect(writes).toHaveLength(1);
    const written = writes[0] as StoredOpenerKey;
    expect(Object.keys(written).sort()).toEqual(['address', 'createdAt', 'privateKey', 'publicKey']);
    expect(written.privateKey).toBeInstanceOf(CryptoKey);
    expect(written.privateKey.extractable).toBe(false);
    const forms = [pkcs8, seed].flatMap(bytes => [
      Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''), bytesToBase64(bytes), bytesToBase64(bytes).replace(/=+$/, ''),
      bytesToBase64url(bytes), base58Encode(bytes), Array.from(bytes).join(','), String.fromCharCode(...bytes),
    ]);
    const haystack = [...records, ...writes].map(entry => {
      const seen = new WeakSet();
      return JSON.stringify(entry, (_k, v) => {
        if (v instanceof Uint8Array || v instanceof ArrayBuffer) return Array.from(new Uint8Array(v as ArrayBuffer)).join(',');
        if (v && typeof v === 'object') { if (seen.has(v)) return undefined; seen.add(v); }
        return v;
      }) + String(entry);
    }).join('\n');
    expect(records.length).toBe(4);
    for (const form of forms) expect(haystack.includes(form)).toBe(false);
    // The address is the one thing that may leave.
    expect(haystack).toContain(key.address);
  });
});
