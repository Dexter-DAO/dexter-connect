import { describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';

import { bytesToBase64url } from './base64';
import {
  DexterPrfOutput, ceremonyOptions, checkPrfRequest, deliverPrfOutput, refusePrfOverPopup, takePrfOutput,
} from './prf';

const bytes = (length: number, seed: number) => Uint8Array.from({ length }, (_, i) => (i * seed + 11) & 255);
const IN1 = bytes(32, 17);
const IN2 = bytes(32, 29);
const OUT1 = bytes(32, 37);
const OUT2 = bytes(32, 53);
const b64u = bytesToBase64url;
const get = { kind: 'get' as const };

describe('DexterPrfOutput', () => {
  it('holds the bytes but cannot be serialised, stringified or cloned with them', () => {
    const output = new DexterPrfOutput(OUT1, OUT2);
    expect(output.first).toEqual(OUT1);
    expect(output.second).toEqual(OUT2);
    expect(JSON.stringify(output)).toBeUndefined();
    expect(JSON.stringify({ output })).toBe('{}');
    expect(JSON.stringify([output])).toBe('[null]');
    expect(`${output}`).toBe('DexterPrfOutput');
    expect(String(output)).toBe('DexterPrfOutput');
    expect('' + output).toBe('DexterPrfOutput');
    expect(Object.prototype.toString.call(output)).toBe('[object DexterPrfOutput]');
    expect(inspect(output)).toBe('DexterPrfOutput');
    expect(Object.keys(output)).toEqual([]);
    expect(structuredClone(output)).toEqual({});
  });

  it('copies what it is given and zeroes on wipe, including arrays already read', () => {
    const source = new Uint8Array(OUT1);
    const output = new DexterPrfOutput(source);
    source.fill(0);
    expect(output.first).toEqual(OUT1);
    expect(output.second).toBeNull();
    const read = output.first;
    output.wipe();
    expect(read.every(b => b === 0)).toBe(true);
    expect(() => output.first).toThrow(expect.objectContaining({ code: 'prf_output_wiped' }));
  });

  it('wipe() zeroes the bytes, can run again, and every getter throws afterwards', () => {
    const output = new DexterPrfOutput(OUT1, OUT2);
    const first = output.first;
    const second = output.second!;
    expect(output.wiped).toBe(false);
    output.wipe();
    expect(output.wiped).toBe(true);
    expect(first.every(b => b === 0) && second.every(b => b === 0)).toBe(true);
    expect(() => output.first).toThrow(expect.objectContaining({ code: 'prf_output_wiped' }));
    expect(() => output.second).toThrow(expect.objectContaining({ code: 'prf_output_wiped' }));
    expect(() => output.wipe()).not.toThrow();
    expect(() => output.first).toThrow(expect.objectContaining({ code: 'prf_output_wiped' }));
    // Still nothing to serialise after a wipe.
    expect(JSON.stringify({ output })).toBe('{}');
    expect(`${output}`).toBe('DexterPrfOutput');
  });

  it('can be wiped in a finally, the way the sealing code uses it', async () => {
    const output = new DexterPrfOutput(OUT1);
    const read = output.first;
    await expect((async () => {
      try { throw new Error('the wrap failed'); }
      finally { output.wipe(); }
    })()).rejects.toThrow('the wrap failed');
    expect(read.every(b => b === 0)).toBe(true);
    expect(() => output.first).toThrow(expect.objectContaining({ code: 'prf_output_wiped' }));
  });

  it('refuses empty or non-byte output', () => {
    expect(() => new DexterPrfOutput(new Uint8Array(0))).toThrow(expect.objectContaining({ code: 'prf_output_malformed' }));
    expect(() => new DexterPrfOutput('x' as unknown as Uint8Array)).toThrow(expect.objectContaining({ code: 'prf_output_malformed' }));
  });
});

describe('PRF inputs come from the page only', () => {
  const request = (inputs: unknown = { first: IN1, second: IN2 }) => checkPrfRequest({ inputs, onOutput: () => {} });
  const serverInputs = { prf: { eval: { first: b64u(IN2) }, evalByCredential: { [b64u(bytes(16, 3))]: { first: b64u(IN2) } } } };

  it('sends the page\'s bytes, copied, as prf.eval', () => {
    const first = new Uint8Array(IN1);
    const checked = request({ first });
    first.fill(0);
    expect(ceremonyOptions({ challenge: 'c' }, checked, 'get')).toEqual({ challenge: 'c', extensions: { prf: { eval: { first: IN1 } } } });
    expect(ceremonyOptions({ challenge: 'c', extensions: { credProps: true } }, request(), 'create'))
      .toEqual({ challenge: 'c', extensions: { credProps: true, prf: { eval: { first: IN1, second: IN2 } } } });
  });

  it('never evaluates a server input: removed at sign-in and approvals, a bare prf: {} at creation', () => {
    const options = { challenge: 'c', extensions: { credProps: true, ...serverInputs } };
    expect(ceremonyOptions(options, undefined, 'get')).toEqual({ challenge: 'c', extensions: { credProps: true } });
    expect(ceremonyOptions(options, undefined, 'create')).toEqual({ challenge: 'c', extensions: { credProps: true, prf: {} } });
    // With the page's request, the page's bytes replace the server's input entirely.
    expect(ceremonyOptions(options, request({ first: IN1 }), 'get'))
      .toEqual({ challenge: 'c', extensions: { credProps: true, prf: { eval: { first: IN1 } } } });
  });

  it.each([
    ['padded base64', { eval: { first: `${b64u(IN1)}=` } }],
    ['bytes', { eval: { first: IN1 } }],
    ['a string', 'yes'],
    ['null', null],
    ['unknown fields', { enable: true }],
  ])('drops a malformed server prf (%s) without an error', (_label, prf) => {
    expect(ceremonyOptions({ extensions: { prf } }, undefined, 'get')).toEqual({ extensions: {} });
    expect(ceremonyOptions({ extensions: { prf } }, undefined, 'create')).toEqual({ extensions: { prf: {} } });
  });

  it('returns the same options object when neither side mentions PRF, and keeps a bare server prf: {} at creation as it was', () => {
    const plain = { challenge: 'c', extensions: { credProps: true } };
    expect(ceremonyOptions(plain, undefined, 'get')).toBe(plain);
    expect(ceremonyOptions(plain, undefined, 'create')).toBe(plain);
    const switchOn = { challenge: 'c', extensions: { prf: {}, credProps: true } };
    expect(ceremonyOptions(switchOn, undefined, 'create')).toBe(switchOn);
  });

  it('refuses a malformed page request', () => {
    expect(() => checkPrfRequest({})).toThrow(expect.objectContaining({ code: 'prf_request_malformed' }));
    expect(() => checkPrfRequest({ onOutput: () => {} })).toThrow(expect.objectContaining({ code: 'prf_request_malformed' }));
    expect(() => checkPrfRequest({ inputs: { first: IN1 } })).toThrow(expect.objectContaining({ code: 'prf_request_malformed' }));
    expect(() => request({ first: IN1, third: IN2 })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => checkPrfRequest({ onOutput: () => {}, inputs: { first: IN1 }, salt: IN1 }))
      .toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => request({ first: bytes(15, 1) })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => request({ first: IN1, second: bytes(8, 1) })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => request({ first: b64u(IN1) })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(checkPrfRequest(undefined)).toBeUndefined();
  });

  it('refuses any PRF request over the popup transport', () => {
    expect(() => refusePrfOverPopup(request())).toThrow(expect.objectContaining({ code: 'prf_requires_first_party' }));
    expect(() => refusePrfOverPopup(undefined)).not.toThrow();
  });
});

describe('PRF output is taken out of the credential', () => {
  const forms = {
    'base64url text (PublicKeyCredential.toJSON)': () => ({ first: b64u(OUT1), second: b64u(OUT2) }),
    ArrayBuffer: () => ({ first: new Uint8Array(OUT1).buffer, second: new Uint8Array(OUT2).buffer }),
    'typed array': () => ({ first: new Uint8Array(OUT1), second: new Uint8Array(OUT2) }),
  };

  it.each(Object.entries(forms))('reads %s and removes results, keeping prf.enabled', (_label, results) => {
    const inner = { enabled: true, results: results() };
    const credential: Record<string, unknown> = {
      id: 'x', clientExtensionResults: { credProps: { rk: true }, prf: inner },
    };
    const output = takePrfOutput(credential);
    expect(output?.first).toEqual(OUT1);
    expect(output?.second).toEqual(OUT2);
    expect(credential.clientExtensionResults).toEqual({ credProps: { rk: true }, prf: { enabled: true } });
    expect('results' in inner).toBe(false);
  });

  it('zeroes the browser\'s buffers after copying them', () => {
    const buffer = new Uint8Array(OUT1).buffer;
    const output = takePrfOutput({ clientExtensionResults: { prf: { results: { first: buffer } } } });
    expect(output?.first).toEqual(OUT1);
    expect(new Uint8Array(buffer).every(b => b === 0)).toBe(true);
  });

  it('strips results even when they cannot be read, and ignores answers without them', () => {
    const credential = { clientExtensionResults: { prf: { results: { first: 'not base64url!' } } } };
    expect(takePrfOutput(credential)).toBeNull();
    expect(credential.clientExtensionResults).toEqual({ prf: {} });
    const plain = { clientExtensionResults: { prf: { enabled: false } } };
    expect(takePrfOutput(plain)).toBeNull();
    expect(plain.clientExtensionResults).toEqual({ prf: { enabled: false } });
    expect(takePrfOutput({ clientExtensionResults: {} })).toBeNull();
    expect(takePrfOutput(undefined)).toBeNull();
  });

  it('refuses to go on when the credential cannot be changed', () => {
    const credential = Object.freeze({ clientExtensionResults: { prf: { results: { first: b64u(OUT1) } } } });
    expect(() => takePrfOutput(credential)).toThrow(expect.objectContaining({ code: 'prf_output_unremovable' }));
  });

  it('delivers a holder to the page that asked, and zeroes an output nobody asked for', () => {
    const onOutput = vi.fn();
    const asked = { first: new Uint8Array(OUT1), second: null };
    deliverPrfOutput(asked, { inputs: { first: IN1 }, onOutput });
    expect(onOutput).toHaveBeenCalledOnce();
    const holder = onOutput.mock.calls[0][0];
    expect(holder).toBeInstanceOf(DexterPrfOutput);
    expect(holder.first).toEqual(OUT1);
    expect(asked.first.every(b => b === 0)).toBe(true);
    const unasked = { first: new Uint8Array(OUT1), second: new Uint8Array(OUT2) };
    deliverPrfOutput(unasked, undefined);
    expect(unasked.first.every(b => b === 0) && unasked.second.every(b => b === 0)).toBe(true);
  });
});
