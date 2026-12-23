import { describe, expect, it } from 'vitest';
import { sdkApprovalFrom } from './approvalLines';

// The SDK's prepared approval as its own JSON writes it (bigint as { bigint }, bytes as { bytes } hex), trimmed to the
// fields this test needs; connect reads only its one authorization's challenge.
const challenge = new Uint8Array(32).fill(9);
const operation = (challengeHex = '09'.repeat(32), authorizations = 1) => ({
  profile: 'account-passkey-attempt-v2',
  feePayer: 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm',
  target: { programAddress: 'GrJceeUic9qxWid6wzLXqcLqy7oYeDfugQc2wyhbwfRK', accounts: [], data: { bytes: '0102' } },
  trailingInstructions: [],
  targetDigest: { bytes: 'ab'.repeat(32) },
  authorizations: Array.from({ length: authorizations }, () => ({ nonce: { bigint: '7' }, challenge: { bytes: challengeHex } })),
});
const lines = ['Let this device open Tabs for your Account.', 'Open a Tab with Paperlane, up to 25.00 devnet USDC, until Dec 13, 2026, 1:00 AM EST.'];

describe('the SDK\'s approval and lines beside a prompt', () => {
  it('carries both untouched, and nothing when the API sends neither', () => {
    expect(sdkApprovalFrom({}, challenge)).toEqual({ passkeyOperation: null, lines: null });
    expect(sdkApprovalFrom({ passkeyOperation: null, lines: null }, challenge)).toEqual({ passkeyOperation: null, lines: null });
    const sent = operation();
    const read = sdkApprovalFrom({ passkeyOperation: sent, lines }, challenge);
    // The same object, not a copy connect rewrote; the same strings, in the same order.
    expect(read.passkeyOperation).toBe(sent);
    expect(read.lines).toEqual(lines);
    expect(Object.isFrozen(read.lines)).toBe(true);
  });

  it.each([
    ['another challenge', () => operation('0a'.repeat(32))],
    ['a challenge in another encoding', () => ({ ...operation(), authorizations: [{ challenge: 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk' }] })],
    ['two authorizations', () => operation('09'.repeat(32), 2)],
    ['no authorizations', () => ({ ...operation(), authorizations: [] })],
    ['an approval that is not an object', () => 'operation'],
  ])('refuses an SDK approval with %s before the passkey is asked', (_label, build) => {
    expect(() => sdkApprovalFrom({ passkeyOperation: build() }, challenge)).toThrow(expect.objectContaining({ code: 'account_challenge_refused' }));
  });

  it.each([
    ['lines that are not a list', 'one line'],
    ['an empty line', ['']],
    ['a line that is not text', [1]],
  ])('refuses %s rather than show the prompt without them', (_label, sent) => {
    expect(() => sdkApprovalFrom({ lines: sent }, challenge)).toThrow(expect.objectContaining({ code: 'account_response_malformed' }));
  });
});
