(() => {
  if (globalThis.CTE.isComplete) return;
  globalThis.CTE.bubbleStyle = `${globalThis.CTE.pickerStyle}
:host { all: initial !important; position: absolute !important; inset: 0 auto auto 0 !important; width: 0 !important; height: 0 !important;
  margin: 0 !important; border: 0 !important; padding: 0 !important; overflow: visible !important; z-index: 2147483647 !important; display: block !important; background: none !important; }
* { box-sizing: border-box; }
.root {
  --bg: #ffffff; --soft: #f1f3f4; --line: #dfe3e6; --text: #1b1f23; --muted: #5f6771; --accent: #0b6e63; --ai: #5b4bc4; --danger: #a3341f; --on-accent: #ffffff;
  --shadow: 0 1px 2px rgb(16 24 32 / 8%), 0 10px 28px rgb(16 24 32 / 15%);
  color-scheme: light; font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); -webkit-font-smoothing: antialiased;
}
.root.dark {
  --bg: #202326; --soft: #2d3135; --line: #3b4046; --text: #eceef0; --muted: #a2aab3; --accent: #6fd3c4; --ai: #b3a8ff; --danger: #f2a08e; --on-accent: #0c2622;
  --shadow: 0 1px 2px rgb(0 0 0 / 40%), 0 12px 32px rgb(0 0 0 / 50%); color-scheme: dark;
}
button { font: inherit; color: inherit; }
button { cursor: pointer; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
[hidden] { display: none !important; }

.start, .bubble, .panel { position: absolute; border: 1px solid var(--line); background: var(--bg); box-shadow: var(--shadow); animation: appear .12s ease-out; }
@keyframes appear { from { opacity: 0; transform: translateY(2px); } }
.start { width: 30px; height: 30px; display: grid; place-items: center; padding: 0; border-radius: 9px; color: var(--accent); }
.start:hover { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }

.bubble { display: flex; align-items: flex-start; width: max-content; max-width: min(440px, calc(100vw - 16px)); padding: 4px; border-radius: 12px; }
.slot { position: relative; width: 30px; height: 30px; flex: none; display: grid; place-items: center; padding: 0; border: 0; border-radius: 8px; background: none; color: var(--accent); }
.slot:hover:not(:disabled) { background: var(--soft); }
.slot:disabled { cursor: default; }
.slot.ai { color: var(--ai); }
/* The AI is at work: a ring turns around its letters. */
.slot.ai-busy::after { content: ""; position: absolute; inset: 2px; border: 1.7px solid color-mix(in srgb, currentColor 22%, transparent); border-top-color: currentColor; border-radius: 50%; animation: spin .9s linear infinite; }
.slot.failed { color: var(--danger); }
/* Google's text is shown because the AI failed. */
.slot.ai-failed::after { content: ""; position: absolute; right: 3px; top: 3px; width: 9px; height: 9px; border: 2px solid var(--bg); border-radius: 50%; background: var(--danger); }
.slot.more { color: var(--muted); }
.slot.more[aria-expanded="true"] { background: var(--soft); color: var(--text); }
.spin { animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

.content { min-width: 0; flex: 1; max-height: 216px; overflow: auto; overscroll-behavior: contain; padding: 3px 6px; font-size: 15px; line-height: 24px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; }
.quiet { color: var(--muted); }
.problem { display: flex; align-items: center; gap: 10px; white-space: nowrap; }
.problem span { overflow: hidden; text-overflow: ellipsis; }
.problem button { height: 24px; padding: 0 10px; border: 0; border-radius: 7px; background: var(--soft); font-size: 13px; font-weight: 500; color: var(--accent); }
.problem button:hover { background: var(--line); }

.panel { width: min(320px, calc(100vw - 16px)); border-radius: 12px; overflow: auto; overscroll-behavior: contain; padding: 12px 0 6px; }
.panel section { padding: 0 14px 12px; }
.panel h2 { margin: 0 0 3px; font-size: 12px; font-weight: 500; color: var(--muted); }
.original, .senses { max-height: 110px; overflow: auto; overscroll-behavior: contain; font-size: 14px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; }
.explain { font-size: 13px; line-height: 1.5; color: var(--danger); }
.languages { display: flex; align-items: center; gap: 6px; }
.languages .picker { flex: 1 1 0; }
.languages .picker-button { height: 32px; }
.arrow { color: var(--muted); flex: none; }
.menu { display: grid; padding: 6px 6px 0; border-top: 1px solid var(--line); }
.menu button { display: flex; align-items: center; gap: 10px; height: 32px; padding: 0 8px; border: 0; border-radius: 8px; background: none; text-align: left; }
.menu button:hover:not(:disabled) { background: var(--soft); }
.menu button:disabled { opacity: .45; cursor: default; }
.menu svg { color: var(--muted); flex: none; }
.question { position: fixed; top: 16px; right: 16px; width: min(320px, calc(100vw - 32px)); padding: 15px 16px 16px; border: 1px solid var(--line); border-radius: 14px; background: var(--bg); box-shadow: var(--shadow); animation: appear .12s ease-out; }
.question:focus-visible { outline: none; }
.question strong { display: flex; align-items: center; gap: 9px; font-size: 14px; font-weight: 600; }
.question strong svg { flex: none; color: var(--ai); }
.question p { margin: 6px 0 13px; color: var(--muted); }
.question-row { display: flex; gap: 8px; }
.question-row button { height: 32px; padding: 0 14px; border: 1px solid var(--line); border-radius: 9px; background: none; font-weight: 500; }
.question-row button:hover { background: var(--soft); }
.question-row button.primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.question-row button:focus-visible { outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { .start, .bubble, .panel, .question { animation: none; } .spin, .slot.ai-busy::after { animation-duration: 2.4s; } }
`;
})();
