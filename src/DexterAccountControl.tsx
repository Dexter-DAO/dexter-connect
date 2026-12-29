'use client';

import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ConnectError } from './types';
import { signInAccountIdentity, signOutAccountIdentity, type AccountIdentityResult } from './accountIdentity';
import { useDexterAccountName } from './accountName';
import { currentAccountSession, useAccountSessionStore } from './accountSession';
import type { DexterSignOutStarting } from './storageNamespace';
import { samePasskey } from './otherPasskey';
import type { UseDexterConnection } from './useDexterConnection';
import { CreateWalletPanel } from './CreateWalletPanel';
import { DexterRefusedPasskey, type ReturningWallet } from './DexterRefusedPasskey';
import { refusedPasskey, type RefusedPasskey } from './refusedPasskey';
import { AccountFace, AccountMark, AccountWordmark } from './accountBrand';
import { ACCOUNT_CONTROL_CSS } from './accountControlStyles';
import { AccountLink, resolveAccountNavigation, type AccountLinkComponent, type AccountMenuItem, type AccountNavigation } from './accountNavigation';
import { DexterAccountSummary } from './DexterAccountSummary';
import { useAccountPortfolio } from './useAccountPortfolio';

type ConnectionAction = 'credential' | 'connect' | 'switch' | 'retry' | 'disconnect' | 'sign-out';

export interface DexterAccountControlProps {
  /**
   * Wallet mode: reuse the app's canonical useDexterConnection instance.
   * Leave it out for Account mode, driven by `accountIdentity` alone.
   */
  connection?: UseDexterConnection;
  /** Provide an independent sign-in for people without a connected wallet. */
  credentialAccess?: { signedIn: boolean; loading: boolean; accept: (result: AccountIdentityResult) => void; clear: () => void;
    /** The session itself. With it, Sign out ends the session on Dexter's servers before `clear` forgets it here; without it the
     * session only leaves this browser and stays good until it expires. */
    identity?: AccountIdentityResult | null };
  /** What is open to someone whose passkey is an old Wallet's (DexterRefusedPasskey). */
  returningWallet?: ReturningWallet;
  /**
   * The owner's Dexter Account session. The default balance reads this
   * Account; without it the default summary shows no balance. In Account
   * mode, `null` means signed out, and leaving it out uses the browser's own
   * sign-in from `useDexterAccountSession`.
   */
  accountIdentity?: AccountIdentityResult | null;
  /** Account mode with `accountIdentity`: the host is still reading its stored session. */
  accountLoading?: boolean;
  /**
   * Account mode: the heading. Left out, the control reads the owner's name
   * from the Account, else the passkey's name, else "Dexter Account".
   */
  accountName?: string | null;
  /**
   * Account mode: called after Sign out has ended the session on Dexter's
   * servers, and when the Account API no longer accepts it. A host that passes
   * `accountIdentity` forgets its stored session here; with the browser's own
   * sign-in the control has already forgotten it.
   */
  onSignOut?: () => void;
  /**
   * Account mode: called, and awaited, FIRST on every ending the control starts itself: before Sign out's request to
   * Dexter and before the control forgets the session, and before it forgets a session the Account API no longer
   * accepts. For what must go before the session ends (removing a person's saved documents, say). It runs also when
   * Dexter's sign-out then fails. A hook that throws or rejects never stops the sign-out, and the control waits for it
   * at most 3 seconds, then goes on. After the wait, Sign out leaves alone only another passkey's sign-in that arrived
   * meanwhile (the same passkey's, renewed, is still signed out); a session the API stopped accepting is forgotten
   * only if it is still the one held. onSignOut is not called for one left alone. It is told whose session and why:
   * `{ credentialId, reason: 'pressed' }` when the person pressed Sign out, `{ credentialId, reason: 'ended' }` when
   * the Account API stopped accepting the session; a hook that takes no argument works as before. For endings the
   * session store starts itself (a 401, expiry, another tab), see `configureDexterConnect({ onSessionForgotten })`.
   */
  onBeforeSignOut?: (ending: DexterSignOutStarting) => void | Promise<void>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shown only after the connection verifies account access. */
  profile?: { name?: string; email?: string };
  navigation?: Partial<AccountNavigation>;
  /** Host-specific links. The connection also gates the required access. */
  items?: readonly AccountMenuItem[];
  LinkComponent?: AccountLinkComponent;
  /** Optional adapter for an existing portfolio reader; presentation stays shared. */
  renderSummary?: (onNavigate: () => void) => ReactNode;
  formatError?: (code?: string) => string;
  className?: string;
  triggerClassName?: string;
  styleNonce?: string;
}

/**
 * Branded account entry. Account mode (no `connection`): the Dexter Account
 * signed in with a passkey, its dollar balance, Send, Receive and Agents, and
 * Sign out; signed out, Sign in and Create side by side. Wallet mode: the
 * older wallet connection, balance and settings.
 */
export function DexterAccountControl(props: DexterAccountControlProps) {
  return props.connection ? <WalletModeControl {...props} connection={props.connection}/> : <AccountModeControl {...props}/>;
}

function useOpenState(controlledOpen: boolean | undefined, onOpenChange: ((open: boolean) => void) | undefined) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = (next: boolean) => { if (controlledOpen === undefined) setOwnOpen(next); onOpenChange?.(next); };
  return [open, setOpen] as const;
}

/** Keep the panel 16px inside the viewport whatever sits beside the trigger. Returns the shift to apply. */
function usePanelPlacement(open: boolean, control: RefObject<HTMLDivElement | null>, panel: RefObject<HTMLElement | null>): number {
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      if (!control.current || !panel.current) return;
      const width = panel.current.offsetWidth;
      const normalLeft = control.current.getBoundingClientRect().right - width;
      const left = Math.max(16, Math.min(normalLeft, window.innerWidth - width - 16));
      setShift(left - normalLeft);
    };
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, control, panel]);
  return shift;
}

/** Close on a press or focus outside the control, and on Escape, which returns focus to the trigger. */
function usePanelDismissal(open: boolean, control: RefObject<HTMLDivElement | null>, trigger: RefObject<HTMLButtonElement | null>,
  changeOpen: RefObject<(open: boolean) => void>) {
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !control.current?.contains(event.target)) changeOpen.current(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      changeOpen.current(false); trigger.current?.focus();
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', key);
    window.addEventListener('focusin', outside);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', key);
      window.removeEventListener('focusin', outside);
    };
  }, [open, control, trigger, changeOpen]);
}

function WalletModeControl({ connection: dexter, open: controlledOpen,
  onOpenChange, credentialAccess, returningWallet, accountIdentity = null, profile, navigation, items = [], LinkComponent = AccountLink,
  renderSummary, formatError = accountConnectionError, className = '', triggerClassName = '', styleNonce,
}: DexterAccountControlProps & { connection: UseDexterConnection }) {
  const [open, setOpen] = useOpenState(controlledOpen, onOpenChange);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<ConnectionAction | null>(null);
  const [error, setError] = useState('');
  // A passkey that can't sign in to an Account, until the person goes on or closes the panel.
  const [refusal, setRefusal] = useState<RefusedPasskey | null>(null);
  // An Account made just now, in this panel: said once, until the person closes it.
  const [made, setMade] = useState<{ name: string | null } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [credentialNeedsSignIn, setCredentialNeedsSignIn] = useState(false);
  const [createdHandle, setCreatedHandle] = useState<string | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  const pendingAction = useRef(false);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelVisit = useRef(0);
  const isOpen = useRef(open);
  isOpen.current = open;
  const changeOpen = useRef(setOpen);
  changeOpen.current = setOpen;
  const reduced = useReducedMotion();
  const id = useId();
  const permissions = dexter.model.permissions;
  const credentialEntry = credentialAccess && dexter.model.stage === 'connect' && !dexter.identity.hasWallet && !dexter.identity.hasAccount ? credentialAccess : undefined;
  const checking = !ready || dexter.model.stage === 'checking' || credentialEntry?.loading === true;
  const busy = checking || pending !== null || dexter.operation !== 'idle';
  const hasIdentity = ready && (dexter.identity.hasWallet || dexter.identity.hasAccount);
  const email = permissions.accountContentVisible ? profile?.email?.trim() ?? '' : '';
  const name = permissions.accountContentVisible ? profile?.name?.trim() ?? '' : '';
  const title = permissions.walletIdentityVisible ? dexter.identity.walletLabel?.trim() || 'Your Dexter account'
    : name || email.split('@')[0] || 'Your Dexter account';
  const canCreate = !checking && dexter.model.stage === 'connect' && !credentialEntry?.signedIn && !(credentialEntry && credentialNeedsSignIn);
  const creating = canCreate && createOpen;
  const refused = canCreate && !creating ? refusal : null;
  const justMade = credentialEntry?.signedIn ? made : null;
  const canOpenWallet = dexter.model.stage === 'ready' && permissions.walletDataVisible;
  const finishCreation = Boolean(createdHandle && !permissions.accountContentVisible);
  const needsConnection = ['connect', 'repair', 'offline', 'error'].includes(dexter.model.stage);
  const showSummary = canOpenWallet || accountIdentity !== null;
  const links = resolveAccountNavigation(navigation,
    dexter.activeWallet ?? (accountIdentity ? { userHandle: accountIdentity.credential.userHandle } : null));
  const headerWallet = canOpenWallet && !busy && dexter.activeWallet?.userHandle ? dexter.activeWallet : null;
  const close = () => changeOpen.current(false);
  const dismiss = () => { close(); trigger.current?.focus(); };
  const welcomeTitle = useRef<HTMLHeadingElement>(null);
  const entryAction = useRef<HTMLButtonElement>(null);
  const wasCreating = useRef(false);

  useLayoutEffect(() => {
    if (open && creating) welcomeTitle.current?.focus();
    else if (open && wasCreating.current) entryAction.current?.focus();
    wasCreating.current = creating;
  }, [open, creating]);

  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (permissions.accountContentVisible || (dexter.activeWallet?.userHandle && dexter.activeWallet.userHandle !== createdHandle)) {
      setCreatedHandle(null);
    }
  }, [createdHandle, dexter.activeWallet?.userHandle, permissions.accountContentVisible]);
  const panelShift = usePanelPlacement(open, control, panel);
  usePanelDismissal(open, control, trigger, changeOpen);
  // A pending action belongs to the visit that started it.
  useLayoutEffect(() => {
    if (!open) return;
    return () => { panelVisit.current++; };
  }, [open]);
  useEffect(() => {
    if (!open) { setError(''); setRefusal(null); setMade(null); setCreateOpen(false); setManageOpen(false); }
  }, [open]);

  /** Ends the passkey's session: on Dexter's servers when the host hands it over, and in this browser whatever they answer. */
  const endCredential = async () => {
    const identity = credentialAccess?.identity;
    if (identity) await signOutAccountIdentity({ identity, signal: AbortSignal.timeout(SIGN_OUT_WAIT_MS) }).catch(() => undefined);
    credentialAccess?.clear();
  };
  const run = async (action: ConnectionAction) => {
    if (busy || pendingAction.current) return;
    const visit = panelVisit.current;
    pendingAction.current = true; setPending(action); setError('');
    try {
      if (action === 'credential' && credentialEntry) {
        const result = await signInAccountIdentity();
        if (isOpen.current && visit === panelVisit.current) {
          credentialEntry.accept(result);
          setCredentialNeedsSignIn(false);
          setRefusal(null);
          dismiss();
        }
      }
      if (action === 'connect') {
        const target = createdHandle ?? (canOpenWallet && !permissions.accountContentVisible ? dexter.activeWallet?.userHandle : undefined);
        if (target) await dexter.connect({ userHandle: target });
        else await dexter.connect();
        setCreatedHandle(null);
        if (isOpen.current && visit === panelVisit.current && (needsConnection || finishCreation)) dismiss();
      }
      if (action === 'switch') { await dexter.useAnotherDexterWallet(); setCreatedHandle(null); }
      if (action === 'retry') await dexter.retry();
      if (action === 'disconnect') { await dexter.disconnectDexter(); await endCredential(); setCreatedHandle(null); close(); }
      if (action === 'sign-out') { await endCredential(); if (isOpen.current && visit === panelVisit.current) dismiss(); }
    } catch (caught) {
      const known = action === 'credential' ? refusedPasskey(caught) : null;
      if (known) setRefusal(known);
      else if (action === 'credential') {
        setError(caught instanceof ConnectError && caught.code === 'user_cancelled'
          ? 'The passkey prompt closed. Try again when you’re ready.'
          : 'Dexter could not verify your passkey. Try signing in again.');
      } else {
        setError(action === 'disconnect' ? 'Dexter could not finish that action. Try again.'
          : formatError(caught instanceof ConnectError ? caught.code : dexter.error?.code));
      }
    } finally { pendingAction.current = false; setPending(null); }
  };

  return <div className={`dx-account-control ${className}`} ref={control}>
    <style nonce={styleNonce}>{ACCOUNT_CONTROL_CSS}</style>
    <button className={`dx-account-trigger ${triggerClassName}`} ref={trigger} type="button"
      aria-label={open ? 'Close Dexter account' : 'Open Dexter account'} aria-expanded={open}
      aria-controls={`${id}-menu`} aria-haspopup="dialog" onClick={() => setOpen(!open)}><AccountMark/></button>
    <AnimatePresence>
      {open && <motion.section id={`${id}-menu`} role="dialog" {...(refused ? { 'aria-label': 'Your Dexter account' } : { 'aria-labelledby': `${id}-title` })}
        className={creating || refused ? 'dx-account-panel dx-account-welcome' : 'dx-account-panel'} ref={panel}
        style={{ right: -panelShift }}
        initial={{ opacity: 0, y: reduced ? 0 : -6, scale: reduced ? 1 : .985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: reduced ? 0 : -4 }}
        transition={{ duration: reduced ? 0 : .2, ease: [.25, .65, .3, 1] }}
        onAnimationComplete={() => {
          if (isOpen.current && document.activeElement === trigger.current) panel.current?.querySelector<HTMLElement>('button:not(:disabled), a[href]')?.focus();
        }}>
        {creating || refused ? <header className="dx-welcome-header">
          <span className="dx-welcome-brand"><AccountWordmark/>Account</span>
          <button type="button" className="dx-welcome-link" onClick={dismiss}>Close</button>
        </header> : <div className="dx-account-identity"><AccountFace/><div><h3 id={`${id}-title`}>
          {headerWallet && links.money ? <LinkComponent href={links.money.href} onClick={close} title="Open account">{title}</LinkComponent> : title}
        </h3>
          {(checking || email) && <p>{checking ? 'Opening your Account...' : email}</p>}
          {headerWallet?.receiveAddress && <ReceiveAddressCopy
            key={`${headerWallet.userHandle}:${headerWallet.vaultPda}:${headerWallet.receiveAddress}`}
            address={headerWallet.receiveAddress}
          />}
        </div></div>}
        {checking ? <p className="dx-account-status" role="status">Checking your connection...</p> : <>
          {refused ? <DexterRefusedPasskey layout="panel" refusal={refused} busy={busy} styleNonce={styleNonce} {...returningWallet}
            onChooseAnother={() => void run('credential')} onMakeAccount={() => { setRefusal(null); setCreateOpen(true); }}/> : creating ? <>
            <div className="dx-account-creation">
              <h2 id={`${id}-title`} tabIndex={-1} ref={welcomeTitle}>Welcome to Dexter</h2>
              <p className="dx-welcome-intro">Use your Account across the apps you connect. You choose what your agents can do.</p>
              <CreateWalletPanel agentDelegation="deferred" terminology="account" showName="on-request" withMark={false}
                secondaryAction={{
                  label: 'Sign in',
                  disabled: busy,
                  onClick: () => { setCreateOpen(false); void run(credentialEntry ? 'credential' : 'connect'); },
                }}
                passkeyHintText="Either way, your device asks for a passkey."
                onCredentialCreated={credentialEntry ? (result, passkey) => {
                  credentialEntry.accept(result); setCreateOpen(false); setMade(passkey);
                } : undefined}
                onError={credentialEntry ? err => {
                  if (err.code !== 'account_identity_request_uncertain' && err.code !== 'credential_exists') return;
                  setCredentialNeedsSignIn(true); setCreateOpen(false);
                  setError('Sign in with the passkey you created to finish setting up your Account.');
                } : undefined}
                onCreated={(result) => { setCreatedHandle(result.handle); setCreateOpen(false); }}/>
            </div>
            <footer className="dx-welcome-terms">By creating an account, you agree to the{' '}
              <a href="https://dexter.cash/terms" target="_blank" rel="noreferrer">Terms of Service</a> and acknowledge the{' '}
              <a href="https://dexter.cash/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.</footer>
          </> : <>
            {credentialEntry?.signedIn && <div className="dx-account-entry">
              {justMade ? <div className="dx-account-made" role="status" tabIndex={-1} ref={node => { node?.focus({ preventScroll: true }); }}>
                <p><b>Your Dexter Account is made, and you’re signed in.</b></p>
                <p>{justMade.name ? <>Your passkey is saved as “{justMade.name}”. </> : null}Use it whenever you sign in to Dexter.</p>
              </div> : <p className="dx-account-status">You’re signed in with your passkey.</p>}
              <LinkComponent className="dx-account-primary" href={links.money ? links.money.href : '/wallet'} onClick={close}>Your Account</LinkComponent>
              <button type="button" className="dx-account-create" onClick={() => void run('sign-out')} disabled={busy}>{pending === 'sign-out' ? 'Signing out...' : 'Sign out'}</button>
            </div>}
            {!credentialEntry?.signedIn && (needsConnection || finishCreation) && <div className="dx-account-entry">
              {dexter.model.stage === 'repair' && <p className="dx-account-explanation">Reconnect your passkey to continue.</p>}
              <button type="button" className="dx-account-primary" ref={entryAction} disabled={busy}
                onClick={() => void run(credentialEntry ? 'credential' : dexter.model.primaryAction === 'retry' ? 'retry' : 'connect')}>
                {busy ? 'Opening passkey...' : finishCreation ? 'Finish signing in' : dexter.model.stage === 'repair' ? 'Reconnect Dexter'
                  : dexter.model.stage === 'error' || dexter.model.stage === 'offline' ? 'Try again' : 'Connect Dexter'}
              </button>
              {canCreate && !finishCreation && <button type="button" className="dx-account-create" onClick={() => setCreateOpen(true)} disabled={busy}>Create an account</button>}
            </div>}
            {showSummary && <div key={`${dexter.activeWallet?.userHandle ?? 'account'}:${accountIdentity?.credential.userHandle ?? ''}`}>
              {renderSummary ? renderSummary(close) : <DefaultSummary accountIdentity={accountIdentity} navigation={links} LinkComponent={LinkComponent} onNavigate={close} styleNonce={styleNonce}/>}
            </div>}
            {(canOpenWallet || permissions.accountContentVisible) && <nav className="dx-account-destinations" aria-label="Your Account">
              {canOpenWallet && (['activity', 'agents'] as const).map(key => {
                const item = links[key];
                return item && <LinkComponent key={key} href={item.href} onClick={close}><AccountIcon kind={key}/><span>{item.label ?? (key === 'activity' ? 'Activity' : 'Apps and agents')}</span></LinkComponent>;
              })}
              {items.filter(item => item.requires === 'host' || (item.requires === 'wallet' ? canOpenWallet : permissions.accountContentVisible)).map(item =>
                <LinkComponent key={item.id} href={item.href} onClick={close}>{item.icon}<span>{item.label}</span>{item.hint && <span className="dx-account-destinationHint">{item.hint}</span>}</LinkComponent>)}
            </nav>}
            {hasIdentity && <div className="dx-account-connection">
              <div className="dx-account-accountFooter"><div className="dx-account-accountLinks">
                {permissions.accountContentVisible && links.profile && <LinkComponent href={links.profile.href} onClick={close}>{links.profile.label ?? 'Profile'}</LinkComponent>}
                {links.support && <LinkComponent href={links.support.href} onClick={close}>{links.support.label ?? 'Support'}</LinkComponent>}
              </div><button className="dx-account-manage" type="button" aria-label="Account settings" aria-controls={`${id}-settings`} aria-expanded={manageOpen} onClick={() => setManageOpen(!manageOpen)}><AccountIcon kind="settings"/></button></div>
              {manageOpen && <motion.div id={`${id}-settings`} className="dx-account-connectionActions"
                initial={reduced ? false : { opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduced ? 0 : .16 }}>
                {canOpenWallet && links.settings && <LinkComponent href={links.settings.href} onClick={close}>{links.settings.label ?? 'Account settings'}</LinkComponent>}
                {canOpenWallet && !permissions.accountContentVisible && <button type="button" onClick={() => void run('connect')} disabled={busy}>Sign in to this app</button>}
                {dexter.model.stage === 'ready' && <button type="button" onClick={() => void run('switch')} disabled={busy}>Switch account</button>}
                <button type="button" onClick={() => void run('disconnect')} disabled={busy}>{pending === 'disconnect' ? 'Disconnecting...' : 'Disconnect Dexter'}</button>
              </motion.div>}
            </div>}
          </>}
        </>}
        {error && <p className="dx-account-error" role="alert">{error}</p>}
      </motion.section>}
    </AnimatePresence>
  </div>;
}

/** Names that say nothing about whose Account it is: the old product name and the passkey's default label. */
const GENERIC_NAME = /^(dexter|dexter wallet|dexter account)$/i;
const usableName = (value: string | null | undefined) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && !GENERIC_NAME.test(name) ? name.slice(0, 80) : null;
};

const ACCOUNT_HOME = 'https://dexter.cash/account';
/** The longest an ending waits for the app's onBeforeSignOut before it goes on (C8). */
const BEFORE_SIGN_OUT_WAIT_MS = 3_000;
/** How long the older panel's Sign out waits for Dexter; this browser forgets the session after it whatever happened. */
const SIGN_OUT_WAIT_MS = 5_000;
/** One key per session: a cookie session has no token, so its passkey's handle and its expiry name it. */
const sessionKey = (identity: AccountIdentityResult) => `${identity.credential.credentialId}:${'transport' in identity.session
  ? `cookie:${identity.credential.userHandle}:${identity.session.expiresAt}` : identity.session.accessToken}`;

/** The Account API no longer accepts this session. */
const sessionEnded = (code: string | null | undefined) =>
  code === 'unauthorized' || code === 'account_session_expired' || code === 'account_session_required';

function AccountModeControl({ accountIdentity, accountLoading = false, accountName, onSignOut, onBeforeSignOut, open: controlledOpen,
  onOpenChange, navigation, items = [], LinkComponent = AccountLink, renderSummary, className = '', triggerClassName = '', styleNonce,
}: DexterAccountControlProps) {
  const [open, setOpen] = useOpenState(controlledOpen, onOpenChange);
  const [signingOut, setSigningOut] = useState(false);
  // A cookie session Dexter could not end: said beside Sign out until the next press.
  const [signOutFailed, setSignOutFailed] = useState(false);
  // The host's own sign-in when it passes one; otherwise the browser's, shared with every Account page.
  const hostSession = accountIdentity !== undefined;
  const browser = useAccountSessionStore(!hostSession);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const isOpen = useRef(open);
  isOpen.current = open;
  const changeOpen = useRef(setOpen);
  changeOpen.current = setOpen;
  // The sign-in the control shows now, read when an ending lands (the host's latest, or the browser's live one).
  const hostIdentity = useRef(accountIdentity);
  hostIdentity.current = accountIdentity;
  /**
   * The session that ended is forgotten, and onSignOut called, unless another sign-in has taken its place meanwhile
   * (C8: an ending that waited on onBeforeSignOut must not forget a sign-in that arrived during the wait). `by`:
   * `'press'` (Sign out) leaves alone only ANOTHER passkey's sign-in: the same passkey's, renewed meanwhile, is what
   * the person asked to end. `'session'` (the Account API stopped accepting it) leaves alone any other session: a
   * renewed session of the same passkey is a live one.
   */
  const signedOut = useRef((_ended: AccountIdentityResult, _by: 'press' | 'session') => undefined as void);
  signedOut.current = (ended: AccountIdentityResult, by: 'press' | 'session') => {
    const now = hostSession ? hostIdentity.current ?? null : currentAccountSession();
    if (now && (by === 'press'
      ? !samePasskey(now.credential.credentialId, ended.credential.credentialId)
      : sessionKey(now) !== sessionKey(ended))) return;
    if (!hostSession) browser.clear();
    onSignOut?.();
  };
  // C7: the app's own step before any ending the control starts. Never stops the ending, nor holds it past 3 seconds.
  const beforeEnd = useRef(onBeforeSignOut);
  beforeEnd.current = onBeforeSignOut;
  // C12: the hook is told whose session and why: `'pressed'` (Sign out) or `'ended'` (the API stopped accepting it).
  const runBeforeEnd = async (ending: AccountIdentityResult, reason: DexterSignOutStarting['reason']) => {
    const hook = beforeEnd.current;
    if (!hook) return;
    const told: DexterSignOutStarting = Object.freeze({ credentialId: ending.credential.credentialId, reason });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>(resolve => { timer = setTimeout(resolve, BEFORE_SIGN_OUT_WAIT_MS); });
    try { await Promise.race([Promise.resolve().then(() => hook(told)), waited]); } catch { /* The app's own; the sign-out goes on. */ }
    finally { clearTimeout(timer); }
  };
  // The Account API no longer accepts the session: the app's step first, then forget it here as before.
  const sessionGone = useRef((_ended: AccountIdentityResult) => undefined as void);
  sessionGone.current = (ended: AccountIdentityResult) => {
    if (!beforeEnd.current) { signedOut.current?.(ended, 'session'); return; }
    void runBeforeEnd(ended, 'ended').then(() => signedOut.current?.(ended, 'session'));
  };
  const reduced = useReducedMotion();
  const id = useId();
  const loading = hostSession ? accountLoading : browser.loading;
  // The browser's own sign-in only: Dexter has not answered for a while; the store keeps asking, Sign in stays near.
  const unreachable = !hostSession && browser.loading && browser.unreachable;
  const identity = loading ? null : hostSession ? accountIdentity : browser.identity;
  const key = identity ? sessionKey(identity) : null;
  const links = resolveAccountNavigation({ money: { href: ACCOUNT_HOME, label: 'Dexter Account' },
    agents: { href: ACCOUNT_HOME, label: 'Agents' }, ...navigation },
    identity ? { userHandle: identity.credential.userHandle } : null);
  const shift = usePanelPlacement(open, control, panel);
  usePanelDismissal(open, control, trigger, changeOpen);
  const close = () => changeOpen.current(false);
  const dismiss = () => { close(); trigger.current?.focus(); };

  // The heading: the owner's own name, else the passkey's, from the same store every Account page uses.
  const storedName = useDexterAccountName(accountName !== undefined ? null : identity);
  const title = (identity && usableName(accountName !== undefined ? accountName : storedName)) || 'Dexter Account';
  const hostItems = items.filter(item => item.requires === 'host' || (item.requires === 'account' && identity !== null));

  const signOut = async () => {
    if (!identity || signingOut) return;
    setSigningOut(true);
    setSignOutFailed(false);
    // Whatever Dexter's servers answer, this device forgets the session. Not a cookie session: only Dexter can end
    // it, so when that fails the control stays signed in and Sign out can be pressed again.
    let ended = true;
    // C7: before the request to Dexter and before this device forgets anything.
    await runBeforeEnd(identity, 'pressed');
    try { await signOutAccountIdentity({ identity }); }
    catch (cause) {
      if ('transport' in identity.session && (cause as { code?: string } | null)?.code !== 'account_session_required') ended = false;
    }
    finally {
      setSigningOut(false);
      if (ended) {
        signedOut.current?.(identity, 'press');
        if (isOpen.current) dismiss();
      } else setSignOutFailed(true);
    }
  };

  return <div className={`dx-account-control ${className}`} ref={control}>
    <style nonce={styleNonce}>{ACCOUNT_CONTROL_CSS}</style>
    <button className={`dx-account-trigger ${triggerClassName}`} ref={trigger} type="button"
      aria-label={open ? 'Close Dexter Account' : 'Open Dexter Account'} aria-expanded={open}
      aria-controls={`${id}-menu`} aria-haspopup="dialog" onClick={() => setOpen(!open)}><AccountMark/></button>
    <AnimatePresence>
      {open && <motion.section id={`${id}-menu`} role="dialog" aria-labelledby={`${id}-title`}
        className="dx-account-panel" ref={panel} style={{ right: -shift }}
        initial={{ opacity: 0, y: reduced ? 0 : -6, scale: reduced ? 1 : .985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: reduced ? 0 : -4 }}
        transition={{ duration: reduced ? 0 : .2, ease: [.25, .65, .3, 1] }}
        onAnimationComplete={() => {
          if (isOpen.current && document.activeElement === trigger.current) panel.current?.querySelector<HTMLElement>('a[href], button:not(:disabled)')?.focus();
        }}>
        <div className="dx-account-identity"><AccountFace/><div><h3 id={`${id}-title`}>{title}</h3></div></div>
        {loading ? unreachable ? <>
            <p className="dx-account-status" role="status">Can’t reach Dexter right now. Still trying.</p>
            {links.signIn !== false && <div className="dx-account-choices">
              <LinkComponent href={links.signIn?.href ?? ACCOUNT_HOME} onClick={close}>{links.signIn?.label ?? 'Sign in'}</LinkComponent>
            </div>}
          </> : <p className="dx-account-status" role="status">Checking your sign-in...</p>
          : identity ? <div key={key}>
            {renderSummary ? renderSummary(close)
              : <AccountBalance identity={identity} navigation={links} LinkComponent={LinkComponent} onNavigate={close}
                onSessionEnded={() => sessionGone.current?.(identity)} styleNonce={styleNonce}/>}
          </div>
          : <div className="dx-account-choices">
            {links.signIn !== false && <LinkComponent href={links.signIn?.href ?? ACCOUNT_HOME} onClick={close}>{links.signIn?.label ?? 'Sign in'}</LinkComponent>}
            {links.create !== false && <LinkComponent href={links.create?.href ?? ACCOUNT_HOME} onClick={close}>{links.create?.label ?? 'Create'}</LinkComponent>}
          </div>}
        {((identity && links.agents) || hostItems.length > 0) && <nav className="dx-account-destinations" aria-label="Your Dexter Account">
          {identity && links.agents && <LinkComponent href={links.agents.href} onClick={close}><AccountIcon kind="agents"/><span>{links.agents.label ?? 'Agents'}</span></LinkComponent>}
          {hostItems.map(item => <LinkComponent key={item.id} href={item.href} onClick={close}>{item.icon}<span>{item.label}</span>{item.hint && <span className="dx-account-destinationHint">{item.hint}</span>}</LinkComponent>)}
        </nav>}
        {identity && <button type="button" className="dx-account-signOut" onClick={() => void signOut()} disabled={signingOut}>
          {signingOut ? 'Signing out...' : 'Sign out'}
        </button>}
        {identity && signOutFailed && <p className="dx-account-error" role="alert">Couldn’t sign out. Try again.</p>}
      </motion.section>}
    </AnimatePresence>
  </div>;
}

/** The Account's dollar balance, Send and Receive; a link to finish opening when the Account isn't set up yet. */
function AccountBalance({ identity, onSessionEnded, ...props }: Pick<DexterAccountControlProps, 'navigation' | 'LinkComponent' | 'styleNonce'> & {
  identity: AccountIdentityResult; onNavigate: () => void; onSessionEnded: () => void;
}) {
  const { amount, partial, loading, error, refresh } = useAccountPortfolio(identity);
  const ended = useRef(onSessionEnded);
  ended.current = onSessionEnded;
  useEffect(() => { if (sessionEnded(error)) ended.current(); }, [error]);
  const Link = props.LinkComponent ?? AccountLink;
  if (error === 'not_found' || error === 'wrong_step') {
    return <Link className="dx-account-open" href={(props.navigation?.money || undefined)?.href ?? ACCOUNT_HOME} onClick={props.onNavigate}>Open your Dexter Account</Link>;
  }
  return <DexterAccountSummary amount={amount} partial={partial} loading={loading} refresh={refresh} {...props}/>;
}

function ReceiveAddressCopy({ address }: { address: string }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const copy = async () => {
    if (pending.current) return;
    pending.current = true;
    setStatus('copying');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(address);
      if (mounted.current) setStatus('copied');
    } catch {
      if (mounted.current) setStatus('error');
    } finally {
      pending.current = false;
    }
  };
  const compact = address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
  return <div className="dx-account-address">
    <button type="button" className="dx-account-copy" aria-label="Copy receive address" title={address}
      disabled={status === 'copying'} aria-busy={status === 'copying'} onClick={() => void copy()}>
      <span>{compact}</span>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {status === 'copied' ? <path d="m5 12 4 4L19 6"/> : <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/></>}
      </svg>
    </button>
    <span className="dx-account-copyFeedback" role="status" aria-live="polite">
      {status === 'copied' ? 'Copied' : status === 'error' ? 'Copy failed. Try again.' : ''}
    </span>
  </div>;
}

function DefaultSummary({ accountIdentity, ...props }: Pick<DexterAccountControlProps, 'navigation' | 'LinkComponent' | 'styleNonce'> & {
  accountIdentity: AccountIdentityResult | null; onNavigate: () => void;
}) {
  const { amount, partial, loading, refresh } = useAccountPortfolio(accountIdentity);
  return <DexterAccountSummary amount={amount} partial={partial} loading={loading} refresh={refresh} {...props}/>;
}

function AccountIcon({ kind }: { kind: 'activity' | 'agents' | 'settings' }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'activity' ? <><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></>
      : kind === 'agents' ? <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><path d="M14 6h4v5M6 14v4h5"/></>
      : <><path d="m10 3-.7 2.2-2 .9-2.1-.5-2 3.5 1.5 1.6v2.6l-1.5 1.6 2 3.5 2.1-.5 2 .9L10 21h4l.7-2.2 2-.9 2.1.5 2-3.5-1.5-1.6v-2.6l1.5-1.6-2-3.5-2.1.5-2-.9L14 3z"/><circle cx="12" cy="12" r="3"/></>}
  </svg>;
}

function accountConnectionError(code?: string) {
  if (code === 'credential_not_found') return 'No Dexter account found for this passkey on this device.';
  if (code === 'vault_not_found') return 'This passkey is not linked to a Dexter account yet.';
  if (code === 'verification_failed') return 'Passkey verification failed. Try again.';
  if (code === 'missing_credential') return 'No passkey was selected.';
  return 'Something went wrong signing in with your passkey.';
}
