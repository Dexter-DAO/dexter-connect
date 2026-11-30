// @dexterai/connect: sign caller-supplied Account challenge bytes with a passkey.
//
// The Account SDK (`@dexterai/account/browser`) computes the challenge, e.g. S1's
// DEXTER:ACCOUNT-AUTHORITY:2 digest, assembles the signed transaction, and
// normalizes the signature in one place. This call only runs the WebAuthn
// ceremony and returns the assertion exactly as the authenticator produced it:
// the signature stays DER, nothing is converted, retried or substituted.

import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import { bytesToBase64url } from './base64';

/** The request that opened this review, so the result can return to the same app request. */
export interface AccountConnectionRequest {
  /** The requesting app as shown to the owner, e.g. "ChatGPT" or "Claude". */
  app: string;
  origin: string;
  returnUrl?: string;
  state?: string;
}

/** The principal being acted for (a person or a company). Context only: it grants nothing. */
export interface AccountPrincipalContext {
  kind: 'person' | 'company';
  address: string;
  name?: string;
}

export interface SignAccountChallengeConfig {
  /** The exact bytes to sign. Passed to WebAuthn unchanged (base64url-encoded as the challenge). */
  challenge: Uint8Array;
  /** Relying-party id. Passed through when given; never defaulted here. */
  rpId?: string;
  /** Restrict the ceremony to these credential ids (base64url). */
  allowCredentialIds?: readonly string[];
  /** Milliseconds before the browser abandons the ceremony. */
  timeoutMs?: number;
  connectionRequest?: AccountConnectionRequest;
  principal?: AccountPrincipalContext;
}

/** Every field base64url, as WebAuthn returned it. `signature` is the authenticator's DER signature. */
export interface AccountChallengeAssertion {
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
  userHandle: string | null;
}

export type SignAccountChallengeResult =
  | {
      status: 'signed';
      assertion: AccountChallengeAssertion;
      connectionRequest?: AccountConnectionRequest;
      principal?: AccountPrincipalContext;
    }
  | { status: 'cancelled'; connectionRequest?: AccountConnectionRequest }
  | {
      status: 'refused';
      reason: 'webauthn_unavailable' | 'invalid_challenge' | 'credential_not_allowed' | 'webauthn_failed';
      detail?: string;
      connectionRequest?: AccountConnectionRequest;
    };

const MAX_CHALLENGE_BYTES = 1024;

export async function signAccountChallenge(config: SignAccountChallengeConfig): Promise<SignAccountChallengeResult> {
  const { connectionRequest, principal } = config;
  const refused = (reason: Extract<SignAccountChallengeResult, { status: 'refused' }>['reason'], detail?: string): SignAccountChallengeResult =>
    ({ status: 'refused', reason, ...(detail ? { detail } : {}), ...(connectionRequest ? { connectionRequest } : {}) });

  if (!(config.challenge instanceof Uint8Array) || config.challenge.length < 16 || config.challenge.length > MAX_CHALLENGE_BYTES) {
    return refused('invalid_challenge', 'challenge must be 16 to 1024 bytes');
  }
  if (!browserSupportsWebAuthn()) return refused('webauthn_unavailable');

  const allow = config.allowCredentialIds?.filter((id) => typeof id === 'string' && id.length > 0) ?? [];
  let credential;
  try {
    credential = await startAuthentication({
      optionsJSON: {
        challenge: bytesToBase64url(config.challenge),
        ...(config.rpId ? { rpId: config.rpId } : {}),
        ...(allow.length ? { allowCredentials: allow.map((id) => ({ id, type: 'public-key' as const })) } : {}),
        userVerification: 'required',
        ...(config.timeoutMs ? { timeout: config.timeoutMs } : {}),
      },
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : '';
    if (name === 'NotAllowedError' || name === 'AbortError') {
      return { status: 'cancelled', ...(connectionRequest ? { connectionRequest } : {}) };
    }
    return refused('webauthn_failed', cause instanceof Error ? cause.message : String(cause));
  }
  if (allow.length && !allow.includes(credential.id)) return refused('credential_not_allowed');

  return {
    status: 'signed',
    assertion: {
      credentialId: credential.id,
      authenticatorData: credential.response.authenticatorData,
      clientDataJSON: credential.response.clientDataJSON,
      signature: credential.response.signature,
      userHandle: credential.response.userHandle ?? null,
    },
    ...(connectionRequest ? { connectionRequest } : {}),
    ...(principal ? { principal } : {}),
  };
}
