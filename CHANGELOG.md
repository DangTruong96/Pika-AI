# Changelog

All notable changes to Pika AI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/) and the project uses
semantic versioning.

## [2.0.4] — 2026-12-10

### Fixed

- **Fullscreen viewer "Select" was a dead button for history and
  extracted items on mobile (`hooks/usePika.ts`,
  `services/geminiService.ts`).** The viewer hands the select handler
  the URL of the item on screen, but history items and extracted items
  are `blob:` object URLs (`URL.createObjectURL`), not `data:` URLs —
  and `dataURLtoFile` only understood `data:` URLs, silently returning
  an empty 0-byte File for anything else. Two user-visible failures
  followed: (1) selecting a history item built that empty file, then
  thumbnail decoding rejected on it and the selection died as an
  unhandled rejection — the viewer closed, nothing was selected, no
  error was shown; (2) selecting an extracted item never reached the
  outfit handler at all — the branch only switched to the Studio tab
  and dropped the file (the unwired code even carried a "for now,
  let's assume" comment). New `urlToFile()` resolves both `data:` URLs
  (existing path) and `blob:` URLs (via fetch) and throws on anything
  else instead of manufacturing an empty file; `dataURLtoFile` itself
  now throws on a non-`data:` URL; the extract branch calls the outfit
  handler, and the whole selection is wrapped so a failure surfaces as
  a proper error message instead of silence. Labels are unchanged
  ("Dùng" / "Lấy làm đồ") — they now do what they promise.
- **A transient rate limit mid-batch re-generated already-finished
  images (`services/geminiService.ts`).** `generateImageFromText`
  wrapped its whole sequential loop in one `withErrorHandling`, so a
  429 on image 3 of 4 discarded images 1–2 and regenerated the full
  batch on retry (up to 3 attempts × N paid generations for N
  requested images). Each image now gets its own retry scope, so only
  the failed image is re-issued: a 429 on image 3 of 3 costs 4
  `generateContent` calls instead of 6.
- Regression tests added: `tests/viewerSelect.test.ts` (8 tests:
  `dataURLtoFile` throws on `blob:`/`https:` URLs instead of returning
  an empty File, `urlToFile` resolves `blob:` URLs with bytes + type
  and passes `data:` URLs through without fetching, per-image retry
  call count). 5 of the 8 fail on the old code (the 429 test measured
  exactly 6 calls vs the expected 4). Suite: 54 → 62 tests. Verified
  with `npm test`, `tsc --noEmit` and a production build with
  `VITE_BASE=/Pika-AI/`; the deployed demo was republished from this
  build. Live Gemini behavior is unchanged in scope (no API key exists
  in the development environment, by design).

## [2.0.3] — 2026-11-28

### Fixed

- **27 dead prompt templates removed (`prompts/`, 87,488 bytes).**
  No code path ever fetched them — `getPrompt()` only ever requests 44
  of the 71 files in `prompts/` — yet `copy-prompts` shipped all of them
  into `dist/prompts/` on every build, and the README invites re-tuning
  tools by editing templates, so editing e.g.
  `generateScannedDocument.txt` to tune Scan changed nothing (Scan
  reads `documentScan.txt`). Removed: superseded engine/core versions
  (`identityCoreV17_5`, `identityCoreV60`, `superResolutionEngineV2_0`,
  `unificationEngineV2_0`, `photorealisticLightingEngineV1_0`,
  `physicalInteractionEngineV4_0`, `forensicReconstructionEngineV5_0`,
  `bodyformAndSilhouetteIntegrityV1_0`, `idphoto_forensic`,
  `idphoto_identity` and their newborn variants), files of removed
  features (`generateScannedDocument` /
  `generateScannedDocumentWithCorners` — Scan has no corner UI;
  `photoshootCriticalDirectiveStyleFile` — the style file is deliberately
  never sent to the model; `generateRefinedPrompt`,
  `generateReconstructedImage`, `compositeImageGeneration`,
  `compositeRestorationAddendum`, `compositeScriptGeneration`,
  `creativePromptInsert`, `photoshootRestorationAddendum`), three
  one-click prompts whose text now lives in `translations/`
  (`oneClickAutoEnhancePrompt`, `oneClickRestoreModernPrompt`,
  `adjustmentUpscale8KPrompt`), and `foundationalRestorationAddendum`
  (only ever used as a replacement key, never fetched as a file) —
  including eight 0-byte placeholder files. All 44 live templates are
  untouched; no prompt sent to the model changes.
- **README status section was stale (`README.md`).** It still announced
  v2.0.1 as the current release while the app was at v2.0.2. Now tracks
  the shipped version.
- Regression tests added: `tests/promptInventory.test.ts` (every
  `getPrompt()` path exists; every file in `prompts/` is fetched by some
  code path; every placeholder in every live template is supplied by its
  call site and every supplied key is used) and
  `tests/promptTemplateFuzz.test.ts` (3,000-trial property fuzz of
  `applyReplacements` against an independent char-scan reference).
  Suite: 48 → 54 tests. Verified with `npm test`, `tsc --noEmit` and a
  production build with `VITE_BASE=/Pika-AI/`; the deployed demo was
  republished from this build. Live Gemini behavior is unchanged in
  scope (no API key exists in the development environment, by design).

## [2.0.2] — 2026-11-16

### Fixed

- **Extract panel crashed on image-less model responses
  (`services/geminiService.ts`).** `generateExtractedItem` was the only
  image function that read `response.candidates[0].content.parts` inline
  instead of going through `getImageUrlFromResponse`, so an empty
  candidate list — or a safety-blocked candidate with no content — threw
  a raw `TypeError: Cannot read properties of undefined (reading
  'content')`, which surfaced to the user as a generic API error. Response
  parsing is now shared: image parts are collected with optional chaining,
  and a response with no image is classified the same way everywhere —
  the model's own text explanation when there is one, a
  `ContentSafetyError` naming the blocked categories for safety blocks,
  otherwise a `ModelExecutionError`.
- **`withErrorHandling` silently downgraded the typed errors thrown by
  the service layer.** A `ModelExecutionError` / `InvalidInputError` /
  `ContentSafetyError` thrown inside an API call was caught and re-thrown
  as a plain `APIError`, so the UI branches for those classes (for
  example `errorModelExecution`) could never fire, and for safety blocks
  the blocked-category detail was replaced by the generic message. Errors
  that are already instances of `APIError` are now rethrown unchanged;
  only unclassified SDK/network errors still go through the string-based
  remapping (and rate-limit retries).
- **Demo favicon 404 (`index.html`).** The page referenced `/vite.svg`,
  a file that exists nowhere in the repo, so every load of the GitHub
  Pages demo logged a 404 (and a root-absolute path would miss under the
  `/Pika-AI/` subpath anyway). The icon is now an inline SVG data URI,
  which resolves under any base path.
- Regression tests added: `tests/geminiService.test.ts` (8 tests, mocked
  Gemini client — no live key) and `tests/indexHtml.test.ts` (2 tests).
  Suite: 38 → 48 tests. Verified with `npm test`, `tsc --noEmit` and a
  production build with `VITE_BASE=/Pika-AI/`; live Gemini behavior is
  unchanged in scope (no API key exists in the development environment,
  by design).

## [2.0.1] — 2026-11-04

### Fixed

- **Prompt-template substitution corrupted user text in two ways
  (`utils/promptTemplate.ts`).** Substitution is now a single pass over
  the template, with inserted values never rescanned and `$` patterns
  passed through verbatim:
  - A user prompt containing `$` patterns (for example a price like
    "$50") was mangled before reaching the model, because
    `String.replace()` with a string replacement expands `$&`, `$'`
    and `$$` — "$&" was even replaced by the literal placeholder text
    "{prompt}".
  - A value inserted for an earlier key was re-scanned for later
    placeholders, so a user prompt mentioning "{outfitDescription}"
    was silently rewritten to the actual outfit description in
    composite/photoshoot prompts (where `prompt` precedes
    `outfitDescription`), and the literal "{superResolutionEngine}"
    mention inside the ID-photo identity core was expanded into the
    full super-resolution engine text. Unknown placeholders are still
    left untouched, as before.
- Regression tests added in `tests/promptTemplate.test.ts` (suite:
  35 → 38 tests). Verified with `npm test`, `tsc --noEmit` and a
  production build; live Gemini behavior is unchanged in scope (no API
  key exists in the development environment, by design).

## [2.0.0] — 2026-10-23

### Added

- **Bring your own key (BYOK).** The app no longer needs a key baked into
  the build. A new **Khóa API** (API key) settings dialog in the header
  lets each user paste their own Gemini API key from Google AI Studio,
  validates it with a lightweight live API call, and stores it only in
  the browser's `localStorage`. Keys can be changed or removed at any
  time, and a missing key produces a clear in-app explanation instead of
  a failed request. A build-time key (`.env.local`) still works as a
  local-development fallback.
- **Face Swap** — transfer a face from a reference photo onto the person
  in the current photo, keeping pose, clothing and background.
- **Beauty** — deep portrait retouch with five presets (natural,
  glamour, skin, face-shape, custom) and an intensity scale.
- **Scan** — turn a photo of a document into a clean scan: perspective
  correction, white background, shadow removal, plus a text-enhance mode.
- **Product** — e-commerce photo tools: background removal, pure-white
  background, realistic contact shadow, professional retouch.
- **Crop** — client-side cropping with common aspect ratios
  (1:1, 4:3, 3:4, 16:9, 9:16) that works without any API key, plus an
  optional AI enhance pass on the cropped result.
- **Unit tests** — Vitest suite (35 tests) covering API-key storage and
  validation helpers, ID-photo size math, crop geometry and
  prompt-template substitution. Run with `npm test`.
- **Live demo** on GitHub Pages:
  https://dangtruong96.github.io/Pika-AI/

### Changed

- **Model migration** (IDs verified against Google's official Gemini API
  documentation, October 2026): image generation/editing moved from
  `gemini-2.5-flash-image` to **`gemini-3.1-flash-image`** ("Nano Banana
  2"); prompt drafting stays on `gemini-2.5-flash`. Text-to-image no
  longer uses Imagen 4 — Google shut the Imagen API down — and now runs
  through the same image model via `generateContent`.
- Prompt templates are fetched relative to the app's base path, and
  `npm run build` now copies `prompts/` into `dist/` automatically, so
  the deployed site works under a subpath such as `/Pika-AI/`.
- `@google/genai` updated to the newest 1.x release (^1.52.0).

### Removed

- 25 zero-byte stub files and dead duplicates (unused panel stubs, an
  empty `src/` tree, root-level duplicates of real components). Every
  removal was verified to have no importers.

### Notes

- The five new AI tools were verified by TypeScript type-checking, the
  unit-test suite, production builds, and code-level review against the
  documented `@google/genai` API shapes. They were **not** exercised
  against the live Gemini API by the maintainers — no API key exists in
  the development environment, by design (BYOK). Live behavior is for
  each user to verify with their own key.

## [1.0.0] — 2025

Initial public state of the project: the five original tools (Retouch,
Enhance, Studio, ID Photo, Expand), Vietnamese interface, prompt
templates in `prompts/`, Gemini 2.5 Flash / 2.5 Flash Image / Imagen 4
model usage, and a build-time `GEMINI_API_KEY`.
