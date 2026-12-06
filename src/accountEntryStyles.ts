// Scoped styles for the Dexter Account entry and approval: the look dexter.cash
// uses for its Account pages. Host typography can use --dx-account-font; a host
// className can change layout (size, margins, min-height), which sits in
// zero-specificity :where() rules so the host's own rule wins.

/** The primary orange button, the dark Sign in button, hints, errors and focus rings. */
const SHARED = `
.dx-acct-primary,.dx-acct-dark,.dx-acct-quiet{box-sizing:border-box;max-width:100%;margin:0;font:inherit;font-weight:700;line-height:1.25;letter-spacing:-.01em;text-align:center;text-transform:none;cursor:pointer;touch-action:manipulation}
.dx-acct-primary{min-width:min(100%,12rem);min-height:48px;padding:12px 24px;border:1px solid #de560d;border-color:#ff9b64 #de560d #b64108;border-radius:2px;background:#f2671a linear-gradient(#ff7b31,#f2671a 48%,#ec5b0e);box-shadow:inset 0 1px 0 #ffffff47,0 1px 0 #ac470b26;color:#2b1b12}
.dx-acct-primary:hover:enabled{filter:brightness(1.045)}
.dx-acct-primary:active:enabled{box-shadow:inset 0 1px 2px #a5420b40;transform:translateY(1px)}
.dx-acct-dark{min-height:48px;padding:12px 24px;border:1px solid #2b1b12;border-radius:2px;background:#2b1b12;box-shadow:inset 0 1px 0 #ffffff1f,0 1px 0 #2b1b1226;color:#fff8f1}
.dx-acct-dark:hover:enabled{background:#3d2a1f}
.dx-acct-dark:active:enabled{transform:translateY(1px)}
.dx-acct-quiet{min-height:44px;min-width:44px;padding:8px 6px;border:0;background:transparent;color:#5c4b40;font-size:14px;text-decoration:underline;text-decoration-color:#a99a8e;text-underline-offset:.22em}
.dx-acct-quiet:hover:enabled{color:#30221d;text-decoration-color:currentcolor}
:is(.dx-acct-primary,.dx-acct-dark,.dx-acct-quiet):disabled{cursor:wait;opacity:.62}
:is(.dx-entry,.dx-approval) :is(button,a,input):focus-visible{outline:3px solid #994018;outline-offset:3px}
.dx-acct-hint{margin:5px 0 0;color:#665041;font-size:13px;line-height:1.45}
.dx-acct-error{margin:20px 0 0;color:#902e26;font-size:15px;line-height:1.45;overflow-wrap:anywhere}
@media (prefers-reduced-motion:reduce){:is(.dx-acct-primary,.dx-acct-dark):active:enabled{transform:none}}
`;

export const ACCOUNT_ENTRY_CSS = SHARED + `
:where(.dx-entry){display:block;min-height:100svh}
.dx-entry{box-sizing:border-box;background:radial-gradient(ellipse 29rem 21rem at 50% 8rem,#ffe4c7,transparent 90%),#fcf7ef;color:#30221d;font-family:var(--dx-account-font,var(--font-satoshi,system-ui)),sans-serif;font-size:16px;line-height:1.45}
.dx-entry *,.dx-entry *::before,.dx-entry *::after{box-sizing:border-box}
.dx-entry-column{display:flex;flex-direction:column;width:min(100%,32rem);min-height:inherit;margin:0 auto;padding-inline:clamp(20px,5.8vw,34px)}
.dx-entry-brand{display:flex;align-items:center;gap:8px;min-height:70px;font-size:17px;letter-spacing:-.04em}
.dx-entry-brand svg{display:block;width:96px;height:auto}
.dx-entry-content{padding-block:clamp(38px,9svh,90px) 34px;text-align:center;overflow-wrap:anywhere}
.dx-entry-content h1{margin:0;color:inherit;font:700 clamp(2.1rem,9.8vw,3.05rem)/1.06 var(--dx-account-font,var(--font-satoshi,system-ui)),sans-serif;letter-spacing:-.04em;text-wrap:balance}
.dx-entry-content h1:focus{outline:none}
.dx-entry-intro{max-width:32ch;margin:10px auto 0;color:#513f33;font-size:17px;line-height:1.42;letter-spacing:-.012em;text-wrap:balance}
.dx-entry-actions{display:grid;justify-items:center;gap:3px;margin-top:26px}
.dx-entry-choices{display:grid;grid-template-columns:repeat(2,minmax(0,12.5rem));gap:10px;justify-content:center;width:100%}
.dx-entry-choices>button{width:100%;min-width:0}
@media (width <= 420px){.dx-entry-choices{grid-template-columns:minmax(0,20rem)}}
.dx-entry-name{display:grid;gap:5px;margin:26px 0 8px;text-align:left;color:#30221d;font-size:14px}
.dx-entry-name input{width:100%;min-height:44px;padding:8px 12px;border:1px solid #927c6c;border-radius:3px;background:#fffaf4;color:inherit;font:inherit;font-size:16px}
.dx-entry-name input:focus-visible{outline-offset:2px}
.dx-entry-fineprint{max-width:42ch;margin:auto auto 0;padding-block:28px max(24px,env(safe-area-inset-bottom));color:#64564c;font-size:12px;line-height:1.6;text-align:center}
.dx-entry-fineprint a{color:#5c4b40;text-decoration:underline;text-decoration-color:#a99a8e;text-underline-offset:.22em}
.dx-entry-fineprint a:hover{color:#30221d;text-decoration-color:currentcolor}
`;

export const ACCOUNT_APPROVAL_CSS = SHARED + `
:where(.dx-approval){margin-top:26px}
.dx-approval{display:grid;justify-items:center;gap:3px;color:#30221d;text-align:center;font-family:var(--dx-account-font,inherit)}
.dx-approval-as{margin:0 0 8px;color:#513f33;font-size:15px;line-height:1.45;overflow-wrap:anywhere}
.dx-approval-as b{color:#2a1f18}
.dx-approval .dx-acct-hint{min-height:1.45em}
`;
