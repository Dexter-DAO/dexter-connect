import { describe, expect, it } from 'vitest';
import { checkOpenTabRequest, refuseTabOpenPrf, stepPosition, tabStepMembersFrom, TAB_STEP_EXTRA } from './accountTabOpen';

const OFFER = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const MINT = 'GUaY2Z2aBRfyJd5hjBsyziGNq6BPaSq5fb1zJSMZNpt2';
const NOW = Date.parse('2026-12-06T06:00:00Z');
const open = { offer: OFFER, cap: { mint: MINT, amount: '25000000' }, expiresAt: '2026-12-13T06:00:00Z' };

describe('openTab request', () => {
  it('copies a well-formed request, with the optional pins', () => {
    expect(checkOpenTabRequest(open, NOW)).toEqual({ ...open, expiresAt: '2026-12-13T06:00:00.000Z' });
    const full = { ...open, offerVersion: 3, seller: MINT, termsDigest: 'ab'.repeat(32), identityGrantId: 'grant_01J9:abc' };
    expect(checkOpenTabRequest(full, NOW)).toEqual({ ...full, expiresAt: '2026-12-13T06:00:00.000Z' });
  });

  it.each([
    ['no offer', { ...open, offer: undefined }],
    ['an offer that is not an address', { ...open, offer: 'bookstore' }],
    ['a fractional offer version', { ...open, offerVersion: 1.5 }],
    ['a zero cap', { ...open, cap: { mint: MINT, amount: '0' } }],
    ['a decimal cap', { ...open, cap: { mint: MINT, amount: '2.5' } }],
    ['a cap above u64', { ...open, cap: { mint: MINT, amount: '18446744073709551616' } }],
    ['a cap without a mint', { ...open, cap: { amount: '5' } }],
    ['an expiry in the past', { ...open, expiresAt: '2026-12-01T00:00:00Z' }],
    ['no expiry', { ...open, expiresAt: undefined }],
    ['an uppercase digest', { ...open, termsDigest: 'AB'.repeat(32) }],
    ['a short digest', { ...open, termsDigest: 'ab' }],
    ['a grant id with spaces', { ...open, identityGrantId: 'a b' }],
    ['an unknown field', { ...open, payee: OFFER }],
  ])('refuses %s with invalid_tab_open', (_label, request) => {
    expect(() => checkOpenTabRequest(request, NOW)).toThrow(expect.objectContaining({ code: 'invalid_tab_open' }));
  });

  it('refuses a PRF request', () => {
    expect(() => refuseTabOpenPrf({ prf: { inputs: { first: new Uint8Array(32) }, onOutput: () => {} } }))
      .toThrow(expect.objectContaining({ code: 'prf_not_allowed' }));
    expect(() => refuseTabOpenPrf({})).not.toThrow();
  });
});


describe('a passkey step\'s members', () => {
  const OPENER = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
  const TAB = OFFER;
  const request = checkOpenTabRequest(open, NOW);
  const budget = { name: 'budget', signers: [OFFER], approval: { by: 'passkey' }, group: 0,
    measured: { wireBytes: 1, addresses: 1, signatures: 1 }, [TAB_STEP_EXTRA.budget]: { asset: MINT, ceiling: '25000000' } };

  it('takes up to nine members, and refuses ten', () => {
    const nine = Array.from({ length: 9 }, () => budget);
    expect(tabStepMembersFrom(nine, { opener: OPENER, request, tab: TAB })).toHaveLength(9);
    expect(() => tabStepMembersFrom([...nine, budget], { opener: OPENER, request, tab: TAB }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    expect(() => tabStepMembersFrom([], { opener: OPENER, request, tab: TAB }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it('places each prompt among the prompts the API counts', () => {
    expect(stepPosition(0, 3)).toEqual({ index: 1, of: 3 });
    expect(stepPosition(2, 1)).toEqual({ index: 3, of: 3 });
    expect(stepPosition(0, null)).toBeNull();
  });
});
