---
name: zhiyuan-ppt
description: "Create a new PowerPoint deck from a source-backed story and editorial visual system. Write a native editable DeckSpec and compile it directly to PPTX. Triggers: create, generate, design, or lay out a new PPT, PPTX, PowerPoint, presentation, slide deck, pitch deck, report deck, training deck, or slides. Do not use to read or modify an existing PPTX."
license: MIT
metadata:
  version: "2.0.0"
  category: productivity
---

# PowerPoint Deck Creation

This is the sole workflow for a new deck. Never generate a deck from raw HTML/CSS, screenshots, or a generic Office library. The source of truth is a **DeckSpec** project that compiles directly to editable PowerPoint elements.

## Project contract

Create an isolated project directory:

```text
<deck-dir>/
  outline.md                 # narrative and source contract
  design.md                  # visual contract
  deck.json                  # canvas, theme, and ordered page list
  pages/
    01-cover.json
    02-...json
  assets/                    # local images used by pages
  output/
    presentation.pptx
```

`deck.json` owns the canvas, theme, text styles, and page order. Every page owns only its editable elements. Do not duplicate theme values across pages.

## Required workflow

1. **Audit material and audience.** Read supplied material completely. Record facts, sources, dates, assumptions, and gaps in `outline.md`. Each page must have one action title and one takeaway.
2. **Choose a mode.** Use summary mode for complete source material, outline mode for a supplied page plan, search mode only when research is needed. Choose reference mode when the user supplied visual references; otherwise choose creative mode.
3. **Choose a visual direction before creating any page.** Read [Creative mode](references/creative-mode.md) and the matching scenario profile in [Profiles](references/profiles.md). For supplied visual references, read [Reference mode](references/reference-mode.md) instead. Create three concise direction cards, select one against the audience and content, then write `design.md`: profile, anchor, color rationale, font pair, type scale, grid, image strategy, chart/table treatment, layout families, contrast pacing, and deck-specific forbidden patterns. Never default to a remembered palette, purple-blue gradients, repetitive equal-card grids, or whitespace used as a substitute for composition.
4. **Create `deck.json`, then pages in order.** Use native `text`, `shape`, `image`, `table`, and `chart` elements; do not rasterize an entire page.
   - **Break monotony intentionally**: never use the same layout archetype on two consecutive slides; alternate visual density and insert 2–3 high-contrast anchor slides (cover, chapter dividers, or closing thesis) on a deep `$primary` or dark canvas.
   - **Use typographic and data craft**: highlight key metrics inline with `runs`, set comfortable CJK line height (`lineSpacingMultiple: 1.3–1.45`), right-align numeric table columns (`colAlign`), and style charts cleanly (`barDir`, `lineSmooth`, `holeSize`, `showValue`, muted gridlines).
   - **Style non-text elements explicitly**: a mask, rule, panel, table, or chart must not silently inherit one global primary color. Images are required where the design contract calls for visual storytelling; never replace missing imagery with a placeholder or an unrelated gradient.
   - **Add concise speaker notes** (`page.notes`) for key presentation slides when helpful.
5. **Compile and deliver the PPTX.** Run `scripts/compile-deck.mjs` with the DeckSpec path and the requested output path, then return the generated presentation.

## Tooling

Inside the desktop app, use `run_skill_script` for the compiler so PowerPoint export does not depend on a user-installed Node.js. The skill's local `node_modules` remains the dependency boundary; the app supplies the Node-compatible runtime.

Install the compiler dependency once per bundled skill copy:

```bash
npm install --prefix "<SKILL_DIR>" # packaging/runtime setup only
```

Compile directly:

```json
{
  "skillId": "zhiyuan-ppt",
  "script": "scripts/compile-deck.mjs",
  "args": ["<deck-dir>/deck.json", "<deck-dir>/output/presentation.pptx"]
}
```

## DeckSpec minimum schema

```json
{
  "title": "Deck title",
  "canvas": { "width": 1280, "height": 720 },
  "theme": {
    "colors": {
      "background": "#…", "surface": "#…", "text": "#…", "muted": "#…",
      "primary": "#…", "secondary": "#…", "accent": "#…",
      "series1": "#…", "series2": "#…", "series3": "#…"
    },
    "textStyles": {
      "eyebrow": { "fontSize": 13, "fontFace": "Microsoft YaHei", "color": "$accent", "bold": true, "charSpacing": 2 },
      "title": { "fontSize": 44, "fontFace": "Aptos Display", "color": "$primary", "bold": true, "lineSpacingMultiple": 1.15 },
      "kpi": { "fontSize": 60, "fontFace": "Aptos Display", "color": "$accent", "bold": true },
      "body": { "fontSize": 18, "fontFace": "Microsoft YaHei", "color": "$text", "lineSpacingMultiple": 1.38, "paraSpaceAfterPt": 8 }
    }
  },
  "pages": ["pages/01-cover.json"]
}
```

Each page is `{ "pageType": "cover|content|chapter|final", "background": "#...", "notes": "...", "elements": [...] }`. Elements have an `id`, a `type`, and `bounds: [x, y, width, height]` in canvas pixels. Supported types are `text`, `shape`, `image`, `table`, and `chart`. See [DeckSpec styling](references/deckspec-styling.md) for `runs`, `rectRadius`, `shadow`, `colW`/`colAlign`/`altRowFill`, and publication chart options.

### Text element (plain or inline-highlighted `runs`)

```json
{
  "id": "headline",
  "type": "text",
  "bounds": [96, 110, 960, 96],
  "style": "$title",
  "runs": [
    { "text": "交付效率提升 " },
    { "text": "42%", "color": "$accent" },
    { "text": "，核心瓶颈转向质量复核" }
  ]
}
```

### Shape and image elements

```json
{ "id": "pill", "type": "shape", "shape": "roundRect", "bounds": [96, 64, 156, 30], "fill": "$surface", "line": "$accent", "lineWidth": 1, "rectRadius": 0.5 }
{ "id": "callout-card", "type": "shape", "shape": "roundRect", "bounds": [820, 180, 364, 440], "fill": "$surface", "rectRadius": 0.06, "shadow": { "blur": 10, "offset": 3, "opacity": 0.08 } }
{ "id": "hero", "type": "image", "src": "assets/hero.jpg", "bounds": [820, 0, 460, 720], "sizing": "cover" }
```

### Table and chart elements

```json
{
  "id": "metrics", "type": "table", "bounds": [96, 220, 660, 320],
  "rows": [["模块", "耗时", "变化"], ["文档生成", "18s", "-42%"]],
  "colW": [300, 180, 180], "colAlign": ["left", "right", "right"],
  "fontSize": 18, "headerFill": "$primary", "headerColor": "$background", "altRowFill": "$background", "borderColor": "$muted"
}
{
  "id": "trend", "type": "chart", "chartType": "bar", "barDir": "bar", "bounds": [96, 220, 680, 380],
  "data": [{ "name": "Growth", "labels": ["Q1", "Q2", "Q3"], "values": [18, 42, 67] }],
  "colors": ["$series1"], "showValue": true, "showGrid": true, "axisColor": "$muted"
}
```

## Design guidance

- Use 16:9 (`1280 × 720`) unless the user requires another format.
- Minimum body size is 18pt; eyebrows/captions/footnotes may be 12–14pt; no text below 12pt.
- Keep content zones breathable: target ≤ 80 Chinese characters per content block, generous margins (`x: 80–96`, `y: 56–72`), and `lineSpacingMultiple: 1.3–1.45` for CJK body copy.
- Do not use more than three font families. Every semantic color must have an allocated role in `design.md`.
- For decks of 20+ pages, workers may generate assigned page files after `outline.md`, `design.md`, and `deck.json` are established. The lead compiles the complete deck.

## Delivery

Report the deck title, page count, visual direction & layout rhythm, source/assumption notes, and absolute path to `presentation.pptx`.
