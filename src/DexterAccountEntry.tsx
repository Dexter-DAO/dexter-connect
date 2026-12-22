'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  enrollAccountAccess, enrollAccountIdentity, signInAccountAccess, signInAccountIdentity,
  type AccountAccessResult, type AccountIdentityResult, type AccountRefusalRequest,
} from './accountIdentity';
import { AccountWordmark } from './accountBrand';
import { ACCOUNT_ENTRY_CSS } from './accountEntryStyles';
import { ACCOUNT_NAME_MAX, DEFAULT_ACCOUNT_NAME, nameAtCreate } from './accountName';
import { acceptAccountSession, useAccountSessionStore } from './accountSession';

export interface DexterAccountEntryProps {
  /**
   * Receives the signed-in Account from Sign in or Create. Left out, the
   * sign-in is kept in `useDexterAccountSession`, which is what most sites want.
   */
  onSignedIn?: (identity: AccountIdentityResult) => void;
  /**
   * A first-party connection request this page is answering. With `onAccess`,
   * Sign in and Create run on that request and `onAccess` receives the result
   * with its request-only refusal proof.
   */
  accountRequest?: AccountRefusalRequest;
  onAccess?: (result: AccountAccessResult) => void;
  /** Shown under Sign in and Create: what the person is signing in for, or a way back. */
  children?: ReactNode;
  /** Layout only: size, margins, min-height. The look comes with the component. */
  className?: string;
  styleNonce?: string;
}

const ERROR_RETRY = 'Your Account could not be verified. Try the passkey again.';
const ERROR_CLOSED = 'The passkey prompt closed. You can try again.';
const ERROR_SIGN_IN = 'Sign in with the passkey you created to finish setting up your Account.';
/**
 * Sign in with a passkey that isn't a Dexter Account's, such as an older dexter.cash sign-in.
 * Placeholder wording until it is chosen.
 */
export const ERROR_NOT_AN_ACCOUNT = 'This passkey isn’t for a Dexter Account. Create your Account, or choose another passkey.';

/**
 * The API's refusals of a sign-in passkey that isn't a Dexter Account's, as connect's ConnectError
 * codes: a Wallet-era passkey (409), and one Dexter doesn't know at all.
 */
export const NOT_A_DEXTER_ACCOUNT_CODES: readonly string[] = Object.freeze(['account_identity_wallet_passkey', 'credential_unknown']);

/**
 * Sign in or Create a Dexter Account, at equal weight. Create asks for the
 * Account's name first: it is the name the passkey chooser shows, and it is
 * saved on the Account once its opening starts.
 */
export function DexterAccountEntry({ onSignedIn, accountRequest, onAccess, children, className = '', styleNonce }: DexterAccountEntryProps) {
  const [name, setName] = useState(DEFAULT_ACCOUNT_NAME);
  const [naming, setNaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signInOnly, setSignInOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const active = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const backFromNaming = useRef(false);
  // Set when a sign-in failure points the person at Create: focus goes there once the buttons are enabled again.
  const [toCreate, setToCreate] = useState(0);
  // Read only, never restores: while the browser's sign-in can't reach Dexter, say so above Sign in and Create.
  const session = useAccountSessionStore(false);
  const unreachable = session.loading && session.unreachable;
  const id = useId();
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  // A new step moves focus to its heading; Back returns it to Create.
  useLayoutEffect(() => {
    if (!naming && backFromNaming.current) { backFromNaming.current = false; createButton.current?.focus(); return; }
    heading.current?.focus({ preventScroll: true });
  }, [naming]);

  useEffect(() => { if (toCreate > 0 && !busy) createButton.current?.focus(); }, [toCreate, busy]);

  async function run(enroll: boolean) {
    if (inFlight.current || (enroll && signInOnly)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // The passkey chooser shows this name; an emptied field takes the default rather than a bare "Dexter".
      const label = name.trim().slice(0, ACCOUNT_NAME_MAX) || DEFAULT_ACCOUNT_NAME;
      if (accountRequest && onAccess) {
        const result = enroll ? await enrollAccountAccess({ accountRequest, name: label })
          : await signInAccountAccess({ accountRequest });
        if (enroll) nameAtCreate(result.credential.credentialId, label);
        if (active.current) onAccess(result);
      } else {
        const result = enroll ? await enrollAccountIdentity({ name: label, transport: 'inline' })
          : await signInAccountIdentity({ transport: 'inline' });
        if (enroll) nameAtCreate(result.credential.credentialId, label);
        if (active.current) (onSignedIn ?? acceptAccountSession)(result);
      }
    } catch (cause) {
      if (!active.current) return;
      const code = (cause as { code?: string } | null)?.code;
      if (enroll && (code === 'credential_exists' || code === 'account_identity_request_uncertain')) {
        setSignInOnly(true);
        setNaming(false);
        setError(ERROR_SIGN_IN);
      } else if (!enroll && code !== undefined && NOT_A_DEXTER_ACCOUNT_CODES.includes(code)) {
        // Create stays available next to the line; there is no way to reuse this passkey for a new Account.
        setError(ERROR_NOT_AN_ACCOUNT);
        // A Create whose result was uncertain didn't keep that passkey after all: Create is open again.
        setSignInOnly(false);
        setToCreate(count => count + 1);
      } else {
        setError(code === 'user_cancelled' ? ERROR_CLOSED : ERROR_RETRY);
      }
    } finally {
      inFlight.current = false;
      if (active.current) setBusy(false);
    }
  }

  const titleId = `${id}-title`;
  const hintId = `${id}-hint`;
  return <section className={`dx-entry ${className}`.trim()} aria-labelledby={titleId}>
    <style nonce={styleNonce}>{ACCOUNT_ENTRY_CSS}</style>
    <div className="dx-entry-column">
      <div className="dx-entry-brand"><AccountWordmark/><span>Account</span></div>
      {naming ? <form className="dx-entry-content" noValidate onSubmit={event => { event.preventDefault(); void run(true); }}>
        <h1 ref={heading} tabIndex={-1} id={titleId}>Name your Account</h1>
        <label className="dx-entry-name">Account name
          <input value={name} maxLength={ACCOUNT_NAME_MAX} autoComplete="off" disabled={busy} aria-describedby={hintId}
            onChange={event => setName(event.target.value)} />
        </label>
        <p className="dx-acct-hint" id={hintId}>This is the name your phone or browser shows when it asks which passkey to use.</p>
        {error && <p className="dx-acct-error" role="alert">{error}</p>}
        {unreachable && <p className="dx-acct-hint" role="status">Can’t reach Dexter right now. Still trying.</p>}
        <div className="dx-entry-actions">
          <button type="submit" className="dx-acct-primary" disabled={busy}>Create my Account</button>
          <button type="button" className="dx-acct-quiet" disabled={busy}
            onClick={() => { backFromNaming.current = true; setNaming(false); setError(null); }}>Back</button>
          {busy && <p className="dx-acct-hint" role="status">Waiting for your passkey…</p>}
        </div>
        {children}
      </form> : <div className="dx-entry-content">
        <h1 ref={heading} tabIndex={-1} id={titleId}>Welcome to Dexter</h1>
        <p className="dx-entry-intro">Use your Account across the apps you connect. You choose what your agents can do.</p>
        {error && <p className="dx-acct-error" role="alert">{error}</p>}
        {unreachable && <p className="dx-acct-hint" role="status">Can’t reach Dexter right now. Still trying.</p>}
        <div className="dx-entry-actions">
          {/* Returning owners and new ones get the same weight: the same orange button, neither path the default. */}
          <div className="dx-entry-choices">
            <button type="button" className="dx-acct-primary" disabled={busy} onClick={() => void run(false)} aria-describedby={hintId}>Sign in</button>
            <button type="button" className="dx-acct-primary" ref={createButton} disabled={busy || signInOnly}
              onClick={() => { setError(null); setNaming(true); }} aria-describedby={hintId}>Create my Account</button>
          </div>
          <p className="dx-acct-hint" id={hintId}>Either way, your device asks for a passkey.</p>
          {busy && <p className="dx-acct-hint" role="status">Waiting for your Account…</p>}
        </div>
        {children}
      </div>}
      <footer className="dx-entry-fineprint">
        By creating an account, you agree to the <a href="https://dexter.cash/terms" target="_blank" rel="noreferrer">Terms of Service</a>{' '}
        and acknowledge the <a href="https://dexter.cash/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.
      </footer>
    </div>
  </section>;
}
