// @dexterai/connect: what the opener key checks before it signs a Tab opening.
//
// The API sends the opening as Solana transaction message bytes: a version 1
// message as the SDK compiles it (SIMD-0385, up to 4,096 bytes, no address
// lookup tables; contract 5.5); a legacy message is read the same way. Before
// this device's opener key signs them, connect decodes the message far enough
// to refuse anything that is plainly not this Tab's opening: the stated fee
// payer first, the opener a required signer and not the first account, only
// the stated programs invoked (each one a program of the SDK build the page
// ships, or one of Solana's two native programs an approval uses: compute
// budget and the secp256r1 signature check that carries a passkey's proof),
// the Tab's address among the accounts. A v0 message is refused: its lookup
// tables could load accounts this check cannot see.
//
// The v1 layout, from solana-message 4.4.1 (src/versions/v1/message.rs): the
// prefix 0x81; the header (required signatures, read-only signed, read-only
// unsigned); a u32 config mask (little-endian; bits 0-1 a priority fee, 2 a
// compute unit limit, 3 a loaded-accounts data limit, 4 a heap size; no other
// bit, and both priority fee bits or neither); the 32-byte lifetime; the
// instruction count (u8); the address count (u8); the addresses; the config
// values the mask names (u64, then u32s); one 4-byte header per instruction
// (program index u8, account count u8, data length u16 little-endian); then
// each instruction's account indexes and data. The signatures cover these
// bytes, prefix included.
//
// TODO(kit in the page): check the ClaimsCore instruction itself (that it is
// accept_running_tab with exactly the prepared terms) once @dexterai/account's
// decoder loads in the page. Until then, a wrong message is limited by the
// permission's bounds on chain: one opener, this seller only, the cap, the expiry.

import { base58Decode, base58Encode } from './base58';
import { ConnectError } from './types';

/** Solana's compute budget program: native, allowed beside the SDK's own. */
export const COMPUTE_BUDGET_PROGRAM_ADDRESS = 'ComputeBudget111111111111111111111111111111';
/** Solana's secp256r1 signature check (SIMD-0075): native, the instruction that carries a passkey approval's proof. */
export const SECP256R1_PROGRAM_ADDRESS = 'Secp256r1SigVerify1111111111111111111111111';
/** Solana's native programs an opening may call beside the SDK build's own: neither moves money or writes a record. */
export const NATIVE_OPENING_PROGRAMS: readonly string[] = Object.freeze([COMPUTE_BUDGET_PROGRAM_ADDRESS, SECP256R1_PROGRAM_ADDRESS]);

const V1_PREFIX = 0x81;
const V1_MAX = { addresses: 64, instructions: 64, signatures: 12 } as const;
/** The v1 config mask's known bits, and the bytes each value takes. */
const V1_PRIORITY_FEE = 0b11, V1_COMPUTE_UNITS = 0b100, V1_LOADED_DATA = 0b1000, V1_HEAP = 0b10000;
const V1_KNOWN_BITS = V1_PRIORITY_FEE | V1_COMPUTE_UNITS | V1_LOADED_DATA | V1_HEAP;

export interface OpenerMessageExpectation {
  /** The step's `feePayer`: the message's first account. */
  readonly feePayer: string;
  /** This device's opener key address: a required signer, not the fee payer. */
  readonly opener: string;
  /** The Tab's address, known at the quote. */
  readonly tabId: string;
  /** The step's `programs`, already checked against the SDK build's own addresses: the message may call only these. */
  readonly programs: readonly string[];
}

/** What the decode found, for tests and for the step view. */
export interface DecodedOpenerMessage {
  readonly version: 'legacy' | 1;
  readonly feePayer: string;
  readonly signers: readonly string[];
  readonly programs: readonly string[];
}

function refused(reason: string): never {
  throw new ConnectError('opener_message_refused', `The Tab opening was not signed: ${reason}`);
}

class Reader {
  offset = 0;
  constructor(readonly bytes: Uint8Array) {}
  byte(): number {
    if (this.offset >= this.bytes.length) refused('the message ends early');
    return this.bytes[this.offset++];
  }
  take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) refused('the message ends early');
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }
  u16(): number {
    const [low, high] = this.take(2);
    return low | (high << 8);
  }
  u32(): number {
    const [a, b, c, d] = this.take(4);
    return (a | (b << 8) | (c << 16) | (d << 24)) >>> 0;
  }
  /** Solana's compact-u16 (shortvec). */
  compact(): number {
    let value = 0;
    for (let shift = 0; shift <= 14; shift += 7) {
      const byte = this.byte();
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        if (shift > 0 && byte === 0) refused('a length is not in its shortest form');
        if (value > 0xffff) refused('a length is too large');
        return value;
      }
    }
    refused('a length is too large');
  }
}

interface Decoded {
  readonly requiredSignatures: number;
  readonly keys: readonly string[];
  readonly programIndexes: readonly number[];
  readonly highestAccount: number;
}

function header(read: Reader): [number, number, number] {
  return [read.byte(), read.byte(), read.byte()];
}

function checkHeader(keyCount: number, [requiredSignatures, readonlySigned, readonlyUnsigned]: [number, number, number]): void {
  if (keyCount === 0 || requiredSignatures === 0 || requiredSignatures > keyCount ||
      readonlySigned >= requiredSignatures || readonlyUnsigned > keyCount - requiredSignatures) refused('a malformed header');
}

/** A legacy message: compact-u16 counts, the instructions inline. */
function legacyMessage(read: Reader): Decoded {
  const head = header(read);
  const keyCount = read.compact();
  checkHeader(keyCount, head);
  const keys: string[] = [];
  for (let i = 0; i < keyCount; i += 1) keys.push(base58Encode(read.take(32)));
  read.take(32); // recent blockhash or nonce
  const instructionCount = read.compact();
  const programIndexes: number[] = [];
  let highestAccount = -1;
  for (let i = 0; i < instructionCount; i += 1) {
    programIndexes.push(read.byte());
    for (const index of read.take(read.compact())) highestAccount = Math.max(highestAccount, index);
    read.take(read.compact()); // instruction data: checked by the kit later (see the TODO above)
  }
  return { requiredSignatures: head[0], keys, programIndexes, highestAccount };
}

/** A version 1 message (after its prefix): fixed-width counts, the config values, then the instruction headers and payloads. */
function v1Message(read: Reader): Decoded {
  const head = header(read);
  const mask = read.u32();
  if ((mask & ~V1_KNOWN_BITS) !== 0) refused('the message\'s config names a field this check does not know');
  if ((mask & V1_PRIORITY_FEE) !== 0 && (mask & V1_PRIORITY_FEE) !== V1_PRIORITY_FEE) refused('a malformed config');
  read.take(32); // lifetime (recent blockhash)
  const instructionCount = read.byte();
  const keyCount = read.byte();
  checkHeader(keyCount, head);
  if (keyCount > V1_MAX.addresses || instructionCount > V1_MAX.instructions || head[0] > V1_MAX.signatures) refused('past a v1 message\'s limits');
  const keys: string[] = [];
  for (let i = 0; i < keyCount; i += 1) keys.push(base58Encode(read.take(32)));
  if (mask & V1_PRIORITY_FEE) read.take(8);
  if (mask & V1_COMPUTE_UNITS) read.take(4);
  if (mask & V1_LOADED_DATA) read.take(4);
  if (mask & V1_HEAP) {
    const heap = read.u32();
    if (heap % 1024 !== 0 || heap < 32 * 1024 || heap > 256 * 1024) refused('a malformed config');
  }
  const headers: Array<{ program: number; accounts: number; data: number }> = [];
  for (let i = 0; i < instructionCount; i += 1) headers.push({ program: read.byte(), accounts: read.byte(), data: read.u16() });
  let highestAccount = -1;
  for (const entry of headers) {
    for (const index of read.take(entry.accounts)) highestAccount = Math.max(highestAccount, index);
    read.take(entry.data); // instruction data: checked by the kit later (see the TODO above)
  }
  return { requiredSignatures: head[0], keys, programIndexes: headers.map(entry => entry.program), highestAccount };
}

/** Decode a legacy or version 1 Solana transaction message and check it against what this Tab's opening must be. */
export function checkOpenerMessage(message: Uint8Array, expect: OpenerMessageExpectation): DecodedOpenerMessage {
  if (!(message instanceof Uint8Array) || message.length === 0 || message.length > 4096) refused('no message bytes');
  for (const value of [expect.feePayer, expect.opener, expect.tabId, ...expect.programs]) {
    if (base58Decode(value)?.length !== 32) refused('the expected accounts are not addresses');
  }
  if (expect.programs.length === 0) refused('no programs are stated');
  if (expect.opener === expect.feePayer) refused('the opener cannot be the fee payer');
  const read = new Reader(message);
  // A v0 message (even without tables) and any later version are refused: the opening is v1, or legacy.
  const version = (message[0] & 0x80) === 0 ? 'legacy' as const : message[0] === V1_PREFIX ? 1 as const
    : refused('it is neither a version 1 nor a legacy message');
  if (version === 1) read.byte();
  const { requiredSignatures, keys, programIndexes, highestAccount } = version === 1 ? v1Message(read) : legacyMessage(read);
  const keyCount = keys.length;
  if (programIndexes.length === 0) refused('no instructions');
  if (read.offset !== message.length) refused('bytes follow the message');
  if (new Set(keys).size !== keyCount) refused('an account is listed twice');
  if (programIndexes.some(index => index >= keyCount)) refused('an instruction names a missing program');
  if (programIndexes.some(index => index === 0)) refused('the fee payer is called as a program');
  if (highestAccount >= keyCount) refused('an instruction names a missing account');
  const programs = programIndexes.map(index => keys[index]);

  const signers = keys.slice(0, requiredSignatures);
  if (keys[0] !== expect.feePayer) refused('the first account is not the stated fee payer');
  const openerIndex = keys.indexOf(expect.opener);
  if (openerIndex < 0 || openerIndex >= requiredSignatures) refused('this device\'s opener is not a required signer');
  if (!keys.includes(expect.tabId)) refused('the Tab\'s address is not in the message');
  if (programs.some(program => !expect.programs.includes(program))) refused('it invokes a program outside the stated programs');
  if (programs.every(program => NATIVE_OPENING_PROGRAMS.includes(program))) refused('it invokes nothing but Solana\'s native programs');
  return Object.freeze({ version, feePayer: keys[0], signers: Object.freeze(signers), programs: Object.freeze(programs) });
}
