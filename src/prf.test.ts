import { describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';

import { bytesToBase64url } from './base64';
import {
  DexterPrfOutput, checkPrfRequest, deliverPrfOutput, prfExtensionInputs, refusePrfOverPopup, takePrfOutput,
  withPrfExtension,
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
  });

  it('refuses empty or non-byte output', () => {
    expect(() => new DexterPrfOutput(new Uint8Array(0))).toThrow(expect.objectContaining({ code: 'prf_output_malformed' }));
    expect(() => new DexterPrfOutput('x' as unknown as Uint8Array)).toThrow(expect.objectContaining({ code: 'prf_output_malformed' }));
  });
});

describe('PRF inputs become bytes', () => {
  it('converts the server\'s base64url eval and evalByCredential to bytes', () => {
    const id = b64u(bytes(16, 3));
    const prf = prfExtensionInputs({
      eval: { first: b64u(IN1), second: b64u(IN2) }, evalByCredential: { [id]: { first: b64u(IN2) } },
    }, undefined, { kind: 'get', allowedCredentialIds: [id] });
    expect(prf?.eval?.first).toBeInstanceOf(Uint8Array);
    expect(prf?.eval?.first).toEqual(IN1);
    expect(prf?.eval?.second).toEqual(IN2);
    expect(prf?.evalByCredential?.[id].first).toEqual(IN2);
  });

  it('passes a bare prf: {} through and returns nothing when PRF is not mentioned', () => {
    expect(prfExtensionInputs({}, undefined, { kind: 'create' })).toEqual({});
    expect(prfExtensionInputs(undefined, undefined, get)).toBeUndefined();
    const options = { challenge: 'x' };
    expect(withPrfExtension(options, undefined)).toBe(options);
    expect(withPrfExtension({ challenge: 'x', extensions: { credProps: true } }, { eval: { first: IN1 } }))
      .toEqual({ challenge: 'x', extensions: { credProps: true, prf: { eval: { first: IN1 } } } });
  });

  it.each([
    ['padded base64', { eval: { first: `${b64u(IN1)}=` } }],
    ['standard base64 characters', { eval: { first: b64u(IN1).replace(/-|_/g, '+') + '+/' } }],
    ['non-canonical trailing bits', { eval: { first: `${b64u(bytes(16, 5)).slice(0, -1)}B` } }],
    ['bytes, not text', { eval: { first: IN1 } }],
    ['15 bytes', { eval: { first: b64u(bytes(15, 7)) } }],
    ['a short second input', { eval: { first: b64u(IN1), second: b64u(bytes(8, 7)) } }],
    ['an unknown prf field', { eval: { first: b64u(IN1) }, enable: true }],
    ['an unknown eval field', { eval: { first: b64u(IN1), third: b64u(IN2) } }],
    ['eval that is not an object', { eval: b64u(IN1) }],
    ['prf that is not an object', 'yes'],
    ['evalByCredential for a credential not allowed', { evalByCredential: { [b64u(bytes(16, 9))]: { first: b64u(IN1) } } }],
  ])('refuses %s with prf_input_malformed', (_label, server) => {
    expect(() => prfExtensionInputs(server, undefined, { kind: 'get', allowedCredentialIds: [b64u(bytes(16, 3))] }))
      .toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
  });

  it('refuses evalByCredential at creation and on a sign-in without an allow-list', () => {
    const id = b64u(bytes(16, 3));
    const server = { evalByCredential: { [id]: { first: b64u(IN1) } } };
    expect(() => prfExtensionInputs(server, undefined, { kind: 'create' })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => prfExtensionInputs(server, undefined, get)).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
  });

  it('takes the page\'s own inputs as copied bytes, and refuses inputs from both sides', () => {
    const first = new Uint8Array(IN1);
    const request = checkPrfRequest({ onOutput: () => {}, inputs: { first } });
    first.fill(0);
    expect(prfExtensionInputs(undefined, request, get)).toEqual({ eval: { first: IN1 } });
    expect(prfExtensionInputs({}, request, get)).toEqual({ eval: { first: IN1 } });
    expect(() => prfExtensionInputs({ eval: { first: b64u(IN2) } }, request, get))
      .toThrow(expect.objectContaining({ code: 'prf_input_conflict' }));
    // Without page inputs, the page's request only receives the server's output.
    expect(prfExtensionInputs({ eval: { first: b64u(IN2) } }, checkPrfRequest({ onOutput: () => {} }), get))
      .toEqual({ eval: { first: IN2 } });
  });

  it('refuses a malformed page request', () => {
    expect(() => checkPrfRequest({})).toThrow(expect.objectContaining({ code: 'prf_request_malformed' }));
    expect(() => checkPrfRequest({ onOutput: () => {}, salt: IN1 })).toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => checkPrfRequest({ onOutput: () => {}, inputs: { first: bytes(15, 1) } }))
      .toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(() => checkPrfRequest({ onOutput: () => {}, inputs: { first: b64u(IN1) } }))
      .toThrow(expect.objectContaining({ code: 'prf_input_malformed' }));
    expect(checkPrfRequest(undefined)).toBeUndefined();
  });

  it('refuses any PRF request over the popup transport', () => {
    expect(() => refusePrfOverPopup({ onOutput: () => {} })).toThrow(expect.objectContaining({ code: 'prf_requires_first_party' }));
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
    deliverPrfOutput(asked, { onOutput });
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
