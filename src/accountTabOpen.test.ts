import { describe, expect, it } from 'vitest';
import { checkOpenTabRequest, refuseTabOpenPrf, stepPosition, tabStepMembersFrom, termsFrom, TAB_STEP_EXTRA } from './accountTabOpen';

const OFFER = 'FBvVSwMsrWkU66HBzgBxJVW1uPmUQVr99fWsBLgkMyXm';
const MINT = 'GUaY2Z2aBRfyJd5hjBsyziGNq6BPaSq5fb1zJSMZNpt2';
const NOW = Date.parse('2026-12-06T06:00:00Z');
const open = { offer: OFFER, cap: { mint: MINT, amount: '25000000' }, expiresAt: '2026-12-13T06:00:00Z' };

describe('openTab request', () => {
  it('copies a well-formed request, with the optional pins', () => {
    expect(checkOpenTabRequest(open, NOW)).toEqual({ ...open, expiresAt: '2026-12-13T06:00:00.000Z' });
    const full = { ...open, offerVersion: 3, seller: MINT, termsDigest: 'ab'.repeat(32) };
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
    ['an identity grant (openTab takes it, not the quote)', { ...open, identityGrantId: 'grant_1' }],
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
  const request = checkOpenTabRequest(open, NOW);
  const terms = termsFrom({ termsDigest: 'ab'.repeat(32), tab: OFFER, mandate: MINT, order: '1', offer: { address: OFFER, version: 1, hash: 'cd'.repeat(32) },
    seller: MINT, tariffHash: 'ef'.repeat(32), graceSeconds: 900, tail: '0', cap: '25000000', expiresAt: String(Date.parse(open.expiresAt) / 1000),
    maximumInterest: '0', sellerFeeBps: 0 });
  const budget = (purchase?: string) => ({ name: 'budget', signers: [OFFER], approval: { by: 'passkey' }, group: 0,
    measured: { wireBytes: 1, addresses: 1, signatures: 1 }, [TAB_STEP_EXTRA.budget]: { asset: MINT, ceiling: '25000000' },
    ...(purchase === undefined ? {} : { purchase }) });

  it('counts members and lines: one purchase\'s members are one line, kept in order, up to nine lines', () => {
    const nine = Array.from({ length: 9 }, () => budget());
    expect(tabStepMembersFrom(nine, { opener: OPENER, request, terms })).toMatchObject({ memberCount: 9, lineCount: 9 });
    expect(() => tabStepMembersFrom([...nine, budget()], { opener: OPENER, request, terms }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    // Twelve members, four of them one purchase and four another: six lines.
    const grouped = [budget('a'), budget('a'), budget('a'), budget('a'), budget('b'), budget('b'), budget('b'), budget('b'), budget(), budget(), budget(), budget()];
    const read = tabStepMembersFrom(grouped, { opener: OPENER, request, terms });
    expect(read).toMatchObject({ memberCount: 12, lineCount: 6 });
    expect(read.members.map(member => member.purchase)).toEqual(['a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', null, null, null, null]);
    // A mark that names its parts passes through untouched; members sharing it are one line.
    const mark = { name: 'own-money setup', parts: ['create_financier_custody', 'open_funding_facility'] };
    const marked = tabStepMembersFrom([{ ...budget(), purchase: mark }, { ...budget(), purchase: mark }, budget()], { opener: OPENER, request, terms });
    expect(marked).toMatchObject({ memberCount: 3, lineCount: 2 });
    expect(marked.members[0].purchase).toEqual(mark);
    expect(() => tabStepMembersFrom([], { opener: OPENER, request, terms }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it('keeps a member\'s own facts untouched, unknown ones too, and the API\'s line as data', () => {
    const [member] = tabStepMembersFrom([{ ...budget(), line: 'A budget of 25 USDC for this Tab.', newFact: { x: 1 } }], { opener: OPENER, request, terms }).members;
    expect(member).toMatchObject({ kind: 'budget', name: 'budget', group: 0, apiLine: 'A budget of 25 USDC for this Tab.', grants: null });
    expect(member.facts).toEqual({ budget: { asset: MINT, ceiling: '25000000' }, newFact: { x: 1 } });
  });

  it('places each prompt among the prompts the API counts', () => {
    expect(stepPosition(0, 3)).toEqual({ index: 1, of: 3 });
    expect(stepPosition(2, 1)).toEqual({ index: 3, of: 3 });
    expect(stepPosition(0, null)).toBeNull();
  });
});
