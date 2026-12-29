import { describe, expect, it } from 'vitest';
import { ownerList, tabWorld, termsJson } from './__tests__/tabOpenFixtures';
import { checkOpenTabRequest, checkQuotedTerms, checkSameTerms, refuseTabOpenPrf, stepPosition, tabStepMembersFrom, termsFrom } from './accountTabOpen';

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
    ['an empty time zone', { ...open, timeZone: '' }],
    ['a time zone that is a number', { ...open, timeZone: -5 }],
    ['a time zone no one knows', { ...open, timeZone: 'Mars/Olympus' }],
    ['a 65-character time zone', { ...open, timeZone: 'A'.repeat(65) }],
  ])('refuses %s with invalid_tab_open', (_label, request) => {
    expect(() => checkOpenTabRequest(request, NOW)).toThrow(expect.objectContaining({ code: 'invalid_tab_open' }));
  });

  it.each(['America/New_York', 'UTC', 'Asia/Kolkata'])('carries the reader\'s time zone %s exactly as given', timeZone => {
    const checked = checkOpenTabRequest({ ...open, timeZone }, NOW);
    expect(checked).toEqual({ ...open, expiresAt: '2026-12-13T06:00:00.000Z', timeZone });
    expect(Object.isFrozen(checked)).toBe(true);
    // Absent stays absent: no key, not an empty one.
    expect('timeZone' in checkOpenTabRequest(open, NOW)).toBe(false);
  });

  it('refuses a time zone in the words of the other fields', () => {
    expect(() => checkOpenTabRequest({ ...open, timeZone: 'Mars/Olympus' }, NOW))
      .toThrow(expect.objectContaining({ code: 'invalid_tab_open', message: 'timeZone must be an IANA time zone name' }));
  });

  it('refuses a PRF request', () => {
    expect(() => refuseTabOpenPrf({ prf: { inputs: { first: new Uint8Array(32) }, onOutput: () => {} } }))
      .toThrow(expect.objectContaining({ code: 'prf_not_allowed' }));
    expect(() => refuseTabOpenPrf({})).not.toThrow();
  });
});


describe('a passkey step\'s members', () => {
  const OPENER = '9wuBuHJrHiBtUPyfJEFgJDRVvWmfRtMTY4uG4msotLch';
  const w = tabWorld({ opener: OPENER, mint: MINT, offer: OFFER, expiresAt: String(Date.parse(open.expiresAt) / 1000) });
  const request = checkOpenTabRequest(open, NOW);
  const terms = termsFrom(termsJson(w));
  const expected = { opener: OPENER, request, terms };
  const budget = () => ownerList(w, { register: false, setup: false }).find(step => step.name === 'budget')!;
  const alone = () => { const { purchase: _gone, ...rest } = budget(); return rest; };

  it('counts members and lines: a purchase\'s members are one line, the setup\'s one line, kept in order, up to nine lines', () => {
    const nine = Array.from({ length: 9 }, alone);
    expect(tabStepMembersFrom(nine, expected)).toMatchObject({ kind: 'budget', memberCount: 9, lineCount: 9 });
    expect(() => tabStepMembersFrom([...nine, alone()], expected)).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    // Members sharing the SDK's purchase mark are one line; so are those sharing its setup mark.
    const first = ownerList(w);
    expect(tabStepMembersFrom(first, expected)).toMatchObject({ memberCount: 7, lineCount: 3 });
    expect(tabStepMembersFrom([...first.slice(0, 4), alone(), ...first.slice(5)], expected)).toMatchObject({ memberCount: 7, lineCount: 4 });
    expect(() => tabStepMembersFrom([], expected)).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it('keeps a member\'s own facts untouched, unknown ones too, and the API\'s line as data', () => {
    const [member] = tabStepMembersFrom([{ ...alone(), line: 'A budget of 25 USDC for this Tab.', newFact: { x: 1 } }], expected).members;
    expect(member).toMatchObject({ kind: 'budget', name: 'budget', action: 'create_budget', group: 0, apiLine: 'A budget of 25 USDC for this Tab.',
      grants: null, opens: null, purchase: null, setupGroup: null });
    expect(member.facts).toEqual({ budget: { asset: MINT, ceiling: '25000000', address: w.budget }, cluster: termsJson(w).cluster,
      token: termsJson(w).token, newFact: { x: 1 } });
  });

  it('checks the quote\'s token, and compares a later step\'s terms whatever order their keys come in', () => {
    expect(() => checkQuotedTerms(terms, request)).not.toThrow();
    expect(() => checkQuotedTerms(termsFrom({ ...termsJson(w), token: { mint: OFFER, decimals: 6, known: null } }), request))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    const raw = termsJson(w);
    const reordered = termsFrom({ ...raw, cluster: { name: 'devnet', genesisHash: w.genesis } });
    expect(() => checkSameTerms(reordered, terms)).not.toThrow();
    expect(() => checkSameTerms(termsFrom({ ...raw, cluster: { genesisHash: w.genesis, name: 'mainnet' } }), terms))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    for (const broken of [{ cluster: undefined }, { token: undefined }, { token: { mint: MINT, decimals: 6, known: { name: 'USDC' } } }]) {
      expect(() => termsFrom({ ...raw, ...broken })).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
    }
  });

  it('places each prompt among the prompts the API counts', () => {
    expect(stepPosition(0, 3)).toEqual({ index: 1, of: 3 });
    expect(stepPosition(2, 1)).toEqual({ index: 3, of: 3 });
    expect(stepPosition(0, null)).toBeNull();
  });
});
