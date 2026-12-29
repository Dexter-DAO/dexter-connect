'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AccountWordmark } from './accountBrand';
import { ACCOUNT_REFUSED_CSS } from './accountEntryStyles';
import { holdingAmount, readWalletHoldings, type RefusedPasskey, type WalletHolding } from './refusedPasskey';

/** How a page answers a returning Wallet holder's money. The words are the component's; a page only says what is open. */
export interface ReturningWallet {
  /** Sends out what the old Wallet holds. Without it no button is drawn: nobody is shown a way out that isn't open. */
  readonly onSendOut?: (address: string) => void;
  /** While the way out is not open: say that it is being opened. Nothing is said without it. */
  readonly sendOutComing?: boolean;
}

export interface DexterRefusedPasskeyProps extends ReturningWallet {
  refusal: RefusedPasskey;
  /** Goes to the page's own way of making a Dexter Account. */
  onMakeAccount: () => void;
  /** Asks for a passkey again, for someone who also has an Account's. */
  onChooseAnother: () => void;
  busy?: boolean;
  /** `page` fills a page, with Dexter's mark; `panel` sits inside a panel that has its own. */
  layout?: 'page' | 'panel';
  rpcUrl?: string;
  className?: string;
  styleNonce?: string;
}

type Holdings = 'reading' | 'unread' | WalletHolding[];

/**
 * A passkey that can't sign in to a Dexter Account, answered in full: an old Wallet's is recognized, with what the Wallet
 * holds and a way on; one Dexter doesn't know is said plainly. Every sign-in screen shows this one.
 */
export function DexterRefusedPasskey({ refusal, onMakeAccount, onChooseAnother, onSendOut, sendOutComing = false, busy = false,
  layout = 'page', rpcUrl, className = '', styleNonce }: DexterRefusedPasskeyProps) {
  const heading = useRef<HTMLHeadingElement>(null), id = useId();
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [refusal]);
  const title = refusal.kind === 'wallet' ? 'This passkey is from your Dexter Wallet' : 'This passkey isn’t a Dexter Account passkey';
  const Heading = layout === 'page' ? 'h1' : 'h2', Sub = layout === 'page' ? 'h2' : 'h3';
  const body = <div className="dx-refused-content">
    <Heading ref={heading} tabIndex={-1} id={id}>{title}</Heading>
    {refusal.kind === 'wallet' ? <>
      <p className="dx-refused-lead">We recognized it. The Dexter Wallet has been replaced by the Dexter Account, and a Wallet passkey can’t sign in to an Account.</p>
      <section className="dx-refused-part" aria-labelledby={`${id}-holds`}>
        <Sub id={`${id}-holds`}>In your Wallet</Sub>
        <WalletHoldings address={refusal.address} rpcUrl={rpcUrl} busy={busy} onSendOut={onSendOut} sendOutComing={sendOutComing}/>
      </section>
      <section className="dx-refused-part" aria-labelledby={`${id}-next`}>
        <Sub id={`${id}-next`}>To keep using Dexter</Sub>
        <p>Make a Dexter Account. It gets a new passkey and starts clean: nothing you allowed in the Wallet carries over, and nothing moves from the Wallet on its own.</p>
        <button type="button" className="dx-acct-primary" disabled={busy} onClick={onMakeAccount}>Make a Dexter Account</button>
      </section>
      <button type="button" className="dx-acct-quiet" disabled={busy} onClick={onChooseAnother}>Sign in with another passkey</button>
    </> : <>
      <p className="dx-refused-lead">Choose your Dexter Account passkey, or make a Dexter Account.</p>
      <div className="dx-refused-choices">
        <button type="button" className="dx-refused-dark" disabled={busy} onClick={onChooseAnother}>Choose another passkey</button>
        <button type="button" className="dx-acct-primary" disabled={busy} onClick={onMakeAccount}>Make a Dexter Account</button>
      </div>
    </>}
  </div>;
  return <section className={`dx-refused dx-refused-${layout} ${className}`.trim()} aria-labelledby={id}>
    <style nonce={styleNonce}>{ACCOUNT_REFUSED_CSS}</style>
    {layout === 'page' ? <div className="dx-refused-column">
      <div className="dx-refused-brand"><AccountWordmark/><span>Account</span></div>
      {body}
    </div> : body}
  </section>;
}

function WalletHoldings({ address, rpcUrl, busy, onSendOut, sendOutComing }: Pick<DexterRefusedPasskeyProps, 'rpcUrl' | 'busy' | 'onSendOut' | 'sendOutComing'> & { address: string | null }) {
  const [holdings, setHoldings] = useState<Holdings>('reading'), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (address === null) return;
    const controller = new AbortController();
    setHoldings('reading');
    readWalletHoldings(address, { rpcUrl, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
      .then(value => { if (!controller.signal.aborted) setHoldings(value); }, () => { if (!controller.signal.aborted) setHoldings('unread'); });
    return () => controller.abort();
  }, [address, rpcUrl, attempt]);

  if (address === null) return <p>We can’t show what your Wallet holds here. Anything in it stays at your Wallet’s address.</p>;
  if (holdings === 'reading') return <p role="status">Reading your Wallet from Solana…</p>;
  const link = <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer">See it on Solana</a>;
  if (holdings === 'unread') return <>
    <p role="status">We couldn’t read what your Wallet holds just now. Anything in it stays at your Wallet’s address.</p>
    <p className="dx-refused-links"><button type="button" className="dx-acct-quiet" onClick={() => setAttempt(count => count + 1)}>Read it again</button>{link}</p>
  </>;
  if (holdings.length === 0) return <><p>Your Wallet holds nothing.</p><p className="dx-refused-links">{link}</p></>;
  const named = holdings.filter(holding => holding.symbol !== null), others = holdings.length - named.length;
  return <>
    <ul className="dx-refused-holdings">
      {named.map(holding => <li key={holding.mint ?? 'sol'}><span>{holding.symbol}</span><b>{holdingAmount(holding)}</b></li>)}
      {others > 0 ? <li><span>{named.length ? 'Other tokens' : 'Tokens'}</span><b>{others}</b></li> : null}
    </ul>
    <p>{onSendOut ? 'It stays at your Wallet’s address until you send it out. You send it out with this passkey.'
      : sendOutComing ? 'It stays at your Wallet’s address, and we are opening the way to send it out.' : 'It stays at your Wallet’s address.'}</p>
    {onSendOut ? <button type="button" className="dx-refused-dark" disabled={busy} onClick={() => onSendOut(address)}>Send it out</button> : null}
    <p className="dx-refused-links">{link}</p>
  </>;
}
