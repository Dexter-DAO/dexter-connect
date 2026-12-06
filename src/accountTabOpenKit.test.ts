// connect's Tab-opening JSON shapes against the kit's own types (src/__tests__/kitTabOpenTypes.ts, a verbatim
// excerpt of @dexterai/account/tabs). The type assertions run under `tsc --noEmit`: if the kit renames a field,
// adds a required one or changes a step's shape, refreshing the excerpt makes this file fail to compile.
import { describe, expect, it } from 'vitest';
import { Keypair } from '@solana/web3.js';

import type * as Kit from './__tests__/kitTabOpenTypes';
import {
  checkOpenTabRequest, tabOpeningStepFrom, tabStepMembersFrom, TAB_STEP_EXTRA,
  type OpenTabMissing, type OpenTabTermsJson, type TabStepJson, type TabStepName,
} from './accountTabOpen';

// ---- JSON of a kit type: bigint and bytes as strings, nothing else changed ----
type Json<T> =
  T extends bigint ? string :
  T extends Uint8Array ? string :
  T extends string | number | boolean | null | undefined ? T :
  T extends readonly (infer U)[] ? readonly Json<U>[] :
  { readonly [K in keyof T]: Json<T[K]> };
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const same = <A, B>(proof: Same<A, B>) => proof;

// What the page receives for one kit step: no instructions (the API keeps them), a passkey approval without its operation.
type KitPasskeyApproval = Extract<Kit.OpenTabApproval, { by: 'passkey' }>;
type KitApprovalForPage = Exclude<Kit.OpenTabApproval, KitPasskeyApproval> | Omit<KitPasskeyApproval, 'operation'>;
type KitStepForPage = Json<Omit<Kit.OpenTabStep, 'instructions' | 'approval'>> & { readonly approval?: Json<KitApprovalForPage> };
type KitTermsForPage = Json<Omit<Kit.OpenTabTerms, 'cycle' | 'counter' | 'grace' | 'tabTerms'>>;

// Compile-time: these lines stop compiling when the kit and connect drift apart.
same<TabStepName, Kit.OpenTabStep['name']>(true);
same<keyof TabStepJson, keyof KitStepForPage>(true);
same<TabStepJson, KitStepForPage>(true);
same<NonNullable<TabStepJson['grants']>, NonNullable<KitStepForPage['grants']>>(true);
same<OpenTabTermsJson, KitTermsForPage>(true);
same<keyof OpenTabTermsJson, keyof KitTermsForPage>(true);
same<OpenTabMissing, Kit.OpenTabMissing>(true);
same<Extract<Kit.OpenTabPreparation, { status: 'unobserved' }>['missing'][number], OpenTabMissing>(true);

// ---- Runtime: steps shaped as the kit returns them, as the API would send them ----
const key = () => Keypair.generate().publicKey.toBase58();
const OPENER = key(), FEE_PAYER = key(), SELLER = key(), TAB = key(), MINT = key(), OFFER = key();
const NOW = Date.parse('2026-12-06T06:00:00Z');
const request = checkOpenTabRequest({ offer: OFFER, seller: SELLER, cap: { mint: MINT, amount: '25000000' }, expiresAt: '2026-12-13T06:00:00Z' }, NOW);
const expiresAt = String(Date.parse('2026-12-13T06:00:00Z') / 1000);
const measured = { wireBytes: 900, addresses: 20, signatures: 1 };
const passkey = { by: 'passkey' } as const;

function kitSteps(groups: [number, number, number]): Array<TabStepJson & Record<string, unknown>> {
  return [
    { name: 'register-opener', signers: [FEE_PAYER], approval: passkey, group: groups[0], measured, [TAB_STEP_EXTRA.registers]: { credential: OPENER } },
    { name: 'budget', signers: [FEE_PAYER], approval: passkey, group: groups[1], measured, [TAB_STEP_EXTRA.budget]: { asset: MINT, ceiling: '25000000' } },
    { name: 'permission', signers: [FEE_PAYER], approval: passkey, group: groups[2], measured,
      grants: { seller: SELLER, cap: '25000000', expiresAt, graceCeilingSeconds: 900, tailCeiling: '0', tab: TAB } },
    { name: 'opening', signers: [FEE_PAYER, OPENER], opener: OPENER, measured: { ...measured, signatures: 2 } },
  ];
}

describe('openTab steps in the kit\'s shape', () => {
  it('takes this line\'s steps: each approval its own prompt, then the opening for this device to sign', () => {
    const [register, budget, permission, opening] = kitSteps([0, 1, 2]);
    const expected = { opener: OPENER, request, tab: TAB };
    expect(tabStepMembersFrom([register], expected)).toEqual([{ kind: 'register-device', name: 'register-opener', line: null, grants: null }]);
    expect(tabStepMembersFrom([budget], expected)).toEqual([{ kind: 'budget', name: 'budget', line: null, grants: null }]);
    expect(tabStepMembersFrom([permission], expected)[0]).toMatchObject({ kind: 'approve-tab', grants: { cap: '25000000', tab: TAB } });
    expect(tabOpeningStepFrom(opening, { opener: OPENER })).toMatchObject({ name: 'opening', feePayer: FEE_PAYER });
  });

  it('takes the trunk\'s shape: register, budget and permission under one prompt', () => {
    const [register, budget, permission] = kitSteps([0, 0, 0]);
    const members = tabStepMembersFrom([register, budget, permission], { opener: OPENER, request, tab: TAB });
    expect(members.map(member => member.kind)).toEqual(['register-device', 'budget', 'approve-tab']);
  });

  it('passes every grants field through, so the screen can check the one-order limit once the kit sets it', () => {
    const [, , permission] = kitSteps([0, 1, 2]);
    const withLimit = { ...permission, grants: { ...permission.grants!, onlyOrder: '7' } };
    expect(tabStepMembersFrom([withLimit], { opener: OPENER, request, tab: TAB })[0].grants).toMatchObject({ onlyOrder: '7' });
  });

  it.each([
    ['members from two prompts', () => { const [r, b] = kitSteps([0, 1, 2]); return [r, b]; }],
    ['the opening inside a prompt', () => { const [r, , , o] = kitSteps([0, 0, 0]); return [r, { ...o, approval: passkey, group: 0 }]; }],
    ['prerequisites inside a prompt', () => [{ name: 'prerequisites', signers: [FEE_PAYER], approval: passkey, group: 0, measured }]],
    ['an owner-key approval', () => { const [r] = kitSteps([0, 1, 2]); return [{ ...r, approval: { by: 'key', owner: key() } }]; }],
    ['another device registered', () => { const [r] = kitSteps([0, 1, 2]); return [{ ...r, [TAB_STEP_EXTRA.registers]: { credential: key() } }]; }],
    ['a registration that names no key', () => { const [r] = kitSteps([0, 1, 2]); const { [TAB_STEP_EXTRA.registers]: _gone, ...rest } = r; return [rest]; }],
    ['a budget in another token', () => { const [, b] = kitSteps([0, 1, 2]); return [{ ...b, [TAB_STEP_EXTRA.budget]: { asset: key(), ceiling: '25000000' } }]; }],
    ['a larger cap', () => { const [, , p] = kitSteps([0, 1, 2]); return [{ ...p, grants: { ...p.grants!, cap: '25000001' } }]; }],
    ['a later expiry', () => { const [, , p] = kitSteps([0, 1, 2]); return [{ ...p, grants: { ...p.grants!, expiresAt: String(Number(expiresAt) + 1) } }]; }],
    ['another seller', () => { const [, , p] = kitSteps([0, 1, 2]); return [{ ...p, grants: { ...p.grants!, seller: key() } }]; }],
    ['another Tab', () => { const [, , p] = kitSteps([0, 1, 2]); return [{ ...p, grants: { ...p.grants!, tab: key() } }]; }],
    ['no grants', () => { const [, , p] = kitSteps([0, 1, 2]); const { grants: _gone, ...rest } = p; return [rest]; }],
  ])('refuses a prompt with %s before it is shown', (_label, build) => {
    expect(() => tabStepMembersFrom(build(), { opener: OPENER, request, tab: TAB }))
      .toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });

  it.each([
    ['another device\'s opening', () => ({ ...kitSteps([0, 1, 2])[3], opener: key() })],
    ['this device as the fee payer', () => ({ ...kitSteps([0, 1, 2])[3], signers: [OPENER, FEE_PAYER] })],
    ['an opening this device does not sign', () => ({ ...kitSteps([0, 1, 2])[3], signers: [FEE_PAYER, key()] })],
    ['an approval step to sign', () => kitSteps([0, 1, 2])[2]],
  ])('refuses %s', (_label, build) => {
    expect(() => tabOpeningStepFrom(build(), { opener: OPENER })).toThrow(expect.objectContaining({ code: 'account_operation_mismatch' }));
  });
});
