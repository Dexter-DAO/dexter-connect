// @dexterai/connect: the WebAuthn `prf` extension, carried to the browser and back.
//
// Dexter can seal a person's details in their own browser under a key that
// comes from their passkey's PRF output. Connect's part is narrow, and every
// passkey ceremony uses these functions for it, so there is one copy:
//
// - Inputs go to the browser as bytes. A server sends them as base64url JSON
//   (`extensions.prf.eval` / `evalByCredential`); `@simplewebauthn/browser`
//   13.3 does not convert them, and the browser refuses text.
// - The output is taken out of the browser's answer before anything can
//   serialise it, and removed from the object that goes on. What is posted,
//   stored, returned, logged or sent to another window never holds it.
// - The calling page receives it in memory, in a `DexterPrfOutput` holder that
//   `JSON.stringify`, template strings and `postMessage` cannot carry.
//
// Deriving keys, sealing, and choosing inputs are not done here.

import { base64urlToBytes, bytesToBase64url } from './base64';
import { ConnectError } from './types';

/** The shortest PRF input connect sends to a passkey. */
export const PRF_MIN_INPUT_BYTES = 16;

const REDACTED = 'DexterPrfOutput';

/** PRF inputs the page supplies itself, as bytes. Each at least 16 bytes. */
export interface DexterPrfInputs {
  readonly first: Uint8Array;
  readonly second?: Uint8Array;
}

/**
 * Ask for the passkey's PRF output on a ceremony. Inline on `https://dexter.cash`
 * only: the hosted popup refuses it before any window opens.
 */
export interface DexterPrfRequest {
  /**
   * Receives the output in memory, once per passkey prompt that produced one,
   * after the call has accepted that prompt's answer. Not called when the
   * passkey or browser gave no output, or when nobody asked for one.
   */
  readonly onOutput: (output: DexterPrfOutput) => void;
  /**
   * Inputs fixed by the page instead of the server. A ceremony whose server
   * options also carry inputs is refused with `prf_input_conflict`.
   */
  readonly inputs?: DexterPrfInputs;
}

/**
 * A passkey's PRF output, held in memory. `first` and `second` return the
 * held bytes (the same array each time); `wipe()` zeroes them. The holder has
 * no serialisable fields: `JSON.stringify` drops it, its string form is the
 * fixed word `DexterPrfOutput`, and a structured clone (`postMessage`,
 * `structuredClone`, IndexedDB) copies none of its bytes.
 */
export class DexterPrfOutput {
  readonly #first: Uint8Array;
  readonly #second: Uint8Array | null;

  constructor(first: Uint8Array, second?: Uint8Array | null) {
    if (!(first instanceof Uint8Array) || first.length === 0 ||
        (second !== undefined && second !== null && (!(second instanceof Uint8Array) || second.length === 0))) {
      throw new ConnectError('prf_output_malformed');
    }
    this.#first = new Uint8Array(first);
    this.#second = second ? new Uint8Array(second) : null;
  }

  /** The output for `inputs.first` (or the server's `eval.first`). */
  get first(): Uint8Array { return this.#first; }

  /** The output for the second input, or `null` when only one was given. */
  get second(): Uint8Array | null { return this.#second; }

  /** Zero the held bytes, including arrays already read from `first` / `second`. */
  wipe(): void {
    this.#first.fill(0);
    this.#second?.fill(0);
  }

  toJSON(): undefined { return undefined; }
  toString(): string { return REDACTED; }
  [Symbol.toPrimitive](): string { return REDACTED; }
  get [Symbol.toStringTag](): string { return REDACTED; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return REDACTED; }
}

interface PrfValues { first: Uint8Array; second?: Uint8Array }

/** The `prf` extension input as the browser takes it. */
export interface PrfExtensionInputs {
  eval?: PrfValues;
  evalByCredential?: Record<string, PrfValues>;
}

/** The output, copied out of the credential. Internal: never leaves this package in this form. */
export interface PrfOutputBytes {
  readonly first: Uint8Array;
  readonly second: Uint8Array | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function malformed(detail: string): never {
  throw new ConnectError('prf_input_malformed', `PRF input refused: ${detail}`);
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) malformed(`unknown field ${where}.${key}`);
}

function canonicalBytes(value: unknown, where: string): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) malformed(`${where} is not base64url`);
  let bytes: Uint8Array;
  try { bytes = base64urlToBytes(value); } catch { malformed(`${where} is not base64url`); }
  if (bytesToBase64url(bytes) !== value) malformed(`${where} is not canonical base64url`);
  return bytes;
}

function serverValues(value: unknown, where: string): PrfValues {
  if (!record(value)) malformed(`${where} is not an object`);
  onlyKeys(value, ['first', 'second'], where);
  const first = canonicalBytes(value.first, `${where}.first`);
  if (first.length < PRF_MIN_INPUT_BYTES) malformed(`${where}.first is shorter than ${PRF_MIN_INPUT_BYTES} bytes`);
  if (value.second === undefined) return { first };
  const second = canonicalBytes(value.second, `${where}.second`);
  if (second.length < PRF_MIN_INPUT_BYTES) malformed(`${where}.second is shorter than ${PRF_MIN_INPUT_BYTES} bytes`);
  return { first, second };
}

function callerValues(value: unknown): PrfValues {
  if (!record(value)) malformed('inputs is not an object');
  onlyKeys(value, ['first', 'second'], 'inputs');
  const { first, second } = value;
  if (!(first instanceof Uint8Array) || first.length < PRF_MIN_INPUT_BYTES) {
    malformed(`inputs.first must be at least ${PRF_MIN_INPUT_BYTES} bytes`);
  }
  if (second === undefined) return { first: new Uint8Array(first) };
  if (!(second instanceof Uint8Array) || second.length < PRF_MIN_INPUT_BYTES) {
    malformed(`inputs.second must be at least ${PRF_MIN_INPUT_BYTES} bytes`);
  }
  // Copies: the page changing its arrays after the call can't change what the passkey evaluates.
  return { first: new Uint8Array(first), second: new Uint8Array(second) };
}

/**
 * Check the page's `prf` argument and copy its inputs. Call before anything
 * else in the ceremony, so a malformed request fails before any prompt.
 */
export function checkPrfRequest(request: unknown): DexterPrfRequest | undefined {
  if (request === undefined) return undefined;
  if (!record(request) || typeof request.onOutput !== 'function') {
    throw new ConnectError('prf_request_malformed', 'prf needs an onOutput function');
  }
  onlyKeys(request, ['onOutput', 'inputs'], 'prf');
  const onOutput = request.onOutput as DexterPrfRequest['onOutput'];
  return Object.freeze(request.inputs === undefined
    ? { onOutput }
    : { onOutput, inputs: Object.freeze(callerValues(request.inputs)) });
}

/**
 * Refuse a PRF request on a transport that crosses a window boundary. The
 * hosted popup may serve a third-party opener; a PRF output must never reach one.
 */
export function refusePrfOverPopup(request: DexterPrfRequest | undefined): void {
  if (request !== undefined) {
    throw new ConnectError('prf_requires_first_party',
      'PRF output is delivered only inline on https://dexter.cash, never through the hosted popup');
  }
}

/**
 * The `prf` extension input for one ceremony, as bytes.
 *
 * `server` is the `prf` member of the server's JSON `extensions` (WebAuthn
 * JSON field names, base64url). `caller` is the page's checked request.
 * `allowedCredentialIds` is the ceremony's allow-list: `evalByCredential` may
 * name only those. Returns `undefined` when neither side mentions PRF. A bare
 * `prf: {}` from the server passes through unchanged.
 */
export function prfExtensionInputs(server: unknown, caller: DexterPrfRequest | undefined, ceremony: {
  readonly kind: 'create' | 'get';
  readonly allowedCredentialIds?: readonly string[];
}): PrfExtensionInputs | undefined {
  let fromServer: PrfExtensionInputs | undefined;
  if (server !== undefined) {
    if (!record(server)) malformed('extensions.prf is not an object');
    onlyKeys(server, ['eval', 'evalByCredential'], 'extensions.prf');
    fromServer = {};
    if (server.eval !== undefined) fromServer.eval = serverValues(server.eval, 'extensions.prf.eval');
    if (server.evalByCredential !== undefined) {
      if (!record(server.evalByCredential)) malformed('extensions.prf.evalByCredential is not an object');
      const byCredential: Record<string, PrfValues> = {};
      for (const [id, values] of Object.entries(server.evalByCredential)) {
        canonicalBytes(id, 'an evalByCredential credential id');
        if (ceremony.kind === 'create' || !ceremony.allowedCredentialIds?.includes(id)) {
          malformed('evalByCredential names a credential this ceremony does not allow');
        }
        byCredential[id] = serverValues(values, `extensions.prf.evalByCredential.${id}`);
      }
      fromServer.evalByCredential = byCredential;
    }
  }
  const serverHasInputs = fromServer !== undefined &&
    (fromServer.eval !== undefined || Object.keys(fromServer.evalByCredential ?? {}).length > 0);
  if (caller?.inputs !== undefined) {
    if (serverHasInputs) {
      throw new ConnectError('prf_input_conflict',
        'the server and the page both supplied PRF inputs; connect does not merge them');
    }
    return { ...fromServer, eval: { ...caller.inputs } };
  }
  return fromServer;
}

/**
 * Put the converted `prf` input into a ceremony's options. Without one, the
 * options are returned as they were (the same object).
 */
export function withPrfExtension<T extends { extensions?: unknown }>(options: T, prf: PrfExtensionInputs | undefined): T {
  if (prf === undefined) return options;
  const extensions = record(options.extensions) ? options.extensions : {};
  return { ...options, extensions: { ...extensions, prf } };
}

/** The `prf` member of a server's JSON options, if its `extensions` is an object. */
export function serverPrf(options: Record<string, unknown>): unknown {
  return record(options.extensions) ? options.extensions.prf : undefined;
}

function outputBytes(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  if (typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)) {
    try {
      const bytes = base64urlToBytes(value);
      if (bytesToBase64url(bytes) === value) return bytes;
    } catch { /* not base64url: no output */ }
  }
  return null;
}

function scrub(value: unknown): void {
  try {
    if (value instanceof ArrayBuffer) new Uint8Array(value).fill(0);
    else if (ArrayBuffer.isView(value)) new Uint8Array(value.buffer, value.byteOffset, value.byteLength).fill(0);
  } catch { /* a detached or read-only buffer: nothing left to zero */ }
}

/**
 * Take the PRF output out of a WebAuthn credential before anything serialises
 * it. Reads `clientExtensionResults.prf.results.{first,second}` as an
 * ArrayBuffer, a typed array or base64url text (the form
 * `PublicKeyCredential.toJSON()` gives), copies the bytes, zeroes the browser's
 * buffers, and replaces `clientExtensionResults` with a copy that has no
 * `results`. `prf.enabled` stays. Runs on every ceremony, asked or not.
 */
export function takePrfOutput(credential: unknown): PrfOutputBytes | null {
  if (!record(credential)) return null;
  const extensions = credential.clientExtensionResults;
  if (!record(extensions) || !record(extensions.prf) || !('results' in extensions.prf)) return null;
  const prf = extensions.prf;
  const results = prf.results;
  let first: Uint8Array | null = null;
  let second: Uint8Array | null = null;
  if (record(results)) {
    first = outputBytes(results.first);
    second = results.second === undefined ? null : outputBytes(results.second);
    scrub(results.first);
    scrub(results.second);
  }
  const { results: _removed, ...prfRest } = prf;
  try {
    credential.clientExtensionResults = { ...extensions, prf: prfRest };
  } catch {
    first?.fill(0); second?.fill(0);
    throw new ConnectError('prf_output_unremovable');
  }
  try { delete prf.results; } catch { /* the replacement above is what goes on */ }
  const sent = credential.clientExtensionResults;
  if (!record(sent) || !record(sent.prf) || 'results' in sent.prf) {
    first?.fill(0); second?.fill(0);
    throw new ConnectError('prf_output_unremovable');
  }
  if (!first || first.length === 0) {
    second?.fill(0);
    return null;
  }
  return { first, second: second && second.length > 0 ? second : null };
}

/** Zero an output that will not be delivered. */
export function wipePrfOutput(output: PrfOutputBytes | null): void {
  output?.first.fill(0);
  output?.second?.fill(0);
}

/** Hand the output to the page that asked for it, in a holder; otherwise zero it. */
export function deliverPrfOutput(output: PrfOutputBytes | null, request: DexterPrfRequest | undefined): void {
  if (!output) return;
  if (!request) { wipePrfOutput(output); return; }
  let holder: DexterPrfOutput;
  try { holder = new DexterPrfOutput(output.first, output.second); }
  finally { wipePrfOutput(output); }
  request.onOutput(holder);
}
