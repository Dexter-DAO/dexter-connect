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
//   `serverCopy`: the SDK's `approvalServerCopy(passkeyOperation, { rpc, timeZone, deviceClaims })` as the API computed
//        it: the whole statement, which the page's `loadPasskeyApproval` compares place by place. It takes the place of
//        `lines` for an SDK that has it: a line that registers this device is blank in it, and `lines` cannot say blank.
//
// Each is optional: a prompt that carries none gets `null` for all. A prompt that carries a malformed one is
// refused, never shown with the lines dropped.

import { ConnectError } from './types';

/** What the SDK says a prompt approves, as the API sent it. */
export interface SdkApproval {
  /** The SDK's prepared approval, in the SDK's JSON, untouched; its challenge checked to be the one the passkey signs. */
  readonly passkeyOperation: Readonly<Record<string, unknown>> | null;
  /** The SDK's lines as the API sent them, untouched, in signing order. */
  readonly lines: readonly string[] | null;
  /**
   * The server's whole copy of the approval's statement, as the SDK's `approvalServerCopy` made it: the summary, every
   * line with its rows and members, and the closing row, with a blank (`null`) in each place that rests on this device.
   * Untouched, for the page's `loadPasskeyApproval` to compare; `null` when the API sends none.
   */
  readonly serverCopy: Readonly<Record<string, unknown>> | null;
}

const MAX_LINES = 64;
const MAX_LINE = 4000;
/** A bound only: the widest statement is a few thousand characters. */
const MAX_COPY = 262_144;

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameBytes(hex: string, bytes: Uint8Array): boolean {
  if (!/^(?:[0-9a-f]{2})+$/.test(hex) || hex.length !== bytes.length * 2) return false;
  return bytes.every((byte, index) => parseInt(hex.slice(index * 2, index * 2 + 2), 16) === byte);
}

/** Read the SDK's approval and lines beside a prompt. `challenge` is the 32 bytes the passkey will sign. */
export function sdkApprovalFrom(value: Readonly<Record<string, unknown>>, challenge: Uint8Array): SdkApproval {
  const operation = value.passkeyOperation, lines = value.lines, copy = value.serverCopy;
  // The copy's own shape is the SDK's to judge, place by place; connect asks only that it is one, and of a sane size.
  if (copy !== undefined && copy !== null && (!plain(copy) || !Array.isArray(copy.lines) || copy.lines.length === 0 ||
      copy.lines.length > MAX_LINES || JSON.stringify(copy).length > MAX_COPY)) {
    throw new ConnectError('account_response_malformed', 'The server\'s copy of the approval is malformed');
  }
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
    serverCopy: copy === undefined || copy === null ? null : copy as Readonly<Record<string, unknown>>,
  });
}
