// @dexterai/connect: what the opener key checks before it signs a Tab opening.
//
// The API sends the opening as Solana transaction message bytes (a legacy
// message, contract 5.5). Before this device's opener key signs them, connect
// decodes the message far enough to refuse anything that is plainly not this
// Tab's opening: the stated fee payer first, the opener a required signer and
// not the first account, only the stated programs invoked (each one a program
// of the SDK build the page ships, or compute budget), the Tab's address among
// the accounts, no versioned message and so no address lookup tables.
//
// TODO(kit in the page): check the ClaimsCore instruction itself (that it is
// accept_running_tab with exactly the prepared terms) once @dexterai/account's
// decoder loads in the page. Until then, a wrong message is limited by the
// permission's bounds on chain: one opener, this seller only, the cap, the expiry.

import { base58Decode, base58Encode } from './base58';
import { ConnectError } from './types';

/** Solana's compute budget program: native, the one program allowed beside the SDK's own. */
export const COMPUTE_BUDGET_PROGRAM_ADDRESS = 'ComputeBudget111111111111111111111111111111';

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
  readonly version: 'legacy';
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

/** Decode a legacy or v0 Solana transaction message and check it against what this Tab's opening must be. */
export function checkOpenerMessage(message: Uint8Array, expect: OpenerMessageExpectation): DecodedOpenerMessage {
  if (!(message instanceof Uint8Array) || message.length === 0 || message.length > 4096) refused('no message bytes');
  for (const value of [expect.feePayer, expect.opener, expect.tabId, ...expect.programs]) {
    if (base58Decode(value)?.length !== 32) refused('the expected accounts are not addresses');
  }
  if (expect.programs.length === 0) refused('no programs are stated');
  if (expect.opener === expect.feePayer) refused('the opener cannot be the fee payer');
  const read = new Reader(message);
  const version = 'legacy' as const;
  // A versioned message (v0 even without tables) is refused: the opening is a legacy message.
  if (message[0] & 0x80) refused('it is not a legacy message');
  const requiredSignatures = read.byte();
  const readonlySigned = read.byte();
  const readonlyUnsigned = read.byte();
  const keyCount = read.compact();
  if (keyCount === 0 || requiredSignatures === 0 || requiredSignatures > keyCount ||
      readonlySigned >= requiredSignatures || readonlyUnsigned > keyCount - requiredSignatures) refused('a malformed header');
  const keys: string[] = [];
  for (let i = 0; i < keyCount; i += 1) keys.push(base58Encode(read.take(32)));
  read.take(32); // recent blockhash or nonce
  const instructionCount = read.compact();
  if (instructionCount === 0) refused('no instructions');
  const programIndexes: number[] = [];
  let highestAccount = -1;
  for (let i = 0; i < instructionCount; i += 1) {
    programIndexes.push(read.byte());
    for (const index of read.take(read.compact())) highestAccount = Math.max(highestAccount, index);
    read.take(read.compact()); // instruction data: checked by the kit later (see the TODO above)
  }
  if (read.offset !== message.length) refused('bytes follow the message');
  if (programIndexes.some(index => index >= keyCount)) refused('an instruction names a missing program');
  if (highestAccount >= keyCount) refused('an instruction names a missing account');
  const programs = programIndexes.map(index => keys[index]);

  const signers = keys.slice(0, requiredSignatures);
  if (keys[0] !== expect.feePayer) refused('the first account is not the stated fee payer');
  const openerIndex = keys.indexOf(expect.opener);
  if (openerIndex < 0 || openerIndex >= requiredSignatures) refused('this device\'s opener is not a required signer');
  if (!keys.includes(expect.tabId)) refused('the Tab\'s address is not in the message');
  if (programs.some(program => !expect.programs.includes(program))) refused('it invokes a program outside the stated programs');
  if (!programs.some(program => program !== COMPUTE_BUDGET_PROGRAM_ADDRESS)) refused('it invokes nothing but compute budget');
  return Object.freeze({ version, feePayer: keys[0], signers: Object.freeze(signers), programs: Object.freeze(programs) });
}
