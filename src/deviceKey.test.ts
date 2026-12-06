// @vitest-environment happy-dom
//
// connect's side of the device key: it calls the function the page hands it
// (the SDK's), refuses without one, passes the function's two refusals through
// by code, checks the key it gets, and never makes a key of its own.
import { describe, expect, it, vi } from 'vitest';

import { deviceKeyFrom, type DexterDeviceKeyFunction } from './deviceKey';
import { openerKeyFor, type OpenerKeyStore, type StoredOpenerKey } from './__tests__/deviceKeyStandIn';
import { ConnectError } from './types';

const ACCOUNT = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';

function standIn(): { deviceKey: DexterDeviceKeyFunction; rows: Map<string, StoredOpenerKey> } {
  const rows = new Map<string, StoredOpenerKey>();
  const store: OpenerKeyStore = {
    get: async account => rows.has(account) ? structuredClone(rows.get(account)) : undefined,
    putIfAbsent: async (account, value) => {
      if (!rows.has(account)) rows.set(account, structuredClone(value));
      return structuredClone(rows.get(account)!);
    },
    delete: async account => { rows.delete(account); },
  };
  return { deviceKey: (account, { create }) => openerKeyFor(account, { create, store }), rows };
}

describe('the device key function the page hands connect', () => {
  it('refuses without a function: connect never makes a key of its own', async () => {
    for (const missing of [undefined, null, {}, 'key']) {
      await expect(deviceKeyFrom(missing, ACCOUNT, true)).rejects.toMatchObject({ code: 'device_key_function_missing' });
    }
  });

  it('makes the key through the function, reuses it, and signs through it', async () => {
    const { deviceKey, rows } = standIn();
    expect(await deviceKeyFrom(deviceKey, ACCOUNT, false)).toBeNull();
    const key = (await deviceKeyFrom(deviceKey, ACCOUNT, true))!;
    expect(rows.get(ACCOUNT)!.privateKey.extractable).toBe(false);
    expect((await deviceKeyFrom(deviceKey, ACCOUNT, false))!.address).toBe(key.address);
    const message = new TextEncoder().encode('the opening');
    const signature = await key.sign(message);
    expect(await crypto.subtle.verify('Ed25519', rows.get(ACCOUNT)!.publicKey, signature as Uint8Array<ArrayBuffer>, message)).toBe(true);
    // Only the address is on the object connect keeps.
    expect(JSON.parse(JSON.stringify(key))).toEqual({ address: key.address });
  });

  it('passes the function\'s two refusals through by code, and reads anything else as unavailable', async () => {
    const refusing = (code: string): DexterDeviceKeyFunction => async () => { throw Object.assign(new Error(`no: ${code}`), { code }); };
    await expect(deviceKeyFrom(refusing('opener_key_unsupported'), ACCOUNT, true)).rejects.toMatchObject({ code: 'opener_key_unsupported' });
    await expect(deviceKeyFrom(refusing('opener_key_unavailable'), ACCOUNT, true)).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    await expect(deviceKeyFrom(refusing('something_else'), ACCOUNT, true)).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    await expect(deviceKeyFrom(async () => { throw new TypeError('boom'); }, ACCOUNT, true)).rejects.toBeInstanceOf(ConnectError);
  });

  it('refuses a key it can\'t use: no key when one was to be made, no address, no signing, a short signature', async () => {
    await expect(deviceKeyFrom(async () => null, ACCOUNT, true)).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    await expect(deviceKeyFrom(async () => ({ address: 'not-an-address', sign: async () => new Uint8Array(64) }), ACCOUNT, true))
      .rejects.toMatchObject({ code: 'opener_key_unavailable' });
    await expect(deviceKeyFrom(async () => ({ address: ACCOUNT }) as never, ACCOUNT, true)).rejects.toMatchObject({ code: 'opener_key_unavailable' });
    const short = (await deviceKeyFrom(async () => ({ address: ACCOUNT, sign: async () => new Uint8Array(63) }), ACCOUNT, true))!;
    await expect(short.sign(new Uint8Array(10))).rejects.toMatchObject({ code: 'opener_key_unavailable' });
  });

  it('signs a copy of the bytes it was given', async () => {
    const sign = vi.fn(async (message: Uint8Array) => { expect(message).toEqual(new Uint8Array([1, 2, 3])); return new Uint8Array(64); });
    const key = (await deviceKeyFrom(async () => ({ address: ACCOUNT, sign }), ACCOUNT, true))!;
    const bytes = new Uint8Array([1, 2, 3]);
    await key.sign(bytes);
    expect(sign.mock.calls[0][0]).not.toBe(bytes);
  });
});
