// A passkey that Dexter knows, or doesn't, and that can't sign in to a Dexter Account: what the refusal says, and what an old
// Wallet holds, read from the chain. The words for both refusals are here and nowhere else; every sign-in screen uses
// DexterRefusedPasskey (or `refusedPasskeyMessage` where there is room for one line).

import { base58Decode } from './base58';
import { ConnectError } from './types';
import { samePasskey } from './otherPasskey';
import { listWallets } from './walletStore';

/**
 * The API's refusals of a sign-in passkey that isn't a Dexter Account's, as connect's ConnectError codes: an old Wallet's
 * passkey, answered only after its key was proven (409), and one Dexter doesn't know at all (404).
 */
export const NOT_A_DEXTER_ACCOUNT_CODES: readonly string[] = Object.freeze(['account_identity_wallet_passkey', 'credential_unknown']);

export type RefusedPasskey =
  /** An old Wallet's passkey. `address`: the Wallet's Solana address, null when neither Dexter nor this browser can name it. */
  | { readonly kind: 'wallet'; readonly address: string | null }
  | { readonly kind: 'unknown' };

const solanaAddress = (value: unknown): string | null =>
  typeof value === 'string' && base58Decode(value)?.length === 32 ? value : null;

/** The refusal an error carries, or null for any other failure (a closed prompt, an unreachable Dexter, …). */
export function refusedPasskey(cause: unknown): RefusedPasskey | null {
  const code = (cause as { code?: unknown } | null)?.code;
  if (code === 'credential_unknown') return { kind: 'unknown' };
  if (code !== 'account_identity_wallet_passkey') return null;
  const details = (cause as { details?: Readonly<Record<string, unknown>> }).details;
  const wallet = details?.wallet as { address?: unknown } | null | undefined;
  // Dexter's own answer first. Without it, the address this browser saved when that same passkey used the Wallet here.
  const credentialId = details?.credentialId;
  const saved = typeof credentialId === 'string'
    ? listWallets().find(row => row.credentialId !== undefined && samePasskey(row.credentialId, credentialId)) : undefined;
  return { kind: 'wallet', address: solanaAddress(wallet?.address) ?? solanaAddress(saved?.receiveAddress) };
}

const NOT_AN_ACCOUNT_LINE = 'This passkey isn’t a Dexter Account passkey. Choose your Dexter Account passkey, or make a Dexter Account.';
/** One line for a refusal, where a screen has no room for DexterRefusedPasskey. Null for any other failure. */
export function refusedPasskeyMessage(cause: unknown): string | null {
  const refusal = refusedPasskey(cause);
  return refusal === null ? null : refusal.kind === 'unknown' ? NOT_AN_ACCOUNT_LINE
    : 'This passkey is from your Dexter Wallet, and a Wallet passkey can’t sign in to a Dexter Account.';
}

export interface WalletHolding { readonly mint: string | null; readonly symbol: string | null; readonly amount: bigint; readonly decimals: number }

const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'] as const;
/** Tokens named on sight; any other is counted, never given a name it only claims for itself. */
const KNOWN: Readonly<Record<string, string>> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
};

/**
 * What a Solana address holds, read from the chain now: SOL, then every token account of both token programs with something
 * in it, added up by token. It throws when any of the three reads fails, so a page never shows a part as the whole, and never
 * says "nothing" about an address it could not read.
 */
export async function readWalletHoldings(address: string, options: { rpcUrl?: string; signal?: AbortSignal } = {}): Promise<WalletHolding[]> {
  const read = async (id: number, method: string, params: unknown[]) => {
    const response = await fetch(options.rpcUrl ?? 'https://rpc.dexter.cash', { method: 'POST', headers: { 'content-type': 'application/json' },
      credentials: 'omit', cache: 'no-store', signal: options.signal ?? AbortSignal.timeout(15_000),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    const body = await response.json() as { result?: { value?: unknown } };
    if (!response.ok || body.result === undefined || body.result.value === undefined) throw new ConnectError('wallet_holdings_unread');
    return body.result.value;
  };
  const [lamports, ...programs] = await Promise.all([read(1, 'getBalance', [address, { commitment: 'confirmed' }]),
    ...TOKEN_PROGRAMS.map((programId, index) => read(index + 2, 'getTokenAccountsByOwner',
      [address, { programId }, { encoding: 'jsonParsed', commitment: 'confirmed' }]))]);
  if (typeof lamports !== 'number' || !Number.isSafeInteger(lamports) || !programs.every(Array.isArray)) throw new ConnectError('wallet_holdings_unread');
  const tokens = new Map<string, WalletHolding>();
  for (const row of programs.flat() as Array<{ account?: { data?: { parsed?: { info?: { mint?: unknown; tokenAmount?: { amount?: unknown; decimals?: unknown } } } } } }>) {
    const info = row.account?.data?.parsed?.info, mint = info?.mint, amount = info?.tokenAmount?.amount, decimals = info?.tokenAmount?.decimals;
    if (typeof mint !== 'string' || typeof amount !== 'string' || !/^\d+$/.test(amount) || typeof decimals !== 'number') throw new ConnectError('wallet_holdings_unread');
    if (BigInt(amount) === 0n) continue;
    tokens.set(mint, { mint, symbol: KNOWN[mint] ?? null, amount: BigInt(amount) + (tokens.get(mint)?.amount ?? 0n), decimals });
  }
  const order = Object.values(KNOWN);
  const rank = (holding: WalletHolding) => holding.symbol === null ? order.length + 1 : order.indexOf(holding.symbol);
  const listed = [...tokens.values()].sort((a, b) => rank(a) - rank(b));
  const known = listed.filter(holding => holding.symbol !== null);
  return [...known, ...(lamports > 0 ? [{ mint: null, symbol: 'SOL', amount: BigInt(lamports), decimals: 9 }] : []), ...listed.slice(known.length)];
}

/** "1,240.50": every digit that isn't a trailing zero, at least two after the point, and never rounded up. */
export function holdingAmount({ amount, decimals }: Pick<WalletHolding, 'amount' | 'decimals'>): string {
  const unit = 10n ** BigInt(decimals), fraction = decimals === 0 ? '' : (amount % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${(amount / unit).toLocaleString('en-US')}${decimals === 0 ? '' : `.${fraction.padEnd(2, '0')}`}`;
}
