# Weblua Roadmap & Todo

## Direction

Weblua is a multi-dialect Lua playground (5.1–5.5 plus Luau) that runs entirely in
the browser. The Luau audience is the larger one, and most items below serve it,
but the positioning stays "language runtime, not Roblox emulator": features that
only make sense with a partial Roblox engine behind them are out of scope.

- Every item that changes what the runtime or Check action can do must update the
  positioning copy in the same change: `README.md`, `src/components/Landing.tsx`
  (feature cards and FAQ), and the FAQ JSON-LD in `index.html`.
- Lua 5.x users should not be an afterthought: per-version accuracy (grammar,
  stdlib, completions) is part of what makes a multi-dialect playground worth using.
- Anything heavy (formatter, analysis) is lazy-loaded so the first paint and the
  first run stay fast.

The numbered phases below build on each other. Follow them in order.

<!-- duskboard:start v2 board=e6ce7bb941ef: Duskboard keeps this part in step with the board. Tick boxes, or edit a title, status or item, and the board follows. Write anything else outside it. -->

## Get Weblua linked where Luau developers are <!-- duskboard:task a0c9424c-1ea6-4acf-893c-56b560f685e7 908801 0 o4c026d o9ca981 -->
Status: To do
- [ ] Post on the Roblox DevForum (Community Resources), the Luau repo's Show and tell, and r/robloxgamedev
- [ ] Open an issue asking luau.org (luau-lang/site) for a community-tools page that links Weblua

## Test Weblua on real iPhone and Android phones <!-- duskboard:task d5f89a75-bc7a-4796-90d4-06229f78edc8 82a5d9 0 -->
Status: To do

## Shrink the Luau type checker download <!-- duskboard:task d6fefb89-ee32-4b1a-aee1-2695dece60c3 b79a5f 0 -->
Status: To do

## Add a type solver toggle <!-- duskboard:task d430fc83-c8d8-4b33-9986-1e17641129a1 e87092 0 -->
Status: To do

## Format Lua 5.5 once StyLua supports it <!-- duskboard:task 8140844c-24a9-4103-b240-4ae57f56b69f dfbd84 0 -->
Status: To do

<!-- duskboard:end -->

## Roadmap details and test results

### 1. Lezer grammar for Lua 5.1–5.5 and Luau
Replace the CM5-era `@codemirror/legacy-modes/mode/lua` stream mode. It does not
recognize Luau syntax (an apostrophe inside a backtick string opens a bogus string)
and gives the enabled fold gutter nothing to fold.

- [x] **One grammar, covering every flavor** (`src/lang/lua/lua.grammar`, plus
  external tokenizers for long brackets, `::labels::`, and `>` closing generics):
  - Lua: long strings/comments, `goto` and `::labels::` (5.2+), `<const>`/`<close>`
    attributes (5.4+), `global` declarations (5.5), integer division and bitwise
    operators (5.3+).
  - Luau: type annotations, `type`/`export type` aliases with generics and packs,
    `typeof`, `::` type assertions, backtick interpolated strings with embedded
    expressions, compound assignments, `continue`, `if ... then ... else`
    expressions, function attributes (`@native`).
  - Contextual keywords (`type`, `export`, `continue`, `global`) stay usable as
    identifiers.
  - Also Lua 5.5 named varargs (`...rest`), found by parsing the built-in examples.
- [x] **Structure from the tree**: folding for blocks, functions, tables, and long
  comments; indentation from the tree.
- [x] Builtin globals colored per flavor (a decoration, since which names are builtin
  depends on the runtime, not the syntax), plus `self`.
- [x] ~~Bracket/quote auto-closing~~ — already on via `@uiw/react-codemirror`'s
  default `basicSetup`.

---

### 2. Modern Luau `require`
The Luau resolver only accepts project-root paths (`lib.module`, `lib/module`).
Current Luau code — and every Luau standalone runtime — uses require-by-string.

- [x] **Relative requires**: `./sibling`, `../parent/module`, resolved against the
  requiring file (for `init.luau`, against its folder's parent, per the RFC). The
  caller is found by walking `debug.info` frames, so it works through `pcall` and
  helper functions.
- [x] **`@self` alias**: resolves against the requiring module's own directory.
- [x] **Alias hook for builtins**: `@`-prefixed names branch off before project
  lookup; unknown aliases error with a clear message. Builtin modules plug in there.
- [x] Keep legacy root-relative `lib.module` / `lib/module` working for existing
  share links and examples.
- [x] `.luaurc` alias files: `readLuaurcAliases` in `src/lib/moduleAliases.ts` feeds the
  runtime's require bootstrap and the type checker alike. The nearest `.luaurc` in the
  requiring file's folder or above it wins; alias names are case-insensitive and paths
  relative to their `.luaurc`. Invalid JSON fails the run and shows in Check.
- [x] **Fixed while here**: a Luau `require("missing.module")` failed with "attempt to
  concatenate table with string". luau-web exposes a JS object as a proxy whose missing
  keys read as tables, so the alias lookups are now real Luau tables
  (`buildLuauAliasTables`).

---

### 3. Standard library data, completion, and hover
One per-version data source feeds completion and hover. Versions differ:
`bit32` is 5.2-only, `utf8` is 5.3+, 5.1 has neither, `table.move` is 5.3+, etc.

- [x] **Per-flavor stdlib catalog** (5.1, 5.2, 5.3, 5.4, 5.5, Luau) with
  signatures and one-line docs, plus the Weblua-provided helpers (Luau `read`,
  `warn`, `task`). `stdlib.test.ts` checks it against every engine in both
  directions.
- [x] **Global and member completion** from the catalog for the active flavor.
- [x] **In-file symbols**: locals, functions, parameters, `type` names, and the
  fields a file gives its own tables (`M.x`, `function M:f()`).
- [x] **Luau type completion** in annotations, return types, and casts.
- [x] **`require()` path completion** from project files: dotted names for Lua,
  relative paths for Luau (dotted when the typed text is not `./`-style).
- [x] **Hover documentation** for stdlib functions and libraries; names the
  current flavor lacks say which runtimes have them.

---

### 4. `task` library for Luau
`task` is shared by Roblox, Lune, and Lute, so it fits a language playground.

- [x] **Scheduler written in Luau** (`LUAU_TASK_BOOTSTRAP`), driving
  coroutines. Asyncify alone only lets Luau block on a promise; it does not give
  cooperative threads.
- [x] Entry module runs inside a scheduler thread so top-level `task.wait` works.
- [x] `task.spawn`, `task.defer`, `task.delay`, `task.wait`, `task.cancel`.
- [x] **Real-time clock** (changed from the planned virtual clock): there is no
  output cap, so on a virtual clock `while true do task.wait(1) print() end` would
  flood hundreds of thousands of lines before the timeout instead of avoiding it.
  Real waits stream one line per wait through the live-output path. Waits last at
  least one 60 Hz frame, as on Roblox.
- [x] Run timeout needs no new work — the runner already terminates the worker.
- [x] An error in a spawned task prints to stderr and the rest keep running; an
  error in the main thread fails the run.

---

### 5. Formatter
- [x] **Format action** using StyLua's WASM build (`@johnnymorganz/stylua`),
  lazy-loaded on first use (899 KB gzip), with `Shift+Alt+F` and a pane-header
  button. Applied as a minimal edit so undo and the cursor survive.
- [x] Choose StyLua's syntax per flavor; show a notice (not a silent no-op) when
  the source does not parse.
- Lua 5.5: StyLua 2.5.2 has no 5.5 mode, so 5.5 files format as 5.4 and
  5.5-only syntax (`global`) gets a notice. Switch when StyLua adds 5.5.
  Checked 2026-10-31: StyLua 2.6.0 still has no 5.5 mode.

---

### 6. Static type analysis
`luau-web` ships only the compiler and VM, so this means owning an Emscripten
build of `Luau.Analysis` and tracking upstream releases.

- [x] **Spike** (Luau release 740, emsdk 6.0.10). Compiled the 140 sources that
  `Sources.cmake` lists for Common, Ast, Bytecode, Compiler, Config, Analysis, and
  VM with `em++ -fwasm-exceptions`, plus a small harness around one persistent
  `Frontend` (`registerBuiltinGlobals`, `markDirty`, `check`):

  | Build | Raw | gzip | brotli |
  |---|---|---|---|
  | `-O2` | 3.09 MB | 1.04 MB | 758 KB |
  | `-Oz` | 1.84 MB | 713 KB | 543 KB |

  Timings (`-Oz`, Node 22, file already local): instantiate 11 ms, frontend and
  builtin types 24 ms, first check 13 ms, re-check after an edit 1 ms, a 331-line
  strict file 11 ms. It reported real type errors ("Expected this to be 'number',
  but got 'string'"). For scale: the whole Playground chunk is 179 KB gzip, and
  the lazily loaded StyLua is 899 KB gzip.
- [x] **Shipped** on the `@luau-rs/luau` npm package's analysis build rather than an
  owned Emscripten build (`src/workers/luauAnalysisSession.ts`):
  - Lazy-loaded in its own worker, for Luau projects only, once the editor is up.
  - Live diagnostics for the open file in the lint gutter, with column ranges, and
    Check runs it on every file. Lints are warnings, named by lint code.
  - Honors `--!strict` / `--!nonstrict` / `--!nocheck`; the editor header's Types
    menu (Strict / Nonstrict / Off) sets the default.
  - `require` resolves as the runtime does: dotted names, `./`, `../`, `@self`.
  - Declares the Weblua globals `read` and `task`; a test type-checks every built-in
    Luau example.
  - Adds checked types to completion and hover, layered on the stdlib catalog.
  - Positioning copy updated.
- [x] **Typed modules example**: a module exporting types and a typed table that
  `main.luau` requires, with a commented-out call the checker rejects (a test
  uncomments it).
- **Download size**: the package build is 1.7 MB gzip against the spike's 713 KB
  `-Oz` build. Switching to an owned `-Oz` build would save ~1 MB on the first Luau
  load, at the cost of owning the build. The package's require hooks are internal
  API, which is also why it is pinned to an exact version.

---

### 7. Sharing and launch

- [x] **Share limit measured, kept**: 32 KiB encoded holds about 85 KB (~2,500 lines)
  of source, and typed Luau compresses like any other, so projects rarely hit it.
  The tighter limit is chat: Discord caps a message at 2,000 characters (without
  Nitro), so even a modest project's link does not fit.
- [x] **Gist links** (`src/lib/gist.ts`): `#gist=<id>` on `/playground` and `/embed`
  opens a `.weblua.json` export, or plain `.lua`/`.luau` files, from a GitHub gist;
  **Projects → Open gist** takes a URL. Read-only, since creating a gist needs a
  GitHub login and Weblua has no backend; people export and upload it themselves.
- [x] **Positioning**: meta description, keywords, OG/Twitter text, the OG card
  (`public/og.svg`, rendered to `og.png`), `featureList` in the SoftwareApplication
  JSON-LD, the manifest, and the `/playground` route description mention type
  checking. The landing page has a comparison table against play.luau.org and Roblox
  Studio, dated, that also says where those tools are the better choice.
- **Community posts**: the Roblox DevForum (Community Resources), the Luau repository’s
  Show and tell discussions, and r/robloxgamedev. Drafts in `docs/launch-posts.md`.
  Post only once the type checker is deployed.
- **luau.org proposal**: the site (luau-lang/site) has no community-tools
  page today, so the request is an issue proposing one. Draft in the same file.

---

### 8. Compiler settings (play.luau.org parity)

- [x] **Type mode setting**: the Types menu (see 6).
- [x] **Bytecode view**: an output-pane tab for Luau projects, from the compiler in
  `@luau-rs/luau`'s runtime build (`Lua.dump`), in its own lazily loaded worker
  (~830 KB gzip). Optimize and Debug levels 0–2, optional source lines, remarks.
- [x] **Compiler options for runs**: luau-web takes source only, so the only lever
  is the `--!optimize` hot comment, which it honors. Runs default to level 1. Both
  are pinned by tests in `luauExecution.test.ts`. The debug level cannot change.
- **Type solver toggle**: the analysis wasm contains both solvers (the
  `LuauSolverV2` flag is in the binary), but `@luau-rs/luau` exposes no way to set
  it. Ask upstream for a solver option, or get it with an owned build (see the
  download-size item in 6). Checked 2026-10-31: 0.739.0 is still the latest release.

---

### 9. Search ranking for "luau playground" and "lua playground"
Search Console, 18 Aug–14 Oct 2026: 295 clicks, 5,153 impressions, 5.7% CTR. Weekly
clicks rose from 8 to 69 and average position from ~19 to ~6. The brand query
"weblua" brings 111 clicks (38%). The gap is the two generic queries:

| Query | Impressions | Avg position | Clicks |
|---|---|---|---|
| luau playground | 1,572 | 6.7 | 25 (1.6%) |
| lua playground | 699 | 9.1 | 13 (1.9%) |

Google results (US, English, logged out) checked three times on 2026-10-16; positions
moved between runs:

- **"luau playground"**: Weblua #6–#8. Above it in every run: play.luau.org,
  luau.org, and github.com/luau-lang/playground (the official project), plus
  xnasuni.github.io/luau-web and a Reddit cluster that includes our own r/lua launch
  post. codapi.org/lua was above us in one run. The top 3 is the official project, so
  the realistic target is #4.
- **"lua playground"**: Weblua #6 in both runs, below codapi.org/lua,
  coddy.tech/playground/lua, play.luau.org, lua.org/demo, and an r/lua thread. This
  top 3 can be beaten.

What the pages above us do differently:

- The tool sites (play.luau.org, luau-web, codapi, Coddy) run code on the URL that
  ranks. Our ranking URL is the homepage, whose hero (`HeroCodeWindow` in
  `Landing.tsx`) is a `role="img"` animation with output faked on a timer. luau.org,
  GitHub, lua.org/demo, and Reddit have no editor and rank on authority.
- They match the query exactly. codapi.org/lua is 108 words titled and headed "Lua
  playground". Coddy has separate `/playground/lua` and `/playground/luau` pages
  (~800 words each) with headings like "What makes this Lua playground useful" and
  "Online Lua compiler FAQ".
- `/playground` renders only "Weblua" as its H1 and ~110 words, mostly UI labels.
  Search Console has it at position ~11.

- [x] **Runnable editor in the homepage hero**: replace `HeroCodeWindow` with the
  `/embed` iframe, preloaded with the same snippet. Iframe content counts toward the
  page's LCP, so compare Lighthouse LCP before and after. If it regresses, keep the
  static window and swap in the live embed on first click or focus.
  Done, the fallback way. Lighthouse 13.5 on a local production build (3 mobile runs,
  2 desktop): the eager iframe pushed mobile LCP from 2.4 s to 3.4 s (score 0.98 →
  0.88) and desktop from 0.5 s to 0.6–0.8 s; the LCP element stayed the hero `<h1>`,
  so the cost was the embed competing for network and CPU. The static window now has
  a "Try it live" button (clicking anywhere on it works too) that swaps in
  `/embed#c=…` with the same `fibonacci.lua` on Lua 5.4; mobile LCP is back to 2.4 s
  and desktop to 0.5 s. The embed has no autorun, so the visitor presses Run once
  inside it.
- [x] **Give `/playground` its own queries**: the homepage keeps "luau/lua
  playground" (it has 288 of 295 clicks). Change `/playground`'s H1 to match its
  title, "Online Luau & Lua Editor", and add 100–200 words of crawlable text. Queries
  with impressions and no clicks today: "luau online compiler" (18), "luau editor"
  (12), "online luau compiler" (10), "luau online editor" (6).
  Done: the H1 replaces the "Playground" pill in the header, and a 146-word "Online
  Luau compiler and Lua interpreter" section links to the homepage FAQ. On desktop it
  is a dismissible card over the output pane, remembered in localStorage; on phones it
  sits below the first screen. Crawlers keep no storage, so they always see it. Both
  live in `PlaygroundShell`, which the postbuild prerenders into
  `dist/playground/index.html`.
- [x] **Descriptive section headings on the homepage**: "Questions, answered" →
  "Luau & Lua playground FAQ"; "Three steps. Zero setup." → "How to run Luau online".
  These target "run lua in browser" (15 impressions) and "execute luau" (10). Expect
  a small effect: Google describes headings as helping it understand a page, not as a
  strong ranking factor.
- **Links from where the audience is** (76% of clicks are desktop; Roblox
  developers): this is the open community-posts and luau.org items in 7. luau-web,
  which ranks #4–#7, has a DevForum Community Resources post (Sep 2025) behind it.
  seaofvoices/awesome-luau lists npm packages only, so it is not an option.
- [x] **Exact-match `/lua` and `/luau` pages**, as Coddy and codapi have: tool pages
  titled "Lua Playground" and "Luau Playground", opening on a short demo. Built ahead of
  the "only if it stalls" trigger; watch Search Console for cannibalization with
  `/playground`, which now targets "online lua compiler" instead.

No action needed:

- Google shows the footer tagline as our snippet, not the meta description. Google
  builds snippets mainly from page content, so this is expected.
- The `#access`, `#features`, and similar rows in Search Console are expected: Google
  reports a fragment URL when a search feature links to a section of the page.
- `http://weblua.com/playground/` (10 impressions): nginx already 301s
  `/playground/` to `/playground`.

Fact-check notes (2026-10-16), including corrections to the first read:

- The query table lists 101 named queries totaling 178 clicks. The other 117 come from
  rare queries Google hides for privacy, which still count in the totals. (The first
  read said "top 100 queries"; it isn't a cap.)
- Not every result above us runs code: luau.org, GitHub, lua.org/demo (links out to
  other sites), and Reddit don't.
- The Reddit result is our own launch post grouped with other r/lua threads, not a
  third party recommending Weblua.
- CTR studies put position 3 at about 10–11% (First Page Sage 10.2%, via Coursera;
  Sistrix 11%, via SEJ), and AI Overviews push these numbers down (GrowthSRC: position
  1 fell from 28% to 19%). ~150 clicks from "luau playground" in the top 3 is an upper
  bound, and that top 3 is held by the official project.
- Google's use of click data (NavBoost) comes from 2023 DOJ trial testimony, known
  through secondary reports. How much a quick return to the results counts is not
  public.
- Ranking changes usually take weeks to months to show.

Sources: [Search Console anonymized queries](https://support.google.com/webmasters/answer/7576553),
[Google snippet docs](https://developers.google.com/search/docs/appearance/snippet),
[web.dev LCP and iframes](https://web.dev/articles/lcp),
[CTR, First Page Sage via Coursera](https://www.coursera.org/articles/what-is-serp),
[CTR, Sistrix via SEJ](https://www.searchenginejournal.com/google-first-page-clicks/),
[CTR, GrowthSRC via SEJ](https://www.searchenginejournal.com/google-ctrs-drop-32-for-top-result-after-ai-overview-rollout/551730/),
[headings (SEJ on Mueller)](https://www.searchenginejournal.com/google-heading-tags-important/377592/),
[fragment URLs in GSC (SEJ)](https://searchenginejournal.com/google-reassures-that-anchor-urls-in-gsc-are-okay/539811),
[NavBoost overview](https://www.hobo-web.co.uk/navboost-how-google-uses-large-scale-user-interaction-data-to-rank-websites/),
[luau-web DevForum post](https://devforum.roblox.com/t/luau-web-luau-bindings-with-dynamic-javascript-interop-for-web-browsers-nodejs-and-typescript/3920716),
[awesome-luau](https://github.com/seaofvoices/awesome-luau),
[codapi.org/lua](https://codapi.org/lua/), [coddy.tech/playground/lua](https://coddy.tech/playground/lua),
[play.luau.org](https://play.luau.org), [luau.org](https://luau.org), [lua.org/demo](https://www.lua.org/demo.html).

---

### 10. Mobile usability

Review on 2026-10-30 at 390 × 844 and 375 × 667 viewport sizes. At 390 × 844,
the code area started 482 pixels down the screen; in Luau mode, the Types
selector pushed Format and Copy outside the visible editor header. These were
viewport checks, not tests of a real phone's keyboard or touch selection.

Work through the following in priority order:

- [x] **Fix clipped Luau controls**: keep Types, Format, and Copy accessible at
  phone widths, including with long file names. Move secondary actions into a
  menu or let the editor header wrap.
  Done: the compact layout (below) has no editor header; Types, Format, and Copy
  live in its menu with full labels.
- [x] **Give the editor more screen space**: use Editor / Output tabs on phones,
  put Files in a collapsible drawer, and keep only essential actions in the main
  toolbar. Move example/runtime selection and secondary project actions into
  compact controls so editing does not start halfway down the screen.
  Done, as a separate compact layout for phones (up to 640 px wide, or 880 × 500
  in landscape) and every embed: one bar with the runtime, a menu button, and
  Run; Code / Output (/ Bytecode) tabs below 640 px; file tabs only when a project
  has several files. Everything else is in a menu sheet (a native `<dialog>`)
  grouped as Example, Code, Files, Share, and Projects, with full labels and a
  confirmation before Delete and Start over. Code starts ~190 px down at 390 × 844
  (was 482).
- [x] **Keep Run/Stop and results within reach**: make Run/Stop accessible while
  editing and scrolling, including with the on-screen keyboard open. Show an
  obvious result/error indicator and a way to jump to Output after running,
  without having to scroll below the editor to discover the result.
  Done: Run/Stop sits in the sticky compact bar, Run and Check switch to the
  Output tab, and that tab carries the status dot. The viewport meta sets
  `interactive-widget=resizes-content` so Android shrinks the layout for the
  keyboard; iOS keyboard behavior is unverified (see the real-device item).
- [x] **Enlarge touch targets**: most buttons are currently 36 pixels tall and
  file actions are 28 pixels. Aim for 44–48 CSS pixels with comfortable spacing,
  including icon buttons, file actions, and Output / Bytecode controls. See
  [W3C's enhanced target-size guidance](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced).
  Done: 44 px under `(pointer: coarse)`, so touch tablets get it too; mouse
  layouts are unchanged.
- [x] **Add mobile editing controls**: visible Undo, Redo, Indent, Outdent, and
  common punctuation shortcuts; adjustable editor text size and a line-wrap
  option. The current editor text is 13.5 pixels.
  Done: a key bar under the editor in the compact layout on touch screens (it keeps
  the editor focused, so the keyboard stays up), and Text size (12–19 px) and Wrap
  long lines in the menu, kept per browser.
- [x] **Make tools discoverable by touch**: replace the input "+" with a labeled
  Input button, make icon explanations available without hovering, and make
  error messages tappable to open the relevant file and jump to the line/column.
  Done: the Input button is labeled (icon only when the output pane is under
  380 px), the compact menu labels every action, and `file:line[:column]` in stderr
  and Check output is a link that opens that file at that spot.
- [x] **Show save status and support recovery**: display Saving / Saved locally
  and failures, and offer Undo after resetting the workspace or deleting a file.
  Done: the status sits in the editor header (the menu header on phones) and says
  when storage is off; Start over and Delete file leave an Undo in the notice.
- [x] **Use native mobile sharing**: offer the phone's share sheet where supported
  while retaining Copy link and a usable fallback when clipboard access fails.
  Done: on touch devices with `navigator.share` the button reads "Share link" and
  opens the sheet (which has its own Copy). If the clipboard refuses, the notice
  points to the address bar, which already holds the link.
- [x] **Embeds at any size**: embeds always use the compact layout, with a
  "Weblua ↗" link that opens the current code in the full playground. Code and
  output sit side by side from 640 px wide, stack in narrow embeds at least
  560 px tall (the homepage hero), and become tabs in narrow, short ones.
  Checked at 320 × 300, 534 × 680, 700 × 360, and 960 × 220.
- **Validate on real iPhone and Android devices**: check keyboard opening and
  dismissal, Run/Stop access, caret visibility, touch selection, autocomplete,
  scrolling, and portrait/landscape transitions. Viewport screenshots alone do
  not verify these behaviors.
- [x] **Later: reliable offline reopening**: add a service worker and cache the
  app and required runtime assets so a previously loaded project can reopen and
  run offline. The manifest and icons already exist; keep the current offline
  limitations clear until offline startup is implemented and verified.
  Done: `public/sw.js`, production only. Hashed assets are cache-first, pages
  network-first; each runtime is cached the first time a run fetches it. Verified on a
  production build: ran Lua 5.1 vs Luau, stopped the server, reloaded, and ran again.
  FAQ, JSON-LD, and README now describe what works offline.

---

### 11. Pages beyond "playground" searches
Search Console, 18 Aug–28 Oct 2026: 514 clicks, ~15 a day in the last two weeks, at an
average position of ~6. Ranking #1 for every playground-type query we already appear
for would bring roughly 1,700 clicks a month, assuming a ~30% click rate. That is the
ceiling for these queries. Pages for other searches raise it. Demand comes from Google
autocomplete and the pages ranking on 2026-10-30, not keyword volumes, so re-rank from
Search Console once pages are live.

Each page needs a unique title, description, and canonical in `scripts/postbuild.mjs`,
prerendered text with an `<h1>`, a sitemap entry, and the nginx trailing-slash fold.

- [x] **`/lua-formatter`**: the playground, opening on an unformatted Lua 5.4 demo, with
  its own `<h1>` and about text (`TOOL_PAGES` in `PlaygroundShell.tsx`). Targets "lua
  formatter online" and "luau formatter"; no online StyLua page found.
- [x] **`/luau-type-checker`**: the same, opening on a strict Luau demo with one type
  error (pinned by a test). Targets "luau type checking" and "luau strict mode"; no
  browser option found. Tool pages neither restore nor save the draft, so they can't
  overwrite `/playground`'s.
- [x] **`/lua-vs-luau`**: run the same code on Lua 5.1 and Luau side by side. The pages
  ranking now (DevForum, GeeksforGeeks, Codecademy) disagree, for example on `continue`.
  Autocomplete: "lua vs luau" with differences / performance / syntax / roblox, and
  "lua 5.1 vs luau".
  Done, on a general **Compare** control (any two runtimes, in every playground):
  both runs stream into the output pane, with a note when they differ. The demo's
  claims are pinned by `articles.execution.test.ts`.
- [x] **`/lua-pattern-tester`**: `string.find`/`match`/`gmatch` with highlighted captures
  on every runtime. Competitors are small fengari (Lua 5.3) GitHub Pages tools.
  Autocomplete: "lua pattern tester", "lua pattern matching online", "lua patterns
  cheat sheet".
  Done (`src/components/Tools.tsx`, `src/lib/patternTester.ts`): every match with byte
  positions and captures, and gsub's result, on the runtime picked. The runtime's own
  gmatch decides the empty-match rule (5.1, 5.2, and Luau keep an empty match after a
  match; 5.3+ skip it).
- [x] **Target "online lua compiler"**: "lua online compiler / interpreter / editor /
  ide" sit at position 42–48 today against myCompiler, OneCompiler, JDoodle, and Replit.
  Try `/playground`'s title and about text first; separate exact-match pages only if
  that stalls (see the last open item in 9).
  Done: `/playground`'s `<h1>` is "Online Lua & Luau Compiler" and its title "Online Lua
  Compiler & Luau Playground". Re-rank from Search Console in a few weeks.
- [x] **`/examples` hub with 6–8 runnable pages**: string split / format / interpolation,
  metatables and `__index`, Luau OOP, Luau types. Each shows its output on 5.1, 5.4, and
  Luau. Write each by hand; don't mass-generate thin pages.
  Done: six pages from `src/lib/articles.ts`, prerendered. Every block's printed output
  is pinned by a test, and its Luau type-checks in strict mode.
- [x] **`/lua-5-1-vs-5-4`**: same shape as Lua vs Luau ("lua 5.1 vs 5.4").
- [x] **`/lua-table-to-json`** (and JSON to Lua table): evaluate the literal in the
  sandbox and serialize it. Competitors are generic tool sites (DevToolLab).
- [x] **`/luau-bytecode-viewer`**: the Bytecode tab as a tool page. Low volume, cheap.
- [x] **`/learn-luau` lessons**, after the items above show which audience arrives: short
  lessons with checked exercises, pure Luau (Roblox value types stay Deferred below).
  "learn luau free / online", "roblox scripting tutorial", and "roblox studio
  chromebook" are common searches; never present Weblua as Studio.
  Done, ahead of the audience data: five lessons (values, tables, functions, control
  flow, types), each ending in an exercise embedded from `/embed#example=…`. A test
  checks every exercise fails as shipped and passes with its solution.
- [x] **Rebuilt the pages above (2026-10-31)**: the first versions were thin (100–150
  words each, the tool and comparison text in a floating card over the editor) and
  unstyled. Now:
  - A site header and footer shared by every content page, a short answer under each
    `<h1>`, an "On this page" rail, FAQs, sources, and related links.
  - `/lua-vs-luau` and `/lua-5-1-vs-5-4` are articles (1,500–2,000 words) with both runtimes
    embedded side by side; an old share link to them (`#c=`) still opens the editor.
  - Tool pages keep the editor on the first screen with a guide below it (550–1,650 words).
    The pattern tester has presets and a cheat sheet whose Try it links load the pattern
    through `#p=…&s=…`, which also makes a test linkable.
  - Learn Luau has eight lessons (added strings, metatables and classes, coroutines and
    `task`), with animated walkthroughs (`TraceStage`), an animated `__index` lookup,
    predict-the-output quizzes, and progress kept in localStorage: an embed's passing run
    posts `weblua:run` to its same-origin parent, which marks the lesson done.
  - Every output, walkthrough, and quiz answer is pinned by a test; `articles.test.ts`
    sets word-count floors, title and description lengths, and checks internal links.
  - Per-page JSON-LD (TechArticle, Course, LearningResource, WebApplication, FAQPage,
    BreadcrumbList) and `dist/llms.txt` from the postbuild.
  - Corrected a claim from the first version: Luau doesn't remove `loadstring`; the core
    VM leaves it to the host, and Weblua's doesn't add it.
  Re-rank these queries from Search Console in a few weeks.
- Avoid: obfuscator, deobfuscator, decompiler, executor, "unc test", and script hubs.
  They have volume, but they bring an exploit audience that sponsors and ad networks
  avoid.

---

### Deferred — needs a product decision first
- **Standalone-runtime namespace (Lute)**: `fs`, `serde`, and a `@lute/*`/`@std/*`
  veneer only serve standalone-runtime users; Roblox has no `fs`. If pursued, target
  Lute alone (official `luau-lang` runtime, actively developed) rather than badging
  Lune and Lute over one implementation — their module layouts differ, so each is
  its own adapter. Unsupported calls (`net.serve`, `process.exec`) must `error()`
  with a browser-limitation message.
- ~~**Non-source project files**~~: done. A file with an extension other than `.lua`
  or `.luau` is project data (`isSourcePath` in `src/lib/project.ts`): shared and
  saved, never compiled or linted, and readable with `io.open` on Lua 5.4, which now
  runs from the project folder. An `fs` module would build on this.
- **Roblox value types** (`Vector3`, `CFrame`): defensible as pure math types, but a
  correct `CFrame` is large. Only if there is clear demand.

### Dropped
- **`Instance.new` / DataModel stubs**: real Roblox scripts reach for
  `game:GetService`, RemoteEvents, and RunService within a few lines, so a minimal
  tree fails almost immediately, every gap becomes a bug report, and it contradicts
  the "not a Roblox emulator" positioning.
