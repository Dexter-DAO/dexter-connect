'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { AccountIdentityResult } from './accountIdentity';
import { ConnectError } from './types';
import { fetchAccountPortfolio, type AccountPortfolio } from './accountPortfolio';

export interface UseAccountPortfolio extends AccountPortfolio {
  readonly loading: boolean;
  /** The API's error code when the last read failed (`unauthorized` once the session has ended); otherwise `null`. */
  readonly error: string | null;
  refresh(): Promise<void>;
}

interface OwnedPortfolio extends AccountPortfolio {
  key: string | null;
  loading: boolean;
  error: string | null;
}

/** Mount while the account panel is open and the owner's Dexter Account session is known. */
export function useAccountPortfolio(identity: AccountIdentityResult | null): UseAccountPortfolio {
  // One key per session: a cookie session has no token, so its passkey's handle and its expiry name it.
  const key = identity === null ? null : JSON.stringify([
    identity.credential.userHandle, identity.credential.credentialId,
    'transport' in identity.session ? ['cookie', identity.session.expiresAt] : identity.session.accessToken,
  ]);
  const currentKey = useRef(key);
  const currentIdentity = useRef(identity);
  currentKey.current = key;
  currentIdentity.current = identity;
  const generation = useRef(0);
  const inFlight = useRef<{
    key: string;
    controller: AbortController;
    promise: Promise<void>;
  } | null>(null);
  const [state, setState] = useState<OwnedPortfolio>({
    key, amount: null, partial: false, balances: null, loading: key !== null, error: null,
  });

  const refresh = useCallback((): Promise<void> => {
    if (currentKey.current !== key) return Promise.resolve();
    const selected = currentIdentity.current;
    if (key === null || selected === null) return Promise.resolve();
    if (inFlight.current?.key === key) return inFlight.current.promise;
    inFlight.current?.controller.abort();
    const request = ++generation.current;
    const controller = new AbortController();
    setState({ key, amount: null, partial: false, balances: null, loading: true, error: null });
    const promise = (async () => {
      try {
        const portfolio = await fetchAccountPortfolio(selected, { signal: controller.signal });
        if (!controller.signal.aborted && currentKey.current === key && generation.current === request) {
          setState({ key, ...portfolio, loading: false, error: null });
        }
      } catch (cause) {
        if (!controller.signal.aborted && currentKey.current === key && generation.current === request) {
          setState({ key, amount: null, partial: false, balances: null, loading: false,
            error: cause instanceof ConnectError ? cause.code : 'account_unavailable' });
        }
      } finally {
        if (inFlight.current?.controller === controller) inFlight.current = null;
      }
    })();
    inFlight.current = { key, controller, promise };
    return promise;
  }, [key]);

  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
      inFlight.current?.controller.abort();
      inFlight.current = null;
    };
  }, [refresh]);

  // Render-time ownership prevents a previous amount flashing during the
  // interval between an Account change and the next effect.
  const visible = state.key === key && key !== null ? state
    : { amount: null, partial: false, balances: null, loading: key !== null, error: null };
  return {
    amount: visible.amount, partial: visible.partial, balances: visible.balances,
    loading: visible.loading, error: visible.error, refresh,
  };
}
