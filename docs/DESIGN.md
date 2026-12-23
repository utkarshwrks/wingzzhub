# WINGZHub design: "first light"

The look of the web app in one page. The tokens live in `apps/web/src/app/globals.css`;
screens pick the look up through the primitives in `apps/web/src/components/ui`. The contrast
figures below are checked on every test run by `apps/web/tests/unit/tokens.test.ts`.

## The idea

Early morning before a flight: warm paper, deep ink, and a sunrise used sparingly. The product
should feel like its founder's classroom: warm, encouraging, sure of itself, never loud.
The warm paper theme is the default. A dark theme follows the toggle, or the system setting
when no choice has been made.

## Colour

| Role                                                                 | Token                                              | Light                              | Dark                               |
| -------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------- | ---------------------------------- |
| Page                                                                 | `bg`                                               | #fbf6ee                            | #131120                            |
| Card                                                                 | `surface`                                          | #fffdf9                            | #1c1a2b                            |
| Quiet fill                                                           | `surface-2`                                        | #f4ecdf                            | #292639                            |
| Hairline (decoration)                                                | `border`                                           | #e7dccb                            | #3b374d                            |
| Control outline                                                      | `border-strong`                                    | #8a7c6c                            | #8f89a3                            |
| Text                                                                 | `text`                                             | #1b1a2e                            | #f7f1e7                            |
| Secondary text                                                       | `text-muted`                                       | #5a5364                            | #bcb5c6                            |
| Main button                                                          | `primary` / `on-primary`                           | #1b1a2e / #fffdf9                  | #f7f1e7 / #131120                  |
| Deep panel, same in both themes                                      | `ink` / `on-ink`                                   | #1b1a2e / #fffdf9                  | #242138 / #f7f1e7                  |
| Accent: links, active item, the one call to action                   | `accent` / `on-accent`                             | #b4410e / #ffffff                  | #ffa25e / #2b1000                  |
| Accent tint                                                          | `accent-soft` / `on-accent-soft`                   | #ffeedd / #8f3209                  | #3d2113 / #ffc79e                  |
| Sunrise (art, progress, rules)                                       | `sun-1`, `sun-2`, `sun-3`                          | #f6a723, #e2573a, #b8306a          | #f9b548, #f47a5c, #e0609a          |
| Counter-colour for figures and data                                  | `data` / `data-soft`                               | #0c6b72 / #dff3f1                  | #62cfd4 / #0f2e32                  |
| Status                                                               | `success`, `warning`, `danger`, `info` (+ `-soft`) | #17663a, #8a4b08, #b3261e, #1f5fa8 | #5fd48a, #f5c451, #ff8a7a, #8bb9f7 |
| Heatmap steps, least to most (an empty day is a `border-strong` dot) | `heat-1` to `heat-4`                               | #46959a, #1f8087, #0c5f66, #083e44 | #2f8a90, #49b3b8, #7fdadd, #c9f5f4 |

Contrast (WCAG 2.1; text needs 4.5, large text and graphics 3):

| Pair                                                         | Light                      | Dark                        |
| ------------------------------------------------------------ | -------------------------- | --------------------------- |
| `text` on `bg` / `surface` / `surface-2`                     | 15.82 / 16.75 / 14.52      | 16.56 / 15.17 / 13.06       |
| `text-muted` on `bg` / `surface` / `surface-2`               | 6.83 / 7.24 / 6.27         | 9.36 / 8.57 / 7.38          |
| `on-primary` on `primary`                                    | 16.75                      | 16.56                       |
| `on-accent` on `accent` / `accent-hover`                     | 5.67 / 7.37                | 8.99 / 10.41                |
| `accent` on `bg` / `surface`                                 | 5.27 / 5.58                | 9.37 / 8.59                 |
| `on-accent-soft` on `accent-soft`                            | 7.05                       | 9.76                        |
| `on-ink` on `ink`                                            | 16.75                      | 13.85                       |
| `sun-1` / `sun-2` on `ink` (large text, art)                 | 8.49 / 4.59                | 8.69 / 5.77                 |
| `data` on `surface` / `data-soft`                            | 6.15 / 5.42                | 9.25 / 7.82                 |
| `success` / `warning` / `danger` / `info` on their soft tint | 6.16 / 6.00 / 5.67 / 5.59  | 7.68 / 8.98 / 6.98 / 7.76   |
| `border-strong` on `surface` (control outline)               | 3.99                       | 5.09                        |
| `sun-2` / `sun-3` on `surface` (graphics only)               | 3.65 / 5.63                | 6.32 / 5.12                 |
| `heat-1` to `heat-4` on `surface` (heatmap cells)            | 3.43 / 4.60 / 7.27 / 11.59 | 4.19 / 6.84 / 10.53 / 14.49 |

Not for text or for anything that carries meaning alone: `sun-1` on a light surface (1.97) and
`border` (1.33 light, 1.49 dark). They are decoration.

## Type

Two families, self-hosted through `next/font/local`, subset to Latin with Indian-name
diacritics and the rupee sign, `display: swap`.

- **Fraunces** (display, soft optical cut): `h1`, `h2`, card titles, big figures. An italic
  cut is loaded only on the public pages, for one accented phrase.
- **Figtree** (text): everything else, including all figures in tables (tabular numerals).

| Step           | Size / line | Use                                        |
| -------------- | ----------- | ------------------------------------------ |
| `xs`           | 12 / 17.6   | labels, table headers (uppercase, tracked) |
| `sm`           | 14 / 20.8   | secondary text, table cells                |
| `base`         | 16 / 24.8   | body, buttons, inputs                      |
| `lg`           | 18 / 25.6   | lead paragraphs                            |
| `xl`           | 21 / 28     | card titles                                |
| `2xl`          | 26 / 32     | section headings                           |
| `3xl`          | 32 / 36.8   | page titles, stat figures                  |
| `4xl` to `6xl` | 40, 52, 68  | landing page only                          |

## Space and shape

- Spacing on the 4 px grid. Cards pad 16 px on phones, 24 px from `sm`. Sections on a page sit
  32 to 40 px apart. Student pages are 64rem wide at most; staff pages, which hold tables, 80rem.
- Radius: `sm` 8, `md` 12 (inputs), `lg` 18, `xl` 22 (cards, tables), `2xl` 28 (dialogs).
  Buttons, badges and navigation items are pills.
- Two shadows: `shadow` for a resting card, `shadow-lift` for anything floating (menus,
  dialogs, toasts). No blur-behind panels.
- Every control is at least 44 px tall or has a 44 px hit area (`touch-target`).

## Motion

CSS only, four animations: `shimmer` (skeletons), `rise` (toasts, hero text), `drift` (hero
art), `draw` (flight path). Hover and press transitions run 150 ms. Under
`prefers-reduced-motion` all of them stop. Nothing animates layout.

## Illustration and photographs

- One motif: a fan of feathers opening from a rising sun, with a flight path. Original inline
  SVG in `apps/web/src/components/brand/art.tsx`, coloured from the `sun-*` tokens, always
  `aria-hidden`. Used on the landing page, the sign-in pane, the loading screen and as a small
  mark in the shell.
- The logo is the academy's own image. The wordmark beside it is set in Fraunces.
- Photographs are the academy's own, stored in `apps/web/src/assets/landing`, fixed size, lazy
  below the fold. All landing copy lives in `apps/web/src/content/landing.ts`.
- Icons are Lucide, 1.15em beside text. Course emoji are data and stay as they are.

## Do

- Use the tokens; reach for a primitive before writing classes on a screen.
- Keep one accent action per view; everything else is the ink button or an outline.
- Use `data` for charts and figures, so the accent keeps its meaning.
- Show the page heading at once and a skeleton shaped like the content.

## Do not

- No purple gradients, glass panels, stock art or emoji as interface icons.
- No sunrise gradient behind text, and never `sun-1` as text on a light surface.
- No new colour without adding its pairs to `tokens.test.ts`.
- No fonts, images or scripts from another origin; no words in the founder's voice that she
  has not published; no numbers the academy has not published.
