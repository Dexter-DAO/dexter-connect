'use client';

/**
 * The Account's name: the owner's own name from the Account, else the name of
 * its passkey, as the phone's or browser's passkey chooser shows it. Read
 * through getAccountOverview and saved through setOwnerName; this store only
 * remembers it so every part of the page shows the same one.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { AccountIdentityResult } from './accountIdentity';
import { getAccountOverview, setOwnerName, type AccountOverview, type AccountStepView } from './accountOperations';
import { clearAccountSession, currentAccountSession, useAccountSessionStore } from './accountSession';

/** The name Create suggests, and the one the passkey gets when the field is left empty. */
export const DEFAULT_ACCOUNT_NAME = 'Dexter Account';
/** The longest name Dexter keeps for an Account. */
export const ACCOUNT_NAME_MAX = 80;

/** Names that say nothing about whose Account it is: the old product name and connect's bare fallback. */
const generic = /^(dexter|dexter wallet)$/i;
const usable = (value: unknown) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && !generic.test(name) ? name.slice(0, ACCOUNT_NAME_MAX) : null;
};

/** `owner.name` from the overview, else the passkey's name. Null when neither says whose Account it is. */
export function accountNameFrom(overview: Pick<AccountOverview, 'owner' | 'passkey'> | null | undefined): string | null {
  return usable(overview?.owner?.name) ?? usable(overview?.passkey?.name);
}

/**
 * `stored`: Dexter keeps the name. `passkey-only`: the API doesn't keep names
 * (404/405), so only the passkey carries it. `refused`: the API turned the
 * name down (invalid_name, or wrong_step before opening has started).
 * `failed`: no answer.
 */
export type AccountNameSave = 'stored' | 'passkey-only' | 'refused' | 'failed';

const codeOf = (cause: unknown) => (cause as { code?: string } | null)?.code ?? '';

/** Save the owner's name on the Account with setOwnerName. Never throws. */
export async function saveAccountName(identity: AccountIdentityResult, name: string): Promise<AccountNameSave> {
  try {
    await setOwnerName({ identity, name });
    return 'stored';
  } catch (cause) {
    const code = codeOf(cause);
    if (code === 'not_found' || code === 'http_404' || code === 'http_405') return 'passkey-only';
    if (code === 'invalid_name' || code === 'wrong_step' || code === 'http_400' || code === 'http_409') return 'refused';
    return 'failed';
  }
}

const names = new Map<string, string | null>();
/** A name typed at Create, saved once the Account's opening has started (the API answers 409 before). */
const pending = new Map<string, string>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** Record a name the page already knows: from an overview, a create, or a rename. */
export function rememberAccountName(credentialId: string, name: string | null) {
  const next = usable(name);
  if (names.has(credentialId) && names.get(credentialId) === next) return;
  names.set(credentialId, next);
  version++;
  for (const listener of listeners) listener();
}

/** A page that read the overview for its own reasons hands the name over, unless one is already known. */
export function rememberOverviewName(credentialId: string, overview: Pick<AccountOverview, 'owner' | 'passkey'>) {
  const name = accountNameFrom(overview);
  if (name || !names.has(credentialId)) rememberAccountName(credentialId, name);
}

/** @internal Create hands its name over here; the opening's first prepared step takes it. */
export function nameAtCreate(credentialId: string, name: string) {
  pending.set(credentialId, name);
  rememberAccountName(credentialId, name);
}

/**
 * Call from `openAccount`'s `onStep`. The name typed at Create is saved on the
 * Account once the first opening step has been prepared: before that the API
 * refuses it. Sent once; nothing waits on it.
 */
export function saveNameAfterOpeningStep(identity: AccountIdentityResult, view: Pick<AccountStepView, 'phase'>) {
  if (view.phase === 'preparing') return;
  const id = identity.credential.credentialId;
  const name = pending.get(id);
  if (name === undefined) return;
  pending.delete(id);
  void saveAccountName(identity, name);
}

const sessionEnded = (code: string) =>
  code === 'unauthorized' || code === 'account_session_expired' || code === 'account_session_required';

/**
 * The signed-in Account's name, or null when none is known. Reads the
 * overview once per sign-in when nothing has told the page the name yet.
 * Pass an identity to name a sign-in the host keeps itself; pass null to
 * read nothing.
 */
export function useDexterAccountName(identity?: AccountIdentityResult | null): string | null {
  const own = useAccountSessionStore(identity === undefined);
  const subject = identity === undefined ? own.identity : identity;
  const id = subject?.credential.credentialId ?? null;
  useSyncExternalStore(subscribe, () => version, () => 0);
  useEffect(() => {
    if (!subject || !id || names.has(id) || asked.has(id)) return;
    asked.add(id);
    getAccountOverview({ identity: subject })
      .then(overview => { if (!names.has(id)) rememberAccountName(id, accountNameFrom(overview)); })
      .catch(cause => {
        asked.delete(id);
        // The Account no longer accepts this sign-in: the page's own session is over.
        if (sessionEnded(codeOf(cause)) && currentAccountSession() === subject) clearAccountSession();
      });
  }, [subject, id]);
  return id ? names.get(id) ?? null : null;
}

/** @internal Tests only: forget every remembered name. */
export function resetAccountNamesForTests() {
  names.clear();
  pending.clear();
  asked.clear();
  version++;
}
