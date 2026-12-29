# Memrova web panel

Start the server with `memrova server start --web`, open the printed address, and sign in with the owner password. The sign-in screen also opens a synthetic demo. The owner’s appearance follows them across signed-in panels. Demo edits stay in the current browser.

The panel first verifies that the browser returns its Secure, HttpOnly cookie together with the CSRF header. If it cannot establish a session, allow cookies and use trusted HTTPS. On Windows we observed that WebKit 26.0 stored the Secure cookie but omitted it on both loopback HTTP hostnames. Chromium and Firefox returned it. A correct password alone can trigger a sign-in notification even when the browser cannot continue.

## Share appearance across devices

Choose a language, theme, accent, density, interface font and text size in **Settings**. The first signed-in edit saves the full appearance. Inter uses a system fallback if unavailable. No fonts are downloaded. Reset preserves the language. The panel loads the latest version at sign-in, on focus, when connectivity returns and every 30 seconds while visible. A closed tab cannot send pending changes. Wait for **Synced across devices** before leaving. The local browser keeps the last displayed settings for the next sign-in screen.

If two devices edit the same revision, the second panel asks whether to load the server settings or replace them with its current appearance. This choice applies to all appearance fields together. A lost response can be retried without creating a duplicate version. Offline edits retry while the tab remains open. Signing out discards pending retries.

Owner sessions can call `getAppearance()` and `saveAppearance({ revision, settings })` in the SDK. GET and POST use `/v1/appearance`. Revision zero with null settings means no saved appearance. A stale write returns HTTP 409. This owner-specific record is cleared when a restore removes the owner.

## Search and sources

Search uses the selected workspace. **Why this result?** shows the ranking factors and score returned for a memory record. The search mode shows whether the local semantic index contributed. Message matches use an FTS5 phrase query. **Ask Memory** shows retrieved memory excerpts and citations.

Use **Open source** to jump to the exact message. The panel looks up the conversation for citations that store only a message ID. A missing, disputed, or out-of-branch citation may be unavailable.

## Track database size

Open **Analytics** and select a project or the global database. The [storage chart and accessible table](storage-history.md) cover 30 UTC days. Each observation measures the SQLite file and its write-ahead log. A gap means that no measurement was recorded.

## Explore the knowledge graph

Open **Knowledge graph** to browse the current workspace and branch. **Next nodes** and **Previous nodes** move through pages of 20 records, newest revisions first. Search matches record text or ID across the entire selected scope, including Cyrillic text. Filter by category or by an available incoming or outgoing relationship. The diagram supports category grouping, zoom and scrolling. **Table** lists the same records with relationship counts for the displayed links.

Select a record to see its full text, original messages and incoming and outgoing relationships. **One-hop neighborhood** shows the selected record and the neighbors on the current relationship page, even when they are outside the overview page or its text and category filters. Use **Next relationships** to see additional connections or choose a neighbor to move the view to that record. The relationship type filter applies in both views.

The server checks the current revisions and original messages within the requested scope. If it can no longer confirm an original for a link, it omits that link. **Open evidence** checks the citing revision again and opens the exact message. Each overview page carries short previews and up to 80 links between its own nodes. A neighborhood page contains up to 12 relationships and their neighbor previews. **Refresh graph** restarts pagination against the latest records.

The owner SDK provides `listGraphNodes`, `listGraphNeighbors` and `readGraphEvidence`. Each call takes an object with the workspace stream and branch. Use the same filters and cursor to continue a page. An evidence request includes the citing entity ID and revision as well as the message and conversation IDs. A stale citation returns HTTP 404.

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

## Updating the offline panel

The first online visit installs the panel on a secure origin. Its offline cache holds the interface, icon and manifest. Sign-in and project data still require a connection. After a server upgrade, visit the panel online and reload once the update finishes.

Each production build fingerprints the worker, HTML, manifest and icon. The HTML references the generated script and stylesheet by their content hashes. The browser prepares the new cache before changing the active worker. If the HTML or a required asset fails to load, the previous interface remains available offline. A successful retry removes superseded Memrova shell caches.

With Chromium available after a production build, run `node tests/web-upgrade.mjs`. The [browser test](https://github.com/Gazyava-Technologies-LTD/memrova/blob/HEAD/tests/web-upgrade.mjs) switches between two builds at one loopback address, interrupts the page and icon downloads separately, checks offline navigation after each failure, then checks the updated interface and cache contents.

## Browser checks

Run `pnpm build && pnpm build:web && node tests/web-panel.mjs` with Chromium available. Set `CHROMIUM_PATH` to override the default binary. The suite uses a temporary server and synthetic fixtures. It covers owner sign-in and sign-out, revision comparison across pages and date boundaries, source navigation, clipboard and download with password confirmation, empty and over-budget results, loading and retry, forbidden responses, browser offline state, focus restoration, English and Russian, theme and accent contrast on common surfaces, and narrow layouts. Theme checks cover local file import, malformed and low-contrast palettes, keyboard focus, reload and reset, and absence of requests during import and preview. Run `pnpm exec vitest run tests/context-export.test.ts` for direct API checks of the export and citation rules.

Run `pnpm --filter @memrova/web exec playwright install firefox webkit` and `pnpm test:engines` for additional coverage. Both engines exercise the demo, missing-cookie recovery guidance and a real second sign-in attempt on loopback. Firefox also runs the device sync, storage and two-context appearance suites. The WebKit test accepts an explicit refusal on HTTP only when the server rejects the protected probe and the UI stays signed out.

For a trusted HTTPS session on Linux, run `sh tests/webkit-https.sh` after the build with Playwright WebKit, OpenSSL and Bubblewrap installed. The host must allow unprivileged user namespaces. The script creates a temporary CA, issues a loopback certificate and mounts the CA bundle only inside a network namespace that has loopback access. Browser certificate validation stays on. It leaves the host trust store unchanged.

On Ubuntu 24.04 x64 with WebKit 26.0, the active service worker controlled the login page. The protected request after password sign-in returned 200. The browser stored a Secure, HttpOnly, SameSite=Strict cookie. The shell cache contained assets and no API responses. At 360 px, a local one-time link required confirmation, opened Overview and failed with 401 in a second browser context. This covers the panel and local recovery link. A real Telegram WebView, installed PWA on a physical phone and a full screen-reader audit remain open.
