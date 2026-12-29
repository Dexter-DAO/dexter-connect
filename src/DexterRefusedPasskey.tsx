'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccountWordmark } from './accountBrand';
import { ACCOUNT_REFUSED_CSS } from './accountEntryStyles';
import { holdingAmount, readRefusedWallet, type RefusedPasskey, type RefusedWallet, type WalletAccounts, type WalletHolding } from './refusedPasskey';

/** What is open to someone returning with a Dexter Wallet passkey. The words are the component's; a page only says what works. */
export interface ReturningWallet {
  /**
   * Starts the withdrawal of what Dexter Wallet holds. Give it whenever the page has a way: the screen offers it only for a Wallet
   * whose withdrawals Dexter serves, and otherwise says that they are not yet available. While a returned promise is pending the
   * buttons wait; if it fails, the screen says so and stays. `address` is null when nobody can name the Wallet's.
   */
  readonly onWithdraw?: (address: string | null) => void | Promise<void>;
}

export interface DexterRefusedPasskeyProps extends ReturningWallet {
  refusal: RefusedPasskey;
  /** Goes to the page's own way of creating a Dexter Account. */
  onCreateAccount: () => void;
  /** Asks for a passkey again. */
  onUseAnother: () => void;
  busy?: boolean;
  /** `page` fills a page, with Dexter's mark; `panel` sits inside a panel that has its own. */
  layout?: 'page' | 'panel';
  rpcUrl?: string;
  apiBase?: string;
  className?: string;
  styleNonce?: string;
}

type Read = 'loading' | 'failed' | RefusedWallet;
const NOTHING_TO_READ: RefusedWallet = { address: null, holdings: null, withdrawable: false };
const ACTION = { lead: 'dx-refused-lead', second: 'dx-refused-second', quiet: 'dx-refused-quiet' } as const;

/**
 * A passkey that can't sign in to a Dexter Account, answered in full. A Dexter Wallet's is recognized, with what the Wallet
 * holds and the way on; one Dexter doesn't know is said plainly. Every sign-in shows this one screen, with one leading action.
 */
export function DexterRefusedPasskey({ refusal, onCreateAccount, onUseAnother, onWithdraw, busy = false,
  layout = 'page', rpcUrl, apiBase, className = '', styleNonce }: DexterRefusedPasskeyProps) {
  const heading = useRef<HTMLHeadingElement>(null), id = useId();
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [refusal]);
  const [wallet, reload] = useRefusedWallet(refusal, onWithdraw !== undefined, rpcUrl, apiBase);
  const read = typeof wallet === 'object' ? wallet : null, address = (refusal.kind === 'wallet' ? refusal.address : null) ?? read?.address ?? null;
  const [opening, setOpening] = useState(false), [unopened, setUnopened] = useState('');
  const waiting = busy || opening;
  async function start(withdraw: NonNullable<ReturningWallet['onWithdraw']>) {
    setOpening(true); setUnopened('');
    try { await withdraw(address); }
    catch (cause) {
      setUnopened((cause as { code?: unknown } | null)?.code === 'user_cancelled' ? 'The passkey prompt closed. You can try again.' : 'We couldn’t open your Wallet. Try again.');
    } finally { setOpening(false); }
  }
  const Heading = layout === 'page' ? 'h1' : 'h2', Sub = layout === 'page' ? 'h2' : 'h3';
  const button = (rank: keyof typeof ACTION, label: string, press: () => void, disabled = waiting) =>
    <button type="button" className={ACTION[rank]} disabled={disabled} onClick={press}>{label}</button>;

  let body;
  if (refusal.kind === 'unknown') {
    body = <>
      <Heading ref={heading} tabIndex={-1} id={id}>Choose your Dexter Account passkey</Heading>
      <p className="dx-refused-intro">This passkey is not linked to a Dexter Account. Use another passkey or create a Dexter Account.</p>
      <div className="dx-refused-actions">
        {button('lead', 'Use another passkey', onUseAnother)}
        {button('second', 'Create Dexter Account', onCreateAccount)}
      </div>
    </>;
  } else {
    const empty = read?.holdings?.length === 0;
    const withdraw = read?.withdrawable && !empty ? onWithdraw : undefined;
    // Which action leads is known once the Wallet is read; a page without a way to withdraw knows at once.
    const undecided = wallet === 'loading' && onWithdraw !== undefined;
    const line = undecided ? null : <p>{withdraw ? `Withdraw ${address === null ? 'your' : 'these'} assets using your existing passkey.`
      : 'Your assets remain at your Wallet address. Withdrawals are not yet available on dexter.cash.'}</p>;
    const withdrawButton = withdraw && <>{button('lead', 'Withdraw assets', () => void start(withdraw))}
      {unopened ? <p className="dx-refused-unopened" role="alert">{unopened}</p> : null}</>;
    body = <>
      <Heading ref={heading} tabIndex={-1} id={id}>Dexter Wallet has been replaced by Dexter Account</Heading>
      <p className="dx-refused-intro">Your current passkey belongs to Dexter Wallet. Dexter Account uses a separate passkey.</p>
      {read !== null && address === null ? <div className="dx-refused-alone">{line}{withdrawButton}</div>
        : <section className="dx-refused-wallet" aria-labelledby={`${id}-wallet`} aria-busy={wallet === 'loading'}>
          <div className="dx-refused-walletHead">
            <Sub id={`${id}-wallet`}>Your Wallet</Sub>
            {address !== null ? <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">View Wallet on Solscan</a> : null}
          </div>
          {wallet === 'loading' ? <div className="dx-refused-loading" role="status" aria-label="Loading your Wallet"><span/><span/></div> : <WalletRows holdings={read?.holdings ?? []}/>}
          {wallet === 'failed' ? <>
            <p role="status">We couldn’t load your Wallet’s assets. They remain at your Wallet address.</p>
            <button type="button" className={ACTION.second} onClick={reload}>Try again</button>
          </> : empty ? <p role="status">No SOL or tokens were found at this address.</p> : line}
          {withdrawButton}
        </section>}
      <p className="dx-refused-note">Creating a Dexter Account does not transfer your Wallet assets or permissions.</p>
      <div className="dx-refused-actions">
        {button(withdraw || undecided ? 'second' : 'lead', 'Create Dexter Account', onCreateAccount)}
        {button(withdraw ? 'quiet' : 'second', 'Use another passkey', onUseAnother)}
      </div>
    </>;
  }
  return <section className={`dx-refused dx-refused-${layout} ${className}`.trim()} aria-labelledby={id}>
    <style nonce={styleNonce}>{ACCOUNT_REFUSED_CSS}</style>
    {layout === 'page' ? <div className="dx-refused-column">
      <div className="dx-refused-brand"><AccountWordmark/><span>Account</span></div>
      <div className="dx-refused-content">{body}</div>
    </div> : <div className="dx-refused-content">{body}</div>}
  </section>;
}

/** The refused passkey's Wallet, read when the screen opens, and a way to read it again. */
function useRefusedWallet(refusal: RefusedPasskey, withdrawals: boolean, rpcUrl: string | undefined, apiBase: string | undefined): [Read, () => void] {
  const [state, setState] = useState<Read>('loading'), [attempt, setAttempt] = useState(0);
  const address = refusal.kind === 'wallet' ? refusal.address : null, userHandle = refusal.kind === 'wallet' ? refusal.userHandle : null;
  const readable = address !== null || userHandle !== null, found = useRef<WalletAccounts | null>(null);
  useEffect(() => () => { found.current = null; }, [userHandle, withdrawals, apiBase]);
  useEffect(() => {
    if (!readable) return;
    const controller = new AbortController();
    setState('loading');
    readRefusedWallet({ kind: 'wallet', address, userHandle }, withdrawals, { rpcUrl, apiBase, found, signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setState(value); }, () => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, [readable, address, userHandle, withdrawals, rpcUrl, apiBase, attempt]);
  return [readable ? state : NOTHING_TO_READ, () => setAttempt(count => count + 1)];
}

function WalletRows({ holdings }: { holdings: readonly WalletHolding[] }) {
  if (holdings.length === 0) return null;
  const named = holdings.filter(holding => holding.symbol !== null), others = holdings.length - named.length;
  return <dl className="dx-refused-holdings">
    {named.map(holding => <div key={holding.mint ?? 'sol'}><dt>{holding.symbol}</dt><dd>{holdingAmount(holding)}</dd></div>)}
    {others > 0 ? <div><dt>{named.length ? 'Other tokens' : 'Tokens'}</dt><dd>{others}</dd></div> : null}
  </dl>;
}
