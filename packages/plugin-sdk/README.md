# @wikistow/plugin-sdk

SDK and host contract for WikiStow plugins. Plugins run in the desktop app (from a local folder or the server's plugin library) and in desktop and phone browsers (from the plugin library).

Design background: [ADR 0001](../../docs/adr/0001-desktop-plugin-runtime.md) (desktop runtime), [ADR 0002](../../docs/adr/0002-plugin-library-and-browser-plugins.md) (plugin library and browser plugins), and the Plugins section of [wikistow.md](../../wikistow.md).

- [A plugin folder](#a-plugin-folder)
- [The host](#the-host)
- [Claiming a fence language](#claiming-a-fence-language)
- [Settings](#settings)
- [Themes](#themes)
- [Regions](#regions)

## A plugin folder

```text
wikistow-plugin.json   manifest
src/ui.tsx             app code (optional): default-exports definePlugin(...)
src/script.ts          script code (optional): calls defineScript(...)
public/                styles, theme stylesheets, fonts, images (copied as-is)
```

### Trust levels

A plugin's trust level comes from what it ships:

| Level | Contains | Runtime environment |
| --- | --- | --- |
| **Theme** | Styles only | No code execution and no page access. |
| **Script** | `script` | Web Worker inside a sandboxed frame with an opaque origin; no DOM, no network, and no app storage. |
| **App** | `ui` | Runs in the app's page with the app's own trust. |

### Building, testing, and sharing

```sh
wikistow-plugin build [folder]
```

Builds `dist/` containing the manifest, `ui.js` and `script.js` each bundled into one self-contained unminified ES module (left readable for approvers), and `public/` copied as-is.

- **Install locally (desktop):** **Settings -> Build and test -> Install a plugin from a folder** (`dist/`).
- **Development loop (desktop or computer browser):** choose **Load a development folder**, then press **Reload** after each build (under **Loaded in this tab** or in its pane under **Settings -> Installed**). Chrome and Edge re-read the folder automatically; Firefox and Safari prompt to pick it again each time. In a browser, it runs in that tab only until closed or reloaded.
- **Upload to the library:** upload `dist/` from **Settings -> This server** in a computer's browser, or install on desktop and use **Share to library...** in **Settings -> Installed**. Choose **Shared with everyone on the server** or **Only me**; uploading installs it on all your devices. File and folder names may use only letters, digits, `_`, `.`, and `-`.

<details>
<summary>Plugin workshop (in-app builds, project import, and limits)</summary>

- Available in the browser, on a phone, and in the desktop app. Builds the same layout from an assistant-authored draft (adding draft files under `source/`); **Publish** uploads to the library and installs for you.
- **Import a local project:** on a computer, click **Upload project folder...** on the workshop page. Imports `wikistow-plugin.json` and everything under `src/` and `public/`, omitting other files.
- **Draft limits:** text files, plus fonts and images under `public/` (`.woff2`, `.woff`, `.ttf`, `.otf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`). Limits: max 200 files, 256 KB per text file, 1 MB per font or image, and 4 MB total.
- **Fonts and images:** the assistant writes text only; add fonts or images to an open draft with **Add file...** in the workshop.
- **Imports:** the workshop resolves only the project's own files, `@wikistow/plugin-sdk`, and React; other packages will not build there.

</details>

### Manifest (`wikistow-plugin.json`)

Schema: [src/manifest.ts](src/manifest.ts).

| Field | Format | Purpose |
| --- | --- | --- |
| `id` | `[a-z][a-z0-9-]{1,39}` | Plugin ID; namespaces page data (`plugin.<id>`), commands, and blocks. |
| `name`, `version`, `description` | Strings | Shown in the approval dialog. Every new build asks for approval again. |
| `api` | `1` | Host interface version. |
| `ui`, `script` | File paths | Built JS entries, if any. |
| `styles` | String array | Stylesheets loaded while enabled. |
| `themes` | Array | `{ id, name, base: 'light' \| 'dark', stylesheet }` for the theme picker. See [Themes](#themes). |
| `access` | `'none' \| 'read' \| 'write'` | Maximum page access the user may grant. |
| `blocks` | String array | Claimed fenced block types, written `plugin:<id>/<block>`. |
| `fences` | Record (app only) | Bare fence languages mapped to `blocks` types (e.g. `{ "dataview": "query" }`). Language: `[a-z][a-z0-9_+-]{0,33}` (max 34 chars); max 10 entries; cannot claim `wikistow-query`, `mermaid`, or `math`. See [Claiming a fence language](#claiming-a-fence-language). |
| `inline` | String array | Claimed inline code types, written `` `plugin:<id>/<type> <text>` `` (drawn by app code or declared by script). |
| `replaces` | String array (app only) | Replaceable regions (e.g. `["space.home"]`), named in the approval dialog. Unknown regions are never drawn. See [Replacing a region](#replacing-a-region). |
| `settings` | Array | Declared settings rendered in **Settings -> Installed**. See [Settings](#settings). |
| `platforms` | Object | `{ desktop, browser, phone }`, each `'full' \| 'partial' \| 'none'`, plus optional `note` (max 200 chars explaining `partial`). |

> **Version gating:** omit `fences`, `inline`, `replaces`, `settings`, and `platforms` when unused. Older apps reject manifests containing fields they do not know, and the library lists such versions only to apps that support them.

<details>
<summary>Details on `platforms` tags and checks</summary>

- `browser` means a computer browser; `phone` means wherever the phone layout renders (under 900px wide, so tablets match whichever layout they get).
- The library and approval dialog show tags such as **Desktop app only** or **Phone partial** (or **Devices not stated** when omitted), and the library can filter to plugins that work on the current device. Installing on a `none` device warns but still installs.
- Because `app.titlebar` exists only in the desktop app, a `ui` drawing there warns at upload and on each workshop build when `platforms` says `full` for `browser` or `phone`, or `none` for `desktop`.

</details>

### Examples

Six examples live in [`examples/plugins`](../../examples/plugins):

| Example | Demonstrates |
| --- | --- |
| `page-tools` | Panel, commands, script, block, and inline code (app `rating` stars reading text or the `rating` property, plus script `done` toggle and `status` menu). |
| `calculator` | Script form blocks (`recipe` binding Servings to `servings`; `stay` using date, choice, toggle, and slider). |
| `reading-room` | Layout plugin: rail item, plugin page, page aside, titlebar button, CSS, and declared settings (column width and reading speed) linked from its page. |
| `vault-tables` | Drawing imported vault ```` ```dataview ```` fences using `host.pages.query`. |
| `note-refactor` | Script commands splitting and merging notes with `relink` and `trash`. |
| `dusk-theme` | Theme needing no build (manifest and stylesheet installed as-is). |

## The host

Both entries receive `Host` ([src/host.ts](src/host.ts)). App code gets `AppHost` (adding `app`, `ui`, and view-based `blocks` and `inline`); scripts get `ScriptHost` (adding form-based `blocks` and field-based `inline`).

```ts
// View signature: (element, props) => cleanup
import { reactView } from '@wikistow/plugin-sdk/react';

export default definePlugin((host) => {
  return host.ui.register('page.footer', {
    id: 'my-footer',
    view: reactView(({ page }) => <div>...</div>),
  });
});
```

- **Views and styling:** a view is `(element, props) => cleanup`, drawing into the host-provided `element`. `reactView(Component)` from `@wikistow/plugin-sdk/react` mounts a React root with the plugin's own React. Style with app CSS variables (`var(--primary)` and others in [`packages/ui/src/styles/theme.css`](../../packages/ui/src/styles/theme.css)).
- **Lifecycle (`host.signal`):** aborted on plugin unload, vault lock, or sign-out. Every `register` returns a disposer, and all registrations clean up automatically on unload.
- **Errors:** failures throw `PluginError` with a `code` (`not-granted`, `conflict`, `timeout`, `invalid`, `too-large`, `forbidden`, `unsupported`, etc.). `instanceof PluginError` works across app and plugin copies of the SDK.

- **In the phone app:** app code runs in sandboxed frames, an opaque origin with no network, one for the plugin's home (its commands and events) and one for each view it draws, each running the `ui` file afresh: keep state that views share in the page or `host.settings`, not in module variables. A frame loads nothing from the plugin's folder but its `ui` file and stylesheets, so inline small images and fonts. A plugin replacing `search.results` draws Search's results there as the query is typed, given the new query and results once the typing pauses, each in a new frame; while each is checked and drawn, the view drawn for the query before stays, as on the web, for up to 3 seconds of drawing, unless anything else changed meanwhile (the plugins, the index), when the phone shows its own list; as each query is drawn in a new frame, keep nothing between queries in the frame; one that draws nothing fails, as on the web. A plugin's own pages (`app.view`) open on a screen of their own, the view the size of the screen and scrolling in itself, when one of its commands navigates to one, when one of its views does on a tap (call `host.app.navigate` from the press handler, or within a few seconds of the tap), and when it does as it starts, once a session; otherwise that navigation is `unsupported`. Commands show in a page's "…" menu while it is read, and run on the page as read, the draft too: their page handle's `edit` and `editor` are null there, so change pages through `host.pages`. `host.app.renderMarkdown` isn't there yet (`unsupported`), and events aren't told yet, so don't wait on one in `activate`. A view registered again in its place isn't drawn afresh there: register each view once. When the person takes page access away from a plugin, or gives it more and takes that back after it read under it, it starts afresh on the phone, as after an update: `activate` runs again and its views are drawn again, and its `host.pages` calls, space listings and page-handle reads still under way answer nothing they read: they fail `unloaded`, or with their own error. Since each frame runs `activate` again, only one start of each version a session makes the `host.pages` writes and `host.settings` changes made as it starts (until it is updated, turned off and on, or the vault locks); in every other frame they fail `unsupported` and change nothing. So register views and commands before awaiting such a write, or catch its failure: a view registered before its frame's start failed still draws. In the workshop, the preview's hidden runtime makes them. A manifest whose `platforms.phone` is `none` doesn't run there.

### Pages (`host.pages`)

All calls pass plain data, enforce granted page access, and run the app's own operation. A page's `data` is its `plugin.<id>` namespace, encrypted and published with the page.

| Method | Access | Summary |
| --- | --- | --- |
| `read`, `search` | Read | Read a page version or search readable pages. |
| `list` | Read | Folder's folders and pages in sidebar order (custom folder order, or by name, folders first). |
| `tree(spaceId)` | Read | All readable folders and pages in a space in one call as `list` entries plus `parentId` (`null` at top level or when parent is outside access, which is omitted). Sidebar order with all folders expanded; includes unsent local edits and offline data; empty if no read access. Optional on older apps (`host.pages.tree?.`). |
| `index(spaceId)` | Read | Every readable page in a space with properties (no body text), sorted by title, from the local search index. Optional on older apps (`host.pages.index?.`). |
| `query(opts)` | Read | Runs `{ spaceId, from?, where?, sort?, limit? }` over `index` rows like a `wikistow-query` block (`limit` 1-500, default 100). Optional on older apps (`host.pages.query?.`). |
| `create`, `createFolder`, `move` | Write | Create pages/folders or move items. |
| `saveDraft` | Write | Saves one draft; requires `base` revision and fails with `conflict` if a newer revision exists (never merged), or `unsupported` while the person's own draft edits wait unsent on their device (read again once they are sent). |
| `saveDrafts(changes)` | Write | Batch-saves up to 500 drafts (`BATCH_LIMIT`) at ~1/s as 1 of the plugin's 30 writes/minute. Optional on older apps (`host.pages.saveDrafts?.`). |
| `trash(pages)` | Write + owner | Moves up to 500 pages to Trash after one user confirmation; 1 write. Optional on older apps (`host.pages.trash?.`). |
| `relink(moves)` | Write | Rewrites body `[[...]]` wikilinks for up to 100 moves (`RELINK_LIMIT`) in one space; 1 write. Optional on older apps (`host.pages.relink?.`). |

> **Script compatibility:** on `ScriptHost`, `tree`, `index`, `query`, `saveDrafts`, `trash`, and `relink` are always present on the object, but calling one on an older app stops the script. In app code, guard with optional chaining (`host.pages.tree?.`).

<details>
<summary>Details: `index(spaceId)` rows and `query(...)` syntax and date rules</summary>

**`index(spaceId)`**

- Answered from the search index without re-reading pages (first call may wait while the index builds). Unreadable pages and their folder names are excluded.
- Row shape: `{ page, title, folderId, path, tags, properties, revision, draft, updated }`:
  - `path`: folder names outermost first, as far up as readable (`null` if unreadable).
  - `tags`: deduplicated values from `tags` and Obsidian's older `tag`, without `#` (matching `from: '#tag'`).
  - `properties`: same shape as `BlockProps.properties`.
  - `revision`: indexed version (what `read` returns: draft for editors, else publication).
  - `draft`: same as in `search`.
  - `updated`: ISO 8601 UTC timestamp when the server accepted `revision` (`null` if unknown; missing on older apps). Server-reported and unsigned by the author, so use for sorting/display (e.g. Dataview `file.mtime`), not trust decisions. Locally saved versions use the device clock once accepted by the server (and may later yield to server time); unsent local edits keep their base `revision`'s time.

**`query({ spaceId, from?, where?, sort?, limit? })`**

- Returns `{ rows, total }` (`rows` capped at `limit`, `total` is total matches).
- `from`, `where`, and `sort` take single-line `wikistow-query` clauses after the keyword, e.g. `from: 'Recipes/Soups'` (readable folder and subfolders) or `'#soup'`, `where: 'tried = true, servings >= 2'`, `sort: 'cook_time desc'`. Invalid or unrunnable queries fail with `invalid` (same message as a query block).
- **`saved` and `file.mtime`:** compare and sort by `updated` as a date (`sort: 'file.mtime desc'` puts newest first, unknown times last).
  - `=` and `!=` match to written precision: `saved = 2026-11-13` matches that UTC day; `saved = 2026-11-13T09:30Z` matches that minute.
  - `<` and `>=` compare against the start of that day/minute; `<=` and `>` against its end (`saved <= 2026-11-13` through end of day; `saved > 2026-11-13` from the next day on).
  - Zoneless dates are UTC; offsets work as in query table cells (`saved = 2026-11-13 20:30 +11:00`).
  - `saved` always means save time, not a frontmatter property named `saved`; `updated` in a query is a normal frontmatter property. Older apps reject `file.mtime` and read `saved` as a property.

</details>

<details>
<summary>Details: `saveDrafts`, `trash`, and `relink` behavior</summary>

- **Script timeout pause:** a script's command or event timer is paused while `saveDrafts`, `trash`, or `relink` waits on the user or rate pacing.
- **`saveDrafts(changes)`:** each item is `{ page, base, title?, markdown?, data? }`. Every page must be within `write` access or nothing is saved (`not-granted`). Saves sequentially at ~1/second (staying under route limits alongside autosave) and waits out server busy responses (~200 pages takes just over 3 minutes). One failure (e.g. `conflict`) does not stop remaining pages. Returns ordered results: `{ page, ok: true, version }` or `{ page, ok: false, code, message }`. Call again for > 500 pages (each call = 1 write).
- **`trash(pages)`:** prompts once listing every page and naming the plugin; returns `true` if trashed, `false` if declined. Requires `write` access (`not-granted`) and space ownership (`forbidden`, checked before prompting). Shows the standard Undo notice; owners can restore from Trash for 30 days. Folders, publishing, and permission changes are excluded from the plugin API.
- **`relink(moves)`:** each move is `{ from: { page, heading? }, to: { page, heading? } }`, all in one space.
  - With `from.heading`: redirects links to that heading (reader-style matching, ignoring case and punctuation) to `to.page` (at `to.heading` if given).
  - Without `from.heading`: redirects all links to `from.page`; heading links keep their heading, and page links get `to.heading` if given.
  - Finds linking pages in the search index (including `from.page` for `[[#heading]]` links). Changes only body `[[...]]` links, preserving `|text`; embeds, property values, and references are untouched.
  - Names `to.page` by title or minimal disambiguating folder path (`invalid` if ambiguous or unwriteable in a link).
  - Saves changed pages like `saveDrafts` and returns per-page results. Read-only pages report `not-granted` and stay unchanged; unopenable pages report why; unreadable pages are omitted and stay unchanged (grant access to all pages that may link there).
  - Renaming or moving a page needs no `relink` (links follow page ID). Run `relink` before `trash` while source pages still resolve.

</details>

### Commands (`host.commands`)

`host.commands.register({ id, title, run({ page }) })` adds a command to the page toolbar's **Plugins** menu and the command palette (`Ctrl+Shift+P`, or `>` in search) under the plugin's name while a page is open. Keep `id` stable once shipped, because user shortcuts bind to it. Plugins with settings also get **_<Plugin>_ settings...** in the Plugins menu and command palette from anywhere.

The `page` handle needs no `access` grant (it represents the open page):

- `page.read()`: reads the open page.
- `page.edit(change)`: in draft view, edits the draft through the editor as the user's edit (counts as a write).
- `page.editor`: in draft view (`null` outside draft view; `null`/missing on older apps), acts at the user's cursor (in split view, the last focused side):
  - `selection()`: returns selected Markdown (`''` at caret), LF line breaks.
  - `insert(markdown)`: replaces selection or inserts at cursor as an undoable user edit that saves like typing (LF line breaks; counts as a write). Source editor inserts raw text (prepend a blank line for blocks); visual editor parses like paste, except multi-block/non-paragraph content inserts as whole blocks splitting text at the cursor while a single paragraph joins surrounding text. Commonly triggered from `editor.toolbar`.

<details>
<summary>User keyboard shortcuts</summary>

Users assign command shortcuts in **Settings -> Installed** (plugins cannot set defaults). Shortcuts run on the open page and appear in the palette:

- Must use `Ctrl` (`Cmd` on macOS) or a function key (never plain typing keys).
- The app rejects keys reserved by the app, editors, desktop window, browser, or another running command. Keys saved for a non-running command are named and can be reclaimed by pressing them again.
- Stored per device, since available keys differ between desktop and browsers.

</details>

### Settings (`host.settings`)

Synced per account across devices: `get()`, `set(settings)`, `update(patch)`, and `on('changed', handler)`. See [Settings](#settings). Missing on older apps (`host.settings?.` in app code; calling from a script on an older app stops the script).

### Events (`host.events`)

`host.events.on('page.shown' | 'draft.saved' | 'index.changed', handler)` runs one invocation at a time per event and page, with the latest waiting event replacing earlier queued ones.

- `page.shown`: fires when a page opens (from anywhere) and when its displayed version changes.
- `draft.saved`: excludes the plugin's own saves (including the flush `page.read()` triggers in draft view for typed text), avoiding save loops.
- `index.changed`: passes `{ spaceIds }` for spaces where a readable page changed in the search index (local or server) or where the plugin's page access changed; queued updates coalesce into one call. Listening keeps the search index live (like an open query table). Older apps reject it (`unsupported` in app code; stops a script).

### App navigation and rendering (`host.app`, app only)

Available in `activate` and all views; missing on older apps (`host.app?.`). Scripts do not get `host.app` (use `page.shown`).

| Member | Behavior |
| --- | --- |
| `location.get()` | `{ kind: 'space', spaceId }`, `{ kind: 'folder', spaceId, folderId }`, `{ kind: 'page', spaceId, pageId, version? }` (`'draft' \| 'published'`, omitted while opening), `{ kind: 'plugin', pluginId, viewId }` (an `app.view`), or `{ kind: 'other', spaceId? }` (`spaceId` set for members/groups). |
| `location.subscribe(listener)` | Calls `listener` on each location change, coalescing rapid updates to the latest. Prefer over `host.events.on('location.changed', listener)`, which older apps reject. |
| `navigate(to)` | Navigates like a link to `space`, `folder`, `page` (omitting `version` uses app default), `{ kind: 'plugin', viewId }` (own `app.view`), or `{ kind: 'settings' }` (own pane in **Settings -> Installed** with settings open). Needs no page access; fails with `invalid` for bad IDs (older apps without `settings` also fail with `invalid`, so catch and hide the button). |
| `spaces.list()` | Accessible spaces where the plugin has any page access: `{ spaceId, name, icon }` (`name` is `null` if unreadable; `icon` is the space's emoji or `null`, since the app may show an image or symbol). |
| `renderMarkdown(element, markdown, { page })` | Draws Markdown into `element` with the app's reader (wikilinks, blocks including other plugins', math, diagrams, frontmatter as properties). Resolves links in `page`'s space and shows attachments (`PageVersion` from `read()` uses that version's files; `{ spaceId, pageId }` uses shown version, else latest publication, else draft). Tasks stay read-only; missing-page links do not offer creation; unreadable `page` shows a note instead. Returns a cleanup function (return it from a view). App styles apply only outside a shadow root. |

**Workshop preview:** `location` is the sample page shown; `navigate` opens a sample page, the plugin's own page, or its settings (`unsupported` elsewhere); `spaces.list()` returns the samples' one space (`workshop-samples`) if the manifest requests page access; `renderMarkdown` renders without files or links.

### Language (app only)

The app shows its own text in the language picked in **Settings -> Appearance**, and sets it as `<html lang>`: a BCP 47 tag such as `en`, `de`, `nb`, `pt-BR` or `zh-Hans`. App code that draws its own text can follow it with `appLanguage()`, which reads it, and `onAppLanguageChange(listener)`, which calls `listener` with each new tag and returns what stops it. Text a plugin draws is its own to translate; the app translates none of it. Scripts get no language.

### Blocks (`host.blocks`) and inline code (`host.inline`)

#### App plugins: custom views

- `host.blocks.register({ type, view })`: draws ```` ```plugin:<id>/<type> ```` fences (from `blocks`) and bare languages mapped to `type` in `fences`, in reader and visual editor. Props: `{ source, page, setSource, properties, setProperty }`.
- `host.inline.register({ type, view })`: draws `` `plugin:<id>/<type> <text>` `` spans (from `inline`) in reader and visual editor. Props: `{ text, page, setText, properties, setProperty }` (line breaks in `text` read as spaces).
- Helpers: `inlineSpan(pluginId, type, text)` formats a span with enough backticks for any inside `text`; `claimedInline(code)` parses one.
- In the visual editor, `setSource(text)` / `setText(text)` updates the Markdown as the user's edit without re-drawing the view; in the reader, it is `null` (reader changes stay local or change page properties only).
- Visual editor inline spans are recognized when a page opens or Markdown is pasted (typed by hand, a span stays code until then).
- Keep state in the Markdown text: page text never changes for being claimed, and without the plugin (other devices, CLI, public pages, exports, search) it remains raw code.

#### Script plugins: forms and inline fields

- `host.blocks.register({ type, fields, outputs })`: renders a form for a ```` ```plugin:<id>/<type> ```` fence. Field and output IDs share one namespace (`[A-Za-z][A-Za-z0-9_]*`) and name `<id>: <value>` lines in the fence text, so keep them stable.
- `host.inline.register({ type, field })`: draws one property-bound inline field (`type` must be in manifest `inline`). Span text names the property (`` `plugin:<id>/done reviewed` `` -> `reviewed`); empty text falls back to `field.property`. Invalid property names or missing both show as invalid. Accessible name uses `field.label` or the span's property name; span text never changes.

| Field `type` | Options | Format & validation |
| --- | --- | --- |
| `number` | `label, default?, min?, max?, slider?, step?, property?` | Typed number, or slider with `slider: true` (requires `min` and `max`; `step` defaults to `1`, must be `<= max - min`, valid only with `slider: true`; off-step values show invalid and `default` must match a step). |
| `text` | `label, default?, property?` | Free text. |
| `boolean` | `label, default?, property?` | Toggle (`true` or `false`; off when unset). |
| `choice` | `label, options: [{ value, label }], default?, property?` | Menu of 1 to 50 options; each `value` unique, single-line, unspaced; `default` must match an option. |
| `date` | `label, default?, property?` | Browser date input (`YYYY-MM-DD`). Values with a time (e.g. `2026-11-18T09:30`) keep their time when the day changes while exposing the day as value. |

- **`outputs`:** maps each ID to `{ label, calculate(values, { page }) }` returning a finite number or string (or Promise). Never stored. `values` holds typed field values (number, string, boolean, choice value, `YYYY-MM-DD`) and other outputs. Reading a missing/invalid field or failed output fails with what it needs; cycles report a loop.
- **Unbound fields:** read `<id>: <value>` lines (falling back to `default`) and rewrite only changed lines in the visual editor (reader values stay in the form).

<details>
<summary>Details: `properties`, `setProperty`, script property binding, and older apps</summary>

- **`properties`:** top-level frontmatter keys as written -> string, number, `true`/`false`, `null` (empty), a list of those, or raw source text for anything else; `{}` without frontmatter; `null` if unparseable; `undefined` on older apps.
- **`setProperty(key, value)`:** edits only that value's characters (exact key match -> first match like `` `=key` `` -> new key) and updates all `` `=key` `` on the page.
  - Visual editor: edits draft as user's edit.
  - Reader: available only for editors who can publish, on the latest publication, while the draft has no changes. Updates immediately and publishes with other reader edits (such as ticked tasks) after a few seconds pause or on leaving the page, as one version (stale edits are dropped with a notice). Elsewhere `null` (`undefined` on older apps).
  - Throws `PluginError` (`invalid`) for invalid property names (letter or digit, then letters, digits, spaces, `_`, `-`), invalid values, or in-editor values that cannot be changed in place (such as multi-line values). Call on commit (blur or Enter), not every keystroke.
- **Re-drawing:** app block/inline views re-draw whenever page properties change outside their own `setProperty` (preserve typed input or commit before moving on). Script forms update in place, keeping text and focus.
- **Script `property` binding (blocks and inline):** shows page property value if present (else fence line or `default`), and commits to the property (never the fence line) on blur/Enter (immediate for toggle/choice; on release for slider), only when user-edited and different from the page's value (visiting never mutates the page).
  - Types written: `number` -> number, `boolean` -> boolean, `choice` -> string, `date` -> string. `text` preserves the replaced type when parseable (`rating: 4` -> `5`, `true`/`false` -> boolean); empty/new keys use Properties panel typing; everything else is text; clearing leaves the value empty.
  - List properties show items read-only (with a note to edit in the page's properties). Where the page cannot change, entered values stay in the form/field.
- **Older apps:** script blocks using `slider` or `boolean`/`choice`/`date` are rejected on older apps (naming the field); plain `number` without `slider: true` works. Script fields with `property` require an app that knows it (blocks without `property` still work). Script inline fields are rejected on older apps with `type: Invalid discriminator value` (newer apps note an unknown message kind may need a newer WikiStow).

</details>

### UI registration (`host.ui`, app only)

- `host.ui.register(region, contribution)`: adds UI to a region. See [Regions](#regions).
- `host.ui.replace(region, { id, view })`: replaces a **Replace** region named in manifest `replaces`. Missing on older apps (`host.ui.replace?.`). See [Replacing a region](#replacing-a-region).

<details>
<summary>Script worker timeouts, size limits, and sandbox policy</summary>

- **Timeouts:** 10 seconds for `defineScript` activation, command handlers, and event handlers (paused while `saveDrafts`, `trash`, or `relink` waits); 1 second per block calculation (one runs at a time).
- **Recovery:** timing out restarts the worker; 3 failures in 5 minutes stop the script until re-enabled or the vault unlocks again.
- **Bundle size & CSP:** starts from a `data:` URL (max 1 MB) and inherits the sandbox frame's CSP allowing no requests (only `data:` workers), so `fetch`, `import()`, and `importScripts` fail.
- **`host.pluginId`:** read from the worker's name; build with this SDK or newer (older builds read it empty).

</details>

## Claiming a fence language

An app plugin can draw bare fence languages that do not name the plugin (such as an imported Obsidian vault's ```` ```dataview ```` blocks) by mapping each language in manifest `fences` to one of its `blocks`:

```json
{ "blocks": ["query"], "fences": { "dataview": "query" } }
```

A ```` ```dataview ```` block then runs the view registered for `query` (`host.blocks.register({ type: 'query', view })`), receiving the fence text as `source` without being told which syntax invoked it.

- **App plugins only:** requires `ui`. Script forms never draw bare fences, so sandboxed scripts are not handed arbitrary page blocks. The approval dialog warns that the plugin draws those blocks on every opened page regardless of page access.
- **Non-destructive:** page text never changes. Without the plugin (other devices, CLI, public pages, exports, search), the fence stays plain code.
- **One plugin per language:** where multiple enabled plugins claim a language, the first installed drawing plugin wins (desktop folder installs before library plugins). Each plugin's pane in **Settings -> Installed** lists claimed languages under **Takes over** with the active plugin, **Show as code**, and **Use _plugin_** for competitors (stored like replaced-region choices). A notice above the Installed list flags conflicts, and the approval dialog names claimed languages.
- **Restrictions:** cannot claim `wikistow-query`, `mermaid`, or `math`. Matching is exact and case-sensitive (```` ```Dataview ```` != `dataview`).
- **Library filtering:** versions with `fences` are listed only to apps that support it (like `inline`).

## Settings

Each plugin gets one JSON object per account, up to 16 KB (`SETTINGS_LIMIT`), stored encrypted with the user's plugin approvals (synced across devices; unreadable to the server).

- **Dev storage:** desktop folder/dev installs keep settings on that computer per account (like page access); browser dev folders keep them in that tab only until closed or reloaded.
- **Conflict & lifecycle:** last write wins, no history. Preserved on update, deleted on Remove, untouched in safe mode. Workshop previews store settings in memory across builds without touching user settings.

### Settings API (`host.settings`)

- `get()`: returns current settings, filling each declared field's `default` when missing or invalid against its schema.
- `set(settings)`: replaces all settings.
- `update(patch)`: merges top-level keys from `patch`, keeping the rest, and returns `get()`.
- `on('changed', handler)`: calls `handler` with `get()` whenever changed by the plugin or in **Settings -> Installed**. Other devices' changes arrive at next unlock when the plugin restarts.
- **Errors & limits:** non-JSON or schema mismatch fails with `invalid`; > 16 KB fails with `too-large`. Writes count toward the plugin's 30 writes/minute limit.

### Declared manifest settings

Manifest `settings` are rendered and validated by the app in the plugin's **Settings** dialog (**Settings -> Installed**) before any `settings.section`, saving on change (no Save button). Scripts can use them without UI code; themes have no code to read them yet.

Each entry is `{ key, label, description?, type, default? }`, with a unique `key` matching `[A-Za-z][A-Za-z0-9_]*` and a valid `default`:

| `type` | Control & save trigger | Valid value |
| --- | --- | --- |
| `text` | Text box (Enter or blur) | Text (`default` max 1,000 chars) |
| `number` | Number box with `min?`, `max?` (Enter or blur) | Finite number within bounds |
| `boolean` | Switch (immediate) | `true` or `false` |
| `choice` | Menu of `options: [{ value, label }]` (immediate) | One option's `value` |

Register `settings.section` (receives `{ settings }`, identical to `host.settings`) for complex settings. Any enabled plugin with declared settings or a `settings.section` gets **_<Plugin>_ settings...** in the page toolbar Plugins menu and command palette anywhere (same as `navigate({ kind: 'settings' })`).

## Themes

Manifest `themes` (`{ id, name, base: 'light' | 'dark', stylesheet }`) appear in **Settings -> Appearance** under the built-in palettes while the plugin is enabled.

- **Controls:** **Preview** (until stopped or leaving Settings), apply, or revert with **Use ... here** or any built-in palette. Disabling the plugin reverts to the palette; re-enabling restores the theme.
- **Precedence:** preview > chosen plugin theme > account's built-in palette.
- **Scope & base:** plugin theme selection stays on this computer, browser or phone (other devices keep the account's built-in choice). On the phone, its own screens take only the tokens that are plain colours (hex, `rgb()`, `hsl()`); its pages take the whole stylesheet. `base: 'light' | 'dark'` layers over Light or Midnight slate (supplying omitted tokens and dark styles) and does not follow OS light/dark settings.
- **CSP & assets:** styles only (no code, no page access). CSP restricts styles, fonts, and images to the app's own origin; put fonts and images in `public/`.

```css
/* Loaded after app styles, only while the theme is shown */
:root,
[data-theme] {
  --background: #14161b;
  --foreground: #e6e8ee;
  --primary: #8b7cf6;
}
```

Set tokens on `:root, [data-theme]` (`ThemeToken` in [src/theme.ts](src/theme.ts); defaults in [`packages/ui/src/styles/theme.css`](../../packages/ui/src/styles/theme.css)). Omitted tokens keep their base palette's values, and alerts and code colors follow the palette until set. Themes can also target `data-region` hooks and `.page-body` (shared by reader and visual editor).

Mermaid diagrams use `--primary-soft`, `--primary`, `--card`, `--background`, `--muted`, `--foreground`, `--muted-foreground`, `--note`, `--note-foreground`, and `--border`, with system fonts.

### Tokens

| Tokens | What they style |
| --- | --- |
| `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--border`, `--input`, `--ring` | Surfaces, text, borders, and focus ring |
| `--muted`, `--muted-foreground`, `--subtle-foreground`, `--secondary`, `--secondary-foreground`, `--accent`, `--accent-foreground` | Quiet fills/text and hover fill/text |
| `--primary`, `--primary-2`, `--primary-foreground`, `--primary-soft`, `--primary-ink` | Brand color, gradient start, text on primary, soft fill, and text on soft fill |
| `--strong`, `--strong-foreground`, `--destructive`, `--destructive-foreground`, `--destructive-badge-foreground` | Dark buttons/avatars and destructive buttons/badges |
| `--status-published`, `--status-published-foreground`, `--status-draft`, `--status-draft-foreground`, `--draft-dot`, `--update-dot` | Status pills and dots |
| `--diff-added`, `--diff-added-foreground`, `--diff-removed`, `--diff-removed-foreground` | Merge diff additions and removals |
| `--note`, `--note-foreground`, `--table`, `--table-head`, `--tree-guide` | Notes, tables, and sidebar tree lines |
| `--glass`, `--glass-foreground`, `--cover` | Banner toolbar and palette's own banner |
| `--folder-green`, `--folder-orange`, `--folder-blue`, `--folder-pink`, `--folder-purple` | Folder tints |
| `--card-shadow`, `--badge-shadow`, `--slider-shadow`, `--shade`, `--shade-strong`, `--backdrop` | Shadows (`box-shadow`), hover/pressed shades over bright fills, and dialog backdrop |
| `--alert-note`, `--alert-tip`, `--alert-important`, `--alert-warning`, `--alert-caution` | Page alert labels and edges |
| `--code-comment`, `--code-keyword`, `--code-string`, `--code-number`, `--code-title`, `--code-deletion` | Highlighted code |
| `--highlight`, `--highlight-red`, `--highlight-orange`, `--highlight-yellow`, `--highlight-green`, `--highlight-blue`, `--highlight-purple` | Page highlights (`==text==`, `<mark>`, `<mark data-color="red">`) behind `--foreground` text |
| `--text-red`, `--text-orange`, `--text-yellow`, `--text-green`, `--text-blue`, `--text-purple` | Colored text (`<span data-color="red">`) on card and matching highlight |
| `--banner-sunrise`, `--banner-ocean`, `--banner-meadow`, `--banner-lavender`, `--banner-dusk`, `--banner-stone` | Banner presets (same across palettes) |
| `--font-sans`, `--font-mono` | Typography |
| `--radius-card`, `--radius-tile`, `--radius-control`, `--radius-row`, `--radius-folder` | Corner radii |
| `--spacing`, `--sidebar-width` | Spacing unit and wide-screen sidebar width |

## Regions

App plugins mount UI in regions listed in `REGIONS` ([src/host.ts](src/host.ts)). Unknown regions fail with `unsupported`.

- **Add regions:** `host.ui.register(region, { id, ... })` mounts beside app content (ordered by Settings list order, then registration order).
- **Replace regions:** `host.ui.replace(region, { id, view })` lets one plugin replace the app's part (see [Replacing a region](#replacing-a-region)).

| Region | Policy | Registers | Where | On a phone |
| --- | --- | --- | --- | --- |
| `rail` | Replace | `{ id, title, icon?, opens }` | A rail item opening the plugin's `app.view` named `opens`; replaced, the whole rail, its view getting `{}` | In the navigation drawer |
| `space.sidebar` | Replace | — | A space's page tree, under its name and New page; its view gets `{ spaceId, tree }`, what `host.pages.tree` gives | In the navigation drawer |
| `app.view` | Add | `{ id, title, view }` | A page of its own in the main area; its view gets `openPage(page)` | The same |
| `space.home` | Replace | — | What a space shows with no page open (Pick a page); its view gets `{ spaceId }` | The same |
| `folder.view` | Replace | — | A folder's page; its view gets `{ folder, entries }`, what `host.pages.list` gives | The same |
| `page.reader` | Replace | — | The text of a page as read, under its title and properties; its view gets `{ page, markdown }` | The same |
| `search.results` | Replace | — | The search dialog's results, under its box, for a word search (not `>`'s commands); its view gets `{ query, results }`, the app's own results | The same |
| `page.toolbar` | Add | `{ id, view }` | The page's toolbar, before the Plugins menu | The same; keep it to a button |
| `editor.toolbar` | Add | `{ id, view }` | The editor's format toolbar, in the draft view (a bar of its own over the source editor); its view's `page.editor` is set | The same; keep it to a button |
| `page.header` | Add | `{ id, view }` | Above the page's text, under the banner | The same |
| `page.footer` | Add | `{ id, view }` | Below the page's text | The same |
| `page.aside` | Add | `{ id, view }` | Beside the text, under its contents, where the page card is 960px wide or more | Below the page |
| `page.panel` | Add | `{ id, title, view }` | A sheet opened from the Plugins menu | The same |
| `settings.section` | Add | `{ id, title, view }` | In the plugin's settings dialog, opened by **Settings** in its pane in Settings → Installed, after the fields its manifest declares; its view gets `{ settings }`, what `host.settings` gives | The same |
| `app.titlebar` | Add | `{ id, view }` | The desktop app's titlebar, before its menu: a small button or two, which the view names for screen readers | Not in the browser, which has no titlebar of its own |

- Every view can use `host.app` (e.g. a titlebar button opening an `app.view`). Rail items, plugin pages, and titlebar buttons show only while the vault is open.
- Clicking a titlebar button never drags the window; window dragging and native controls never depend on a plugin (see `examples/plugins/reading-room`).

### CSS hooks (`data-region`)

Defined in `DATA_REGIONS` ([src/host.ts](src/host.ts)). Plugin CSS can hide or rearrange regions via `[data-region="..."]`. If CSS hides navigation, `Ctrl+Shift+Alt+P` restarts without plugins.

| `data-region` | What it marks |
| --- | --- |
| `app` | The whole window |
| `titlebar` | The desktop app's titlebar |
| `rail` | The rail |
| `topbar` | The phone's top bar |
| `main` | Beside the rail |
| `sidebar` | A space's page tree |
| `folder` | A folder's page |
| `page` | The page card |
| `page.cover` | Its banner |
| `page.toolbar` | Its toolbar |
| `page.body` | The text and its aside |
| `page.content` | The page's column: header, title, text, footer |
| `page.header` | Plugins' views above the text, only while a plugin fills it |
| `page.footer` | Plugins' views below the text, only while a plugin fills it |
| `page.aside` | The contents and plugins' views beside the text, only while a plugin fills it |
| `editor.toolbar` | Plugins' buttons in the editor's format toolbar, only while a plugin fills it |
| `app.view` | A plugin's page |
| `settings` | Settings |
| `workshop` | The plugin workshop |
| `whats-new` | What's new |
| `safe-mode` | The safe mode banner |

### Replacing a region

`host.ui.replace(region, { id, view })` draws `view` in place of the app's part of a **Replace** region named in manifest `replaces` (`invalid` otherwise). Re-registering replaces the previous view; the disposer restores the app's view. The element fills the region; draw your own card (`var(--card)`, `var(--radius-card)`, `var(--card-shadow)`) if needed.

| Region | Required page access | Re-draws when |
| --- | --- | --- |
| `rail` | None (`host.app.spaces.list()` lists accessible spaces) | Never automatically |
| `space.home` | Any access in that space | Active space changes |
| `folder.view` | Read access to that folder | `entries` change |
| `space.sidebar` | Read access to the **entire** space (not partial folders) | `tree` changes |
| `page.reader` | Read access to that page | Page/version changes or text changes while reading |
| `search.results` | Read access to **every** returned result | Results change (the prior view stays until the new one is ready; on the phone, the app's list shows instead if anything but the query changed meanwhile) |

Outside granted access, the app's built-in view shows so unreadable items never silently disappear.

<details>
<summary>Region-specific behavior: `search.results`, `page.reader`, `space.sidebar`, and `rail`</summary>

- **`search.results`:** replaces only the list once a query is typed (on the phone, once the typing pauses: see **In the phone app**); the search box, helper line, and `>` command list stay the app's. Props: `{ query, results }` (app's results, best first, max 50, each `{ spaceId, pageId, title, draft }`). You can re-rank with `host.pages.search(query)`, though it builds its own index per call and is slower. Open a result with `host.app.navigate({ kind: 'page', spaceId, pageId, version: draft ? 'draft' : undefined })` (closes the dialog). Arrow keys and Enter drive only the app's list, so render results as Tab-reachable links or buttons. Render an empty state (e.g. "No pages match"), since an empty element is treated as a failed view.
- **`page.reader`:** replaces published body text only; the card, banner, title, toolbar, properties, and draft editor stay the app's. Props: `{ page, markdown }` (body after frontmatter, including live reader edits like ticked tasks). Use `host.app.renderMarkdown(element, markdown, { page: page.page })` to render the standard output and wrap it.
- **`space.sidebar` and `rail`:** replaced at every size, including the phone navigation drawer (which closes on navigation). In the phone drawer's rail, calling `host.app.navigate` to a space within 1 second of a tap or keypress inside the rail keeps the drawer open on that space's sidebar; call it directly from the press handler, not a later timer or script. `space.sidebar` replaces only the page tree and filter inside the sidebar card; space name, space menu (members, sharing, export), New page above, and agent activity below stay the app's. Use `host.app.navigate` for links and `host.app.location` for active state.

</details>

<details>
<summary>Failures, competing plugins, and safe-mode recovery</summary>

- **Failure fallback:** throwing or returning with nothing drawn in the element (or in an open shadow root attached to it) restores the app's view with a note naming the plugin and **Disable**, plus notices in **Settings -> Installed** (top banner and plugin pane). On the phone, Search shows its own list without the note. Draw initial DOM synchronously (e.g. a placeholder box) before async work.
- **Competing plugins:** if two enabled plugins replace a region, the first installed draws it (desktop folder installs before library plugins, in install order; alphabetical Settings ordering does not change priority). Each plugin's pane in **Settings -> Installed** shows **Takes over** with the active plugin, **Use the app's own**, and buttons for competing plugins; a top banner flags conflicts. The choice persists like enabled state (per account for library plugins, on this computer for folder installs).
- **Safe mode & replacing `rail`:** replacing `rail` hides spaces, Search, Favourites, Recent, Shared, Trash, Agents, Settings, the account menu (What's new, Lock vault, Sign out, updates), and the offline note, so recreate what your layout needs with `host.app`. Safe mode runs no plugins and restores all built-in regions: enter via `Ctrl+Shift+Alt+P`, `?safe-mode` in a browser URL, or **Open without plugins** on the unlock page (its banner links to **Settings -> Installed**).

</details>
