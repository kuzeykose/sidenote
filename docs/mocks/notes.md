# Locked screens

These notes are the Layout A measurements and screens named in the product issues. They document what was locked, not a new layout. The PNGs originally named `A-right-margin.png`, `S2-nested.png`, `S3-hover.png`, `S-narrow.png`, `S5-loading.png`, and `S6-stale.png` were the design targets; this repo ships the geometry illustration from the rendering spike as [`geometry-preview.png`](geometry-preview.png).

Sidenote does not explain automatically. Labels appear only after **Explain this file**, **Explain selection**, or hover **Regenerate** / **Re-explain**.

## Variant A — right margin

Shared vertical hairline **36px** to the right of the longest line in the pane. `]` brackets: arms start **10px** after each end line’s last character. Labels sit **14px** to the right of the bar, muted italic, two lines in Full.

Inactive bracket `#4A4A4A` 1px; active `#737373` 1.25px. Inactive label `#707070`; active `#909090`. Active treatment is a slightly brighter bracket and label plus a 2% wash over the block — no color accent. The wash clips **20px** past the longest code line so it does not slash a label.

`A-right-margin.png`: three sibling extents on `main.tf` (variable, bucket, ownership controls), each with a bracket and label.

## Screen 2 — nested blocks

Always show every level, in offset columns. Same-depth bars share an x. Innermost depth is lane 0 (closest to the code). Nested Full: inner labels **200px**, outer **236px**.

When the caret is inside a nested block, only that inner bracket is active; ancestors stay inactive.

`S2-nested.png`: `sg.tf` — module + security group outside, `dynamic "ingress"` / `dynamic "egress"` inside.

Nested Full on the 830px mock pane does not fit (inner lane + outer label + gap). The shipped fallback is **Truncate**: one-line labels, a single shared lane. Bracket-only still uses compact 8px nested lanes.

## Screen 3 — hover

Hover the margin decoration, not the identifier.

`S3-hover.png` target was a 340px custom card (2–3 lines of detail, muted **Regenerate** and **Copy**). The public API only offers VS Code’s markdown hover with command URIs. That is the shipped widget, not a polish miss.

Full / Truncate: cached detail plus **Regenerate** · **Copy**. Copy writes the cached description. Regenerate re-explains only that block.

## Narrow / split

`space = editorWidth − gutter (80) − longestLine (ch × 8.4) − 20px right pad`. The 8.4px/ch figure is JetBrains Mono 14 in the mock.

| Stage | When | What you see |
| --- | --- | --- |
| Full | `space ≥ 250px` | 36px gap; labels 200–280px, two lines |
| Truncate | `155px ≤ space < 250px` | 36px gap; labels shrink, 104px min, one line + ellipsis |
| Bracket-only | `space < 155px` | No labels; 16px gap, or the bar at `right − 20px` |

Mock pane widths: Full **830px**, Truncate **760px**, Bracket-only **626px**, longest line **57** characters (`S-narrow.png`).

There is no public API for editor pixel width. The running extension cannot switch these stages from a live resize. See the [rendering spike](../spikes/right-margin-rendering.md).

Bracket-only hover (`S-narrow.png`, right pane): the one-line label only. No **Regenerate**, no **Copy**.

## Loading (`S5-loading.png`)

Dotted brackets and skeleton bars for in-flight blocks. Window progress `Explaining <file>…`. Title button swaps to a spinning **Explaining…**. There is no API for a 2px bar under the tab strip.

## Stale (`S6-stale.png`)

A block whose source changed after it was explained dims: opacity 0.5, muted `#4A4A4A` / `#707070`, stale dot. Siblings stay fresh. Typing never calls a provider. Hover: “Code changed since this was explained.” and **Re-explain**.
