// A test-only encoder for Solana's version 1 transaction message (SIMD-0385), written from solana-message 4.4.1,
// src/versions/v1/message.rs (`SchemaWrite for Message`, `V1_PREFIX`) and config.rs (`TransactionConfigMask`). The
// web3.js in connect's dev dependencies has no v1 encoder: it compiles the header, the account order and the
// instructions (as a legacy message, never serialized, so its 1,232-byte limit does not apply), and this lays them
// out as v1: the prefix, the header, the config mask, the lifetime, the two counts, the addresses, the config values,
// the instruction headers, then each instruction's accounts and data.
import { PublicKey, TransactionMessage, type TransactionInstruction } from '@solana/web3.js';

import { base58Decode } from '../base58';

export interface V1Config {
  readonly priorityFee?: bigint;
  readonly computeUnitLimit?: number;
  readonly loadedAccountsDataSizeLimit?: number;
  readonly heapSize?: number;
}

const u16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const u32 = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
const u64 = (value: bigint) => Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));

/** The SDK's usual v1 config: a compute limit and a loaded-accounts limit, as every v1 transaction must name one. */
export const SDK_CONFIG: V1Config = { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 };

export function compileV1(payer: PublicKey, instructions: TransactionInstruction[], config: V1Config = SDK_CONFIG,
  blockhash = new PublicKey(new Uint8Array(32).fill(7)).toBase58()): Uint8Array {
  const compiled = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToLegacyMessage();
  const { numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts } = compiled.header;
  const mask = (config.priorityFee !== undefined ? 0b11 : 0) | (config.computeUnitLimit !== undefined ? 0b100 : 0)
    | (config.loadedAccountsDataSizeLimit !== undefined ? 0b1000 : 0) | (config.heapSize !== undefined ? 0b10000 : 0);
  const out: number[] = [0x81, numRequiredSignatures, numReadonlySignedAccounts, numReadonlyUnsignedAccounts, ...u32(mask)];
  out.push(...base58Decode(compiled.recentBlockhash)!);
  out.push(compiled.compiledInstructions.length, compiled.staticAccountKeys.length);
  for (const key of compiled.staticAccountKeys) out.push(...key.toBytes());
  if (config.priorityFee !== undefined) out.push(...u64(config.priorityFee));
  if (config.computeUnitLimit !== undefined) out.push(...u32(config.computeUnitLimit));
  if (config.loadedAccountsDataSizeLimit !== undefined) out.push(...u32(config.loadedAccountsDataSizeLimit));
  if (config.heapSize !== undefined) out.push(...u32(config.heapSize));
  for (const ix of compiled.compiledInstructions) out.push(ix.programIdIndex, ix.accountKeyIndexes.length, ...u16(ix.data.length));
  for (const ix of compiled.compiledInstructions) out.push(...ix.accountKeyIndexes, ...ix.data);
  return Uint8Array.from(out);
}
