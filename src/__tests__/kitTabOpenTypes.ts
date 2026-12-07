// A verbatim excerpt of @dexterai/account/tabs' opening types, for connect's type test only. connect does not
// import the kit: the API calls prepareOpenTab and hands connect the steps as JSON. This file pins the kit's field
// names and step shapes so connect's JSON types (accountTabOpen.ts) are checked against them by `tsc`.
//
// Source: dexterai-account-0.1.0-merged.1-shape.1.tgz (the one SDK on the merged line, the SHAPE package)
//   tarball sha256          ca238418b6293973e27f2ca7b96113cc14b9ac5a5b7a405869551d529ea86464
//   dist/tab-open.d.ts      sha256 c8ae9d69a23da49f3524d9376508c36e13a9a847697732e30c41342c1c515bd0
//   dist/tab-lines.d.ts     sha256 2f1ee25a54c97d38116925ad37c8fd844bca7296036bb0718940af631ec7307b (TabTokenFact, TabClusterFact)
//   dist/tab-proofs.d.ts    sha256 e2005d16308a6abca9b025329e65e3741e3c7c537b5f611a39287ca35ec5cbb9 (ProofOrder, ProofDeferred)
//   dist/known-mints.d.ts   (AccountKnownMint)
// Brought forward to the SDK SOURCE on the merged line, read only, until its next package (0.1.0-merged.2-bookstore.1):
//   /home/branchmanager/worktrees/account-sdk-merged-20261206 at fcce4ab3 ("BATCH 1c"),
//   foundation/onchain/client/src/tab-open.ts sha256 2f738e99e6b93494a320e11837e1bb6081907c207db755059cbcd8453022a826.
//   The one change to these declarations since shape.1: OpenTabStep['name'] gains 'migrate-authority-deployment'.
//   The others (tab-lines, tab-proofs, known-mints types) are unchanged there.
// To refresh: replace the declarations below with the new files' (from `OpenTabApproval` to `OpenTabPreparation` in
// tab-open.d.ts, and the four types named above), update the hashes, and run `tsc --noEmit`; the type test fails
// wherever connect's step shapes no longer match.

/* eslint-disable */
// Stand-ins for @solana/kit and the generated clients (connect reads none of these fields).
type Address = string;
type Instruction = { readonly __instruction: true };
type ReadonlyUint8Array = Uint8Array;
type PreparedAccountPasskeyOperation = { readonly __passkeyOperation: true };
type CounterTerms = { readonly __counterTerms: true };
type CycleTerms = { readonly __cycleTerms: true };
type TabTerms = { readonly __tabTerms: true };
declare function tabGraceReport(sellerAskSeconds: number, buyerCeilingSeconds?: number): {
    sellerAskSeconds: number;
    buyerCeilingSeconds: number;
    tabGraceSeconds: number;
    cutToBuyerCeiling: boolean;
    overOneDay: boolean;
};

// ---- verbatim from dist/known-mints.d.ts ----
export interface AccountKnownMint {
    name: string;
    kind: 'cash' | 'test';
    money: boolean;
    currencySign: '$' | null;
    source: string;
}

// ---- verbatim from dist/tab-lines.d.ts ----
export interface TabTokenFact {
    mint: Address;
    decimals: number;
    known: AccountKnownMint | null;
}
/** The cluster a fact was read on: its genesis hash and, when it is one the SDK knows, its name. */
export interface TabClusterFact {
    genesisHash: Address;
    name: 'mainnet' | 'devnet' | null;
}

// ---- verbatim from dist/tab-proofs.d.ts ----
export interface ProofOrder {
    sequence: number;
    of: number;
    counter: bigint;
}
/** A transaction whose proof cannot be made yet: send the one before it, then prepare again. */
export interface ProofDeferred {
    reason: 'counter-follows-previous-proof';
}

// ---- verbatim from dist/tab-open.d.ts ----
/** An approval: the owner's key signs the step's transaction, or the owner's passkey proves its one target. */
export type OpenTabApproval = {
    by: 'key';
    owner: Address;
} | {
    by: 'passkey';
    operation: PreparedAccountPasskeyOperation;
};
/** One transaction of the opening, in order. `signers` are the native keys that sign it (the fee payer first). */
export interface OpenTabStep {
    name: 'prerequisites' | 'register-opener' | 'custody' | 'facility' | 'line' | 'standing-terms' | 'budget' | 'permission' | 'order-terms' | 'opening' | 'close-tab' | 'end' | 'close-offer-link' | 'close-key-record' | 'migrate-authority-deployment';
    /** The program function the step's instruction calls, exactly as the program's lib.rs names it. */
    action?: string;
    /** The cluster the step's amounts were read on, and their token as the known-mint lookup proves it. */
    cluster?: TabClusterFact;
    token?: TabTokenFact;
    instructions: readonly Instruction[];
    signers: readonly Address[];
    /** Present on every member of the list the owner approves (the same approval object on each). */
    approval?: OpenTabApproval;
    /** Steps with the same group are ONE list under one approval and ONE transaction (`OpenTabPreparation.transactions`):
     * on this line every owner step of an opening is group 0. A member's `signers` and `measured` are its transaction's. */
    group?: number;
    /** The order's term list the opening shows (the offer's), each term by name and value, and its record. */
    orderTerms?: {
        record: Address;
        terms: {
            name: Uint8Array;
            value: Uint8Array;
            number: bigint | null;
        }[];
    };
    /** What the permission step grants, for the approval screen: the token, the store, the cap, the Tab's expiry. */
    grants?: {
        asset: Address;
        seller: Address;
        cap: bigint;
        expiresAt: bigint;
        graceCeilingSeconds: number;
        tailCeiling: bigint;
        meterKey?: {
            keyKind: number;
            key: Uint8Array;
        };
        tab: Address;
        onlyOrder: bigint;
        /** The opener the permission names: its key and its operator record. */
        opener: {
            credential: Address;
            actor: Address;
        };
    };
    /** The own-money setup steps (the custody, the facility, the line) that share one line: the SDK checked they are the
     * own-money setup with the never-binding values. */
    setupGroup?: {
        parts: OpenTabStep['name'][];
        neverBinds: true;
    };
    /** The register-opener step's facts: the key it registers as this device's opener (`credential`), its operator
     * record, id and how long it stands. */
    registers?: {
        credential: Address;
        actor: Address;
        actorId: Uint8Array;
        validUntil: bigint;
    };
    /** The budget step's facts: the token (`asset`) and the ceiling. */
    budget?: {
        asset: Address;
        ceiling: bigint;
        address: Address;
    };
    /** Steps that together are ONE purchase (the Tab's own budget at the cap, its permission for this store and only
     * this order, and the opening of that Tab): the screen shows one line that names its parts. */
    purchase?: {
        tab: Address;
        asset: Address;
        amount: bigint;
        seller: Address;
        parts: OpenTabStep['name'][];
    };
    /** The opening step's facts, every one a signed term of the opening: after a close request the store may still bill
     * up to what was billed plus the tail until the grace passes, so the person sees both. */
    opens?: {
        tab: Address;
        termsDigest: Uint8Array;
        asset: Address;
        seller: Address;
        cap: bigint;
        expiresAt: bigint;
        graceSeconds: number;
        tail: bigint;
        meterKey?: {
            keyKind: number;
            key: Uint8Array;
        };
        /** Who signs the Tab's purchases, as the opening names it: the agent counter (the opener's key) or a fixed meter key,
         * checked by the SDK against the offer's counter list read from the chain (`inOfferList`), never against a quote. */
        counter: {
            kind: number;
            keyKind: number;
            key: Uint8Array;
            inOfferList: boolean;
        };
        /** After a close request the store may still bill up to what was billed plus the tail until the grace passes; when
         * the tail is the whole cap, closing limits nothing during the grace. */
        closeLimitsBilling: boolean;
    };
    /** Present on the step the opener signs. */
    opener?: Address;
    /** In a set of approvals that must land in order (separate transactions): this one's place and the counter its proof
     * binds; or `deferred`: send the one before it, then prepare again. */
    order?: ProofOrder;
    deferred?: ProofDeferred;
    measured: {
        wireBytes: number;
        addresses: number;
        signatures: number;
    };
}
export interface OpenTabTerms {
    termsDigest: Uint8Array;
    tab: Address;
    mandate: Address;
    order: bigint;
    offer: {
        address: Address;
        version: number;
        hash: ReadonlyUint8Array;
    } | null;
    seller: Address;
    tariffHash: ReadonlyUint8Array;
    graceSeconds: number;
    tail: bigint;
    cycle: CycleTerms;
    counter: CounterTerms;
    cap: bigint;
    expiresAt: bigint;
    maximumInterest: bigint;
    sellerFeeBps: number;
    grace: ReturnType<typeof tabGraceReport>;
    tabTerms: TabTerms;
    /** The cluster the terms were read on, and the token as the known-mint lookup proves it. */
    cluster: TabClusterFact;
    token: TabTokenFact;
}
/** One transaction of the opening, in sending order: which steps it carries, its instructions (for a passkey
 * approval, the approval's members as compiled; the proof pairs are added by `assembleAccountPasskeyOperation`), its
 * native signers (the fee payer first), the approval it needs, the opener key that co-signs it, and its measurement. */
export interface OpenTabTransaction {
    steps: OpenTabStep['name'][];
    instructions: readonly Instruction[];
    signers: readonly Address[];
    approval?: OpenTabApproval;
    opener?: Address;
    measured: {
        wireBytes: number;
        addresses: number;
        signatures: number;
    };
}
export type OpenTabMissing = 'offer' | 'price-list' | 'principal' | 'facility' | 'own-line' | 'standing-terms' | 'custody' | 'actor' | 'budget' | 'permission' | 'cash' | 'seller' | 'receiving-custody' | 'revenue-terms' | 'order-terms' | 'wallet-binding' | 'custody-token';
/** A preparation that lost a race with another approval on the same Account: the permission's id comes from the
 * Principal's rising counter (the next program change), so the second of two prepared at once is refused on chain;
 * prepare again and approve once more ("Another approval on your Account finished first. Approve this one again."). */
export interface OpenTabRaced {
    status: 'raced';
    reason: 'permission-number-taken';
    tab: Address;
}
export type OpenTabPreparation = {
    status: 'recorded';
    tab: Address;
    state: 'open' | 'closing' | 'ended';
} | OpenTabRaced | {
    status: 'unobserved';
    missing: OpenTabMissing[];
} | {
    status: 'authorization-required' | 'prepared';
    mode: 'permission' | 'issuer';
    steps: OpenTabStep[];
    transactions: OpenTabTransaction[];
    terms: OpenTabTerms;
};
