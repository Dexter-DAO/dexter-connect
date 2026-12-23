import type { AccountIdentityResult } from './accountIdentity';
import { getAccountBalances, type AccountBalances } from './accountOperations';

/** The panel stops waiting for a balance read after this long. */
const REQUEST_TIMEOUT_MS = 12_000;

/**
 * USDC mints counted at one dollar per token: mainnet and the devnet mint the
 * Account API uses on a test network. Nothing else is priced in the browser.
 */
const DOLLAR_MINTS: ReadonlySet<string> = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
]);

export interface AccountPortfolio {
  /** Dollar value of the Account's USDC, formatted, or `null` when nothing priced is held. */
  readonly amount: string | null;
  /** True when the Account also holds something not counted in `amount`: without API prices, SOL or any token but USDC. */
  readonly partial: boolean;
  /** The Account balances the amount was read from; `null` until a read succeeds. */
  readonly balances: AccountBalances | null;
}

function roundUsd(value: string, places: number): string {
  const [whole, fraction = ''] = value.split('.');
  const scale = 10n ** BigInt(places);
  const kept = fraction.slice(0, places).padEnd(places, '0');
  const units = BigInt(whole) * scale + BigInt(kept)
    + ((fraction[places] ?? '0') >= '5' ? 1n : 0n);
  return `${units / scale}.${(units % scale).toString().padStart(places, '0')}`;
}

/** Cents for ordinary values; two significant digits for sub-cent holdings. */
function formatUsd(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  const firstNonZero = fraction.search(/[1-9]/);
  if (whole === '0' && firstNonZero >= 2) {
    const rounded = roundUsd(value, firstNonZero + 2);
    if (rounded.split('.')[1].search(/[1-9]/) >= 2) {
      return `$${rounded.replace(/0+$/, '')}`;
    }
  }
  const [roundedWhole, cents] = roundUsd(value, 2).split('.');
  return `$${roundedWhole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
}

/** Smallest units at `decimals` places as a plain decimal string. */
function toDecimal(units: bigint, decimals: number): string {
  if (decimals === 0) return units.toString();
  const scale = 10n ** BigInt(decimals);
  const fraction = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '');
  return fraction ? `${units / scale}.${fraction}` : `${units / scale}`;
}

/**
 * Turn Account balances into the value the account panel shows. When the API
 * prices the holdings, its total is the value (SOL and listed tokens count);
 * otherwise only USDC counts, one dollar per token.
 */
export function summarizeAccountBalances(balances: AccountBalances): AccountPortfolio {
  if (balances.holdings !== undefined) {
    const held = balances.holdings.filter(holding => BigInt(holding.amount.amount) > 0n);
    const unpriced = held.some(holding => holding.valueUsd === null);
    const priced = held.some(holding => holding.valueUsd !== null);
    const total = unpriced ? balances.pricedTotalUsd ?? null : balances.totalUsd ?? balances.pricedTotalUsd ?? null;
    const amount = (priced || !unpriced) && total !== null ? formatUsd(total) : null;
    return Object.freeze({ amount, partial: unpriced, balances });
  }
  let dollars = 0n;
  let dollarDecimals = 6;
  let dollarHeld = false;
  let otherHeld = BigInt(balances.sol.lamports) > 0n;
  for (const token of balances.tokens) {
    const amount = BigInt(token.amount);
    if (amount === 0n) continue;
    if (!DOLLAR_MINTS.has(token.mint)) { otherHeld = true; continue; }
    // Both USDC mints use 6 places; align defensively if one ever differs.
    if (token.decimals > dollarDecimals) {
      dollars *= 10n ** BigInt(token.decimals - dollarDecimals);
      dollarDecimals = token.decimals;
    }
    dollars += amount * 10n ** BigInt(dollarDecimals - token.decimals);
    dollarHeld = true;
  }
  const amount = dollarHeld || !otherHeld ? formatUsd(toDecimal(dollars, dollarDecimals)) : null;
  return Object.freeze({ amount, partial: otherHeld, balances });
}

/**
 * Reads the signed-in owner's Dexter Account balances without signing or
 * moving funds. Pass the Account session from `signInAccountIdentity` or
 * `enrollAccountIdentity`.
 */
export async function fetchAccountPortfolio(
  identity: AccountIdentityResult,
  options: { signal?: AbortSignal } = {},
): Promise<AccountPortfolio> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const controller = new AbortController();
  let rejectBoundary!: (reason: Error) => void;
  const boundary = new Promise<never>((_, reject) => { rejectBoundary = reject; });
  const abort = () => {
    controller.abort();
    rejectBoundary(new DOMException('Aborted', 'AbortError'));
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => {
    controller.abort();
    rejectBoundary(new DOMException('Timed out', 'TimeoutError'));
  }, REQUEST_TIMEOUT_MS);
  try {
    // The boundary settles even if the request ignores its abort signal.
    const balances = await Promise.race([getAccountBalances({ identity, signal: controller.signal }), boundary]);
    return summarizeAccountBalances(balances);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
