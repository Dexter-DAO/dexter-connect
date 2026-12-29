// @dexterai/connect: the device key a Tab's opening is signed with.
//
// The key is made and kept by the SDK (`@dexterai/account/device-key`): a
// non-exportable Ed25519 key per Account, in the browser's storage across
// sessions, so a device registers once. connect has no key of its own. The
// page hands connect the SDK's function, and connect calls it, checks what it
// returns, and signs only bytes it has checked. A page that never opens a Tab
// never passes it.

import { isAddress } from './base58';
import { ConnectError } from './types';

/** This device's key for one Account, as the SDK's function returns it. */
export interface DexterDeviceKey {
  /** The key's public half, a base58 address: what the API registers as this device's Actor key. */
  readonly address: string;
  /** Sign exact message bytes: a 64-byte Ed25519 signature. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/**
 * The SDK's device key function. `account` is the Account principal's
 * address. With `create`, a missing key is made; without it, `null` when the
 * device has none. It refuses with `opener_key_unsupported` (this browser
 * cannot hold a non-exportable key) or `opener_key_unavailable` (storage is
 * blocked).
 */
export type DexterDeviceKeyFunction = (account: string, options: { readonly create: boolean }) => Promise<DexterDeviceKey | null>;

/**
 * Call the page's device key function and check its answer. Without a
 * function, refuses with `device_key_function_missing`: connect never makes a
 * key of its own. The two refusals the function may raise come through by
 * code; anything else it throws reads as `opener_key_unavailable`.
 */
export function requireDeviceKeyFunction(fn: unknown): asserts fn is DexterDeviceKeyFunction {
  if (typeof fn !== 'function') {
    throw new ConnectError('device_key_function_missing', 'Opening a Tab needs the SDK\'s device key function (deviceKey)');
  }
}

export async function deviceKeyFrom(fn: unknown, account: string, create: boolean): Promise<DexterDeviceKey | null> {
  requireDeviceKeyFunction(fn);
  let key: unknown;
  try { key = await (fn as DexterDeviceKeyFunction)(account, { create }); }
  catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    throw new ConnectError(code === 'opener_key_unsupported' ? 'opener_key_unsupported' : 'opener_key_unavailable');
  }
  if (key === null && !create) return null;
  const given = key as Partial<DexterDeviceKey> | null;
  if (!given || typeof given !== 'object' || !isAddress(given.address) || typeof given.sign !== 'function') {
    throw new ConnectError('opener_key_unavailable', 'The device key function gave no usable key');
  }
  const address = given.address;
  const sign = given.sign.bind(given);
  return Object.freeze({
    address,
    async sign(message: Uint8Array): Promise<Uint8Array> {
      let signature: unknown;
      // A copy: the bytes signed are the bytes checked, whatever happens to the caller's array meanwhile.
      try { signature = await sign(new Uint8Array(message)); }
      catch { throw new ConnectError('opener_key_unavailable', 'The device key did not sign'); }
      if (!(signature instanceof Uint8Array) || signature.length !== 64) {
        throw new ConnectError('opener_key_unavailable', 'The device key gave no 64-byte signature');
      }
      return signature;
    },
  });
}
