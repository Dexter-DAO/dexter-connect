import { describe, expect, it } from 'vitest';
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage,
} from '@solana/web3.js';

import { base58Decode, base58Encode, isAddress } from './base58';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS, checkOpenerMessage } from './openerMessage';

// The SDK build's ClaimsCore (dexter-account declare_id!). connect itself pins no Dexter program: the page passes its SDK's.
const CLAIMS_CORE_PROGRAM_ADDRESS = 'DEXcor9xYbiaSyvdEjKprMZuJFwe3MdgwW5kVzUiHdtu';

const feePayer = Keypair.generate().publicKey;
const opener = Keypair.generate().publicKey;
const tab = Keypair.generate().publicKey;
const claimsCore = new PublicKey(CLAIMS_CORE_PROGRAM_ADDRESS);
const blockhash = Keypair.generate().publicKey.toBase58();
const expect_ = { feePayer: feePayer.toBase58(), opener: opener.toBase58(), tabId: tab.toBase58(),
  programs: [CLAIMS_CORE_PROGRAM_ADDRESS, COMPUTE_BUDGET_PROGRAM_ADDRESS] };

const accept = (signer = opener, tabKey = tab) => new TransactionInstruction({
  programId: claimsCore, data: Buffer.from([1, 2, 3, 4]),
  keys: [{ pubkey: signer, isSigner: true, isWritable: false }, { pubkey: tabKey, isSigner: false, isWritable: true }],
});
const legacy = (instructions: TransactionInstruction[], payer = feePayer) =>
  new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToLegacyMessage().serialize();
const v0 = (instructions: TransactionInstruction[], tables: AddressLookupTableAccount[] = []) =>
  new TransactionMessage({ payerKey: feePayer, recentBlockhash: blockhash, instructions }).compileToV0Message(tables).serialize();

describe('base58', () => {
  it('matches @solana/web3.js both ways and refuses non-canonical text', () => {
    for (let i = 0; i < 50; i += 1) {
      const key = Keypair.generate().publicKey;
      expect(base58Encode(key.toBytes())).toBe(key.toBase58());
      expect(base58Decode(key.toBase58())).toEqual(key.toBytes());
    }
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111');
    expect(base58Decode(SystemProgram.programId.toBase58())).toEqual(new Uint8Array(32));
    expect(isAddress(CLAIMS_CORE_PROGRAM_ADDRESS)).toBe(true);
    expect(isAddress(COMPUTE_BUDGET_PROGRAM_ADDRESS)).toBe(true);
    expect(base58Decode('0OIl')).toBeNull();
    expect(isAddress('1111')).toBe(false);
  });
});

describe('the opener checks the opening before it signs', () => {
  it('accepts a legacy opening: the stated fee payer first, the opener a signer, only the stated programs, the Tab present', () => {
    const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });
    expect(checkOpenerMessage(legacy([budget, accept()]), expect_)).toMatchObject({
      version: 'legacy', feePayer: feePayer.toBase58(), programs: [COMPUTE_BUDGET_PROGRAM_ADDRESS, CLAIMS_CORE_PROGRAM_ADDRESS],
      signers: [feePayer.toBase58(), opener.toBase58()],
    });
  });

  it('refuses a v0 message even with no lookup tables, and a program the step did not state', () => {
    expect(() => checkOpenerMessage(v0([accept()]), expect_)).toThrow(expect.objectContaining({ message: expect.stringMatching(/legacy/) }));
    expect(() => checkOpenerMessage(legacy([accept()]), { ...expect_, programs: [COMPUTE_BUDGET_PROGRAM_ADDRESS] }))
      .toThrow(expect.objectContaining({ message: expect.stringMatching(/outside the stated programs/) }));
    expect(() => checkOpenerMessage(legacy([accept()]), { ...expect_, programs: [] })).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
  });

  it.each([
    ['another fee payer', () => legacy([accept()], Keypair.generate().publicKey), /stated fee payer/],
    ['the opener not a signer', () => legacy([new TransactionInstruction({ programId: claimsCore, data: Buffer.from([1]),
      keys: [{ pubkey: opener, isSigner: false, isWritable: false }, { pubkey: tab, isSigner: false, isWritable: true }] })]), /required signer/],
    ['another Tab', () => legacy([accept(opener, Keypair.generate().publicKey)]), /Tab's address/],
    ['a transfer beside the opening', () => legacy([accept(), SystemProgram.transfer({ fromPubkey: opener, toPubkey: feePayer, lamports: 1 })]), /outside the stated programs/],
    ['nothing but compute budget', () => legacy([ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }),
      new TransactionInstruction({ programId: ComputeBudgetProgram.programId, data: Buffer.from([2]), keys: [{ pubkey: opener, isSigner: true, isWritable: false }, { pubkey: tab, isSigner: false, isWritable: false }] })]), /nothing but compute budget/],
    ['an address lookup table', () => v0([accept()], [new AddressLookupTableAccount({ key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [tab] } })]), /legacy/],
  ])('refuses %s', (_label, build, reason) => {
    expect(() => checkOpenerMessage(build(), expect_)).toThrow(expect.objectContaining({ code: 'opener_message_refused', message: expect.stringMatching(reason) }));
  });

  it('refuses truncated, padded, unknown-version and empty messages, and an opener that is the fee payer', () => {
    const good = legacy([accept()]);
    for (const bad of [good.subarray(0, good.length - 1), new Uint8Array([...good, 0]), new Uint8Array([0x81, ...good.subarray(0)]), new Uint8Array(0)]) {
      expect(() => checkOpenerMessage(bad, expect_)).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
    }
    expect(() => checkOpenerMessage(good, { ...expect_, opener: expect_.feePayer })).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
    expect(() => checkOpenerMessage(good, { ...expect_, tabId: 'not-an-address' })).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
  });
});
