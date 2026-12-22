# Changelog

<!--
Maintained by `pnpm changelog` (changelogen). Before a release, edit the
top section as needed; `pnpm release` will then cut the version.
-->

## v0.6.0-beta.4 (2026-12-22)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.6.0-beta.3...v0.6.0-beta.4)

### 🚀 Features

- **preferences:** Manage external connections (websites and local clients) in one table, with direct revocation and last-seen status.
- **editor:** Make external ESLint checks opt-in ([42d8994](https://github.com/jiaojiaodubai/banyan/commit/42d8994))
- **preferences:** Let users revoke a website's local API access ([64d9d4c](https://github.com/jiaojiaodubai/banyan/commit/64d9d4c))
- **styles:** Guide users migrating released style declarations ([e885b44](https://github.com/jiaojiaodubai/banyan/commit/e885b44))

### 🩹 Fixes

- **server:** Retire the macOS HTTPS proxy ([5f31143](https://github.com/jiaojiaodubai/banyan/commit/5f31143))
- **document-items:** Require confirmation before library writes ([af5bf09](https://github.com/jiaojiaodubai/banyan/commit/af5bf09))
- **integrations:** Refresh official add-ins by installed identity ([bea1a53](https://github.com/jiaojiaodubai/banyan/commit/bea1a53))

### 📖 Documentation

- **agents:** Tie project rules to checks and review evidence ([5e7a4a3](https://github.com/jiaojiaodubai/banyan/commit/5e7a4a3))
- **agents:** Route maintenance tasks through focused guides ([7c50805](https://github.com/jiaojiaodubai/banyan/commit/7c50805))
- **agents:** Require a local decision record for new features ([98c634c](https://github.com/jiaojiaodubai/banyan/commit/98c634c))

### 📦 Build

- Check generated files before the build can repair them ([41473bd](https://github.com/jiaojiaodubai/banyan/commit/41473bd))
- **release:** Bind publication to tested front-end assets ([9e536cd](https://github.com/jiaojiaodubai/banyan/commit/9e536cd))
- **git:** Check staged trees and track WIP across worktrees ([e29cabf](https://github.com/jiaojiaodubai/banyan/commit/e29cabf))
- **lint:** Require actionable TODOs with deferral reasons ([4dfe021](https://github.com/jiaojiaodubai/banyan/commit/4dfe021))

### ✅ Tests

- **ui:** Compare dialog properties with a native Zotero root ([7e9e29f](https://github.com/jiaojiaodubai/banyan/commit/7e9e29f))
- **privacy:** Keep machine paths out of tracked source files ([ad97ad9](https://github.com/jiaojiaodubai/banyan/commit/ad97ad9))
- **release:** Check release materials against Git objects ([e45b23a](https://github.com/jiaojiaodubai/banyan/commit/e45b23a))
- **history:** Verify each revision with its pinned integrations ([3a1f459](https://github.com/jiaojiaodubai/banyan/commit/3a1f459))

### 🤖 CI

- Check commit messages and history across the incoming range ([94d7c25](https://github.com/jiaojiaodubai/banyan/commit/94d7c25))

### ❤️ Contributors

- Jiaojiaodubai ([@jiaojiaodubai](https://github.com/jiaojiaodubai))

## v0.6.0-beta.3 (2026-12-12)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.6.0-beta.2...v0.6.0-beta.3)

### 🚀 Enhancements

- **integrations:** Keep installed Word/WPS front-ends in step with the bundled
  artifacts at startup. The plugin hashes an already-installed front-end
  against the build-generated `integration-manifest.json` and re-installs it
  when the bytes differ, so upgrades also repair installs left behind by a
  release whose bundle shared the current version number. Front-ends that were
  never installed stay absent; installing remains an explicit choice.
- **utils:** Add resource ownership primitives for scoped cleanup of listeners,
  observers and windows.

### 🩹 Fixes

- **hooks:** Release main-window listeners on shutdown.
- **document items:** Settle the repair dialog and release its surrogate items.
- **preferences:** Keep one style table per pane and preserve the selection
  across rebuilds.
- **cited items:** Bound the per-document citation preview state.
- **styles:** Keep the executable style cache and the load plan consistent.
- **server:** Reject oversized request bodies and bound per-request state.
- **proxy:** Roll back half-opened proxy streams.
- **progress bar:** Cancel pending window opens and track every window.
- **style editor:** Bound and cancel lint passes that outlive their window.

### 🔧 Submodules

- Pin the gated Word/WPS submodule commits. The 1.3.1 template and 1.2.1
  add-in fixes (template compile error, removed document-items entry, restored
  WPS UI pages) are documented in each submodule's `CHANGELOG.md`.

### 📖 Documentation

- **lifecycle:** Add the resource-lifecycle guide and enforce its patterns.

### 📦 Build

- Target the Firefox platform of the minimum Zotero version.

### 🧪 Tests

- Add release gates for both front-ends: Word compiles the whole VBA project,
  checks the committed dotm against its sources and covers every ribbon action
  with the test suites; WPS checks the built bundle's completeness (including
  the UI entry pages), ribbon wiring and the feature matrix.
- Add `pnpm verify:integrations` (local bundle acceptance) and
  `pnpm verify:release-assets <tag>` (published XPI vs. local artifacts); CI
  runs both during a release.

## v0.6.0-beta.2 (2026-12-06)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.6.0-beta.1...v0.6.0-beta.2)

### 🚀 Enhancements

- **document items:** Add the Zotero-side document-items repair dialog and its
  HTTP routes. The native item list defaults every inaccessible item to "keep
  in the document", applies decisions immediately, and merges restore/clone
  behind one "add to My Library" action. The dialog cleans up its surrogate
  item tree on close, and the word-processor front-ends stay out of the repair
  window: they report that cached item data was used instead.
- **refresh:** Make refresh non-blocking: inaccessible items become warnings,
  document/style locks use a bounded wait and answer 409 when busy, and Word
  aggregates failures into one action-level dialog.

### 🩹 Fixes

- **document items:** Restore only trashed items in My Library, clone other
  inaccessible items from the document snapshot, skip field rewrites when a
  restore keeps the URI, and treat legacy ignored decisions as resolved.
- **transport:** Retry only connection-class failures; preserve the first
  transport error and response body.

### 🔧 Compatibility

- Support Zotero 8–11 and raise `strict_max_version` to `11.0.*`.
- Update the Zotero API compatibility audit against the current 11 beta
  (`c4077a9e`).

## v0.6.0-beta.1 (2026-11-30)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.5.0...v0.6.0-beta.1)

### 🚀 Enhancements

- **item editor:** Add a unified editor for item fields, extra values, field
  markup, and creators. Field row menus can open it at the relevant field or
  creator, and style-defined field checks run before saving.
- **item list:** The extra-value column can be enabled without setting a key,
  and its header offers "Column Settings": a dialog that picks the key and
  suggests the keys used in the current item list's `extra` fields. The column
  is named 其他字段 in Chinese, matching Zotero's own `extra` label.
- **multilingual items:** Reuse the full item editor when retyping an item,
  including creator edits, field validation, and the option to return to
  editing or save anyway.
- **field presets:** Ask only for the missing preset value in a compact prompt;
  empty values remain invalid and cancelling still aborts the action.

### 🩹 Fixes

- **parameter validation:** Keep invalid style-option, citation, and cite
  controls aligned; show accessible inline errors, focus the first invalid
  control, and keep cite popups within the viewport.
- **dialogs:** Match Zotero's UI density and font-size preference in dialogs
  with virtualized tables, including updates when the preference changes.

### 💅 Styles

- **breaking:** Style runtime contracts now come from `@banyan/core`. Styles
  must use `STYLE_OPTIONS`, `CITATION_PARAMS`, and `CITE_PARAMS`; item ids are
  opaque strings, rich values use the supported markup contract, and no legacy
  compatibility aliases are provided.

### 💅 Refactors

- **core:** Move host-independent style loading, parameter resolution, output
  normalization, units, rich-text compilation, and diagnostics into
  `@banyan/core`; the plugin supplies Gecko sandbox capabilities and item
  conversion.
- **rich text:** Use the shared in-dialog editor for rich-text values.

## v0.5.0 (2026-11-18)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.4.0...v0.5.0)

### 🚀 Enhancements

- **field presets:** Styles can declare an `ITEM_FIELD_PRESETS` array (or object map) to add "Quick Marks" to the item context menu; applying a mark writes its declared key/value pairs onto the selected items — as real fields when the key is valid for the item type, otherwise as `extra` lines
- A mark can leave a value to the user by declaring `null`: applying it opens the write dialog with the key fixed and asks for the value
- Only one style feeds the menu at a time, chosen in the preferences (by default the style last used for rendering)
- Conflicting values are never overwritten silently: applying a mark asks whether to skip or overwrite, with an option to apply the answer to the remaining items
- **field validation:** Styles can declare an `ITEM_FIELD_VALIDATORS` object to add "Check Fields" to the item context menu; checks may be synchronous or async (10-second per-check timeout), run on each selected editable item, and open a non-modal report tree grouped by item, showing every checker's description and result
- Only one style feeds the item menu at a time; quick marks and field checks share the same style preference
- **style chooser:** Preselect the style supplied by the caller, the style chosen for the item menu, or the last used style before the first entry; show each style's title and updated date, filter by either, import a style file in place, and return no style when the window is closed without confirming
- **item list:** Show one `extra` key's value as its own item-list column, chosen in a new "Item list" section of the preferences (the column appears in Zotero's column settings once a key is set)
- **creators-ext:** Record a role, nationality and dynasty for each creator in a `creators-ext` block through the item context menu; styles read them on the creator objects

### 🩹 Fixes

- **extra field:** Keep key/value lines at the top of `extra` and sort them by key, as Zotero's own documentation requires and citeproc reads them contiguously
- **style lifecycle:** Keep executable style instances in each window bundle and make the shared style index serializable, so a style saved or imported from a dialog cannot leave dead-realm callbacks behind; dialog changes refresh the main window's item menu
- **styles:** Write an imported or edited style over the file that already declares its id (asking before overwrite) and resolve duplicate ids on load the way Zotero resolves duplicate translator files
- **startup:** Run each startup step independently so one failure (for example a missing style-editor asset in the XPI) cannot hide the style index or leave menu labels unresolved
- **multilingual:** Name a retyped item after the new item type instead of the old one
- **ui:** Align the style list and the uncited-items rows with Zotero's own item trees

### 💅 Styles

- **breaking:** Keys of `item.extra` follow Zotero's own variable-line syntax now, so lines such as `tex.shorttitle: Foo` or `see:` stay prose and are no longer read as keys
- **preferences:** Give each setting its own heading (for example "Citation window") with its description underneath, instead of one "General settings" section whose labels were crowded by the help text
- The style editor validates `ITEM_FIELD_PRESETS` (`banyanStyle/validate-field-presets`) and `ITEM_FIELD_VALIDATORS` (`banyanStyle/validate-item-field-validators`)

### 💅 Refactors

- **logging:** Replace the dead debug logger with a scoped logger and remove the preferences only that logger read
- **item menu:** Aggregate the item context menu from per-feature contributions, so creator-extension, quick-mark, field-check and row-menu entries appear in one order and only when applicable
- **dialogs:** Align the dialog windows with Zotero's own field rows, section headings and shared dialog footer
- **style types:** Move the style-index shapes (`StyleFile`, declaration summaries) out of `typings/style.d.ts` into `typings/styleIndex.d.ts`, keeping the author-facing declarations to item/unit/style/styleUtils (all four are still generated into the editor and AI workplace)

### ✅ Tests

- Add shared Git hooks that run the development gate before commits and the production gate before `v*` tags, plus a production smoke test that installs the XPI into a disposable Zotero profile

### 🤖 CI

- Make the release workflow idempotent for re-issued tags
- Build the integration add-ins before linting in CI: `lint:check` typechecks the tests and reads the generated WPS add-in manifest

### 🏡 Chore

- **deps:** Refresh the npm dependencies within their ranges in the release commit (prettier 3.10.1, zotero-plugin-scaffold 0.9.4, @types/node 24.19.2); the toolchain revision stays at `3612d5b`

## v0.4.0 (2026-10-07)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.3.0...v0.4.0)

### 🚀 Enhancements

- **multilingual items:** Create a copy of an item in another language from the item context menu; Banyan links the copy and its source into a multilingual group, so one reference can be cited in several languages
- Edit that copy in a dedicated window beside a preview of its source (PDF, ePub, snapshot, web page, or URL), with Zotero's own field rows, creator name modes, date parsing, and local-time display
- Accept a language tag written as BCP 47 and, when a copy in that language already exists, offer to jump to it or to change the language instead of creating a duplicate
- Move a whole multilingual group to a new item type when one member changes type, listing the fields each member would lose
- Show the group in the item pane the way Zotero shows related items, and leave the Banyan menu out where Zotero hides its own item actions, such as the trash
- Select the copy you saved, or an existing copy you jump to, in the item list, and tell you when a member could not join the group or no longer matches the group's item type
- **inaccessible-items:** Report only the reasons and solutions that were actually found, count per item instead of per citation, and offer the import action only when something can be imported
- **refresh:** Replace stale item URIs in the incoming contexts before the sandbox runs and return the refreshed identities with `citations[].source`, so the front end can drop what merged duplicates left behind in the document (documented on `RefreshRequestData.syncItems`)

### 🩹 Fixes

- **style:** `getMultilingualItem()` resolves a list of language preferences in order — a sibling matching an earlier preference now wins over the item itself matching a later one; before, any preference that matched the item returned the item
- **inaccessible-items:** Resolve merged duplicates through their `dc:replaces` relation before reporting an item as deleted, so citing a merged item no longer raises an "item may have been deleted" prompt
- **inaccessible-items:** Normalize the library type parsed from an item URI, which had never matched the checks against it and left the cross-library and unknown-group branches dead; the current user's own local URI is no longer mistaken for a cross-library one

### 💅 Refactors

- **item:** Keep merged-item resolution and refresh-time context hydration in one implementation, shared by the refresh endpoint, the field converter, and the style editor, with Node regression tests for both

### 📖 Documentation

- **style:** Spell out how `getMultilingualItem()` resolves language preferences

### 🏡 Chore

- **deps:** Upgrade `zotero-plugin-toolkit` to 5.2.0; use Zotero's native menu manager and raise the minimum Zotero version to 8.0
- **locale:** Regenerate Fluent typings after dropping the message ids the inaccessible-items dialog no longer uses

## v0.3.0 (2026-09-29)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.2.0...v0.3.0)

### 🩹 Fixes

- **lifecycle:** Release dialog trees, registrations, and locks cleanly ([555f185](https://github.com/jiaojiaodubai/banyan/commit/555f185))
- **ui:** Prevent text selection in virtualized tables ([e359104](https://github.com/jiaojiaodubai/banyan/commit/e359104))

### 💅 Refactors

- **citedItemsSearch:** Back cited-items rows with in-memory searches ([0c42573](https://github.com/jiaojiaodubai/banyan/commit/0c42573))

### 📖 Documentation

- **readme:** Rework badges and split style authoring from installation ([ad278b4](https://github.com/jiaojiaodubai/banyan/commit/ad278b4))

### 🏡 Chore

- **deps:** Refresh lockfile ranges — `@types/node` `24.19.0`, `prettier` `3.9.9`, `tsx` `4.23.15`

### ❤️ Contributors

- Jiaojiaodubai

## v0.2.0 (2026-09-21)

[compare changes](https://github.com/jiaojiaodubai/banyan/compare/v0.1.0...v0.2.0)

### 🚀 Features

- **integration:** Ship the performance-optimized front ends — WPS add-in `1.1.1` and Word template `1.2.0`; bump both submodule pointers
- **style:** Require id for bibliography-title; sync typings, normalization, tests, docs, and WPS ([f7173ad](https://github.com/jiaojiaodubai/banyan/commit/f7173ad))

### 🩹 Fixes

- **sandbox:** Make markup splitting work in the in-Zotero test page ([b5fcc1c](https://github.com/jiaojiaodubai/banyan/commit/b5fcc1c))
- **typings:** Make style-facing declarations standalone-valid and clarify AI guidelines ([17cd5b1](https://github.com/jiaojiaodubai/banyan/commit/17cd5b1))
- **sandbox:** Resolve DOM node types locally when splitting markup ([fc5dc63](https://github.com/jiaojiaodubai/banyan/commit/fc5dc63))
- **integration:** Rebuild the Word template `1.2.0` to fix the settings dialog OK-button compile error
- **integration:** Clear inherited formatting and restore the caret after footnotes in the Word template
- **integration:** Align WPS add-in `1.1.1` field ranges, caret restore, and result clearing with the Word front end
- **integration:** Rebuild the Word template `1.2.0` binary after an erroneous push, restoring the intended build

### 📖 Documentation

- Merge style guidelines into tutorial and document two authoring workflows ([dd2baaf](https://github.com/jiaojiaodubai/banyan/commit/dd2baaf))
- Detail downloading the AI Style Workplace folder and supplying publisher format requirements ([e6448de](https://github.com/jiaojiaodubai/banyan/commit/e6448de))

### 🏡 Chore

- **typings:** Apply prettier formatting to style.d.ts ([ef11a8e](https://github.com/jiaojiaodubai/banyan/commit/ef11a8e))

### 🤖 CI

- Fix lint/test jobs - ignore pnpm-lock formatting and run node-only style-lint tests via mocha+tsx ([20a7394](https://github.com/jiaojiaodubai/banyan/commit/20a7394))

### ❤️ Contributors

- Jiaojiaodubai ([@jiaojiaodubai](https://github.com/jiaojiaodubai))

## v0.1.0 (2026-09-05)

### 🚀 Features

- CitedItemsSearch, citation column; enhance document lock ([6768c93](https://github.com/jiaojiaodubai/banyan/commit/6768c93))
- Add cslType support for itemType constraints in style components ([9bbe62a](https://github.com/jiaojiaodubai/banyan/commit/9bbe62a))
- Implement item retrieval with merge fallback and sync live item data for citations ([72febbe](https://github.com/jiaojiaodubai/banyan/commit/72febbe))
- Add formatDate utility ([6aac35a](https://github.com/jiaojiaodubai/banyan/commit/6aac35a))
- Enhance localization for inaccessible items; update style dialog button IDs ([354edd8](https://github.com/jiaojiaodubai/banyan/commit/354edd8))
- Enhance style component visibility; refactor style handling in bubble input; remove `/styles/list?includeUI=true` ([db681c5](https://github.com/jiaojiaodubai/banyan/commit/db681c5))

### 🩹 Fixes

- CslType type error; enhance: styleDialog focus behavior ([c5c336c](https://github.com/jiaojiaodubai/banyan/commit/c5c336c))

### 💅 Refactors

- Streamline style loading and ID handling; improve error logging ([0a186a9](https://github.com/jiaojiaodubai/banyan/commit/0a186a9))

### ❤️ Contributors

- Jiaojiaodubai ([@jiaojiaodubai](https://github.com/jiaojiaodubai))
