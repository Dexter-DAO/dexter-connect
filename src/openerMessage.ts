// @dexterai/connect: what the opener key checks before it signs a Tab opening.
//
// The API sends the opening as Solana transaction message bytes. Before this
// device's opener key signs them, connect decodes the message far enough to
// refuse anything that is plainly not this Tab's opening: Dexter's fee payer
// first, the opener a required signer, only ClaimsCore (plus compute budget)
// invoked, the Tab's address among the accounts, no address lookup tables.
//
// TODO(kit in the page): check the ClaimsCore instruction itself (that it is
// accept_running_tab with exactly the prepared terms) once @dexterai/account's
// decoder loads in the page. Until then, a wrong message is limited by the
// permission's bounds on chain: one opener, this seller only, the cap, the expiry.

import { base58Decode, base58Encode } from './base58';
import { ConnectError } from './types';

/** ClaimsCore's program address (`declare_id!`, dexter-account programs/claims-core/src/lib.rs). */
export const CLAIMS_CORE_PROGRAM_ADDRESS = 'DEXcor9xYbiaSyvdEjKprMZuJFwe3MdgwW5kVzUiHdtu';
export const COMPUTE_BUDGET_PROGRAM_ADDRESS = 'ComputeBudget111111111111111111111111111111';

export interface OpenerMessageExpectation {
  /** Dexter's fee payer: the message's first account. */
  readonly feePayer: string;
  /** This device's opener key address: a required signer, not the fee payer. */
  readonly opener: string;
  /** The Tab's address, known at preparation. */
  readonly tabId: string;
}

/** What the decode found, for tests and for the step view. */
export interface DecodedOpenerMessage {
  readonly version: 'legacy' | 0;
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
  for (const value of [expect.feePayer, expect.opener, expect.tabId]) {
    if (base58Decode(value)?.length !== 32) refused('the expected accounts are not addresses');
  }
  if (expect.opener === expect.feePayer) refused('the opener cannot be the fee payer');
  const read = new Reader(message);
  let version: 'legacy' | 0 = 'legacy';
  if (message[0] & 0x80) {
    if ((read.byte() & 0x7f) !== 0) refused('an unknown message version');
    version = 0;
  }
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
  // Refused before the index checks: accounts loaded from a table would be invisible to them.
  if (version === 0 && read.compact() !== 0) refused('address lookup tables hide accounts from this check');
  if (read.offset !== message.length) refused('bytes follow the message');
  if (programIndexes.some(index => index >= keyCount)) refused('an instruction names a missing program');
  if (highestAccount >= keyCount) refused('an instruction names a missing account');
  const programs = programIndexes.map(index => keys[index]);

  const signers = keys.slice(0, requiredSignatures);
  if (keys[0] !== expect.feePayer) refused('the fee payer is not Dexter\'s');
  const openerIndex = keys.indexOf(expect.opener);
  if (openerIndex < 0 || openerIndex >= requiredSignatures) refused('this device\'s opener is not a required signer');
  if (!keys.includes(expect.tabId)) refused('the Tab\'s address is not in the message');
  if (programs.some(program => program !== CLAIMS_CORE_PROGRAM_ADDRESS && program !== COMPUTE_BUDGET_PROGRAM_ADDRESS)) {
    refused('it invokes a program other than ClaimsCore');
  }
  if (!programs.includes(CLAIMS_CORE_PROGRAM_ADDRESS)) refused('it does not invoke ClaimsCore');
  return Object.freeze({ version, feePayer: keys[0], signers: Object.freeze(signers), programs: Object.freeze(programs) });
}
