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

KaTeX runs with trusted commands disabled, bounded macro expansion, and bounded sizing. Mermaid fences now offer explicit previews through a restricted flowchart/sequence parser and React-created SVG, not the full Mermaid runtime. Configuration, callbacks, styles, HTML, external resources, and unsupported syntax are rejected. Source stays available and any streamed source change invalidates the preview. See [supported diagrams and limits](diagrams.md). Explicit provider reasoning now has its own collapsed, literal-text disclosure and copy action; see [reasoning](reasoning.md). Light/dark/system themes, reduced-motion handling, and sidebar resizing are documented in [appearance](appearance.md). Citations/source panels and full accessibility/performance acceptance remain roadmap work.

## Explicit reasoning slice verification

`pnpm check` passes **286 tests across 37 files**. The production browser matrix
contains **35 cases per engine** (Chromium, Firefox, WebKit; 105 total). Coverage
includes real SDK reasoning events, real SQLite checkpoints and restart recovery,
edit/Stop/retry retention, ownership, backup roundtrips, explicit context omission,
collapsed/literal rendering, clipboard separation, and reconnect during reasoning.

Manual 375px Chrome used the saved local connection and exact
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` model. Asking for
`(84 + 96 + 108) / 3` produced answer **96**, plus **456 code units** of explicitly
exposed provider reasoning in a separate, initially collapsed panel. Expanding
worked; **Copy reasoning** exactly matched that field, while **Copy message**
retained only the raw answer (`\n96`, including its leading newline). Reload
preserved both fields and collapsed the reasoning again. A graceful server restart
also retained answer 96 and the 456-unit reasoning field. Document and viewport
widths remained 375px with reasoning expanded; no alert appeared.

A leading-whitespace checkpoint regression failed before the fix: first reasoning
and first answer now persist immediately rather than waiting for the next batching
threshold. Review suggested clearer output-limit guidance; a regression first
confirmed the generic provider-configuration error, then passed with guidance to
request a shorter response or lower the budget at the combined storage cap. This
is distinct from a provider reasoning-only finish, which suggests increasing its
output budget. No critical/important review findings remain.

## Diagram slice verification

`pnpm check` passes **273 tests across 34 files**. The full production browser
matrix contains **33 cases per engine** (Chromium, Firefox, WebKit; 99 total).
New coverage checks explicit rendering, keyboard activation, source downloads,
network silence, unsupported syntax, streamed-source invalidation, and actual
SVG bounds for maximum-length emoji/CJK labels at 375px.

Manual 375px Chrome sent the documented subset to the saved local connection using
`unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL`. The model produced a flowchart linking
**Aurora → Borealis → Solstice** and a sequence diagram with **Reader**, **Library**,
**Read mission budgets**, and **Total 288**. Both rendered with no alert. The model
omitted explicit participant declarations, correctly handled as implicit participants.
Hide/render worked; reload preserved exact source and required a fresh explicit
preview. Downloaded `code.mmd` retained the original flowchart bytes. Viewport and
document widths both remained 375px.

A bounded local parse/layout sample on Node v24.21.0, darwin/arm64 used 6,058 input
units, 24 nodes, 48 edges, 100 warm-ups, and 1,000 measured iterations: **0.130 ms
mean**, **0.193 ms p95**. This measures the pure parser/layout, not browser painting
or whole-chat performance.

Review found a trailing-newline line-limit boundary; its regression failed before
fixing 120-line fenced inputs. Label wrapping/layout now reserves space for long
Unicode labels and self-messages. Layout helpers were separated from React
components to satisfy Fast Refresh lint rules. One initial browser test accidentally
put the fixture's completion suffix on the closing fence; trailing whitespace is
trimmed by chat submission, so adding concluding prose after the fence fixed the
test input, not product Markdown parsing. No critical/important review
findings remain. Full Mermaid syntax is intentionally not claimed.

## Earlier rich-text verification

- `pnpm check`: **133 tests in 21 files passed**. Rendering tests cover headings/tables/math/highlighting, raw HTML, unsafe links, image blocking, untrusted math commands, unknown languages, incomplete fences, invalid math, and literal currency/shell variables.
- `pnpm test:e2e`: **24 Chromium tests passed**. Browser tests use actual streamed fixture responses, assert no tracking-image requests or script execution, copy/read the real clipboard, download and inspect exact code bytes, test wrap/expand controls, exercise clipboard-denial feedback, preserve incomplete code after Stop, and check a 375px viewport for horizontal overflow.
- Review found ambiguous single-dollar math parsing. A regression test first demonstrated changed currency and shell-variable text, then passed after requiring double-dollar math. All checks and the complete browser suite were rerun after the fix.
- Manual mobile Chrome used `unsloth/LFM2.5-8B-A1B-GGUF:UD-Q4_K_XL` at the saved local OpenAI-compatible connection. The response rendered **Rendering check**, a two-column table, highlighted Python `print("ready")`, and mathematical `x²`. **Copy code** placed exactly `print("ready")\n` on the clipboard; **Download code** produced `code.py` with those same bytes, inspected at `/tmp/betterchat-live-render-code.py`. Wrap and expand controls worked. Document and viewport widths were both 375px. Screenshot: `.playwright-mcp/rendering-live-mobile.png`.
- The initial live rendering request used a 512-token output budget and returned no answer; a 2,048-token retry completed. The first completed response omitted requested code/math; an explicit follow-up produced both. This is model-output variability, not a claim that every request returns the requested format. The prior context slice documents direct SSE evidence of reasoning consuming short output budgets.
