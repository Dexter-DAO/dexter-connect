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
  /** An old Wallet's passkey. `address`: the Wallet's Solana address, null when neither Dexter nor this browser named it.
   * `userHandle`: the Wallet's, as the passkey carries it; with it the Wallet can be looked up. */
  | { readonly kind: 'wallet'; readonly address: string | null; readonly userHandle: string | null }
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
  const userHandle = details?.userHandle ?? saved?.handle;
  return { kind: 'wallet', address: solanaAddress(wallet?.address) ?? solanaAddress(saved?.receiveAddress),
    userHandle: typeof userHandle === 'string' && /^[A-Za-z0-9_-]{22}$/.test(userHandle) ? userHandle : null };
}

const NOT_AN_ACCOUNT_LINE = 'This passkey is not linked to a Dexter Account. Use another passkey or create a Dexter Account.';
/** One line for a refusal, where a screen has no room for DexterRefusedPasskey. Null for any other failure. */
export function refusedPasskeyMessage(cause: unknown): string | null {
  const refusal = refusedPasskey(cause);
  return refusal === null ? null : refusal.kind === 'unknown' ? NOT_AN_ACCOUNT_LINE
    : 'Dexter Wallet has been replaced by Dexter Account. Your current passkey belongs to Dexter Wallet.';
}

export interface WalletHolding { readonly mint: string | null; readonly symbol: string | null; readonly amount: bigint; readonly decimals: number }

const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'] as const;
/** Tokens named on sight; any other is counted, never given a name it only claims for itself. */
const KNOWN: Readonly<Record<string, string>> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
};

interface ChainRead { rpcUrl?: string; signal?: AbortSignal }

/**
 * A read that was refused or got lost is asked again, up to three times in about ten seconds, before anything is called unreadable:
 * a provider that turns one request away usually takes the next. Each try has eight seconds.
 */
const ASK_AGAIN_AFTER_MS = [1_000, 3_000, 6_000] as const;
async function patiently<T>(signal: AbortSignal | undefined, ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (let tried = 0; ; tried++) {
    const limit = AbortSignal.timeout(8_000);
    try { return await ask(signal ? AbortSignal.any([signal, limit]) : limit); }
    catch (cause) {
      const wait = ASK_AGAIN_AFTER_MS[tried];
      if (wait === undefined || signal?.aborted) throw cause;
      await new Promise(resolve => setTimeout(resolve, wait));
      if (signal?.aborted) throw cause;
    }
  }
}

const chainReader = (options: ChainRead) => (id: number, method: string, params: unknown[]): Promise<unknown> => patiently(options.signal, async signal => {
  const response = await fetch(options.rpcUrl ?? 'https://rpc.dexter.cash', { method: 'POST', headers: { 'content-type': 'application/json' },
    credentials: 'omit', cache: 'no-store', signal, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  const body = await response.json() as { result?: { value?: unknown } };
  if (!response.ok || body.result === undefined || body.result.value === undefined) throw new ConnectError('wallet_holdings_unread');
  return body.result.value;
});

/**
 * Whether a Dexter Wallet's owner can withdraw from it: the account at `swigAddress` exists on chain and holds a passkey role
 * with full rights. For showing a page only: the API checks the exact passkey again at every Send. It throws when the chain
 * can't be read, which says nothing about the Wallet.
 */
export async function readWalletWithdrawable(swigAddress: string, options: ChainRead = {}): Promise<boolean> {
  const account = await chainReader(options)(1, 'getAccountInfo', [swigAddress, { encoding: 'base64', commitment: 'confirmed' }]) as { data?: unknown } | null;
  if (account === null) return false;
  const data = Array.isArray(account.data) ? account.data[0] : null;
  if (typeof data !== 'string') throw new ConnectError('wallet_holdings_unread');
  return ownerPasskeyHasFullRights(Uint8Array.from(atob(data), char => char.charCodeAt(0)));
}

/**
 * The Wallet program's account: a 48-byte header (the number of roles as u16 at 34), then the roles: type u16, authority length
 * u16, actions u16, padding u16, id u32, end u32, the authority, then its actions: permission u16, length u16, end u32, data.
 * Type 5 is a passkey; permission 7 is every right.
 */
function ownerPasskeyHasFullRights(bytes: Uint8Array): boolean {
  if (bytes.length < 48 || bytes[0] !== 1) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let role = 0, at = 48; role < view.getUint16(34, true) && at + 16 <= bytes.length; role++) {
    const end = 48 + view.getUint32(at + 12, true), actions = at + 16 + view.getUint16(at + 2, true);
    if (end <= at || end > bytes.length) return false;
    if (view.getUint16(at, true) === 5) for (let action = actions; action + 8 <= end;) {
      if (view.getUint16(action, true) === 7) return true;
      const next = actions + view.getUint32(action + 4, true);
      if (next <= action) return false;
      action = next;
    }
    at = end;
  }
  return false;
}

export interface WalletAccounts {
  readonly swigAddress: string | null;
  readonly address: string | null;
  /** Dexter holds every Wallet back at the moment. It says nothing about this one, and may be over the next time it is asked. */
  readonly held?: true;
}
/**
 * What Dexter knows of the Wallet behind a user handle. Null when it has none; `held` while Dexter serves no Wallet at all. An
 * answer about the Wallet is asked for once in a page load: it is the one costly question here. A held one costs Dexter nothing,
 * and may be asked again.
 */
export async function readWalletAccounts(userHandle: string, options: { apiBase?: string; signal?: AbortSignal } = {}): Promise<WalletAccounts | null> {
  const limit = AbortSignal.timeout(8_000), signal = options.signal ? AbortSignal.any([options.signal, limit]) : limit;
  const response = await fetch(`${options.apiBase ?? 'https://api.dexter.cash'}/api/passkey-vault-anon/status?user_handle=${encodeURIComponent(userHandle)}`,
    { cache: 'no-store', signal });
  const body = await response.json() as { code?: unknown; hasVault?: unknown; vault?: { swigAddress?: unknown; receiveAddress?: unknown } | null };
  if (response.status === 503 && body.code === 'VAULT_PROGRAM_TRANSITION_HELD') return { swigAddress: null, address: null, held: true };
  if (!response.ok) throw new ConnectError('wallet_holdings_unread');
  return body.hasVault && body.vault ? { swigAddress: solanaAddress(body.vault.swigAddress), address: solanaAddress(body.vault.receiveAddress) } : null;
}

export interface RefusedWallet {
  readonly address: string | null;
  /** Null without an address. */
  readonly holdings: readonly WalletHolding[] | null;
  /** Dexter serves this Wallet's withdrawals: it answers for Wallets, and this one's owner has their passkey on it. */
  readonly withdrawable: boolean;
}

/**
 * The Wallet a refused passkey belongs to, as the screen shows it. `withdrawals`: whether the page has a way to withdraw; without
 * one nothing is asked about it. `found` keeps Dexter's answer for the next reading of the same Wallet. It throws when any answer it needs is missing, so "not yet" is never said for "unknown".
 */
export async function readRefusedWallet(refusal: Extract<RefusedPasskey, { kind: 'wallet' }>, withdrawals: boolean,
  options: ChainRead & { apiBase?: string; found?: { current: WalletAccounts | null } } = {}): Promise<RefusedWallet> {
  const known = refusal.userHandle !== null && (withdrawals || refusal.address === null)
    ? options.found?.current ?? await readWalletAccounts(refusal.userHandle, options) : null;
  if (options.found) options.found.current = known?.held ? null : known;
  const address = refusal.address ?? known?.address ?? null;
  const [holdings, withdrawable] = await Promise.all([address === null ? null : readWalletHoldings(address, options),
    withdrawals && known?.swigAddress ? readWalletWithdrawable(known.swigAddress, options) : false]);
  return { address, holdings, withdrawable };
}

/**
 * What a Solana address holds, read from the chain now: SOL, then every token account of both token programs with something
 * in it, added up by token. It throws when any of the three reads fails, so a page never shows a part as the whole, and never
 * says "nothing" about an address it could not read.
 */
export async function readWalletHoldings(address: string, options: ChainRead = {}): Promise<WalletHolding[]> {
  const read = chainReader(options);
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
