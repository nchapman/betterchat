# Safe, bounded diagram previews

Assistant `mermaid` code fences now offer **Render diagram**. Rendering is explicit,
never automatic while tokens arrive. **Hide diagram** dismisses the preview or its
error. The original code remains available for selection, copy, wrapping, expansion,
and download as `code.mmd`. Stored messages and exports retain the original source,
not generated SVG or preview state.

This is a **restricted Mermaid-compatible subset**, not the full Mermaid engine.
It uses a small bounded parser and React-created SVG. Unsupported syntax fails
visibly rather than executing configuration or silently omitting statements.

## Supported syntax

One statement per line; blank lines and one trailing semicolon are allowed.
Identifiers use ASCII letters/underscores followed by letters, digits, or underscores.
Labels are plain Unicode text. A later explicit label can name an implicit node;
conflicting explicit labels are rejected.

### Flowcharts

Headers: `flowchart TD`, `flowchart TB`, or `flowchart LR`. Nodes are rectangular:
`A`, `A[Label]`, or `A["Label"]`. Connections use `-->` with an optional `|label|`.
Write each connection separately, including cycles and self-connections:

```mermaid
flowchart TD
A[Draft] -->|approve| B[Publish]
B --> C[Archive]
C --> A
```

### Sequence diagrams

Declare participants with `participant ID` or `participant ID as Label`. Message
endpoints can also introduce implicit participants. `->>` is a message; `-->>` is
a dashed reply. Self-messages are supported.

```mermaid
sequenceDiagram
participant Reader
participant API as Service
Reader->>API: Request document
API-->>Reader: Return evidence
API->>API: Record completion
```

Directives/configuration, comments, HTML/markup, backslash escapes, links/callbacks,
styles, nested shapes, subgraphs, chained flow arrows, notes, loops, and autonumber
are not supported. Other diagram families remain source code. Models are not
silently prompted or rewritten to use this subset: request the documented syntax
when needed, and inspect the original response if a preview is unavailable.

## Safety and limits

- At most 8,000 UTF-16 code units, 120 physical lines, 24 nodes/participants,
  48 connections/events, and 100 Unicode code points per label.
- No Mermaid runtime, raw HTML, supplied SVG, JavaScript callbacks, dynamic CSS,
  image loading, network requests, or arbitrary code execution.
- User-controlled labels are React text, not element names, attributes, or URLs.
  Marker references are generated local IDs. Prototype-like identifiers are Map
  keys rather than object properties.
- Layout is deterministic and bounded, with wrapped labels and scrollable previews.
  It preserves connections, including duplicates/cycles; it is not an automatic
  graph-layout optimizer. Wide diagrams scroll inside the preview on mobile.
- SVG has an accessible title/description. Source remains available below it;
  keyboard users can activate controls and focus the scrolling preview. No animation.
- A source change immediately invalidates the prior preview/error. Rendering again
  requires another explicit action, including after streaming adds more source.

## Verification

Pure parser/renderer tests cover valid syntax, Unicode, limits, unsupported and
incomplete statements, conflicting identifiers, cycles/self-messages, injection
attempts, and layout bounds. Production browser tests exercise explicit render/hide,
keyboard activation, exact source downloads, no unsolicited network activity,
unsupported-syntax recovery, stale-preview invalidation during a held stream, and
375px geometry. Actual SVG text bounds are checked for maximum-length emoji/CJK
labels rather than assuming that character counts imply pixel widths.

The current command results and manual local-model exercise are recorded in
[rendering verification](rendering.md). Other rendering, reasoning, citation, and
accessibility requirements remain tracked in the [release audit](release-status.md).
