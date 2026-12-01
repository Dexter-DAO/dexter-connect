// Wallet-only sign-in — the P0c "recover" verb.
//
// Re-points this browser at an existing Dexter Wallet via a discoverable
// passkey assertion. Mints NO account session (Branch ruling 2026-07-05: the
// wallet IS the sign-in) — contrast passkeyLogin, which returns Supabase
// tokens. Ceremony: recover-challenge → assertion → recover-verify → vault
// status → setActiveHandle. Persistence happens ONLY after the vault is
// confirmed (fixes the donor quirk where a vaultless handle got persisted).
//
// FIRE ON TAP ONLY: never call this on mount. iOS ≤17.3 grants one
// gesture-less WebAuthn get() "freebie" whose consumption can hang the next
// modal get(); 17.4+ replaces it with opaque rate limiting. The UI copy for
// this verb is "Connect Dexter" — "recover" is a code name that must
// never reach a user (SPEC P1.4).

import { startAuthentication, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

import type {
  RecoverOutcome,
  RecoverVault,
  RecoverWalletConfig,
  WalletIdentityProof,
  WalletStoreMode,
} from './types';
import { ConnectError, parseWalletIdentityProof, resolveWalletStoreMode } from './types';
import { shouldUsePopup, openCeremonyPopup } from './popup';
import { activateRecoveredVault } from './walletActivation';
import { readErrorCode } from './httpError';
import {
  classifyWebAuthnRejection,
  immediateAuthentication,
  immediateGetSupported,
  primeImmediateSupport,
} from './immediate';
import { resolveDexterApiBase, resolveDexterRpId } from './trust';

import { clearPendingCreation } from './pendingCreation';

const ANON_SIGN_BASE = '/api/passkey-anon/sign';

// Resolve the immediate-mode capability probe at module load so the tap-time
// read is already settled — no fresh await between the user gesture and
// navigator.credentials.get() (see immediate.ts).
primeImmediateSupport();

/**
 * @deprecated Dexter Wallet sign-in. Use `signInAccountIdentity` for the Dexter Account. Kept until dexter-fe's pages move; to be removed.
 */
export async function recoverWallet(config: RecoverWalletConfig = {}): Promise<RecoverOutcome> {
  let apiBase: string;
  let walletStore: WalletStoreMode;
  try {
    apiBase = resolveDexterApiBase(config.apiBase);
  } catch (err) {
    return netError('untrusted_api_base', err);
  }
  try {
    walletStore = resolveWalletStoreMode(config.walletStore);
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      error: err instanceof ConnectError ? err : new ConnectError('invalid_wallet_store_mode'),
    };
  }
  // Hosted-popup transport: on any non-Dexter origin the ceremony runs in a
  // popup on dexter.cash and the OUTCOME comes back over postMessage. A
  // completed ceremony travels ok:true even when the user declined — popup
  // infra failures are the only transport-level errors.
  if (shouldUsePopup(config.transport)) {
    let outcome: RecoverOutcome;
    try {
      outcome = await openCeremonyPopup<RecoverOutcome>('recover', {
        connectHost: config.connectHost,
        preferImmediate: config.preferImmediate,
        ...(walletStore === 'provisional' ? { walletStore } : {}),
      });
    } catch (err) {
      const ce =
        err instanceof ConnectError
          ? err
          : new ConnectError('popup_failed', err instanceof Error ? err.message : String(err));
      // Closing the sign-in window IS a cancel, not a failure.
      if (ce.code === 'popup_closed') return { ok: false, reason: 'cancelled' };
      return { ok: false, reason: 'error', error: ce };
    }
    // In commit mode the receiver's inline run wrote dexter.cash localStorage,
    // so mirror it on the CALLER's origin (same discipline as enroll). In
    // provisional mode neither origin may change its active handle/roster.
    if (outcome.ok) {
      try {
        outcome = {
          ...outcome,
          walletIdentityProof: parseWalletIdentityProof(
            outcome.walletIdentityProof,
          ),
        };
      } catch (err) {
        return netError('wallet_identity_proof_malformed', err);
      }
      if (walletStore === 'commit') {
        activateRecoveredVault(
          outcome.userHandle,
          outcome.credentialId,
          outcome.vault,
          outcome.walletIdentityProof,
        );
      }
    }
    return outcome;
  }

  if (typeof navigator === 'undefined' || !browserSupportsWebAuthn()) {
    return {
      ok: false,
      reason: 'error',
      error: new ConnectError('webauthn_unsupported', 'WebAuthn unavailable in this environment'),
    };
  }

  const onPhase = config.onPhase;

  onPhase?.('challenge');
  let options: PublicKeyCredentialRequestOptionsJSON;
  try {
    const res = await fetch(`${apiBase}${ANON_SIGN_BASE}/recover-challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) return { ok: false, reason: 'error', error: new ConnectError(await readErrorCode(res)) };
    const serverOptions = ((await res.json()) as {
      options: PublicKeyCredentialRequestOptionsJSON;
    }).options;
    if (!serverOptions?.challenge) {
      return {
        ok: false,
        reason: 'error',
        error: new ConnectError('recover_challenge_malformed', 'no challenge in response'),
      };
    }
    options = { ...serverOptions, rpId: resolveDexterRpId(serverOptions.rpId) };
  } catch (err) {
    if (err instanceof ConnectError && err.code === 'untrusted_rp_id') {
      return { ok: false, reason: 'error', error: err };
    }
    return netError('recover_challenge_failed', err);
  }

  onPhase?.('passkey');
  const useImmediate = Boolean(config.preferImmediate) && (await immediateGetSupported());
  let credential: AuthenticationResponseJSON;
  try {
    credential = useImmediate
      ? await immediateAuthentication(options)
      : await startAuthentication({ optionsJSON: options });
  } catch (err) {
    if (classifyWebAuthnRejection(err)) {
      // Immediate mode rejects instantly when this device has no discoverable
      // passkey; a modal rejection is the user dismissing the sheet.
      return { ok: false, reason: useImmediate ? 'no_credential' : 'cancelled' };
    }
    return {
      ok: false,
      reason: 'error',
      error: new ConnectError('webauthn_failed', err instanceof Error ? err.message : String(err)),
    };
  }

  onPhase?.('verifying');
  let userHandle: string;
  let credentialId: string;
  let walletIdentityProof: WalletIdentityProof;
  try {
    const res = await fetch(`${apiBase}${ANON_SIGN_BASE}/recover-verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    // 404 = the passkey exists locally but maps to no server row — offer create.
    if (res.status === 404) return { ok: false, reason: 'no_credential' };
    if (!res.ok) return { ok: false, reason: 'error', error: new ConnectError(await readErrorCode(res)) };
    const data = (await res.json()) as {
      verified?: boolean;
      credentialId: string;
      userHandle: string;
      walletIdentityProof?: unknown;
    };
    if (data.verified !== true || data.credentialId !== credential.id
      || typeof data.userHandle !== 'string' || !data.userHandle) {
      throw new ConnectError('recover_verify_malformed');
    }
    userHandle = data.userHandle;
    credentialId = data.credentialId;
    walletIdentityProof = parseWalletIdentityProof(data.walletIdentityProof);
  } catch (err) {
    return netError('recover_verify_failed', err);
  }

  // Vault hydration (still 'verifying' — no new user-visible phase). The verify
  // endpoint returns no vault payload, so the verb absorbs the status fetch the
  // fe hook used to do — one call for consumers, and the persistence gate below.
  let vault: RecoverVault;
  try {
    const res = await fetch(
      `${apiBase}/api/passkey-vault-anon/status?user_handle=${encodeURIComponent(userHandle)}`,
    );
    if (!res.ok) return { ok: false, reason: 'error', error: new ConnectError(await readErrorCode(res)) };
    const data = (await res.json()) as {
      hasVault?: boolean;
      vault?: {
        vaultPda: string;
        swigAddress: string;
        receiveAddress?: string | null;
        isActivated?: boolean;
        walletLabel?: string | null;
      } | null;
    };
    if (!data.hasVault || !data.vault) {
      // The server just verified this credential. Resume its original identity
      // when enrollment stopped before /initialize; never register another key
      // or grant agent spending as part of recovery.
      const initialized = await fetch(`${apiBase}/api/passkey-vault-anon/initialize`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${walletIdentityProof.token}`,
        },
        body: JSON.stringify({ userHandle, credentialId }),
      });
      if (!initialized.ok) return { ok: false, reason: 'error', error: new ConnectError(await readErrorCode(initialized)) };
      const created = await initialized.json();
      if (!created.vaultPda || !created.swigStateAddress) throw new ConnectError('initialize_malformed');
      data.vault = {
        vaultPda: created.vaultPda,
        swigAddress: created.swigStateAddress,
        receiveAddress: created.receiveAddress ?? null,
        walletLabel: created.walletLabel ?? null,
        isActivated: false,
      };
    }
    vault = {
      vaultPda: data.vault.vaultPda,
      swigAddress: data.vault.swigAddress,
      receiveAddress: data.vault.receiveAddress ?? null,
      isActivated: Boolean(data.vault.isActivated),
      walletLabel: data.vault.walletLabel ?? null,
    };
  } catch (err) {
    return netError('vault_status_failed', err);
  }

  // In commit mode persist ONLY now that the vault is confirmed — and carry
  // label + credentialId into the roster (eject's Signal-API prune wants the
  // credentialId). Provisional callers explicitly commit after approval.
  if (walletStore === 'commit') {
    activateRecoveredVault(
      userHandle,
      credentialId,
      vault,
      walletIdentityProof,
    );
  }
  clearPendingCreation(credentialId);
  return { ok: true, userHandle, credentialId, vault, walletIdentityProof };
}

function netError(code: string, err: unknown): RecoverOutcome {
  return {
    ok: false,
    reason: 'error',
    error: new ConnectError(code, err instanceof Error ? err.message : String(err)),
  };
}
