# OhMyRetro

[Русский](README_RU.md) | **English**

**OhMyRetro is a self-hosted service for team retrospectives.** Participants
collect ideas on a shared board, vote, and discuss the results while a
facilitator guides the meeting. The application and its data run on your server.

## Features

- **Real-time collaboration.** Cards, votes, comments, and participant presence
  update for the whole team. After a connection drops, the client recovers the
  current board state.
- **Meeting phases.** Preparation, idea collection, voting, discussion, and
  completion. Available actions depend on the phase and the user's role.
  Owners and moderators can finish a retrospective; only the owner can reopen it.
- **Flexible boards.** Templates, configurable columns and colors, card movement,
  and related ideas combined into expandable stacks. Facilitators can move,
  group, and ungroup cards until the retrospective finishes. Cards and columns
  then become read-only; reopen the board to change them. Action items, access
  management, and board deletion remain available under their usual permissions.
  Regular participants manage their own cards during idea collection; the author
  of a parent card can move its entire stack, including other people's children.
- **Voting and discussion.** Configurable vote limits and card comments help the
  team select and explore important questions. Grouping collects votes on the
  parent: one vote per user per stack, with duplicates returned to the user's
  allowance. Ungrouping leaves the votes on the former parent.
- **Board search.** Search visible card and stack text and jump to a match while
  the columns and other cards stay in place.
- **Presentation during discussion.** A facilitator selects a card or stack;
  everyone sees it enlarged in the center and can comment on the parent card.
  A searchable presentation panel changes the target without ending the show.
  Participants can send reactions and raise their hands. Ending presentation
  restores each person's board view. The presented stack is protected against
  changes; other cards retain their usual permissions.
- **Hidden ideas and voting.** Independent modes let people develop their own
  ideas and assessments before seeing others. Facilitators can reveal the data
  manually. Hiding can be enabled again in any phase when there are no cards,
  for ideas, or no votes, for voting. Removing the last corresponding data makes
  that option available again.
- **Anonymous boards.** Card and comment authors and current editors are hidden
  from other participants, including owners and moderators. Authors still have
  access to their own cards, and facilitator permissions are preserved. This
  mode is chosen at creation and cannot be changed later; reports omit authors.
- **Meeting reports.** Complete PDF or Markdown reports with cards, stacks,
  comments, and vote counts. Author attribution is optional.
- **AI summaries on request.** The owner of a completed non-guest board can
  request a summary from the server's or their own AI provider. A saved, current
  result is available to participants with read access and included in reports.
  The feature is optional, disabled by default, and requires explicit consent
  before sending data.
- **Action items after the meeting.** Create commitments from cards or manually,
  assign people, set deadlines and statuses, view personal assignments, and
  filter boards by unfinished action items. Commitments outlive the meeting.
- **Meeting series.** Continue a completed retrospective with its facilitators,
  meeting history, and unfinished action items from the entire previous chain.
  My boards supports search and filters for creation date, phase, series, action
  items, and current role. All boards share one list; each card shows your role.
- **Editing without conflicts.** Other participants see when a card is being
  edited. Drafts of new cards and comments are isolated by user and saved in
  the browser.
- **Facilitator tools.** Phase controls, a timer, owner, moderator and participant
  roles, and icebreaker questions during preparation.
- **Sign-in options.** Guest profiles, LDAP, Google, and GitHub. Administrators
  choose which providers are available. Profiles include avatar upload, a
  personal palette, and a time zone.
- **Access control.** Password-protected boards, server-side permission checks,
  and session revocation. Opening the same board again replaces that user's
  previous connection while preserving connections to other boards.
- **Board trash.** Deleted ordinary boards can be restored by their owner
  within a configurable retention period, 14 days by default. Their position
  in a meeting series is preserved.
- **A comfortable workspace.** Collapsible sidebars, independently scrolling
  columns, smooth card and stack expansion, light and dark themes, Russian and
  English, and layouts for smaller screens.

## Hosting and capacity

One application process serves the interface, API, and collaborative features.
PostgreSQL stores the data; uploaded avatars use a separate directory.
Production requires an HTTPS reverse proxy. No separate frontend server is needed.

Enabling AI features adds a worker container using the same image. All other
features work without it.

Synthetic tests confirmed comfortable operation with **1,000 concurrent
participants: 20 boards with 50 people each**, on the hardware described in the
documentation. Defaults are 20 active boards and 50 connections per board;
administrators can adjust them to match their installation's resources.
See [hardware requirements](docs/hardware-requirements_EN.md) for server sizing
and the limits of these estimates.

## Documentation

- [Installation and operation](docs/deployment_EN.md): Docker Compose,
  configuration, HTTPS, storage, upgrades, migrations, and startup checks.
- [Backup and restore](docs/backup_EN.md): installation archives, recovery and transfers.
- [Hardware requirements](docs/hardware-requirements_EN.md): verified capacity
  and approximate server specifications.
- [Development and testing](docs/development_EN.md): running from source,
  builds, project structure, and isolated checks.
- [Report export](docs/export_EN.md): formats, download permissions, and limits.
- [AI summaries](docs/ai-summary_EN.md): settings, consent, quota, generation
  status, and saved summaries.
- [Personal settings](docs/profile_EN.md): palettes and automatic or explicit
  time zones.
- [Board search](docs/board-search_EN.md): visible cards, stacks, and navigation.
- [Card presentation](docs/presentation_EN.md): shared presentation, comments,
  and returning to the board.
- [Hidden modes](docs/hidden-modes_EN.md): personal ideas and votes, controls,
  and revealing data.
- [Anonymous boards](docs/anonymous-boards_EN.md): authorship protection,
  editing, and reports.
- [Participation and access](docs/participation_EN.md): board list membership,
  facilitator roles, and report permissions.
- [Action items](docs/action-items_EN.md): creation, assignments, statuses,
  and work after a retrospective.
- [Retrospective series](docs/series_EN.md): continuing meetings, history,
  previous action items, and board search.
- [Board trash](docs/trash_EN.md): restoration, permanent deletion, and retention.
- [Releasing](docs/releasing_EN.md): checks and publishing images to GHCR by tag.
- [Changelog](CHANGELOG.md): released versions and the current `unreleased` work.
- [Third-party notices](THIRD_PARTY_NOTICES.md): licenses for the calendar,
  AI transport, and their pinned dependencies.
- [Configuration schema](docs/configuration_EN.md),
  [example YAML](example.config.yml), and [Docker Compose](docker-compose.example.yml).

Documentation on the main branch describes that branch's current state.
Before upgrading, use the instructions for your chosen version: `unreleased`
features may not yet be available in the latest published release.

## Technology

Vue 3 and Vite on the client; NestJS, TypeScript, and Socket.IO on the server;
PostgreSQL 16 for storage. The interface uses custom CSS and Lucide SVG icons.
See the [developer guide](docs/development_EN.md) for local setup.

## License

OhMyRetro is licensed under the **GNU Affero General Public License,
version 3** (`AGPL-3.0-only`). See [LICENSE](LICENSE) for the full text.

Third-party components retain their own licenses. Their
[notices](THIRD_PARTY_NOTICES.md) and the [font license](assets/report-fonts/OFL.txt)
are provided separately.
