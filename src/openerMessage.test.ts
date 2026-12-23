import { describe, expect, it } from 'vitest';
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage,
} from '@solana/web3.js';

import { base58Decode, base58Encode, isAddress } from './base58';
import { COMPUTE_BUDGET_PROGRAM_ADDRESS, SECP256R1_PROGRAM_ADDRESS, checkOpenerMessage } from './openerMessage';
import { compileV1 } from './__tests__/v1Message';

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
      new TransactionInstruction({ programId: ComputeBudgetProgram.programId, data: Buffer.from([2]), keys: [{ pubkey: opener, isSigner: true, isWritable: false }, { pubkey: tab, isSigner: false, isWritable: false }] })]), /nothing but Solana's native programs/],
    ['an address lookup table', () => v0([accept()], [new AddressLookupTableAccount({ key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [tab] } })]), /legacy/],
  ])('refuses %s', (_label, build, reason) => {
    expect(() => checkOpenerMessage(build(), expect_)).toThrow(expect.objectContaining({ code: 'opener_message_refused', message: expect.stringMatching(reason) }));
  });

  it('refuses truncated, padded, unknown-version and empty messages, and an opener that is the fee payer', () => {
    const good = legacy([accept()]);
    for (const bad of [good.subarray(0, good.length - 1), new Uint8Array([...good, 0]), new Uint8Array([0x82, ...good.subarray(0)]), new Uint8Array(0)]) {
      expect(() => checkOpenerMessage(bad, expect_)).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
    }
    expect(() => checkOpenerMessage(good, { ...expect_, opener: expect_.feePayer })).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
    expect(() => checkOpenerMessage(good, { ...expect_, tabId: 'not-an-address' })).toThrow(expect.objectContaining({ code: 'opener_message_refused' }));
  });
});

describe('a version 1 opening (SIMD-0385), as the SDK compiles it', () => {
  // Laid out byte by byte from solana-message 4.4.1, src/versions/v1/message.rs (`SchemaWrite for Message`), for the
  // opening above: the fee payer, this device's key (read-only signer), the Tab, ClaimsCore.
  const literal = () => Uint8Array.from([
    0x81, // V1_PREFIX
    2, 1, 1, // header: two signatures (the fee payer; the opener, read-only), one read-only unsigned (the program)
    0b1100, 0, 0, 0, // config mask: a compute unit limit and a loaded-accounts data limit
    ...new Uint8Array(32).fill(7), // lifetime
    1, 4, // one instruction, four addresses
    ...feePayer.toBytes(), ...opener.toBytes(), ...tab.toBytes(), ...claimsCore.toBytes(),
    0x80, 0x1a, 0x06, 0x00, // compute unit limit 400,000
    0x00, 0x00, 0x00, 0x04, // loaded-accounts data limit 64 MiB
    3, 2, 4, 0, // the instruction's header: program 3, two accounts, four data bytes
    1, 2, 1, 2, 3, 4, // its accounts (the opener, the Tab) and its data
  ]);
  const config = { computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 };
  const edited = (at: number, value: number) => { const bytes = literal(); bytes[at] = value; return bytes; };

  it('decodes the layout byte for byte, and the test encoder writes exactly that layout', () => {
    expect(checkOpenerMessage(literal(), expect_)).toEqual({
      version: 1, feePayer: feePayer.toBase58(), signers: [feePayer.toBase58(), opener.toBase58()], programs: [CLAIMS_CORE_PROGRAM_ADDRESS],
    });
    expect(compileV1(feePayer, [accept()], config)).toEqual(literal());
  });

  it('accepts an issuer-form opening past the legacy size: the passkey proof\'s secp256r1 check, the registry, the opening', () => {
    const registry = Keypair.generate().publicKey;
    const proof = new TransactionInstruction({ programId: new PublicKey(SECP256R1_PROGRAM_ADDRESS), keys: [], data: Buffer.alloc(182, 1) });
    const consent = new TransactionInstruction({ programId: registry, data: Buffer.alloc(300, 2), keys: [{ pubkey: tab, isSigner: false, isWritable: false }] });
    const opening = new TransactionInstruction({ programId: claimsCore, data: Buffer.alloc(1800, 3), keys: [
      { pubkey: opener, isSigner: true, isWritable: false }, { pubkey: tab, isSigner: false, isWritable: true }] });
    const message = compileV1(feePayer, [proof, consent, opening]);
    expect(message.length).toBeGreaterThan(1232);
    const programs = [CLAIMS_CORE_PROGRAM_ADDRESS, registry.toBase58(), SECP256R1_PROGRAM_ADDRESS];
    expect(checkOpenerMessage(message, { ...expect_, programs })).toMatchObject({ version: 1, programs: [SECP256R1_PROGRAM_ADDRESS, registry.toBase58(), CLAIMS_CORE_PROGRAM_ADDRESS] });
    // The proof's program is checked like any other: a message calling one the step did not state is refused.
    expect(() => checkOpenerMessage(message, { ...expect_, programs: [CLAIMS_CORE_PROGRAM_ADDRESS, registry.toBase58()] }))
      .toThrow(expect.objectContaining({ message: expect.stringMatching(/outside the stated programs/) }));
    // Every config field the mask can name is read past: a priority fee, a heap frame.
    expect(checkOpenerMessage(compileV1(feePayer, [accept()], { ...config, priorityFee: 5000n, heapSize: 64 * 1024 }), expect_)).toMatchObject({ version: 1 });
  });

  it.each<[string, () => Uint8Array, RegExp]>([
    ['a config field this check does not know', () => edited(4, 0b101100), /does not know/],
    ['half a priority fee', () => edited(4, 0b1101), /malformed config/],
    ['a heap frame that is not a whole number of KiB', () => compileV1(feePayer, [accept()], { ...config, heapSize: 40_000 }), /malformed config/],
    ['more than 64 addresses', () => edited(41, 65), /limits/],
    ['the fee payer called as a program', () => edited(178, 0), /fee payer is called/],
    ['an account listed twice', () => { const bytes = literal(); bytes.set(opener.toBytes(), 106); return bytes; }, /listed twice/],
    ['this device not a required signer', () => { const bytes = literal(); bytes[1] = 1; bytes[2] = 0; return bytes; }, /required signer/],
    ['a byte after the message', () => Uint8Array.from([...literal(), 0]), /bytes follow/],
    ['a message cut short', () => literal().subarray(0, 180), /ends early/],
  ])('refuses %s', (_label, build, reason) => {
    expect(() => checkOpenerMessage(build(), expect_)).toThrow(expect.objectContaining({ code: 'opener_message_refused', message: expect.stringMatching(reason) }));
  });
});
