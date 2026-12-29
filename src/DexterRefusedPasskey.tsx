'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccountWordmark } from './accountBrand';
import { ACCOUNT_REFUSED_CSS } from './accountEntryStyles';
import { holdingAmount, readWalletHoldings, type RefusedPasskey, type WalletHolding } from './refusedPasskey';

/** What is open to someone returning with a Dexter Wallet passkey. The words are the component's; a page only says what works. */
export interface ReturningWallet {
  /**
   * Starts the withdrawal of what Dexter Wallet holds. Without it the screen says that withdrawals are not yet available, and
   * no button is drawn: nobody is shown a way out that isn't open. `address` is null when neither Dexter nor this browser can
   * name the Wallet's. While a returned promise is pending the buttons wait; if it fails, the screen says so and stays.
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
  className?: string;
  styleNonce?: string;
}

type Holdings = 'loading' | 'failed' | WalletHolding[];
const ACTION = { lead: 'dx-refused-lead', second: 'dx-refused-second', quiet: 'dx-refused-quiet' } as const;

/**
 * A passkey that can't sign in to a Dexter Account, answered in full. A Dexter Wallet's is recognized, with what the Wallet
 * holds and the way on; one Dexter doesn't know is said plainly. Every sign-in shows this one screen, with one leading action.
 */
export function DexterRefusedPasskey({ refusal, onCreateAccount, onUseAnother, onWithdraw, busy = false,
  layout = 'page', rpcUrl, className = '', styleNonce }: DexterRefusedPasskeyProps) {
  const heading = useRef<HTMLHeadingElement>(null), id = useId();
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [refusal]);
  const address = refusal.kind === 'wallet' ? refusal.address : null;
  const [holdings, reload] = useWalletHoldings(address, rpcUrl);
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
    const empty = Array.isArray(holdings) && holdings.length === 0;
    // Withdraw leads while there may be something to withdraw; it is pressed only once the holdings are on screen.
    const withdraw = onWithdraw && !empty && (address === null || holdings !== 'failed') ? onWithdraw : undefined;
    const line = withdraw ? address === null ? 'Withdraw your assets using your existing passkey.' : 'Withdraw these assets using your existing passkey.'
      : 'Your assets remain at your Wallet address. Withdrawals are not yet available on dexter.cash.';
    const withdrawButton = withdraw && <>{button('lead', 'Withdraw assets', () => void start(withdraw), waiting || (address !== null && holdings === 'loading'))}
      {unopened ? <p className="dx-refused-unopened" role="alert">{unopened}</p> : null}</>;
    body = <>
      <Heading ref={heading} tabIndex={-1} id={id}>Dexter Wallet has been replaced by Dexter Account</Heading>
      <p className="dx-refused-intro">Your current passkey belongs to Dexter Wallet. Dexter Account uses a separate passkey.</p>
      {address === null ? <div className="dx-refused-alone"><p>{line}</p>{withdrawButton}</div>
        : <section className="dx-refused-wallet" aria-labelledby={`${id}-wallet`} aria-busy={holdings === 'loading'}>
          <div className="dx-refused-walletHead">
            <Sub id={`${id}-wallet`}>Your Wallet</Sub>
            <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">View Wallet on Solscan</a>
          </div>
          <WalletRows holdings={holdings}/>
          {holdings === 'failed' ? <>
            <p role="status">We couldn’t load your Wallet’s assets. They remain at your Wallet address.</p>
            <button type="button" className={ACTION.second} onClick={reload}>Try again</button>
          </> : empty ? <p role="status">No SOL or tokens were found at this address.</p> : <p>{line}</p>}
          {withdrawButton}
        </section>}
      <p className="dx-refused-note">Creating a Dexter Account does not transfer your Wallet assets or permissions.</p>
      <div className="dx-refused-actions">
        {button(withdraw ? 'second' : 'lead', 'Create Dexter Account', onCreateAccount)}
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

/** What the Wallet's address holds, read from Solana when the screen opens, and a way to read it again. */
function useWalletHoldings(address: string | null, rpcUrl: string | undefined): [Holdings, () => void] {
  const [holdings, setHoldings] = useState<Holdings>('loading'), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (address === null) return;
    const controller = new AbortController();
    setHoldings('loading');
    readWalletHoldings(address, { rpcUrl, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
      .then(value => { if (!controller.signal.aborted) setHoldings(value); }, () => { if (!controller.signal.aborted) setHoldings('failed'); });
    return () => controller.abort();
  }, [address, rpcUrl, attempt]);
  return [holdings, () => setAttempt(count => count + 1)];
}

function WalletRows({ holdings }: { holdings: Holdings }) {
  if (holdings === 'loading') return <div className="dx-refused-loading" role="status" aria-label="Loading your Wallet"><span/><span/></div>;
  if (holdings === 'failed' || holdings.length === 0) return null;
  const named = holdings.filter(holding => holding.symbol !== null), others = holdings.length - named.length;
  return <dl className="dx-refused-holdings">
    {named.map(holding => <div key={holding.mint ?? 'sol'}><dt>{holding.symbol}</dt><dd>{holdingAmount(holding)}</dd></div>)}
    {others > 0 ? <div><dt>{named.length ? 'Other tokens' : 'Tokens'}</dt><dd>{others}</dd></div> : null}
  </dl>;
}
