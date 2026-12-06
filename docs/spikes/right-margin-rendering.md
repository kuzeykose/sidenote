# Spike: right-margin rendering (Layout A)

Issue: [#3](https://github.com/kuzeykose/sidenote/issues/3). Prototype command: **Sidenote: Spike: render right-margin prototype**.

This note records what the **public** VS Code / Cursor extension API can and cannot do for locked Layout A. It does **not** pick variant B or C, and it does not replace Layout A.

`ARCHITECTURE.md` is not in the repo (the tree lives in issue #1 / PR #18). Locked screens and measurements are in [`docs/mocks/notes.md`](../mocks/notes.md). Measurements below also cite `A-right-margin.png`, `S2-nested.png`, `S3-hover.png`, `S-narrow.png`, `S5-loading.png`, and `S6-stale.png`.

## How to run the prototype

```bash
npm install
npm run compile
```

Press **F5** (`Run Extension`), then Command Palette → **Sidenote: Spike: render right-margin prototype**. The command opens `fixtures/spike-nested.ts` (nested `processOrder` → `applyDiscount` / `charge`, plus sibling `listOrders`) and asks which mode to draw:

| Mode | What it exercises |
| --- | --- |
| Full / Truncate / Bracket-only | The three narrow-pane stages from the notes, using the mock pane widths 830 / 760 / 626 px |
| Loading skeletons | Dotted brackets + placeholder bars (#14) |
| Stale dimming | Same geometry at reduced opacity (#15) |
| Unicode after-text | Box-drawing `contentText` comparison (not pixel Layout A) |
| Inlay hints | Wrong primitive, for comparison |

Assumed pane width is **injected**. The public API cannot read editor pixels (see below). Measurements the host *can* see are logged to the **Sidenote Spike** output channel.

## Host verification (this VM)

VS Code Linux x64 was launched as an Extension Development Host on `DISPLAY=:1`:

```text
code --no-sandbox --disable-dev-shm-usage --disable-gpu
  --user-data-dir=/tmp/vscode-sidenote-profile
  --extensionDevelopmentPath=/agent/repos/sidenote
  /agent/repos/sidenote/fixtures/spike-nested.ts
```

`--disable-dev-shm-usage` is required here: Chromium in this VM otherwise dies on `/dev/shm` (exit 5). Command Palette → **Sidenote: Spike: render right-margin prototype**.

### What the host actually draws

- **Brackets and nested lanes work.** SVG `after` decorations paint staggered `]`-style outlines in the right margin: outer lane `processOrder` / `listOrders`, inner lane `applyDiscount` / `charge`. Arms start ~10px after each end line; the vertical sits after the longest line. They look like nested block outlines, not a far-right hairline.
- **Descriptions (labels) only appear when the computed stage is Full or Truncate.** They are SVG `<text>` to the right of the bar, italic, muted. They are **not** Inter 12/16 and they are **not** the editor font.
- **Hover works on the decoration** (end of line / bracket), as VS Code’s markdown widget. It is **not** the 340px S3 card. Full/Truncate include **Regenerate** / **Copy** command links (Copy wrote the clipboard and toasted `Sidenote spike: copied description.`). Bracket-only is the one-line summary with no actions. A single `\n` in the markdown body collapsed to a space in the Host; the builder now uses blank lines so the 2–3 detail sentences are separate paragraphs.
- **Unicode after-text** draws box-drawing (`┐ │ ┘`) in the editor font, cell-aligned — a comparison, not Layout A.
- **Inlay hints** inject the summary after `{` on the first line of each block. They sit **in the text**, push layout, and are the wrong primitive.
- **No editor pixel width.** The Sidenote Spike channel logs `editor pixel width: NOT AVAILABLE (microsoft/vscode#211579)` and `vscode.getEditorLayout` group sizes. Narrow vs wide in the host is a window-size check only; Full / Truncate / Bracket-only still come from the injected 830 / 760 / 626 mock widths.
- Copilot Chat, if left open, covers the right margin. Hide it (and the sidebar / panel) when judging labels.

### Bug found on the first Host pass (fixed in this PR)

Picking **Full stage** still logged `stage=bracket-only` and drew **no labels**. Hover was the one-line summary with no Regenerate/Copy. Cause: the fixture’s longest line was 96 characters (`items.reduce(...)` plus 70-char `declare` lines), so `space` at the injected 830px was **negative** and `stageForSpace` silently demoted Full/Truncate to Bracket-only. The QuickPick was lying.

Fix:

1. `LayoutInput.stageOverride` — the spike command forces the picked stage so Full/Truncate are not demoted by a long line. Product #10/#11 should still use the space table; this override is a spike demonstration lever.
2. The fixture longest line is now 57 characters, matching the notes table, so mock 830px is actually Full (`space ≈ 251.2`) even without the override.

### Second Host pass (after the fix)

Maximized editor, sidebar and panel hidden. Full stage toast/log: `stage=full · 24 line decorations · longestLineChars=57`.

- Inner labels: “Applies the coupon percent when one is present.” / “Sends the discounted total to the payment gateway.”
- Outer labels: “Takes an order, discounts it, and charges the customer.” / “Loads every stored order for this customer id.”
- Hover on the applyDiscount bracket: coupon-math detail plus **Regenerate · Copy**.
- Narrow ~700px window, Bracket-only: nested brackets, no labels, one-line hover, log `stage=bracket-only`.

On that first successful Full screenshot the **outer processOrder bar cut through the inner applyDiscount / charge text**. Two implementation bugs, not a notes change:

1. Nested `laneStride` was `innerLabelWidthPx` (200) while labels start `labelInsetPx` (14) after the bar, so the next bar sat 14px inside the inner label box.
2. `wrapLabel` used ~3.96px/ch (`0.55 ×` scaled mono) but the SVG draws at ~6.2px/ch, so wrapped lines were too long and overflowed into the outer vertical.

`laneStride` is now `innerLabelWidthPx + labelInsetPx` for nested Full, and wrap uses `LAYOUT.labelFontCharWidthPx` (6.2). Inner labels must end at or before the next bar. A third Host pass confirmed the outer vertical sits a few pixels to the right of “when” / “to”; it no longer cuts the text.

Hover only appears on the `after` decoration (bracket / line-end). Hovering the identifier still shows the TypeScript hover.

Word wrap, folding, minimap, and light-theme contrast were not re-tested beyond the wide/narrow screenshots in this pass.

What the decoration SVG actually encodes (same builder as `after.contentIconPath`, **not** a VS Code screenshot):

![Layout A nested brackets and two-line labels, generated from the spike SVG builder](geometry-preview.png)

Inner lane: `applyDiscount` / `charge`. Outer lane: `processOrder` / `listOrders`. Active stroke is `applyDiscount`. Arms start 10px after each end line’s last character, so a short `}` produces a long horizontal. Regenerate with `npx vite-node scripts/preview-spike.ts`.

## Recommendation

**Keep Layout A, and keep drawing it from `src/render/decorations.ts` using text-editor decorations.**

The realistic drawing primitive is:

1. One `TextEditorDecorationType` for the margin column.
2. **One `after` attachment per source line** that any explained block covers.
3. That attachment is an **SVG data-URI** (`contentIconPath`) composited for every lane that crosses the line: vertical hairline, first/last horizontal arms, optional label / skeleton.
4. `DecorationOptions.hoverMessage` is a trusted `MarkdownString` with command URIs for **Regenerate** / **Copy**.

That is the closest official-API fit to a shared column, `]` brackets, nested lanes, and muted labels. It will not be pixel-identical to the mock. The gaps are listed for Kuzey rather than “fixed” by changing the layout or the module tree.

Do not use inlay hints for the product renderer. Do not use a webview or custom editor to overlay the normal text editor — there is no such public API.

## Approaches tried

### 1. Text editor decorations (`after` / `before`) — recommended

Official:

- [`window.createTextEditorDecorationType`](https://code.visualstudio.com/api/references/vscode-api#window.createTextEditorDecorationType)
- [`ThemableDecorationAttachmentRenderOptions`](https://code.visualstudio.com/api/references/vscode-api#ThemableDecorationAttachmentRenderOptions) (`contentText`, `contentIconPath`, `margin`, `width`, `height`, `fontStyle`, `color`)
- [`DecorationOptions.hoverMessage`](https://code.visualstudio.com/api/references/vscode-api#DecorationOptions) and per-range `renderOptions`
- Sample: [decorator-sample](https://github.com/microsoft/vscode-extension-samples/tree/main/decorator-sample)

What works on paper, and in the prototype payload:

- `after` attachments render at the end of the line, which is the right *side* of the code. `before` is the left and is useless for Layout A.
- Per-range `renderOptions.after` can set a unique `margin` / `width` / `contentIconPath`. That is how we pad short lines toward a shared column: SVG x=0 is the line’s last character, and the bar is drawn at `barX − lineEndPx`.
- `contentIconPath` accepts a data URI (`vscode.Uri.parse('data:image/svg+xml;utf8,…')`). This has been a supported path since VS Code 1.6 ([microsoft/vscode#13442](https://github.com/microsoft/vscode/issues/13442)).
- One SVG per line can draw a 1px `#4A4A4A` hairline, 10px-inset arms on the first/last lines, nested lanes at different x, italic 12px labels, dashed loading strokes, and opacity for stale.
- `hoverMessage` on those ranges is the supported hover hook.

Hard limits (not bugs in our code):

| Layout A rule | Decoration reality |
| --- | --- |
| Shared column 36px after the **longest** line | Possible only by **estimating** `ch` from `editor.fontSize` (notes use 8.4px at 14pt). There is no API for real glyph width or editor px. |
| Continuous `]` with per-line arms | Each line draws a slice of the bracket (`first` / `middle` / `last`) as a CSS `background` (via `textDecoration`), not `contentIconPath`: Chromium ignores box width/height for `content: url()` images. The box is `1lh` tall and the SVG stretches to it, so stems meet. Horizontally every slice is pinned to a shared anchor column in `ch` (`calc(<columns>ch + <px>)`), so bars align on lines of any length even though the px char width is a guess. |
| Two-line Inter Italic 12/16 labels | `contentText` **ignores newlines** ([microsoft/vscode#63600](https://github.com/microsoft/vscode/issues/63600), [#188641](https://github.com/microsoft/vscode/issues/188641)). Two lines means either SVG `<text>` (prototype) or splitting the two lines onto two source lines near the bracket’s vertical center. The editor font is not Inter; SVG `font-family` is a fallback. |
| Nested lanes at different x | Multiple `after` attachments on the **same line concatenate** in type order. They do not overlay. Nested brackets **must** be composited into one SVG (or one `contentText`) per line. |
| Active 2% wash clipped 20px past the longest code line | `isWholeLine` + `backgroundColor` tints the **viewport** line, including the margin. There is no clip-to-column API. |
| Pixel narrow stages | Stage math is fine as a pure function (`src/render/layout.ts`). The running extension cannot obtain `editorWidth`. |

`contentText` + Unicode box-drawing (`┐ │ ┘`) is implemented as a comparison mode. It is the GitLens-style path: editor font, character-cell alignment, no 1px hairline, no 10px arms, no Inter. It is a fallback, not Layout A.

Unofficial CSS injection (`border: 'transparent; position: absolute; …'`) can overlay and fake a viewport-right column. It is not a public contract. #11 should not depend on it unless Kuzey explicitly accepts that risk.

### 2. Inlay hints — wrong primitive

Official: [`languages.registerInlayHintsProvider`](https://code.visualstudio.com/api/references/vscode-api#languages.registerInlayHintsProvider).

Inlays are **injected text at a `Position`**, between tokens (or at end-of-line). They:

- sit in the text flow, not in a right-margin column
- push wrapping and horizontal scroll
- cannot draw a multi-line `]` or a shared x
- are disabled by `editor.inlayHints.enabled`
- use the inlay hint font/colors, not Inter Italic 12/16

The prototype’s **Inlay hints** mode puts a summary at the end of each block’s first line so this is visible. Do not ship Layout A on this API.

### 3. Webview and custom editor — cannot overlay the text editor

Official:

- [Webview guide](https://code.visualstudio.com/api/extension-guides/webview) — a webview is a separate panel or a sidebar/panel view
- [Custom Editor guide](https://code.visualstudio.com/api/extension-guides/custom-editors) — a custom editor **replaces** the standard text editor for a resource

There is **no** public API to float a webview on top of the normal editor, sync scroll, and keep LSP / editing. A custom editor that reimplements the text editor would drop the native editor. Out of scope, and it would abandon the architecture path `render/decorations.ts` without solving Layout A in the real editor.

### 4. Hover actions — markdown hover, not the S3 card

Official: [Commands guide](https://code.visualstudio.com/api/extension-guides/command) (command URIs in a trusted `MarkdownString`).

`DecorationOptions.hoverMessage` is the right hook for “hover the margin”. A `HoverProvider` fires on **code**, not on `after` content.

What we can do:

- Full / Truncate: 2–3 **paragraphs** of detail (blank lines; a single `\n` becomes a space in the widget) plus `[Regenerate](command:…)` and `[Copy](command:…)` with `isTrusted.enabledCommands`
- Bracket-only: the one-line summary and **no** action links (`S-narrow.png` right pane)

What we cannot do:

- A custom 340px HTML card (`S3-hover.png`)
- Guaranteed placement that never covers the label or a neighbor (VS Code owns hover positioning)
- Brighter bracket / 4% wash behind the italic text on hover, except by swapping decorations on a mouse API we do not have for `after` content. `hoverMessage` does not offer a “while hovering” style callback.

### 5. Measuring the pane — no editor pixel width

Notes: `space = editorWidth − gutter (80) − longestLine (ch × 8.4) − 20px right pad`.

| Measurable | API |
| --- | --- |
| Line length in characters (tab-aware) | `TextDocument.lineAt` + tab size |
| `editor.fontSize`, `editor.fontFamily`, `editor.lineHeight` | `workspace.getConfiguration('editor')` |
| Visible **vertical** ranges | `TextEditor.visibleRanges` |
| Relative editor-group sizes | `vscode.getEditorLayout` ([built-in commands](https://code.visualstudio.com/api/references/commands)) |
| `viewColumn` | `TextEditor.viewColumn` |

| Not measurable | Why |
| --- | --- |
| Editor pixel width or height | No public API. [microsoft/vscode#211579](https://github.com/microsoft/vscode/issues/211579) is still open (Feb 2025 discussion; no API in `@types/vscode` 1.90). |
| Gutter pixel width | Notes hard-code 80px. Folding + line numbers change this. |
| True glyph width | 8.4px/ch is JetBrains Mono 14 in the mock. Ligatures, zoom (`window.zoomLevel`, `editor.fontLigatures`), and fractional scaling all shift it. |
| Horizontal scroll offset | Not exposed. |

`layout.ts` therefore **takes `editorWidthPx` as an input**. The spike injects the mock pane widths so Full / Truncate / Bracket-only can be demonstrated. #10 must not fake a width inside the pure function.

### 6. S5 2px progress bar under the tab strip

[`window.withProgress`](https://code.visualstudio.com/api/references/vscode-api#window.withProgress) locations are **Notification**, **Window** (status bar), and **SourceControl** only. There is no tab-strip progress API. Recorded for #14; not prototyped here.

## Score sheet

Legend: **yes** = official API can express it; **approx** = same primitive, visible error vs mock; **no** = cannot do it without a new VS Code API or an unofficial hack.

| Requirement | Decorations (`after` + SVG) | Inlay hints | Webview / custom editor |
| --- | --- | --- | --- |
| Shared column after longest line | approx (estimated ch + injected width) | no | no (not in the text editor) |
| Continuous `]` with per-line arms | approx (per-line SVG slices) | no | n/a |
| Two-line UI-font labels | approx (SVG text, not Inter 12/16) | no (`content` is one injected run) | n/a |
| Nested lanes | yes, if composited per line | no | n/a |
| Hover + command actions | approx (markdown hover, not S3 card) | tooltip / label-part command, still inline | custom HTML, but wrong surface |
| Loading skeletons | approx (dasharray + rects in SVG) | no | n/a |
| Stale dimming | yes (opacity / color) | color only, still inline | n/a |
| Three narrow stages | math yes; live width **no** | no | n/a |
| Minimap | no (after-content is not in the minimap; overview ruler is a different gutter) | no | n/a |

## Edge behavior (expected of decorations)

These were reasoned from the API and from how `after` attachments work in the editor. Wide and narrow Host screenshots confirmed brackets, nested lanes, hover, Unicode after-text, and inlay-in-the-text. Labels were missing until the Full-stage demotion bug above was fixed.

- **Long lines.** The shared column is after the longest line, so a 200-character line pushes every bracket off-screen until you scroll horizontally. That matches the notes, not a viewport-right pin.
- **Word wrap.** `after` sits at the end of the last wrapped segment of the model line. Lanes will not stay in a column. Treat wrap-on as a known miss for #11 (or document “Sidenote expects wrap off”).
- **Horizontal scroll.** Attachments scroll with the line. There is no “stick to the visible right edge” API. Correct for “after longest line”; wrong if someone later wants a sticky margin.
- **Folding.** Hidden lines drop their slices, so a `]` loses its middle/bottom. #11 should hide or collapse decorations for folded ranges (`visibleRanges` is not enough; folding is a separate provider).
- **Themes.** Mock colors are dark-theme hex (`#4A4A4A` / `#707070`). Light themes will need `ThemeColor` or `light`/`dark` instance options. SVG fill/stroke does not follow the token color customizations.
- **Minimap.** After-content is invisible there. Overview-ruler marks are possible but are not Layout A.
- **Narrow windows.** Without pixel width, the extension cannot auto-switch Full → Truncate → Bracket-only. Options for #10/#11: a setting, a command, or a heuristic (group size from `getEditorLayout` × an assumed workbench width — too wrong to ship without Kuzey’s OK).
- **Performance.** One unique SVG per covered line. A 2k-line file with dense blocks is hundreds of data URIs per `setDecorations`. The API warns to keep per-instance `renderOptions` small. #11 should reuse identical middle-slice SVGs (same lane, same remaining width) and debounce caret/resize.

## Conflict with `render/decorations.ts`

The architecture name implies `TextEditorDecorationType`. That **is** the right module. It cannot deliver the mock faithfully:

- no editor pixel width → narrow stages cannot be live
- no two-line `contentText` → labels are SVG or split across source lines
- no overlay → nested lanes must be one composite `after` per line
- no custom hover chrome → S3 card becomes a markdown hover
- no clip-to-column wash

Do not rename the module or switch to B/C in this issue. #11 should implement Layout A on decorations and inherit these gaps.

## Implications for later issues

### #10 Compute Layout A and narrow-mode stages

- Keep `layout.ts` **vscode-free** and take `editorWidthPx`, `characterWidthPx`, and `gutterPx` as inputs. The spike already encodes the notes formula and the 830 / 760 / 626 table in tests.
- Do not invent a different threshold table. Nested Full on a real 830px pane does **not** fit inner 200 + outer 236 + 36 gap + 14 inset (~486px needed vs ~251px `space`). That is a notes vs pane-size tension; do not silently drop a lane. The Host still draws both lanes; inner text used to collide with the outer bar until stride included the 14px inset.
- Same-depth bars share x; innermost depth is lane 0 (36px after the longest line when `maxDepth > 0`). Matching S2’s *two* lanes for module + sg + ingress + egress is a **depth policy** for findBlocks (#6) as much as it is layout: four blocks in two depths, not three.
- How the running extension obtains `editorWidthPx` is an Open question. Do not fake it inside `layout.ts`.

### #11 Render brackets, lanes, and descriptions

- Implement on `setDecorations` + composite SVG `after`, as in this spike (`applySvgDecorations`).
- Re-render on caret (active block), visible editor change, and font/config change. Resize **cannot** be detected as pixel width; `onDidChangeVisibleRanges` is vertical only.
- Active treatment: brighter stroke in the SVG + whole-line wash. Record the clip gap.
- Word wrap / folding: document as API limits, do not chase with hacks unless Kuzey asks.
- Unicode `contentText` is a debug fallback, not the product look.
- `renderDecorations` in this PR stays the #1 stub; the spike lives beside it so #11 can replace the stub without inheriting QuickPick / mock widths.

### #12 Hover tooltip with Regenerate and Copy

- Use `hoverMessage` + trusted command URIs (already wired as `sidenote.spikeCopy` / `sidenote.spikeRegenerate` stubs).
- Full / Truncate: detail + both actions. Bracket-only: one-liner, no actions.
- Product commands can keep those ids or rename; the markdown builder is `src/render/hover.ts` and has no `vscode` import.
- Do not start a webview overlay to pixel-match S3. This spike already rules that out.
- Copy → `env.clipboard.writeText`. Regenerate → command stub until #13.

### #14 (not prototyped, noted)

- Dotted brackets + skeleton bars: doable in the same SVG (Loading mode).
- Status bar: `withProgress({ location: Window })` or `window.setStatusBarMessage`.
- Title-button spinner: icon swap on the contributed `editor/title` item, not a custom ring on the sparkle unless the icon is an SVG product asset.
- 2px tab-strip bar: **no API**.

## Gaps for Kuzey (no layout change)

1. Live narrow-mode needs an editor width API that does not exist. Ship with injected / setting / “always Full” until then?
2. Accept SVG labels (not Inter 12/16, not editor font) vs. one ellipsis `contentText` line even in Full?
3. Accept whole-line wash vs. no wash vs. unofficial `position: absolute` CSS?
4. Nested Full geometry vs. 830px mock pane: drop labels earlier when lanes do not fit, or keep drawing past the clip?
5. Depth policy so S2 stays two lanes if `module` wraps `sg`.
6. Word-wrap: unsupported, or hide decorations when `editor.wordWrap !== 'off'`?
7. Hover: VS Code markdown widget is the product, not the 340px card.
8. Keep the spike command until #11, or delete it on merge of #11?
9. Trapezoid `]` vs rectangular: the notes put the vertical 36px after the **longest** line and start arms 10px after **each end line**. Short closers like `}` therefore grow a long horizontal (visible in the preview). If the mock is actually a rectangle whose arms are only 26px at the shared column, that is a notes clarification, not an API limit.

None of these are a decision to abandon Layout A.
