// Scoped styles for the shared account control. Host typography can use --dx-account-font.
export const ACCOUNT_CONTROL_CSS = ".dx-account-control,.dx-account-panel,.dx-account-panel *{box-sizing:border-box}\n.dx-account-control{position:relative;display:inline-block}\n.dx-account-trigger{display:grid;place-items:center;width:48px;height:48px;padding:0;background:transparent;border:0;border-radius:0;box-shadow:none;cursor:pointer;transition:opacity 160ms,transform 100ms}\n.dx-account-trigger>svg{display:block;width:40px;height:32px;object-fit:contain}\n.dx-account-trigger:hover{opacity:.75}\n.dx-account-trigger:active{transform:scale(.94)}\n.dx-account-trigger:focus-visible,.dx-account-panel a:focus-visible,.dx-account-panel button:focus-visible{outline:2px solid #22272a;outline-offset:3px}\n.dx-account-panel{position:absolute;right:0;top:calc(100% + 12px);width:min(376px,calc(100vw - 40px));max-height:calc(100dvh - 100px);overflow-y:auto;overscroll-behavior:contain;z-index:30;padding:24px;background:#fff;color:#22272a;border:1px solid #e4e7e8;border-radius:18px;box-shadow:0 20px 60px -16px #22272a30;transform-origin:top right;font-family:var(--dx-account-font,inherit)}\n.dx-account-panel a,.dx-account-panel button{font-family:inherit;font-weight:500;text-decoration:none;letter-spacing:0;cursor:pointer}\n.dx-account-panel button:disabled{cursor:wait;opacity:.55}\n.dx-account-identity{display:flex;align-items:center;gap:12px;margin-bottom:14px;min-width:0}\n.dx-account-identity>svg{width:32px;height:36px;object-fit:contain;flex-shrink:0}\n.dx-account-identity>div{min-width:0;flex:1}\n.dx-account-identity h3{font-family:inherit;margin:0;font-size:18px!important;line-height:1.3;font-weight:700;letter-spacing:-.025em;overflow-wrap:anywhere}\n.dx-account-identity h3 a{color:inherit;font-weight:inherit;letter-spacing:inherit}.dx-account-identity h3 a:hover{text-decoration:underline;text-underline-offset:3px}\n.dx-account-address{display:flex;align-items:center;flex-wrap:wrap;gap:0 8px;margin-top:2px;min-width:0}\n.dx-account-panel .dx-account-copy{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:4px 0;background:transparent;border:0;border-radius:4px;font-size:12px;line-height:20px;color:#596269;white-space:nowrap;font-variant-numeric:tabular-nums}.dx-account-panel .dx-account-copy:hover{color:#22272a}.dx-account-copy svg{flex-shrink:0}.dx-account-copyFeedback{font-size:11px;line-height:1.4;color:#596269}\n.dx-account-identity p{margin:5px 0 0!important;font-size:13px!important;line-height:1.5;color:#596269;overflow-wrap:anywhere}\n.dx-account-primary{width:100%;min-height:48px;display:flex;align-items:center;justify-content:center;gap:10px;padding:12px 16px;font-size:15px;line-height:22px;text-align:center;color:#1c211e;background:#f2671a;border:1px solid #de5b13;border-radius:12px;box-shadow:inset 0 1px 0 #ffffff29,0 1px 2px #52220814;transition:background-color 160ms,transform 100ms}\n.dx-account-primary:hover{background:#fa782f}\n.dx-account-primary:active{transform:scale(.985)}\n.dx-account-create,.dx-account-back{width:100%;min-height:44px;padding:10px 4px;background:transparent;border:0;border-radius:8px;color:#424b51;font-size:14px}\n.dx-account-create{margin-top:6px}\n.dx-account-back{text-align:left;margin-bottom:12px}\n.dx-account-create:hover,.dx-account-back:hover{background:#f5f6f6}\n.dx-account-summary{margin-bottom:18px}\n.dx-account-balanceRow{display:flex;align-items:center;gap:4px;margin:22px 0 18px}\n.dx-account-balance{display:grid;gap:5px;min-width:0;flex:1}\n.dx-account-amount{display:block;width:100%;max-width:100%;overflow-x:auto;white-space:nowrap;font-size:clamp(18px,calc(460px / var(--amount-length)),44px);font-weight:700;line-height:1.1;letter-spacing:-.045em;font-variant-numeric:tabular-nums;color:#22272a}\n.dx-account-balanceLabel{font-size:12px;line-height:1.5;color:#596269}\n.dx-account-balanceState{font-size:18px;letter-spacing:-.02em;font-weight:500;line-height:1.5}\n.dx-account-refresh{display:grid;place-items:center;flex-shrink:0;width:44px;height:44px;margin-right:-8px;padding:0;background:transparent;border:0;border-radius:8px;color:#788086}\n.dx-account-refresh:hover{color:#22272a;background:#f5f6f6}\n.dx-account-moneyActions{display:grid;grid-template-columns:1fr 1fr;gap:12px}\n.dx-account-moneyActions a{display:flex;align-items:center;justify-content:center;gap:9px;min-height:44px;min-width:0;border:0;border-radius:8px;background:transparent;color:#22272a;font-size:14px;line-height:20px;font-weight:500;transition:transform 100ms}\n.dx-account-moneyActions svg{box-sizing:border-box;width:36px;height:36px;padding:9px;flex-shrink:0;background:#f2f4f4;color:#e95e13;border-radius:50%;transition:background-color 150ms,color 150ms}\n.dx-account-moneyActions a:hover svg{background:#e7ebeb;color:#d84f08}\n.dx-account-moneyActions a:active{transform:scale(.97)}\n.dx-account-destinations{display:grid;gap:2px;margin-top:8px}\n.dx-account-destinations a{display:flex;align-items:center;justify-content:flex-start;gap:12px;min-height:44px;margin:0 -10px;padding:10px;border-radius:8px;font-size:14px;line-height:1.4;color:#22272a;transition:background-color 140ms}\n.dx-account-destinations svg{flex-shrink:0;color:#596269}\n.dx-account-destinationHint{margin-left:auto;font-size:11px;font-weight:400;color:#596269}\n.dx-account-destinations a:hover,.dx-account-connectionActions>button:hover,.dx-account-connectionActions>a:hover,.dx-account-manage:hover{background:#f5f6f6}\n.dx-account-connection{margin-top:14px}\n.dx-account-accountFooter{display:flex;align-items:center;justify-content:space-between;gap:12px}\n.dx-account-accountLinks{display:flex;gap:4px;margin-left:-10px}\n.dx-account-accountLinks a{display:flex;align-items:center;min-height:40px;padding:10px;font-size:13px;color:#596269;border-radius:8px}\n.dx-account-accountLinks a:hover{background:#f5f6f6;color:#22272a}\n.dx-account-manage{display:grid;place-items:center;width:40px;height:40px;margin-right:-8px;padding:0;background:transparent;border:0;border-radius:8px;color:#596269}\n.dx-account-manage[aria-expanded=true]{color:#e95e13}\n.dx-account-connectionActions{display:grid;gap:2px;padding-top:6px}\n.dx-account-connectionActions>button,.dx-account-connectionActions>a{display:flex;align-items:center;min-height:44px;width:100%;padding:10px;background:transparent;border:0;font-size:14px;line-height:1.4;color:#424b51;text-align:left;border-radius:8px}\n.dx-account-explanation,.dx-account-status,.dx-account-error{margin:8px 0 16px!important;font-size:13px!important;line-height:1.55;color:#596269;text-align:left}\n.dx-account-error{color:#a9342c;margin-bottom:0!important}\n@media(max-width:360px){.dx-account-panel{padding:20px}.dx-account-identity{gap:10px}}\n@media(prefers-reduced-motion:reduce){.dx-account-trigger,.dx-account-panel,.dx-account-primary,.dx-account-moneyActions a,.dx-account-moneyActions svg{transition:none;transform:none}}\n.dx-account-balance{text-decoration:none}\n.dx-account-linkIcon{width:20px;height:20px;flex-shrink:0}\n" + `
.dx-account-entry a.dx-account-primary { display: grid; place-items: center; text-decoration: none; }
.dx-account-made { outline: none; }
.dx-account-made p { margin: 0 0 8px; font-size: 15px; line-height: 1.45; overflow-wrap: anywhere; }
.dx-account-made b { font-size: 17px; }
.dx-account-panel.dx-account-welcome {
  display: flex;
  flex-direction: column;
  min-height: min(480px, calc(100dvh - 100px));
  padding: 0 22px;
  border: 0;
  border-radius: 12px;
  background: radial-gradient(ellipse 29rem 21rem at 50% 8rem, #ffe4c7, transparent 90%), #fcf7ef;
  color: #30221d;
}
.dx-welcome-header, .dx-welcome-brand {
  display: flex;
  align-items: center;
}
.dx-welcome-header { justify-content: space-between; min-height: 56px; }
.dx-welcome-brand { gap: 8px; font-size: 17px; letter-spacing: -.04em; }
.dx-account-creation {
  padding: clamp(26px, 6svh, 48px) 0 30px;
  text-align: center;
}
.dx-account-creation h2 {
  margin: 0;
  color: inherit;
  font-family: inherit;
  font-weight: 700;
  font-size: clamp(28px, 8.2vw, 35px);
  line-height: 1.08;
  letter-spacing: -.045em;
  text-wrap: balance;
}
.dx-account-creation h2:focus { outline: none; }
.dx-welcome-intro {
  max-width: 32ch;
  margin: 10px auto 24px;
  font-size: 15px;
  line-height: 1.45;
  color: #513f33;
  text-wrap: balance;
}
.dx-account-creation .dx-cwp { align-items: center; gap: 0; }
.dx-account-creation .dx-cwp__cta {
  width: auto;
  min-width: min(100%, 12rem);
  max-width: 100%;
  padding: 12px 22px;
  min-height: 48px;
  border: 1px solid;
  border-color: #ff9b64 #de560d #b64108;
  border-radius: 2px;
  background: linear-gradient(#ff7b31, #f2671a 48%, #ec5b0e);
  box-shadow: inset 0 1px 0 #ffffff47, 0 1px 0 #ac470b26;
  color: #2b1b12;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.25;
  text-transform: none;
  letter-spacing: -.01em;
}
.dx-account-creation .dx-cwp__cta:hover:enabled { filter: brightness(1.045); }
.dx-account-creation .dx-cwp__choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr));
  gap: 10px;
  width: 100%;
}
.dx-account-creation .dx-cwp__choices .dx-cwp__cta { width: 100%; min-width: 0; }
.dx-account-creation .dx-cwp__secondary {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 48px;
  margin: 0;
  padding: 12px 22px;
  border: 1px solid #2b1b12;
  border-radius: 2px;
  background: #2b1b12;
  box-shadow: inset 0 1px 0 #ffffff1f, 0 1px 0 #2b1b1226;
  color: #fff8f1;
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -.01em;
  text-align: center;
  cursor: pointer;
  transition: background-color 140ms;
}
.dx-account-creation .dx-cwp__secondary:hover:enabled { background: #3d2a1f; }
.dx-account-creation .dx-cwp__secondary:active:enabled,
.dx-account-creation .dx-cwp__cta:active:enabled { transform: translateY(1px); }
.dx-account-creation .dx-cwp__choices + .dx-cwp__hint { margin-top: 8px; text-align: center; }
@media (prefers-reduced-motion: reduce) {
  .dx-account-creation .dx-cwp__secondary { transition: none; }
  .dx-account-creation .dx-cwp__secondary:active:enabled,
  .dx-account-creation .dx-cwp__cta:active:enabled { transform: none; }
}
.dx-account-creation .dx-cwp__hint,
.dx-account-creation .dx-cwp__status,
.dx-account-creation .dx-cwp__hosted {
  margin: 6px 0;
  color: #665041;
  font-size: 13px;
  line-height: 1.5;
}
.dx-account-creation .dx-cwp__err { margin-bottom: 10px; color: #902e26; overflow-wrap: anywhere; }
.dx-account-welcome .dx-welcome-link, .dx-welcome-terms a {
  color: #59463a;
  text-decoration: underline;
  text-decoration-color: #a99a8e;
  text-underline-offset: .22em;
}
.dx-account-welcome .dx-welcome-link {
  min-height: 44px;
  min-width: 44px;
  padding: 8px 4px;
  border: 0;
  background: transparent;
  font-size: 14px;
  font-weight: 700;
}
.dx-account-creation .dx-cwp__naming {
  max-width: 100%;
  font-size: 13px;
  color: #59463a;
}
.dx-cwp__naming summary {
  cursor: pointer;
  display: list-item;
  padding: 6px 4px;
  line-height: 1.45;
}
.dx-cwp__naming .dx-cwp__field { margin: 6px 0 12px; gap: 4px; text-align: left; }
.dx-cwp__naming .dx-cwp__label { font-size: 13px; letter-spacing: 0; text-transform: none; opacity: 1; }
.dx-cwp__naming input { width: 100%; min-width: 0; color: #30221d; background: #fffaf2; }
.dx-account-welcome summary:focus-visible { outline: 3px solid #944018; outline-offset: 2px; }
.dx-welcome-terms {
  margin: auto auto 0;
  padding: 22px 2px;
  max-width: 42ch;
  color: #665041;
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}
.dx-account-welcome .dx-welcome-terms a { text-decoration: underline; text-underline-offset: .16em; }
.dx-account-welcome :is(button, a):focus-visible { outline: 3px solid #944018; outline-offset: 3px; }
/* Account mode */
.dx-account-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 8px 0 12px; }
.dx-account-choices > :only-child { grid-column: 1 / -1; }
.dx-account-panel .dx-account-choices a {
  display: grid;
  place-items: center;
  min-height: 48px;
  padding: 12px 16px;
  border: 1px solid #de5b13;
  border-radius: 12px;
  background: #f2671a;
  color: #1c211e;
  font-size: 15px;
  line-height: 22px;
  text-align: center;
  transition: background-color 160ms, transform 100ms;
}
.dx-account-panel .dx-account-choices a:hover { background: #fa782f; }
.dx-account-panel .dx-account-choices a:active { transform: scale(.985); }
@media (max-width: 340px) { .dx-account-choices { grid-template-columns: minmax(0, 1fr); } }
.dx-account-panel .dx-account-signOut {
  display: flex;
  align-items: center;
  width: calc(100% + 20px);
  min-height: 44px;
  margin: 6px -10px 0;
  padding: 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #424b51;
  font-size: 14px;
  line-height: 1.4;
  text-align: left;
}
.dx-account-panel .dx-account-signOut:hover { background: #f5f6f6; }
.dx-account-panel .dx-account-open {
  display: flex;
  align-items: center;
  min-height: 44px;
  margin: 12px 0;
  color: #22272a;
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 3px;
}
@media (prefers-reduced-motion: reduce) { .dx-account-panel .dx-account-choices a { transition: none; transform: none; } }
`;
