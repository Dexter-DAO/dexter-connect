// @dexterai/connect: what the SDK says a passkey approval covers, carried to the page untouched.
//
// The SDK words every approval itself: one line per member of the list the passkey signs, computed from the
// instructions it verified (`accountPasskeyStatement(operation, facts)`; @dexterai/account's README: "no call takes a
// line, a summary or a statement as input, and text a server sends is never shown as what the person approves"), and a
// packed SDK refuses, before any prompt, a money-moving target that has no approved line. connect writes no sentence
// for an approval and checks none. It carries what the API sends with a prompt, untouched:
//
//   W10  `passkeyOperation`: the SDK's prepared approval (PreparedAccountPasskeyOperation) in the SDK's own JSON
//        (bigint as `{ "bigint": "<decimal>" }`, bytes as `{ "bytes": "<lowercase hex>" }`, as the SDK's
//        storeAccountPasskeyAttempt writes them), so the page's SDK can verify it and compute the lines from it.
//        connect reads one field: the challenge of its one authorization, which must be the challenge the passkey
//        is about to sign; otherwise the prompt is refused before the passkey is asked.
//   W11  `lines`: the SDK's lines for the prompt as the API computed them (accountPasskeyStatement's output, in
//        signing order). Text a server sends: the page compares it with the lines its own SDK computes from
//        `passkeyOperation`, and shows the SDK's.
//
// Both are optional: a prompt that carries neither gets `null` for both. A prompt that carries a malformed one is
// refused, never shown with the lines dropped.

import { ConnectError } from './types';

/** What the SDK says a prompt approves, as the API sent it. */
export interface SdkApproval {
  /** The SDK's prepared approval, in the SDK's JSON, untouched; its challenge checked to be the one the passkey signs. */
  readonly passkeyOperation: Readonly<Record<string, unknown>> | null;
  /** The SDK's lines as the API sent them, untouched, in signing order. */
  readonly lines: readonly string[] | null;
}

const MAX_LINES = 64;
const MAX_LINE = 4000;

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameBytes(hex: string, bytes: Uint8Array): boolean {
  if (!/^(?:[0-9a-f]{2})+$/.test(hex) || hex.length !== bytes.length * 2) return false;
  return bytes.every((byte, index) => parseInt(hex.slice(index * 2, index * 2 + 2), 16) === byte);
}

/** Read the SDK's approval and lines beside a prompt. `challenge` is the 32 bytes the passkey will sign. */
export function sdkApprovalFrom(value: Readonly<Record<string, unknown>>, challenge: Uint8Array): SdkApproval {
  const operation = value.passkeyOperation, lines = value.lines;
  if (lines !== undefined && lines !== null && (!Array.isArray(lines) || lines.length > MAX_LINES ||
      !lines.every(line => typeof line === 'string' && line.length > 0 && line.length <= MAX_LINE))) {
    throw new ConnectError('account_response_malformed', 'The approval\'s lines are malformed');
  }
  if (operation !== undefined && operation !== null) {
    const authorizations = plain(operation) ? operation.authorizations : undefined;
    const first = Array.isArray(authorizations) && authorizations.length === 1 ? authorizations[0] : undefined;
    const signed = plain(first) ? first.challenge : undefined;
    // The approval the page's SDK verifies must be the one the passkey signs: one authorization, its challenge this one.
    if (!plain(signed) || typeof signed.bytes !== 'string' || !sameBytes(signed.bytes, challenge)) {
      throw new ConnectError('account_challenge_refused', 'The SDK approval sent with the prompt is not the one the passkey signs');
    }
  }
  return Object.freeze({
    passkeyOperation: operation === undefined || operation === null ? null : operation as Readonly<Record<string, unknown>>,
    lines: lines === undefined || lines === null ? null : Object.freeze([...(lines as string[])]),
  });
}
