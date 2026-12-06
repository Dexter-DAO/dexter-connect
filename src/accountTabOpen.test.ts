import { describe, expect, it } from 'vitest';
import { checkOpenTabRequest, refuseTabOpenPrf, stepPosition, tabStepMembersFrom, TAB_MEMBER_FIELDS as F } from './accountTabOpen';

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
  const request = checkOpenTabRequest({ ...open, seller: MINT }, NOW);
  const register = { action: 'create_actor', line: 'Let this device open Tabs for your Account.', details: { [F.actorKey]: OPENER } };
  const approve = { action: 'create_mandate', line: 'Let this device open one Tab with the store, up to 25 USDC, until Dec 13.',
    details: { [F.opener]: OPENER, [F.seller]: MINT, [F.cap]: { mint: MINT, amount: '25000000' }, [F.expiresAt]: '2026-12-13T06:00:00Z' } };

  it('names each member of one approval in order: register this device and approve the Tab, under one prompt', () => {
    expect(tabStepMembersFrom([register, approve], { opener: OPENER, request })).toEqual([
      { kind: 'register-device', action: 'create_actor', line: register.line },
      { kind: 'approve-tab', action: 'create_mandate', line: approve.line },
    ]);
    // Until the lines are joined the register step arrives alone.
    expect(tabStepMembersFrom([register], { opener: OPENER, request })).toHaveLength(1);
    expect(tabStepMembersFrom([{ action: 'create_custody', line: 'Set up where your Tab money is held.' }], { opener: OPENER, request }))
      .toEqual([{ kind: 'custody-setup', action: 'create_custody', line: 'Set up where your Tab money is held.' }]);
  });

  it.each([
    ['an instruction connect does not know', [approve, { action: 'transfer', line: 'Send 25 USDC.' }]],
    ['another device\'s key', [{ ...register, details: { [F.actorKey]: MINT } }, approve]],
    ['another opener', [{ ...approve, details: { ...approve.details, [F.opener]: MINT } }]],
    ['another seller', [{ ...approve, details: { ...approve.details, [F.seller]: OPENER } }]],
    ['a larger cap', [{ ...approve, details: { ...approve.details, [F.cap]: { mint: MINT, amount: '25000001' } } }]],
    ['another token', [{ ...approve, details: { ...approve.details, [F.cap]: { mint: OPENER, amount: '25000000' } } }]],
    ['a later expiry', [{ ...approve, details: { ...approve.details, [F.expiresAt]: '2026-12-14T06:00:00Z' } }]],
    ['no statement line', [{ ...approve, line: '' }]],
    ['no members', []],
  ])('refuses the whole step for %s, before the prompt', (_label, members) => {
    expect(() => tabStepMembersFrom(members, { opener: OPENER, request })).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it('takes up to nine members, and refuses ten', () => {
    const nine = [register, approve, ...Array.from({ length: 7 }, () => ({ action: 'create_custody', line: 'Set up custody.' }))];
    expect(tabStepMembersFrom(nine, { opener: OPENER, request })).toHaveLength(9);
    expect(() => tabStepMembersFrom([...nine, approve], { opener: OPENER, request })).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it('places each step among the steps the API sent', () => {
    expect(stepPosition(0, 3)).toEqual({ index: 1, of: 3 });
    expect(stepPosition(2, 1)).toEqual({ index: 3, of: 3 });
    expect(stepPosition(0, null)).toBeNull();
  });
});
