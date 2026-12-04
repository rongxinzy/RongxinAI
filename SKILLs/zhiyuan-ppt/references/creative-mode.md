# Creative mode

Use this when no visual reference is supplied. Do not start from a named hex color or a favourite layout.

1. Select one profile in `profiles.md` from audience, risk, information density, and desired energy.
2. Produce three direction cards. Each card names an anchor, color temperature, primary-color rationale, image treatment, type pairing, composition, and one risk.
3. Choose one card. It must be recognizably different from the other two in both composition and temperature, not merely in accent color.
4. Build `design.md` from the selected card. Allocate every semantic color to a role, define contrast pacing (light vs dark anchor slides), and map each slide in `outline.md` to a distinct layout archetype.

## Color decision order

1. Brand color, if it exists and is usable.
2. Conservative, balanced, or expressive risk posture.
3. Temperature: cool, warm, neutral, paper, mineral, natural, nocturnal, or electric.
4. Background and text contrast before decorative color.
5. Primary, secondary, restrained accent, then chart series (`series1..3`). Do not use default blue/cyan or sterile pure white merely because they are convenient.

## Anti-monotony & visual pacing rules

Monotonous decks happen when every slide shares the same white canvas, top title, and 3 equal boxes. Prevent that structurally:

1. **No consecutive repeat layouts**: two adjacent slides must never reuse the same layout archetype.
2. **Dark/light contrast rhythm**: in an 8–12 page deck, place **2–3 high-contrast anchor slides** (cover, section dividers, or closing thesis) on a deep `$primary` or nocturnal background with light typography.
3. **Vary visual focal scale**: alternate between oversized typographic hero numbers (`56–72pt`), data visualizations, structured comparisons, timelines, and calm editorial statements.
4. **Inline emphasis over wall-of-text**: use `runs` to accent one decisive figure or phrase per headline/callout; keep each body zone under ~80 Chinese characters with `lineSpacingMultiple: 1.35–1.45`.
5. **Consistent running chrome**: use a subtle top-left eyebrow tag (`12–13pt`, `$accent` or `$muted`) and a quiet bottom-right page number (`12pt`, `$muted`) on content slides so the deck feels like a designed publication.

## Layout archetype catalog (1280 × 720)

Pick from at least 4–5 of these archetypes per deck and map them in `design.md`:

| Archetype | Structure (1280 × 720) | Best for |
|---|---|---|
| **1. Split Editorial Cover** | Left 60% eyebrow pill + large display title (`48–56pt`) + accent rule + subtitle/metadata; right 40% full-bleed hero image or tinted field (`x: 780..1280`) | Opening slide |
| **2. High-Contrast Chapter Divider** | Deep `$primary` background; giant translucent section numeral (`01`, `120–160pt`, low contrast) + decisive chapter thesis (`38–44pt`) + 1-line scope | Major narrative turns |
| **3. Hero KPI + Narrative Split** | Left 45% stacked or featured oversized KPIs (`56–72pt` `$accent` + short label + hairline divider); right 50% crisp editorial interpretation & takeaway | Executive summary, impact proof |
| **4. Chart + Insight Rail** | Left 62% (`w: 720`) clean native chart (`barDir: "bar"`, `lineSmooth`, or `doughnut` with `showValue`); right 33% (`w: 360`) elevated `$surface` insight rail with `shadow` & 2–3 key takeaways | Trends, breakdowns, evidence |
| **5. Asymmetric 2-Column Contrast** | Header conclusion + two unequal or contrasted columns (e.g. "现状瓶颈" on muted surface vs "目标方案" with `$accent` top bar and stronger type) | Trade-offs, before/after, options |
| **6. Horizontal Timeline / Roadmap** | Continuous horizontal rule (`y: 360`) with 3–5 numbered `roundRect` pill nodes (`rectRadius: 0.5`) and alternating/aligned milestone blocks below | Execution plan, milestones, workflow |
| **7. Executive Table + Takeaway Strip** | Full-width clean table (`colW`, right-aligned numbers via `colAlign`, `altRowFill`) occupying upper 65% + bottom `$surface` decision/definition bar | Benchmarks, financials, specs |
| **8. Pull-Quote / Decisive Thesis** | Calm high-whitespace or dark canvas with oversized decorative quote mark/rule, single bold 32–40pt statement using `runs`, and compact attribution/action | Closing conviction, strategic thesis |

## Direction-card format

```md
### Direction: mineral editorial
- Anchor: contemporary annual-report editorial
- Audience/risk: executive, balanced
- Temperature/palette logic: warm chalk canvas, graphite ink, oxidised pine primary; terracotta accent reserved for key numbers and decisions
- Type: crisp serif/display title + Microsoft YaHei / PingFang SC body (`lineSpacingMultiple: 1.4`)
- Contrast & composition: dark pine cover & chapter dividers; asymmetric 62/33 chart+insight rails, giant KPI callouts, hairline dividers
- Prohibit: 3-equal-card grids, default Excel blue charts, walls of unformatted bullets
```
