// @dexterai/connect: the WebAuthn `prf` extension, carried to the browser and back.
//
// Dexter can seal a person's details in their own browser under a key that
// comes from their passkey's PRF output. Connect's part is narrow, and every
// passkey ceremony uses these functions for it, so there is one copy:
//
// - The page is the only source of PRF inputs, as bytes. A PRF input in a
//   server's options is never evaluated: `extensions.prf` is stripped before
//   the ceremony (creation keeps a bare `prf: {}`, which only switches PRF on).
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
 * Ask the passkey to evaluate its PRF on the page's own inputs in this
 * ceremony. Without it, no ceremony asks for PRF output. Inline on
 * `https://dexter.cash` only: the hosted popup refuses it before any window
 * opens.
 */
export interface DexterPrfRequest {
  /** The inputs to evaluate, as bytes. The only PRF inputs connect sends. */
  readonly inputs: DexterPrfInputs;
  /**
   * Receives the output in memory, once per passkey prompt that produced one,
   * after the call has accepted that prompt's answer. Not called when the
   * passkey or browser gave no output.
   */
  readonly onOutput: (output: DexterPrfOutput) => void;
}

/**
 * A passkey's PRF output, held in memory. `first` and `second` return the
 * held bytes (the same array each time); `wipe()` zeroes them, and after it
 * every getter throws `prf_output_wiped`. Wipe it as soon as the key is
 * derived, on a throw too. The holder has no serialisable fields:
 * `JSON.stringify` drops it, its string form is the fixed word
 * `DexterPrfOutput`, and a structured clone (`postMessage`,
 * `structuredClone`, IndexedDB) copies none of its bytes.
 */
export class DexterPrfOutput {
  readonly #first: Uint8Array;
  readonly #second: Uint8Array | null;
  #wiped = false;

  constructor(first: Uint8Array, second?: Uint8Array | null) {
    if (!(first instanceof Uint8Array) || first.length === 0 ||
        (second !== undefined && second !== null && (!(second instanceof Uint8Array) || second.length === 0))) {
      throw new ConnectError('prf_output_malformed');
    }
    this.#first = new Uint8Array(first);
    this.#second = second ? new Uint8Array(second) : null;
  }

  /** The output for `inputs.first`. Throws `prf_output_wiped` after `wipe()`. */
  get first(): Uint8Array { this.#live(); return this.#first; }

  /** The output for `inputs.second`, or `null` when only one was given. Throws `prf_output_wiped` after `wipe()`. */
  get second(): Uint8Array | null { this.#live(); return this.#second; }

  /** Whether `wipe()` has run. */
  get wiped(): boolean { return this.#wiped; }

  /** Zero the held bytes, including arrays already read from `first` / `second`. Safe to call more than once. */
  wipe(): void {
    this.#first.fill(0);
    this.#second?.fill(0);
    this.#wiped = true;
  }

  #live(): void {
    if (this.#wiped) throw new ConnectError('prf_output_wiped', 'This PRF output was wiped');
  }

  toJSON(): undefined { return undefined; }
  toString(): string { return REDACTED; }
  [Symbol.toPrimitive](): string { return REDACTED; }
  get [Symbol.toStringTag](): string { return REDACTED; }
  [Symbol.for('nodejs.util.inspect.custom')](): string { return REDACTED; }
}

interface PrfValues { first: Uint8Array; second?: Uint8Array }

/** The `prf` extension input as the browser takes it: the page's inputs, as bytes. */
export interface PrfExtensionInputs {
  eval: PrfValues;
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
  if (!record(request) || typeof request.onOutput !== 'function' || request.inputs === undefined) {
    throw new ConnectError('prf_request_malformed', 'prf needs inputs (bytes) and an onOutput function');
  }
  onlyKeys(request, ['onOutput', 'inputs'], 'prf');
  return Object.freeze({
    onOutput: request.onOutput as DexterPrfRequest['onOutput'],
    inputs: Object.freeze(callerValues(request.inputs)),
  });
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
 * The options to hand the browser for one ceremony, with the `prf` extension
 * decided here and nowhere else:
 *
 * - A PRF input in the server's options is never evaluated. At sign-in and
 *   approvals the server's `extensions.prf` is removed; at creation it becomes
 *   a bare `prf: {}`, which only switches PRF on for the new passkey. A
 *   malformed one is removed the same way, without an error.
 * - The page's checked request, when given, supplies the only inputs:
 *   `prf: { eval: inputs }`.
 * - With neither, the options are returned as they were (the same object).
 */
export function ceremonyOptions<T extends object>(options: T, request: DexterPrfRequest | undefined,
  kind: 'create' | 'get'): T {
  const current = (options as { extensions?: unknown }).extensions;
  const serverPrf = record(current) && 'prf' in current;
  if (!serverPrf && request === undefined) return options;
  if (serverPrf && request === undefined && kind === 'create' && record(current.prf) && Object.keys(current.prf).length === 0) {
    return options;
  }
  const { prf: _ignored, ...rest } = record(current) ? current : {};
  const prf = request !== undefined ? { eval: { ...request.inputs } } : kind === 'create' ? {} : undefined;
  return { ...options, extensions: { ...rest, ...(prf === undefined ? {} : { prf }) } };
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
