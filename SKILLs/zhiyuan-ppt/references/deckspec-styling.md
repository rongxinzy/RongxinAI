# DeckSpec styling

Use semantic colors defined in `deck.json`; do not reuse another deck's hex values.

- **Page**: optional `background` (color token or hex) for dark/tinted chapter dividers and covers; optional `notes` string for PowerPoint speaker notes.
- **`shape`**:
  - Use `fill`, `line`, or `gradient`. `shape` accepts `rect`, `roundRect`, `ellipse`, `line`, etc.
  - Optional `rectRadius` (`0–1`) on `roundRect`: use `0.04–0.08` for crisp editorial panels and `0.5` for eyebrow pills or step badges.
  - Optional `shadow`: `{ "blur": 8, "offset": 3, "angle": 90, "color": "#000000", "opacity": 0.08 }` for subtle depth on floating callout panels or framed images (keep `opacity <= 0.14`).
  - Optional `fillTransparency` and `lineTransparency` (`0–100`); use a translucent rectangle over an image as an editable mask. Optional `lineWidth`, `lineDash`, and `rotate` support rules and framing.
- **`gradient`**: use only on a `rect`: `{ "from": "$primary", "to": "$background", "direction": "horizontal", "steps": 12 }`. Compiles to editable native rectangle bands—use for a deliberate cover field or image edge fade, not a default decoration.
- **`text`**:
  - Supports either plain `text` or rich multi-run `runs: [{ "text": "...", "bold": true, "italic": false, "color": "$accent", "fontSize": 36, "breakLine": false }]` to highlight key numbers or phrases inline.
  - Optional `lineSpacingMultiple` (recommended `1.3–1.45` for CJK body copy, `1.1–1.2` for display titles), `paraSpaceAfterPt`, `bullet`, `italic`, `charSpacing`, `margin`, and `rotate`. These can also live in `theme.textStyles`.
- **`image`**: use `cover` or `contain`; optional `transparency`, `rotate`, and subtle `shadow`.
- **`table`**:
  - Declare `headerFill`, `headerColor`, `borderColor`, `borderWidth`, and `fill` explicitly.
  - Use `colW` (array of pixel widths summing to table width), `colAlign` (e.g. `["left", "right", "right"]` so numbers right-align), `altRowFill` (subtle zebra striping), and optional `rowH`.
- **`chart`**:
  - Supports `bar`, `line`, `pie`, `doughnut`, `area`, etc.
  - Declare `colors` using direction-specific series tokens (`["$series1", "$series2", ...]`).
  - Style cleanly with `barDir` (`"bar"` for horizontal bars, `"col"` for vertical), `barGrouping` (`"clustered"` / `"stacked"`), `lineSmooth: true`, `holeSize` (e.g. `55–65` for `doughnut`), `showValue: true`, `showPercent: true`, `showLegend`, `legendPos` (`"b"` / `"t"` / `"r"`), `axisColor`, `gridColor`, `dataLabelColor`, `dataLabelPosition`, and `showGrid: false` when data labels carry the values.

All visual effects remain editable native PowerPoint objects. Use transparent overlays instead of rasterising masks.
