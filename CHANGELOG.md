# Changelog

[Русский](CHANGELOG_RU.md) | **English**

## [unreleased]

## [1.5.0]

### Added

- Administrative `backup`, `inspect`, and `restore` commands in the application
  image for entire installations. See the [backup and recovery guide](docs/backup_EN.md).

### Changed

- The example deployment enables readable diagnostics for the AI worker.

## [1.4.1]

### Added

- Cloudflare Workers AI as an embedding provider for personal AI profiles used in series analytics.

- Nexus is a new visual style with ceramic surfaces, polished metal details,
  and light and dark palettes.

## [1.4.0]

### Added

- AI-powered retrospective series analytics: recurring topic detection, trends across meetings,
  access to source cards and their linked tasks, and management of topic contents and statuses.
  Separate AI connection settings for embeddings and generation.

- Ability to rename series and retrospectives, including completed retrospectives, without
  invalidating existing AI summaries or analytics reports.

- Empty Trash removes all boards in Trash after one confirmation.

- Alloy is a new visual style with chamfered panels, a seven-segment board timer,
  and light and dark palettes.

### Changed

- Redesigned the My Tasks section: status filters, sorting by due date, related cards, and task management.

- Unified interface styling across dashboards, controls, dialogs, and loading states.
  Improved responsiveness and accessibility.

- The global outbound proxy is now configured via `integrations.proxy`. The legacy `ai.summary.proxy`
  setting remains supported with a deprecation warning.

## [1.3.0]

### Added

- Choose **Folio** in your personal settings for paper textures, serif
  headings, and book illustrations on the board. The visual style applies
  across the app and has its own paper palette in light and dark modes.

- Board owners can request an AI connection from another user for summaries.
  The connection owner chooses the profile and run limit. Additional approvals
  for the same recipient and profile add to the same quota. Revoking access
  removes the recipient's entire quota for that profile. The AI profiles tab
  shows access by profile and lists active shared profiles.
  A copyable user ID is available at the top of the profile. When the model
  changes, the editor warns before saving that active grants will be revoked.

### Changed

- Classic board cards show the author's name beside their avatar when space
  allows and group vote and comment buttons on the right.

### Fixed

- On a reopened board, the disabled **Create again** button explains when
  you can regenerate the saved AI summary.

## [1.2.1]

### Fixed

- Retry a failed initial page load at the original address. If navigation fails
  later, the current page stays available while you retry.

- Boards open when browser storage is unavailable. New card and comment drafts
  stay available in the current tab and can still be submitted.

- My Boards stays usable when a background refresh takes over an ongoing
  refresh after a board is restored from Trash.

- My Boards preserves keyboard focus when a background refresh returns
  unchanged profile preferences.

- A temporary disconnect of the last presentation leader preserves the
  reconnection window when it overlaps a server check.

- Guest boards become inaccessible at their expiry time across the app,
  including for participants who already have the board open. Scheduled
  cleanup removes the data later.

- Scheduled board maintenance continues when processing one board fails.
  Trash cleanup reports confirmed deletions and counts uncertain outcomes
  separately.

- Move the profile photo within the crop frame with the arrow keys. Hold Shift
  for larger steps.

- Connected boards receive individual avatar changes without reloading the
  whole board when their state is current.

## [1.2.0]

### Changed

- The Classic interface is more cohesive and compact across retro boards,
  dialogs, profiles, My Boards and My Action Items. Buttons, fields, badges and
  panels use consistent shapes, spacing and typography. Column colors highlight
  headers and card counts, and the toolbar and forms adapt to narrow screens.

- New boards start with the columns from the selected template. Both board
  setup forms let you add and remove columns directly and create the two to
  five columns shown in the form. When continuing a series, the form explains
  who retains access to the next meeting.

- Presentation shows the current card’s column. The timer displays minutes
  and explains the valid range when a value falls outside it.

- The container build uses explicit inputs and a separate runtime stage, keeping
  local configuration and test files out of the published image.

### Fixed

- Opening the board's Participants or Management overlay on a narrow screen
  puts keyboard focus inside it. Escape closes the panel and returns focus
  to its button.

- Board, task and avatar forms show validation and save errors in the open
  dialog and preserve the draft.

- Retrying a profile save after a conflict preserves settings changed on
  another device in fields you left untouched.

- After restoring the last board from Trash, closing the dialog returns
  keyboard focus to the refresh button once the board list has loaded.

- The AI worker survives losing an idle PostgreSQL connection. Active attempts
  retain their existing recovery and duplicate-delivery safeguards.

### Developer notes

- Pull requests run focused server and browser regressions. The release
  workflow checks both changelogs, named critical tests and the built image
  under both root and prefixed URLs. It only publishes a version after GHCR
  confirms the tag is available.

## [1.1.0] — 2026-12-02

### Added

- Create and manage named personal AI profiles, choose a default, and select a
  profile or the system route for each AI Summary request. Existing personal
  connections keep their saved authorization on upgrade.

- The sign-in page shows the app version and links to the project on GitHub.

### Fixed

- Confirming access to a protected board preserves an assigned read-only role.

- Equivalent HTTP routes now apply the same request limits and session cache policy.

- The time zone menu stays open if you open it immediately after keyboard focus
  scrolls its button into view.

- The board management panel animates correctly on its first opening after the
  board connects.

## [1.0.0] — 2026-12-01

### Added

- Timer settings include an enabled-by-default automatic phase transition switch
  for owners and moderators. Disabling it keeps the current phase when time runs
  out, so discussion can continue with another timed topic. The setting is saved
  with the board and synchronized across participants. The switch sits below
  the timer controls and is shown together with them.

- Short synthesized timer sounds warn during the final ten seconds. The
  personal sound control is beside the timer, or in the board's Actions menu
  on screens up to 360 CSS pixels wide. The browser synthesizes audio locally
  and applies its activation and background restrictions.

### Changed

- Fresh installations use a single `001_initial.sql` baseline. Migration history
  keeps checksum, transaction and concurrent-start guards; the worker verifies
  the complete history without applying migrations. Development-only legacy
  baseline commands have been removed.

- The default concurrent board limit is 20, with 50 connections per board.
  Hardware guidance documents verified comfortable operation with 1,000
  simultaneous participants; explicit configuration can override the default.

- AI generation requires at least one board card. Empty-board requests are
  rejected before creating a job, reserving quota or locking the board; the
  disabled request button explains why in a tooltip.

- Saving manual summary edits also confirms freshness against the board state
  shown to the owner. Owners can confirm a stale summary without editing or
  regenerating; neither action consumes AI quota. Later board changes make it
  stale again. Conflicts preserve drafts; restoring the original clears manual
  confirmation and restores the original freshness check.

- AI providers receive JSON with named fields: column positions are separate
  from actual card counts, and group relationships, vote counts and comment
  counts are explicit. Saved-summary freshness checks retain the existing
  canonical source format.

- Export menus offer an enabled-by-default “Include AI summary” checkbox when a
  current saved summary is available. Turning it off omits the summary from the
  selected PDF or Markdown report without deleting it.

- Board creation and series continuation use a compact, stable slot count and
  contextual hints for privacy modes and passwords. Russian labels consistently
  use the localized name for Blind mode.

- Action item forms use separate dialogs with standard discard confirmation.
  From the task list, closing an editor returns to that list for both current
  and earlier retrospectives. A card's creation shortcut opens only the form:
  cancelling returns to the board, and successful creation opens the task list.
  The shared refresh action sits beside the current-retrospective heading on
  the board and in MyBoards. Linked-card navigation on the board reuses search
  highlighting, stack expansion and scrolling. The previous-retrospective
  section is omitted when no unfinished items are available.

- The timer stays visible on the board and during presentations, using a clock
  with running/stopped markers. It shows `--:--` before starting or after a manual
  stop, and holds `0:00` for one minute after expiry before resetting the display.

- Modal dialogs use consistent dismissal and unsaved-change protection. Outside
  clicks no longer close them; board search remains dismissible outside.
  Confirmation dialogs offer explicit choices without a close icon.
  Series history uses a fixed heading, a separate series name and a full Refresh
  button near the top, with consistent phase and current-meeting badges.

- Slot and model-list refresh, loading current settings and data-read retries
  use consistent buttons with icons. An incompatible open board offers a compact
  page-reload button; ordinary connection recovery remains a separate action.

- Participants, retrospective controls and presentation sidebars use consistent,
  compact top and side heading spacing. The participant total remains on the
  list toggle without a duplicate count in the panel heading.

- Board controls use a compact layout on narrow screens, including card footers
  with vote, comment and group counts. Presentation controls remain interactive
  when switching between sidebars. Background refreshes keep phase and
  participant-role menus open when their state and permissions are unchanged.

## [0.12.0] — 2026-11-28

### Added

- Optional AI summaries, disabled by default: owner-confirmed generation from
  cards, groups, columns, vote counts and comment counts. Authorship, the
  participant roster, comment text and action items are not sent. Summaries
  follow the cards’ language and use limited Markdown headings, flat lists and
  bold text; internal object IDs are excluded from the requested output.

- OpenAI-compatible, Anthropic and Cloudflare Workers AI providers in a separate
  worker, with protected personal connection settings or the server route.
  Transport bounds request size and duration, validates addresses and TLS,
  supports global HTTP/HTTPS CONNECT and SOCKS5 proxies, and does not silently
  bypass a proxy or follow redirects. Cloudflare response formats are validated,
  including duplicate response fields; conflicting contents are rejected.

- Personal connections are saved before model selection. A searchable model
  catalog supports manual entry when unavailable; Cloudflare lists Text
  Generation models by name and marks paid-plan models with `($$$)`. Setting,
  replacing and confirmed immediate deletion of API keys are separate actions;
  changing Account ID or Endpoint requires replacing the saved key. Catalog
  requests do not generate summaries or consume the daily quota. Server
  connection details do not disclose internal paths or the administrator’s
  account ID.

- A PostgreSQL job queue with atomic per-owner daily reservations across all
  boards. `ai.summary.quotas.systemDailyLimit` defaults to 1 for the shared
  provider; personal connections are exempt. Cancellation before sending
  releases a reservation, while retries retain the original charge. Jobs have
  bounded retries and expiration independent of worker health; ambiguous
  delivery does not trigger an automatic resend. A pending job blocks reopening
  without blocking action items or access management, and a previous successful
  result remains until successful replacement.

- AI summary management from MyBoards: data-transfer confirmation, automatic job
  status updates, cancellation and regeneration. Compact status icons
  distinguish pending, ready and failed requests; an additional Any/Yes/No
  filter includes any saved summary, even stale ones, in counts and pagination.
  The viewer has a bounded scroll area, provider/model/date metadata and a
  warning when board changes exclude a stale result from exports. PDF and
  Markdown include only the saved current summary and never call a provider.

- Owners can edit a saved summary in a limited visual editor or Markdown source
  view without another generation or quota charge. The edited version is used in
  the viewer and current PDF/Markdown reports, with a manual-edit badge only in
  the dialog. Restoring the original requires confirmation; saving checks active
  jobs and concurrent edits.

- Owners can delete a saved AI summary after confirmation when no job is active.
  It disappears from the viewer and new reports; job history and consumed quota
  are retained. Worker container logs record attempt stages and safe response
  diagnostics without card text, summaries or secrets.

- Trash for ordinary boards: owner-only restoration and permanent deletion,
  configurable retention of 14 days by default, and a paginated list with
  restoration deadlines and confirmations. Its link appears directly below the
  board list on the left only when Trash is nonempty. Deleted boards and their
  action items are unavailable in normal lists and reads; restoration preserves
  data, permissions and series chronology without reusing old connections or
  commands. Guest boards are deleted without Trash.

- `app.basePath` supports hosting under a reverse proxy path such as `/retro`
  without a separate image build. The interface, API, Socket.IO, avatars and
  exports use the same prefix.

- Public guides in English and Russian use `_EN` and `_RU` filenames with
  matching links and language navigation; the root English README and changelog
  keep unsuffixed names.

- GNU AGPLv3 licensing (`AGPL-3.0-only`), including LICENSE and
  package/container metadata.

### Changed

- The action item dialog opened from MyBoards has one shared refresh button for
  the current retrospective and unfinished items from earlier meetings.

- Profile settings are grouped into Personalization and AI-features; the AI tab
  appears only when AI is enabled. Avatar controls and the language selector
  align with palette and time zone settings, and profile language selection
  shows both flag and name.

- A distinct OhMyRetro brand mark uses two speech bubbles and a simplified 16 px
  favicon for both themes. Icebreakers, empty columns and AI summaries have
  separate icons; series continuation and reopening actions also have distinct
  icons.

- Icebreakers contain 81 questions with matching Russian and English wording and
  stable codes.

- The final phase is labeled “Completed”; the board completion action uses
  “Finish” and a finish flag. The report menu is labeled “Export”, and board
  context menu actions consistently use icons.

- Moderators can finish retrospectives manually as well as by timer; only owners
  can reopen them. Completed boards are read-only for cards and columns,
  including moving and grouping. Action items, access management and board
  deletion retain their existing permissions.

### Fixed

- The next-retrospective button remains visible during background refreshes
  after phase changes; navigation and access checks stay bound to the current
  board.

- The board management sidebar opens and closes smoothly in the standard board
  view.

- Origin, session and rate-limit checks handle API path case consistently with
  the router, closing the `/API/` bypass. Requests containing a full URL instead
  of a normal path are rejected before handling.

### For developers

- Removed unused server-rendered localization middleware and helper methods,
  including the duplicate root-module translation service registration. Shared
  dictionaries and icebreaker selection remain in use.

- Source-level development overrides are centralized in
  `src/development/flags.ts`: the action item due-date lower bound and the
  shared AI provider’s daily quota. They cannot be controlled through env, YAML
  or the interface; a job retains its chosen quota policy when workers restart.

## [0.11.1] — 2026-11-25

### Added

- Personal profile palettes stored in the account: “Warm Linen”, “Blue
  Porcelain”, “Silver and Saffron”, “Rosewood”, soft green “Sage” and lilac
  “Lavender”. Main colors appear in the selector; the layout and separate
  light/dark switch are preserved.

- Personal time zone: device-following “Auto” by default, the application zone
  or an explicit searchable selection. Interface dates, calendar search and
  PDF/Markdown use the personal zone; the shared overdue day remains in the
  application zone. Settings are user-isolated and protected from stale saves
  from another device.

### Fixed

- When setting or changing an action item due date, the server and calendar
  reject dates before today in the application zone. An unchanged overdue date
  still permits editing other fields and status; the source-only development
  bypass is unavailable through application settings.

## [0.11.0] — 2026-11-25

### Added

- Unified YAML configuration in a read-only `/config` directory, with strict
  validation before migrations and startup and separate database, authentication
  and limit settings. LDAP and PostgreSQL TLS support CA files from `certs/`,
  and PostgreSQL validates `database.host` against certificate SANs for DNS
  names and IP addresses. Settings and certificates take effect on restart
  without rebuilding the image.

- Application-wide time zone for interface and report dates, calendar board
  search and the shared overdue day; absolute timestamps remain stored in UTC.

- Local text search across visible cards and stacks: a button beside sorting, a
  popover list and navigation to a match without filtering the board. Selecting
  a result dims other cards until a click restores the view; scrolling includes
  card edges and stack layers. Search preserves editors and drafts and respects
  Blind mode and anonymity; comments and authors are not searched.

- PDF and Markdown headers list recorded participants, including owners and
  moderators, independently of anonymity and author-label options. Older
  participation records carry a note that the roster may be incomplete.

### Changed

- Report dates use `YYYY-MM-DD HH:mm` with the time zone; “Snapshot” is labeled
  “Report generated”.

### Fixed

- Repeated builds and local NestJS runs retain `dist/main.js` despite
  incremental compiler caching.

- Action item action links match status field height on desktop. MyBoards role
  and phase badges share border and text contrast, and action item counter
  highlights have horizontal padding.

- Absolute dates are stored and transmitted unambiguously in UTC regardless of
  PostgreSQL or container zones, including reports, board and series dates,
  calendar search boundaries and guest expiry. Action item due dates remain
  calendar dates.

- Refreshing icebreakers is acknowledged without a false action-result error;
  lost replies still trigger state verification.

## [0.10.0] — 2026-11-24

### Added

- GitHub Actions release workflow: checks before building and publishing a
  `linux/amd64` image to GHCR for a version tag; pushes to the main branch do
  not publish. Includes version-controlled browser-check configuration and a
  complete migration check runner.

- Repository team and design instructions; installation-specific context remains
  in private documentation.

- Anonymous boards with an immutable creation setting and server-side
  anonymization of cards, comments and editor status for every role. Own-card
  permissions, moderation, locks and drafts are preserved. Cards show “You” or
  “Anonymous” without a profile avatar; votes expose counts and the current
  user’s selection, not voter identities. Export author controls are unavailable
  for anonymous boards.

- Series continuation prepopulates anonymity from the previous board, with a
  choice before creation. Source-board anonymity also applies to action item
  source cards and reports; presentation reactions have no sender identity,
  while raised hands and explicitly assigned action item owners remain visible.

### Changed

- MyBoards cards use compact, equal-height phase and role badges and one
  metadata row. The series name is left-aligned below the board name; mask and
  lock icons are 20×20 px. Desktop cards align and limit names to two lines with
  full-name tooltips on hover or focus; mobile cards follow content height and
  show complete names.

- The displayed readonly role is named “Observer”; permissions and its internal
  value are unchanged.

- Retrospective control explanations use tooltip icons available on hover, focus
  and click. Dividers and heading spacing are consistent; inputs and selectors
  share a compact height with square timer and vote-limit buttons. Sorting and
  filters have distinct icons, and presentation side panels close through their
  top buttons.

- Presentation retains the back link, board name and phase row, with the mode
  title above the card on narrow screens. The participants button counts the
  full roster; raised hands appear first in queue order with an icon, without
  numbering or group headings. The divider appears only between nonempty groups,
  preserving shared control-row and side-panel heights.

### Fixed

- Revoking permission to edit another person’s card returns keyboard focus to
  that card after closing the editor; an allowed own-card edit retains focus and
  its draft.

## [0.9.0] — 2026-11-23

### Added

- Blind mode for ideas and votes: two independent database-backed visual-hiding
  modes with normal data synchronization, without confidentiality or anonymity
  guarantees. Facilitators can reveal data manually; hiding can be enabled in
  any phase only while the relevant cards or votes do not exist. Deleting the
  last card or removing the last vote restores that option. Returning to
  preparation preserves and applies both modes; advancing to voting reveals
  ideas, advancing to discussion or closing reveals both, and returning from
  voting to idea collection does not reveal votes.

- A themed switch, off by default, enables both modes when creating a board or
  continuing a series. A phase-adjacent badge and a single screen-bounded
  tooltip explain active hiding; shared control hints describe automatic
  revealing and re-hiding conditions. Phase transitions are smooth, and
  revealing ideas keeps an own-card editor visible by expanding its stack.

### Fixed

- Background series continuation checks do not shift retrospective controls.

- A single client favicon is used instead of the duplicate asset in `static`.

## [0.8.0] — 2026-11-23

### Added

- Synchronized presentation of a manually selected card or stack during
  discussion, with an enlarged centered card capped at 75% of screen height.
  Stacks and parent comments open automatically; child comments are individually
  readable without new replies. Long content scrolls above a fixed comment form,
  other users’ messages preserve the reading position, and a local button opens
  new comments. Ending presentation returns users to their previous board view.

- The facilitator’s Presentation panel supports manual card switching, stack
  text search, grouping by column, local sorting and shared shown-card markers,
  with the end-presentation action above search. The phase timer remains
  visible; the card list opens automatically on promotion to moderator.
  Participants and role management are on the left; cards and normal settings
  share a smoothly switching right-hand area without moving the presented card.

- Quick reactions for all participants, including observers: like, dislike,
  heart, anger, celebration, applause and thinking, using vector icons.
  Rate-limited animations spread across the workspace above the comment form,
  with 12 particles per reaction and a total cap of 60. The effects toggle shows
  its state; reduced motion uses static reactions that do not cover input.

- A “Request a turn” queue available to observers, retained when switching
  cards; facilitators can lower another person’s hand. Presentation, reactions
  and hands are runtime-only and do not resume after an application restart.

- Server guards protect the presented family from deletion, moving and
  regrouping, including indirect changes. The last facilitator has 15 seconds to
  reconnect; phase changes or confirmed loss of authority end presentation.
  Controls retain keyboard focus, Escape handling and destructive-action
  confirmations.

### Changed

- Card editing is prohibited throughout discussion. Unfinished text may remain
  read-only in the current editor without renewing a lease or sending
  automatically when permissions return.

- Narrow cards expose linked action items and their count in the “⋯” menu beside
  the visible stack expansion control; wide cards retain a separate action item
  button. Long counts can wrap controls without losing access. Side panels share
  the available height, and columns have more room without the bottom
  drag-and-drop hint.

- Tabs using the previous client protocol receive a clear refresh prompt before
  connecting, preserving the account.

### Fixed

- The phase menu fits the sidebar without jump-scrolling on focus. Escape closes
  an open menu and returns focus to its button; when the menu is closed, Escape
  closes the control panel.

## [0.7.0] — 2026-11-20

### Added

- Named series for nonguest retrospectives: “Continue series” creates the next
  meeting with the owner and moderators inherited and an optional new password,
  like normal board creation. If a continuation exists, MyBoards hides creation
  and the board links to the next permitted meeting. History uses a dated
  timeline with the current meeting marked, the series name as the dialog title
  and refresh below the list.

- Deleting an intermediate meeting preserves the live series chain and deletes
  that board’s action items. A new branch is available only after the whole
  previous live branch is deleted; continuation checks complete before the board
  menu opens.

- The action item dialog groups unfinished commitments from all earlier
  accessible meetings by their source board, without copying items or granting
  access. Current and inherited tasks share one smooth accordion with only one
  expanded item and unsaved-input protection. Status, assignee and due date stay
  in the row; source-card text appears in a labeled block. Section actions,
  theme-filled table headings and inset source-meeting headings provide a
  consistent layout.

- MyBoards search by name and filters by role, phase, series and creation-date
  range, alongside existing action item filters. Filter names and icons appear
  inside the controls with accessible field names; Role and Phase default to
  Any, and phases have no separate Open option. Additional filters expand above
  the list, selected criteria can be cleared individually and mobile filters
  open with a button.

- A shared themed calendar for action item due dates and a single popover
  calendar for board creation-date ranges, with keyboard navigation, both
  themes, Russian/English localization and years 2000–2199. The range uses UTC,
  does not shift the board list and provides Reset, Cancel and Apply actions
  with an instruction below the calendar.

### Changed

- My action items separates overdue tasks, always available with their own
  pagination, from the Tasks section, which defaults to unfinished items and has
  its own status filter, sorting and pagination. Rows show the retrospective
  name and expand like the board dialog; overdue dates and the full-height red
  left marker remain visible in rows and expanded details. Filters use matching
  widths and left-aligned labels.

- Owner and participant boards share one MyBoards list with 12 items per page,
  navigation to any page and creation-date sorting in both directions. Cards
  show the current role and consistently positioned participant count, card
  count, short UTC date and action item counter; counter space is retained when
  no tasks exist. Search and filter controls share a height; a compact capacity
  row and one refresh button preserve selected pages.

- Mobile boards group action items and series actions in the context menu while
  keeping export, sorting and facilitator controls directly accessible. The
  desktop toolbar keeps its existing arrangement.

- Russian Action Items terminology is unified as “Задачи” across navigation,
  forms, filters, notifications and reports; English retains Action item /
  Action items. Login and personal-page slogans are localized, and MyBoards and
  My action items share header structure and title positioning on desktop and
  mobile.

### Fixed

- MyBoards export menus remain available after idle time, refreshing the list
  and returning to the tab, without a page reload. Stale requests are canceled
  while session and permission checks remain enforced.

## [0.6.0] — 2026-11-18

### Added

- Action Items on nonguest boards: creation manually or from a card, assignees,
  calendar due dates and statuses. They survive meeting completion and removal
  of the source card without converting the original idea. New calendar dates
  are today in UTC or later, and unchanged overdue dates can remain when other
  fields are edited.

- Board action item list and editor with aligned status, assignee and due-date
  columns, shared Dropdown controls and a smooth, collapsible accordion that
  retains expansion during status updates. Cards show a linked-item marker
  beside the menu, and source text is available in task details. Unfinished
  overdue dates use bold accent text and remain on one line.

- My action items page with status/overdue filters and sorting by retrospective
  date or due date. MyBoards cards have a compact done/total counter excluding
  canceled items and filters for any or unfinished action items. The dialog
  opens without joining the board and supports viewing, facilitator editing and
  permitted status changes; creation remains on the board. Access-denied items
  cannot reappear from a delayed response, and Dropdown forms preserve Escape
  handling and focus return.

- Facilitators can delete action items after confirmation; canceled items are
  automatically cleaned after seven continuous days in that status. Board
  deletion requires explicit confirmation of task counts, renewed if board data
  changes. Complete PDF and Markdown reports include an Action Items section.

### Changed

- MyBoards shows eight boards per group with matching pagination, consistent
  card footer and metadata heights and aligned author-row spacing; task counters
  do not shift existing fields. MyBoards and My action items navigation entries
  sit together.

- Grouping consolidates unique votes from the whole resulting stack on its
  parent, clears child votes and refunds duplicates to personal vote budgets.
  Ungrouping leaves votes on the former parent. Owners and moderators can move,
  group and ungroup in every phase; participants can manage only their own
  source card during idea collection, including moving a stack they parent.

- A shared user-board relation combines roles, admission and participation for
  board lists and export. Regular participants qualify through presence in idea
  collection, voting or discussion, not preparation or completion alone;
  facilitator appointment also qualifies and survives demotion. Existing
  admissions are retained, while participation does not independently grant
  access to protected boards.

- Markdown reports use column sections like PDF, preserving card/child/comment
  order and complete text. Ordinary punctuation stays readable without HTML
  entities, and long paragraphs wrap at word boundaries for reading without
  rendering.

## [0.5.1] — 2026-11-17

### Added

- Complete export of a finished retrospective to PDF and Markdown through a shared
  menu on the board and on retrospective cards in MyBoards.
  Reports preserve columns, card groups, comments and vote counts;
  author labels can be disabled.
- Server-side participation tracking for export: a permitted admission before meeting
  completion or appointment as owner or moderator. Current access is checked
  again before delivering the file.
- Reports are generated without server storage or external services, with resource
  limits and the ability to cancel a download.

## [0.5.0] — 2026-11-17

### Added

- One user connection per board: joining again replaces the previous connection
  and returns the old tab to MyBoards. Other boards and sessions on other
  devices are preserved. The old tab’s notice names the board, clears after
  refresh and does not let a passive tab reclaim it after a user switch.

- Configurable `MAX_CONCURRENT_BOARDS` and `MAX_USERS_PER_BOARD` limits: 30
  active boards and 50 connections per board by default. Creating and storing
  boards do not consume capacity; a short reconnect reservation counts toward
  it. Connection reservations and deferred timers are cleared on application
  shutdown.

- Capacity overview in MyBoards and the creation form: manual refresh,
  stale-data indication and clear messages when capacity is full.

- Shared API and form validation, clear error codes and a diagnostic identifier.
  Internal fields are excluded from public board data. Fractional timer and
  vote-limit values are rejected, only explicit zero enables unlimited voting,
  and card creation/editing share a text limit without discarding permitted
  unsaved input.

### Changed

- When the last participants leave and reconnect reservations expire, the timer
  stops without changing phase. A confirmed explicit departure frees capacity
  immediately; a connection loss retains the reservation for 8 seconds.

- Board state is reused during synchronization to reduce repeated database
  queries. Access permissions, presence and edit locks are checked separately
  for each participant.

- Avatar presence and version are stored in PostgreSQL: normal board
  synchronization does not inspect avatar files. Uploading an avatar updates it
  for participants.

- New board passwords are limited to 72 UTF-8 bytes and preserve meaningful
  whitespace. Access to existing boards with previous passwords, including long
  ones, is preserved.

- README combines the product description, main features and guide links. Added
  operation, development and hardware-selection instructions; configuration
  examples use neutral placeholders.

### Fixed

- Reconnection and rate limiting no longer cause endless resynchronization
  attempts. The open editor, edit lock and drafts are preserved; manual retry is
  available when needed.

- Delayed responses do not trigger an unnecessary full synchronization of an
  already updated board; missed changes are still recovered.

- Session revocation and logout reject requests already waiting for processing.

- UUIDs with different letter case do not create separate connections, drafts or
  locks for the same card.

- Fixed vote, comment and child-card counts when fetching related data together;
  independent relations no longer multiply the results.

## [0.4.0] — 2026-11-14

### Added

- Board stream with atomic change batches, subscription revisions and background
  state reconciliation to recover missed events. Admission and recovery use a
  consistent snapshot/stream boundary; quiet synchronization preserves an
  allowed edit, its editId and unsaved text.

- History of acknowledged HTTP/WS commands with bounded retention, immutable
  identifiers and current-access validation on replay.

- Explicit board last-activity timestamps to account for successful changes
  during automatic closing; guest board expiry remains absolute.

- Server-side session tracking and revocation of a selected session while
  preserving other devices; existing JWT migration preserves their identity and
  original expiry.

- One-time OAuth attempts bound to the browser and an allowed return address.

- Shared Origin and trusted-proxy policy and bounded HTTP/WS budgets.

### Changed

- Voting specifies the desired vote state, so replaying a command no longer
  toggles it back.

- Updated TypeScript from 5.9.3 to 6.0.3, ts-jest to 29.4.15, and
  typescript-eslint to 8.72.2 with TypeScript 6 support.

- Compiler configuration explicitly retains previous strictness and global Node,
  Multer and Jest types; the server build still outputs `dist/main.js`, and
  tests use a separate `tsconfig.spec.json`.

- Typed SQL results, HTTP/WS contracts and test fixtures; resolved accumulated
  lint issues without weakening validation rules.

- Client authentication tracks session replacement, including a new login by the
  same user; late responses and logout from the previous session do not affect
  the new one.

- Production requires an HTTPS reverse proxy; public origins and trusted proxies
  use ENV settings until the move to file configuration.

- The Compose example stores uploaded avatars in a separate directory on the
  server, outside the repository.

### Fixed

- Switching boards and logging out clears previous rooms, leases and presence
  while preserving independent connections from other tabs.

- A late successful response no longer erases card or comment text changed by
  the user after sending.

- The first concurrent login for an external identity uses an atomic upsert;
  existing collisions stop migration without automatically merging data.

- Avatar upload checks access before multipart processing, bounds size and
  decoding, atomically replaces the PNG and uses a content version to refresh
  the cache.

## [0.3.0] — 2026-11-13

### Added

- A `schema_migrations` journal with SHA-256 hashes of SQL files, a shared
  advisory run lock and atomic recording of SQL together with its version.
  Startup runs only new migrations; a missing or modified applied file,
  incompatible history or transaction-control commands within SQL stop the run
  before any new changes.

- Explicit `migrate:preflight` and `migrate:baseline` commands for a verified
  transition of the current `001–004` schema without rerunning historical
  changes.

- Health API: `/api/health/live` and PostgreSQL-checking `/api/health/ready`,
  with minimal 200/503 responses and no connection details.

- Added integrity constraints for authorship, card parentage and timer duration.
  Migration stops on invalid data without automatically repairing or deleting
  content.

### Changed

- Production containers have 20 seconds to shut down: a shared seven-second
  PostgreSQL drain is complemented by HTTP connection shutdown. Shutdown ends
  the pool once; held clients are released by a shared deadline, and late
  release of a forcibly closed client is safe.

- The interface follows the approved “Contour” direction: a warm beige palette
  in light and dark themes, crisp card and control shapes, and a compact header,
  spacing and card footer. The header fits 320 px screens, and expanded comments
  without an input, including grouped children, have compact bottom spacing.

- Avatars and small green/gray presence indicators are preserved; column
  background tints are stronger while retaining selected colors.

- Existing retrospective controls are split into “Meeting flow” and “Voting”
  sections with Russian and English headings.

- External Google Fonts loading is replaced by a system sans-serif stack.

- Input focus styling is more compact: a 2 px outline with a 1 px offset.

- Card attribution has no top border and a slight 4 px radius; its fill uses
  theme colors and matches button highlights, and avatars and menus have
  internal padding.

- Reducing the vote limit preserves votes already cast; new votes are allowed
  only after freeing capacity under the current limit.

### Fixed

- Replaced deprecated `baseUrl` with explicit `paths` for `src/*` imports so
  configuration does not trigger warnings in newer TypeScript versions in the
  IDE.

- Idle PostgreSQL connection errors are handled by the pool owner; connection
  acquisition, SQL and network response waits are bounded. A client is discarded
  after a read timeout, and database recovery is possible in the same
  application process.

- Closing a modal with its internal button no longer accesses an already cleared
  dialog reference during click bubbling. Escape and backdrop closing, action
  confirmation/cancellation and focus return are preserved.

- Voting for a card no longer changes the availability or opacity of
  retrospective control buttons. Management actions chosen while a like is
  pending run sequentially afterward; repeated clicks are protected.

- Board, column and owner creation share one transaction: an SQL error does not
  leave a partially created board.

- Parent deletion with child release, stack moves and grouping are atomic;
  resulting data and events match the committed operation. A write error does
  not leave a partially modified stack.

- Concurrent voting checks the current limit after acquiring the board lock;
  parallel requests cannot bypass the new-vote budget.

- Permissions, phase and authorship are checked in the write transaction; WS
  commands, manual closing/reopening/deletion, role changes on password
  admission, the timer and background cleanup use a consistent operation order.

- Demoting a moderator to participant preserves a permitted edit of their own
  card with the same identifier and remaining lease time; an edit to another
  person's card is canceled.

- Mutation events are published after commit; saving a card sends the new text
  before clearing its editing indicator.

## [0.2.0]

Snapshot of all existing capabilities at the latest GitHub commit when this changelog
was created: [`d7e9040`](https://github.com/flanteq/ohmyretro/commit/d7e9040c6570663653f08cd6cb279b3854da2bcc),
from November 12, 2026. This list describes the state of the project, rather than
only that commit's diff.

### Access and profile

- Sign in as a named guest, through LDAP, Google or GitHub when the respective
  provider is configured; sign out of the current session.
- Profile showing name, account type and avatar.
- Avatar upload, scaling, cropping and deletion for registered
  accounts; initials as a fallback when no image is available.
- Russian and English interfaces with language switching; light and dark themes
  with the choice saved in the browser.

### Boards and running retrospectives

- Board creation with a name, 2–5 configurable columns and seven color
  presets; open link access or password protection.
- Scrum, Start/Stop/Continue, Mad/Sad/Glad, 4L, Sailboat and Lean Coffee templates,
  with the option to change names and selected columns before creation.
- Guest boards with a seven-day lifetime and background cleanup;
  registered users' boards have no guest expiry.
- MyBoards: separate lists of created boards and boards the user participated in,
  pagination, state and access-type indicators.
- Owner, moderator, participant and readonly roles; role management according to
  authority, with server-side action checks for role, authorship and phase.
- Preparation, Idea collection, Voting, Discussion and Completed phases;
  manual transitions, closing and reopening by the owner.
- Server timer with start, stop and automatic phase transitions through
  brainstorm → voting → discussion → closed. Deadlines are stored in the database
  and processed after a restart; the next phase's timer does not start automatically.
- Icebreaker questions and facilitator refresh, only during preparation.
- Background closing of inactive boards; owner board deletion with confirmation.

### Cards, groups and discussion

- Card creation, editing and deletion according to current phase and role rules;
  multiline text, author display and expansion of long cards.
- Editing with server leases, busy-card indicators for other participants,
  saving/cancellation and keyboard shortcuts.
- Moving between columns, grouping and ungrouping through drag-and-drop
  and menus; distinct move and merge hints.
- Stacks with parent and child cards, independent expansion of groups,
  cards and comments; height and position animations.
- Comments with authors and permission-based deletion; new comments on
  grouped child cards are prohibited.
- Adding and removing votes during voting, a facilitator-configurable limit,
  counters and remaining votes in the interface.
- Sorting cards by time, votes and comments with the choice retained.
- Card and comment drafts in the browser, isolated by user
  and board/object; cleared after successful server acknowledgement.

### Collaboration and interface

- Board updates through Socket.IO: cards, groups, comments, votes,
  roles, phases and timer; reconnection loads a state snapshot.
- Participant list with avatars, roles and online/offline indicators;
  avatar updates for connected participants.
- Collapsible participant and control panels, scrolling inside columns and
  bottom-fixed input forms; narrow-screen support.
- Menus with keyboard navigation, visible focus, destructive-action confirmations,
  notifications and connection loss/recovery messages.
- Smooth expansion and collapse of cards, groups, comments and panels;
  support for system reduced-motion preferences.

### Platform and checks

- Vue 3/Vite, NestJS, PostgreSQL and Socket.IO; SPA, REST and WebSocket are served
  by one application process.
- Docker client and server build, SQL migrations at startup,
  and separate persistent storage for uploaded avatars.
- Automated server and client tests and browser scenarios for collaboration,
  timers, editing, grouping and animations.
