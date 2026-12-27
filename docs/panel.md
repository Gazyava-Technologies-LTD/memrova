# Memrova web panel

Start the server with `memrova server start --web`, open the printed address, and sign in with the owner password. The sign-in screen also opens a synthetic demo. The owner’s appearance follows them across signed-in panels. Demo edits stay in the current browser.

## Share appearance across devices

Choose a language, theme, accent, density, interface font and text size in **Settings**. The first signed-in edit saves the full appearance. Inter uses a system fallback if unavailable. No fonts are downloaded. Reset preserves the language. The panel loads the latest version at sign-in, on focus, when connectivity returns and every 30 seconds while visible. A closed tab cannot send pending changes. Wait for **Synced across devices** before leaving. The local browser keeps the last displayed settings for the next sign-in screen.

If two devices edit the same revision, the second panel asks whether to load the server settings or replace them with its current appearance. This choice applies to all appearance fields together. A lost response can be retried without creating a duplicate version. Offline edits retry while the tab remains open. Signing out discards pending retries.

Owner sessions can call `getAppearance()` and `saveAppearance({ revision, settings })` in the SDK. GET and POST use `/v1/appearance`. Revision zero with null settings means no saved appearance. A stale write returns HTTP 409. This owner-specific record is cleared when a restore removes the owner.

## Search and sources

Search uses the selected workspace. **Why this result?** shows the ranking factors and score returned for a memory record. The search mode shows whether the local semantic index contributed. Message matches use an FTS5 phrase query. **Ask Memory** shows retrieved memory excerpts and citations.

Use **Open source** to jump to the exact message. The panel looks up the conversation for citations that store only a message ID. A missing, disputed, or out-of-branch citation may be unavailable.

## Explore the knowledge graph

Open **Knowledge graph** to view the returned memory records and their directed relationships in the current workspace and branch. Search by record text or ID, and narrow the view by category or relationship type. The diagram supports category grouping, zoom and scrolling. **Table** lists the same filtered records with incoming and outgoing relationship counts.

Select a record in either view to inspect its sources and relationships. **One-hop neighborhood** keeps the selected record and its directly connected neighbors in view. The relationship table shows the direction, type and cited message for each connection. Open its evidence to jump to the exact message if it is available in the selected scope.

The view starts with up to 20 recent records. **Load more recent records** requests a larger result, up to the search API limit of 100. The graph draws links between returned records and reports relationships whose targets are outside the loaded set. Counts, filters and neighborhoods describe this search result.

## Build a context export

Open **Context inspector**, then use **Build a context export**. A conversation also offers **Build context from this conversation**. When opened from a cited message, the builder selects that message. Select up to 20 available memory records and conversation messages across the current workspace, choose a budget and format, and select **Preview export**.

The estimate counts the UTF-8 bytes of the chosen TXT, Markdown, or JSON file as a conservative token upper bound. The export budget supports up to 5,000. If the selection exceeds the budget, adjust the selection or the budget and preview again. The preview links to the original messages and displays historical text as quoted data. The available memory list shows up to 100 recent records in the current scope.

Use **Download context** or **Copy context** and re-enter the owner password. The server verifies the selected revisions and sources against the current workspace and branch and compares the resulting file to the preview. If a revision or a source changed, prepare a new preview before exporting. A change of workspace or branch clears the draft. Copy requires browser clipboard access. The synthetic demo supports previews.

Automatic packets have a separate delivery report. Preparing one shows the current budget, inclusion and omission reasons, task state and warnings. Included blocks with message IDs link to the original messages. Inspecting a saved context ID shows its delivery metadata. The server stores that report without a second copy of the packet text. A sent status confirms transport and an acknowledged status records a client acknowledgement. Manual files have no integration delivery status.

## Compare memory revisions

Open **Timeline**, select an available memory record, and compare two revisions or two dates. The same comparison is available under **Memory → Versions**. A date represents the end of that day in UTC. The panel selects the latest accepted revision recorded by each date. Use revision selection to inspect a conflict variant if the record remains available in the current scope.

The historical panels show the recorded author, timestamp, status and source links. Removed and added words are highlighted on their respective sides. The comparison also names changes to fields such as status, category, pin, lock and sources. The panel checks sources against the current workspace and branch before showing any historical text. A source link opens the currently available message at the cited ID. **Refresh history** reloads the record and its source checks. The timeline compares one currently discoverable memory record at a time.

## Import a custom theme

Open **Settings → Custom theme** and paste a JSON object or choose a local JSON file up to 4,096 bytes. **Light example** and **Dark example** load complete palettes. Imported fields can be any of `background`, `surface`, `border`, `text`, `muted`, `accent`, `focus`, `success`, `warning` and `danger`. Use opaque hex colors such as `#345` or `#334455`. Omitted fields use the active theme's colors.

Select **Preview JSON** to check how the theme looks. The panel checks text and primary action contrast against the relevant backgrounds at 4.5:1 or higher and checks focus indicators at 3:1 or higher. It rejects duplicate or unknown tokens and accepts only literal hex colors as values. It derives side surfaces and control borders from the validated palette.

Select **Apply theme** to save the previewed palette. **Remove custom theme** restores the previously selected built-in appearance. Import and preview run locally. Only the applied color values sync to the owner’s server.

## Server backups

The **Backups** page shows the current job and the most recent verified archive for the entire server. A branch or workspace selection cannot limit an archive. Enable [online backups](operations.md#scheduled-and-manual-online-backups) at server startup. Select **Create encrypted backup** for an additional manual copy. The page checks progress without submitting another job. After a network error, refresh the status to see whether the request succeeded. Manual archives remain on the host. A failed operation can leave a previous verified archive visible. Restoration requires separate server access and the latest deletion journal.

## Browser checks

Run `pnpm build && pnpm build:web && node tests/web-panel.mjs` with Chromium available. Set `CHROMIUM_PATH` to override the default binary. The suite uses a temporary server and synthetic fixtures. It covers owner sign-in and sign-out, revision comparison across pages and date boundaries, source navigation, clipboard and download with password confirmation, empty and over-budget results, loading and retry, forbidden responses, browser offline state, focus restoration, English and Russian, theme and accent contrast on common surfaces, and narrow layouts. Theme checks cover local file import, malformed and low-contrast palettes, keyboard focus, reload and reset, and absence of requests during import and preview. Run `pnpm exec vitest run tests/context-export.test.ts` for direct API checks of the export and citation rules.

These checks cover representative panel routes in Chromium. A full screen-reader and WCAG audit, device testing on actual phones, and the complete T12 acceptance checklist remain separate.
