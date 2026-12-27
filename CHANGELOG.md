# Changelog

## [???] - unreleased

### Added

- Plugins: import a `.miyaplugin` archive in Preferences → Plugins and switch it on, and it runs each time Miyapad starts. An archive packs `manifest.json` (id, display name, version, description, author, homepage, load `order`, Miyapad version bounds, and optional `"server"` requirement), a bundled `main.js`, and an optional `CHANGELOG.md`. Plugins can change the prompt right before it's sent, see each generation's text, add commands to the quick switcher, read or change Miyapad's settings while it runs, and save their own data. Runtime hook errors and timeouts are shown on the offending plugin's row in the Plugins tab. Plugins have full access to Miyapad, including your API keys and sessions, so only install ones you trust. A plugin that isn't made for your Miyapad version, or that needs the server when you run without it, is switched off at startup until you switch it back on. If a plugin breaks Miyapad, add `?safe` to the address, or use "Reload without plugins" on the crash screen, to start without any
- Plugins can also be imported from a web address — a direct `.miyaplugin` or `.zip` link, or a GitHub repository (tracks the latest release), release tag, branch file, or commit file — and the row shows what it is pinned to. An optional GitHub Personal Access Token field in Preferences → Plugins raises GitHub's API limit when resolving releases. Opening Preferences → Plugins checks every URL-installed plugin for updates (four at a time, with a Check updates button to check again) and marks each row when a new version or changed code is waiting. Clicking Update shows the version change and release notes from `CHANGELOG.md` before saving, refuses an archive meant for a different plugin, and replaces the code while keeping its saved data and on/off setting. The server fetches the archive for you, following release redirects up to 10 MB, so the site doesn't have to allow cross-origin requests; without the server, the site does
- Plugins can now subscribe to lifecycle events (`ready`, `sessionChange`, `generationStart`, `generationChunk`, `generationEnd`), inject context or dynamic `{name}` / `{{name}}` placeholders before World Info scanning and context truncation, transform Chat API message arrays, cancel or override parameters for a single generation from prompt and message hooks, store data scoped to the active session (carried along with session exports and deleted on purge), and run quiet background generations against any saved connection or sampler preset without affecting the editor, undo stack, or session statistics
- Plugins can now mount their own UI using themed built-in controls (`Modal`, `InputBox`, `InputSlider`, `SelectBox`, `Checkbox`, `CollapsibleGroup`) and interact with the prompt editor safely: settings panels (inline drawer or stacked modal via the new Configure button on each active plugin's row), collapsible sidebar sections, custom modals, and editor toolbar buttons. Each plugin UI slot is isolated in its own error boundary so a broken widget cannot crash Miyapad
- Each plugin's global saved data now lives in its own isolated database container (with named key-value namespaces via `miyapad.db(name)`), included in standalone full-database exports and server `.backup.7z` archives. If one plugin's database is unreadable, only that plugin is switched off while the rest keep running. Preferences → Plugins adds a Clear data button on each row to wipe or recover a plugin's saved data without uninstalling it, and deleting a plugin now asks in a dialog with an "Also delete saved plugin data" checkbox so you can keep its data for a later reinstall
- In server mode, plugins can now run scoped raw SQL queries (`query` and `exec` on `miyapad.db(name)`) against their own SQLite database file in an isolated background worker with a 2-second timeout, row and size limits, and guards that block `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, and extension loading

### Changed

- Redesigned each plugin entry in Preferences → Plugins as a card with icon buttons for settings and an overflow menu (`⋮`) holding update checks, Clear data, Delete, and compatibility details; compatibility only appears beside the version number on the card when there is a mismatch or missing requirement
- Redesigned the editor action buttons (Preferences, Search & Replace, Markdown Mode, Take Screenshot) into a grouped toolbar: a vertical gutter rail outside the right edge of the prompt on desktop (keeping the width-resize edge clear) that switches to a fixed-height top bar with the session title on narrow and mobile screens, with separate button groups for plugins

### Fixed

- Plugin cards, menus, toolbar buttons, tooltips, and dialogs now use consistent corner rounding across the UI
- The server no longer crashes if the AI backend drops the connection mid-generation while proxying a stream

## [2.10.0] - 2026-11-29

### Added

- A details pane beside the Sessions list shows the session you clicked: its tags, the end of its text, its folder, when it was modified and created, and how many generations and tokens it has. Its buttons pin, rename, move, select, export, clone or delete the session, or open its history or statistics. Clicking a folder shows it in the pane, where you can rename or remove it. Drag the line between the list and the pane to make the pane wider or narrower
- An icon view for the Sessions list, next to the list view in the toolbar. Sessions show as tiles, and folders as folder tiles you open to see what is inside. The arrow keys move across and down the tiles, and Backspace goes back out of a folder. The Sessions list opens in whichever view you used last
- Commands in the quick switcher (Ctrl+P). Type `>` to list them, and keep typing to narrow the list down. They run Predict, Regenerate, Undo, Redo and Stop TTS, run the editor's right-click commands (Instruct Here, Predict Here and Fill-In-The-Middle Here at the cursor, and inserting the system or instruct template), open Search & Replace, Preferences, Sessions, Memory, World Info, Context and the other dialogs, and export the prompt or the database. A command you can't use right now, such as Undo with nothing to undo, is greyed out

### Changed

- Clicking a session in the Sessions list now shows it in the details pane instead of opening it. Click it again, double-click it, press Enter or use Open in the pane to open it
- The buttons on each session row (folder, rename, delete and ⋯) have moved into the details pane, and tags are edited there too. Right-click still opens the menu with Export, Clone, History and Statistics
- The Created column is gone from the Sessions list; the details pane shows the date instead. The Sort By box is always in the toolbar again, for sorting by creation date and for the icon view
- Create asks for the new session's name in the bar above the list instead of in a new row
- The quick switcher no longer locks up while text is being generated. You can search and run commands, and Escape closes it. Sessions are greyed out until the generation ends
- Folders are always at the top of the Sessions list, above the sessions that are in no folder, pinned ones included

### Fixed

- The Compression Level and Samples Ratio boxes in Database Tools now show the values your database uses, instead of always starting at 3 and 100. Clicking Update without changing them no longer turns compression down on new databases, which start at level 9
- AI Horde, and any other endpoint whose address has a path after the host (such as `https://openrouter.ai/api`), works again when you run the miyapad server. Every request to one of these failed with "Path traversal detected"
- Indentation or a double space right before `{predict}` or `{fill}` no longer loses its last space. Only a single space after a word is still dropped, as in `word {predict}`
- `{fill}` fills in the text again. It stopped at the first token and left the placeholder empty
- On a phone, the Preferences tabs scroll sideways instead of pushing the dialog and its fields off the screen
- The server's login now accepts a password that contains a colon. Before, such a password was always refused
- With Caps Lock on, typing a lowercase r, z, y, e or f with Shift no longer regenerates, undoes, redoes, stops speech or opens search instead of typing the letter
- Ctrl+R, Ctrl+E, Ctrl+F and Ctrl+P now work with Caps Lock on
- Screen readers now name the quick switcher's search box. As you move through its results with the arrow keys, they say which one is highlighted and whether it is greyed out
- Replace All in Search & Replace now turns only the replaced text into your own text. Before, everything from the first match to the last became your text, so replacing the `'` around `'token'` with `"` lost the model's tokens in between, along with their probabilities
- Typing a number into Seed, Max Context Length or Max Predict Tokens no longer saves it as text, which caused strict APIs such as DeepSeek to reject requests with a JSON type error. Existing sessions that already saved those fields as text are fixed on load

## [2.9.0] - 2026-09-24

### Added

- Folders in the Sessions list. Drag a session onto another session to put both in a new folder, or onto a folder (or any session in it) to add it there; drag it to the box above the list to take it out again. The folder button on each row does the same without dragging: it suggests the folders you already have, joins an existing folder when the name only differs in capitalisation, and takes the session out when left empty. Folders can be collapsed, renamed (renaming one to another folder's name merges the two) and removed; removing one asks first and keeps its sessions. Search also matches folder names. While a search or tag filter is on, folders stay open and their arrows are greyed out
- Pick out several sessions with ctrl-click, a run of them with shift-click, or everything the list is showing with Select all (on touch screens, use Select in a session's ⋯ menu). A bar above the list then moves them into a folder, pins or unpins, exports or deletes them all at once. A row's folder and delete buttons, and Export and Clone in its ⋯ menu, also act on all picked sessions when that row is one of them. If a filter hides some of them, the bar says how many, e.g. "5 selected (3 hidden by filter)", since its buttons act on those too
- Deleting a session now moves it to a trash with its content and version history, so it no longer asks first. Trash in the Sessions toolbar shows how many sessions it holds; from there you can restore a session (with its folder, tags and pin) or delete it for good, one at a time or all at once with Empty trash. Only deleting for good asks first
- Every session in the list has a ⋯ button and a right-click menu with Export, Clone, History and Statistics for that session. These used to be toolbar buttons that only worked on the open session. History is greyed out when the row is one of several picked sessions. The toolbar keeps Create, Import, Export All and Statistics
- The Sessions list works from the keyboard. Opening it puts the cursor in the search box, and Down goes from there to the first session. The arrow keys, Home and End move between sessions, Shift with them picks out a run, and Enter or Space opens one. Typing the start of a name jumps to the next session with that name; typing the same letter again moves on to the one after
- Editing a session's tags suggests the tags you already use, most used first, so you don't end up with a misspelt second copy of one
- Sessions → Statistics shows generations run, tokens and characters the model produced, characters you typed and deleted, time spent generating and average speed, for the open session and for all sessions together. Text miyapad puts in the prompt for you (templates, `{predict}` and `{fill}`, search and replace, reformatting to another instruct template) doesn't count as your writing. Each section has its own Reset button

### Changed

- Click the Name, Modified or Created heading in the Sessions list to sort by it, and click again to reverse the order. An arrow shows which column the list is sorted by and in which direction. Names start at A, dates at the newest. The Sort By box is gone, except on narrow screens, which hide the Created column (and on phones the Modified one). Sorting by name now counts numbers as numbers, so "MiyaPad #2" comes before "MiyaPad #10"
- The Modified and Created columns now read "2 hours ago" or "yesterday" instead of a full date. Hover a date to see the exact one
- The open session is shown in bold in the Sessions list, since its background alone looked too much like a picked session's. Screen readers announce it as the current session
- The icon buttons on each session row (pin, folder, rename, delete, ⋯) are no longer faded until you hover them. They were hard to see, and touch screens can't hover
- Hovering a session name, folder name or tag that is cut off shows all of it, and hovering the rename and delete buttons says what they do
- A search or tag filter that matches nothing now says so, instead of showing the column headers over an empty list
- Importing sessions shows only `.json` files in the file picker, and names any file it could not read instead of skipping it without a word
- Markdown formatting mode now styles inline code and links, and hides the markup like a live preview. The `#` of a heading, the `>` of a quote and the `-` of a bullet show again when the cursor is on that line; `**`, backticks and link brackets only when the cursor is inside the text they wrap. Nothing is rewritten, so copying still gives you the markdown
- Opening a session scrolls the prompt to the bottom, where the cursor is, instead of leaving you at the top
- Screenshots open in a preview window inside miyapad instead of a new browser tab, with buttons to copy the image or save it. The file name is filled in from the session name and the date
- Database backups are now `.7z` archives instead of `.gz` and take noticeably less space. The server brings its own 7-Zip, so nothing needs installing. Old `.gz` backups are left alone and still count towards the retention limit. New databases also store sessions about 10% smaller, with the extra work done when miyapad shuts down; existing databases are not converted

### Fixed

- Opening a window such as Sessions, Preferences, Memory or the Quick Switcher (Ctrl+P) moves the keyboard focus into it, Tab stays inside it, and closing it puts the focus back where it was, so you can carry on typing in the prompt. Escape closes only the window on top instead of every open one. Screen readers announce these windows as dialogs with their title and read the × button as Close
- Creating or importing a session while the Sessions list is filtered clears the search and tag filters, so the new session isn't hidden
- Pressing Enter to finish renaming a session while the new-session box is open no longer creates a new session instead. Opening one now closes the other
- Renaming, pinning or tagging a session from the Sessions list no longer leaves behind a duplicate without its pin, tags and creation date
- The Delete button is greyed out when you only have one session left, instead of doing nothing when clicked
- Export All works when miyapad runs without the server, instead of stopping at the first session and saving nothing
- The Sessions list on narrow screens no longer puts the column headers over the wrong columns or squeezes session names down to a letter or two
- Scrollbars follow the theme's colors everywhere instead of the browser's default gray

## [2.8.0] - 2026-09-16

### Added

- Version history for sessions: miyapad saves a version when you open a session, after a minute without edits, and before you delete or replace a large part of the prompt. Open it from Sessions → History and restore any version as a new session or over the current one (the current content is saved as a version first). In the Version History tab of Preferences you can change the number of versions kept (30 by default) and the deletion size that triggers a version (100 characters by default), and turn on a version before each generation
- Markdown formatting mode for the prompt editor: a toolbar toggle switches between plain source text and in-place styled rendering (headings, bold, italics, strikethrough, blockquotes, lists, tables, horizontal rules)

### Changed

- Server now always listens on `127.0.0.1` by default; additional addresses are opt-in via `--host` or `MIYAPAD_HOST`
- Hovering tokens in a long prompt no longer stutters
- Editing memory, the author's note or world info sends a third as many token-counting requests to your backend
- Typing and streaming stay responsive in long prompts — the editor now updates only the part of the highlighting that changed instead of rebuilding all of it on every keystroke and every generated token
- Markdown formatting mode no longer slows down as the prompt grows — styling is applied to the part of the document on screen instead of all of it, and scrolling keeps its place while it catches up
- Typing in markdown formatting mode is no longer held up by the formatting itself — characters appear immediately and the styling catches up a moment later

### Fixed

- Token counts no longer come out blank against an OpenAI-compatible server that answers the token-counting request in an unexpected format — miyapad now moves on to the next counting method instead
- Markdown formatting no longer leaks onto an unrelated part of the prompt while a construct is half-typed
- Opening a session no longer marks it as modified, so sorting sessions by modification date reflects actual edits
- Deleting the open session right after editing it no longer brings it back after a reload
- Pinning or tagging a session that isn't open no longer erases its content, and the pin or tags are now kept after a reload
- The world info token count in the Context panel now updates as soon as the active world info entries change
- Docker quick-start (`server/.env.example` + `docker-compose.yml`) now sets `MIYAPAD_HOST=0.0.0.0`, so the server is actually reachable through the container's port mapping instead of only binding to the container's own loopback interface

## [2.7.0] - 2026-08-11

### Changed

- Editor engine migrated from simple HTML textarea to ProseMirror

### Fixed

- The caret no longer gets stuck before a generated line break — it returns to the end of the document when generation finishes
- Re-tokenize button in the logit bias modal now shows a regenerate icon instead of a plain `+` text

### Removed

- Prompt preview feature

## [2.6.0] - 2026-07-20

### Added
- Language selector in Preferences (new "General" tab) with locale persistence and browser-language auto-detection on first visit; see the [Localization guide](https://github.com/LordFoogThe4rd/miyapad/wiki/Localization) to add or contribute a translation
- About dialog showing the current version, with a "Check for Updates" button that reports the latest release and links to the download
- Bundled `miyapad-update.sh` / `miyapad-update.ps1` scripts in server distributions for one-command updates
- Sampler Presets: save, load, and manage named sampler parameter presets (temperature, top-k, top-p, mirostat, DRY, XTC, etc.). Includes a manager modal, preset dropdown in the sidebar, preset cloning, and import from SillyTavern or NovelAI preset formats (experimental, please backup frequently and report any issues)
## [2.5.3] - 2026-07-03

### Fixed
- Running the server directly with `tsx server.ts` no longer shows "Cannot GET /" due to an incorrect frontend path

## [2.5.2] - 2026-07-03

### Fixed
- Closing the terminal or stopping miyapad as a systemd/Docker/Windows service now triggers a graceful shutdown (saves data, runs maintenance, closes database cleanly)
- Search and replace in regex mode now correctly replaces matched text with newlines when typing `\n` in the replace field
- Fireworks.ai compatibility: Ignore EOS token option is fixed and logprobs are capped at 5 to match their API limits, so strict API mode is no longer required for Fireworks
- TTS: fixed a regex bypass that could strip safety tokens when text contained newlines
- Screenshot capture: user-controlled text in the screenshot HTML is now properly escaped to prevent XSS

## [2.5.1] - 2026-06-27

### Fixed

- Proxy errors (403) now display a descriptive message instead of a cryptic "HTTP 403", making connection issues easier to diagnose
- Proxy no longer blocks requests to local/private-network LLM backends (localhost, 192.168.x.x, etc.)
- Switching sessions during text generation no longer corrupts the target session with output from the previous session
- Rapidly clicking sessions in the sidebar or Quick Switcher no longer causes sessions to appear overwritten with default content

## [2.5.0] - 2026-06-27

### Changed

- Codebase migrated from JavaScript to TypeScript
- Server now binds to localhost (`127.0.0.1`) by default

## [2.4.0] - 2026-06-11

### Added

- Connection Manager: save and switch between connection presets (endpoint, API type, model, API key) per session
- New modal for managing connection presets with model browser and API-specific settings

### Fixed

- Modal overlay now requires mousedown on the backdrop before click-to-close, preventing accidental dismissal when dragging text
- Modal tooltips no longer clipped by the modal content area — they now appear above input fields as intended
- Connection settings for strict mode and chat API toggle now apply to DeepSeek connections, not just OpenAI Compatible
- Connection clone now performs a deep copy to prevent shared references between original and duplicate
- Default endpoint for new connections changed from HTTPS to HTTP to avoid TLS certificate errors on local servers
- Rapidly clicking "Refresh List" in the connection model browser no longer risks stale data overwriting newer results
- Storage errors during connection save no longer leave the database and memory in an inconsistent state
- Page no longer crashes when deployed to GitHub Pages
- Sidebar and prompt area layout is no longer broken when opening the page from a local file

### Changed

- Session exports no longer include `endpoint` and `endpointAPIKey` fields (credential stripping)

## [2.3.2] - 2026-06-09

### Fixed

- Hardcoded 5-minute `zstd_incremental_maintenance` loop no longer runs unconditionally; the user-configured scheduler (mode, interval) now fully controls periodic maintenance. Default mode `shutdown` means zero automatic maintenance until server stop.

## [2.3.1] - 2026-06-09

### Changed

- Replaced `PRAGMA incremental_vacuum` with `zstd_incremental_maintenance` scheduler; added configurable maintenance mode (interval/startup/shutdown), duration, DB load, and optional WAL journal mode
- Renamed endpoints: `POST /incremental_vacuum` → `/zstd_maintenance`, `GET/POST /vacuum_config` → `/maintenance_config`
- Second SIGINT during maintenance shutdown now gracefully ignored
- Input validation on `POST /zstd_maintenance` (duration ≥ 0, dbLoad 0–1)
- Maintenance config fetch only runs when zstd extension is available
- WAL mode no longer re-applied on unchanged config saves
- Failed maintenance config saves now surface errors

## [2.3.0] - 2026-06-09

### Removed

- Unused `hideChatTemplates` feature (behind-the-scenes prompt affix-stripping mode that had no UI toggle)

### Changed

- Automatic backups are now gzip-compressed (`.backup.gz` instead of `.backup`); can be opened with any archive tool (7-Zip, Ark, etc.)

### Added

- DeepSeek provider — dedicated API support using `https://api.deepseek.com` with chat completions (`/chat/completions`) and FIM completions (`/beta/completions`); sidebar integration with API selector, read-only server input, and forced chat mode; skips token counting; EBNF grammar help
- Quick Switcher overlay (`Ctrl+P` / `Cmd+P`) to search and switch sessions via keyboard
- Pin/star sessions — click the star icon in the sessions modal to pin a session so it always floats to the top of the list; star indicator also shown in the Quick Switcher
- Automatic database backups — configurable periodic gzip-compressed backup of `web-session-storage.db` via `VACUUM INTO`, with mtime-based change-detection and automatic rotation
- Session tags — freeform tags on sessions with inline editing, AND/OR/NOT/wildcard tag filtering, and tooltip help in the Sessions modal

### Fixed

- Sidebar endpoint API switch no longer preserves pathname from the previous endpoint URL
- Session switch no longer updates the last modified date
- DeepSeek completions 400 error — `logprobs` now sent as integer (per API spec) instead of boolean for FIM endpoint
- DeepSeek default model changed to `deepseek-v4-flash` (`deepseek-chat` and `deepseek-reasoner` are deprecated)
- Starring a session no longer updates the last modified date

## [2.2.0] - 2026-06-06

### Added

- Editable context playground with live token counting in ContextModal

### Fixed

- ReDoS vulnerability in logit bias token ID regex
- Context playground state syncing only on modal open (not on every prop change)
- Token count reset to 0 on error for consistency
- Unnecessary API calls by guarding token counting effect with `isOpen`

### Changed

- Rename AGENTS.md section header from "Quick Links" to "Documentation"

### Performance

- Optimize `onInput` for long prompts: O(n²) back-matching → O(n) via push+reverse
- Add early-exit for append/deletion in cleanToOrig block using startsWith/endsWith
- Replace string concatenation with array join in affix reconstruction

## [2.1.0] - 2026-05-31

### Added

- Fade out animation on modal close (by @LordFoogThe4rd)
- UI animations and transitions (by @bg-l2norm)
- Tab content fade-in animation for PreferencesModal

### Fixed

- SQL injection in zstd_incremental_maintenance endpoint
- Path traversal in proxy endpoints and tokenizer loader
- Incomplete URL sanitization in openai.js and koboldcpp.js
- SSRF protection and XSS reflection in error responses

### Changed

- Replace sort arrow swap with CSS rotate for smoother transitions
- Add .gitattributes for automatic LF line endings

## [2.0.0] - 2026-05

First release.
