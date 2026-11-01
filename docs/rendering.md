# Safe text rendering and code actions

Assistant text now renders Markdown headings, lists, blockquotes, links, GitHub-flavored tables/task lists, fenced code, and KaTeX math. User messages remain literal text. Storage, export, and copy actions retain the original text; rendering never executes code or changes a transcript.

## Controls and syntax

- **Copy message** copies the original text, including Markdown. It is available on user and assistant messages, including partial answers.
- Fenced code has **Copy code**, **Download code**, **Wrap code**, and **Expand code / Collapse code**. Highlighting uses an explicitly named supported language; unknown languages remain readable plain code. There is no automatic language guessing or code execution.
- Downloads use a fixed `code` basename and a small allowlist of extensions, falling back to `.txt`. Copied/downloaded code excludes syntax-highlighting markup and preserves line breaks. No model-generated filename is trusted.
- Code and wide tables scroll inside their own containers. Wrapping and expansion are explicit, keyboard-accessible controls. Incomplete code fences remain readable during streaming and after Stop.
- Math uses **double dollar delimiters**: `$$x^2$$` inline, or `$$` lines around a display expression. Single dollars stay literal so prices such as `$5 and $10` and shell variables such as `$HOME and $PATH` are not silently rewritten. Unsupported/invalid expressions remain non-executable error text. The UI does not automatically rewrite model prompts to request a particular delimiter.
- Clipboard writes require browser permission and a supported secure context. Failures offer manual-selection guidance rather than claiming success. Downloads stay behind explicit user clicks.

## Untrusted output boundary

Raw HTML is skipped; no raw-HTML parser or `dangerouslySetInnerHTML` is used. Markdown links allow only absolute HTTP(S) and mailto URLs without embedded credentials. Relative, protocol-relative, script, data, and custom-scheme links are inert. Allowed external links open with `noopener noreferrer` and no referrer. Links are not fetch proxies and are followed only by the user's explicit action.

Remote Markdown images are replaced with an explanatory placeholder and never automatically requested. This avoids tracking/exfiltration through model-supplied image URLs. Future authenticated attachment previews are a separate capability.

KaTeX runs with trusted commands disabled, bounded macro expansion, and bounded sizing. No diagram engine is enabled yet: a `mermaid` block is displayed as text/code, not falsely presented as a rendered diagram. Citations/source panels, explicit provider reasoning, themes, and broader release accessibility/performance/cross-browser checks remain roadmap work.

## Verification

- `pnpm check`: **133 tests in 21 files passed**. Rendering tests cover headings/tables/math/highlighting, raw HTML, unsafe links, image blocking, untrusted math commands, unknown languages, incomplete fences, invalid math, and literal currency/shell variables.
- `pnpm test:e2e`: **24 Chromium tests passed**. Browser tests use actual streamed fixture responses, assert no tracking-image requests or script execution, copy/read the real clipboard, download and inspect exact code bytes, test wrap/expand controls, exercise clipboard-denial feedback, preserve incomplete code after Stop, and check a 375px viewport for horizontal overflow.
- Review found ambiguous single-dollar math parsing. A regression test first demonstrated changed currency and shell-variable text, then passed after requiring double-dollar math. All checks and the complete browser suite were rerun after the fix.
- Manual mobile Chrome used `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` at the saved local OpenAI-compatible connection. The response rendered **Rendering check**, a two-column table, highlighted Python `print("ready")`, and mathematical `x²`. **Copy code** placed exactly `print("ready")\n` on the clipboard; **Download code** produced `code.py` with those same bytes, inspected at `/tmp/betterchat-live-render-code.py`. Wrap and expand controls worked. Document and viewport widths were both 375px. Screenshot: `.playwright-mcp/rendering-live-mobile.png`.
- The initial live rendering request used a 512-token output budget and returned no answer; a 2,048-token retry completed. The first completed response omitted requested code/math; an explicit follow-up produced both. This is model-output variability, not a claim that every request returns the requested format. The prior context slice documents direct SSE evidence of reasoning consuming short output budgets.
