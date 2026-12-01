# Action items after a retrospective

[Русский](action-items_RU.md) | **English**

An action item is a separate commitment with a title, description, assignee,
due date, and status. It remains available after the meeting. An ordinary card
in the Next steps column does not become an action item automatically.

## Creation

Owners and moderators create action items during discussion or after the
retrospective finishes. There are two ways:

- Choose “Make an action item” from a card's menu. The card, its votes, comments,
  and position in a stack remain unchanged. A child card can also be the source.
- Open Action items in the toolbar and create an item manually, without a card.

Every action item belongs to a board. Creation is prohibited on guest boards,
regardless of the account used by the facilitator.

A title is required. Description, assignee, and due date are optional. A card
can have several action items. A compact counter icon in the author bar next
to the card menu opens its linked item or a list of linked items. This also
works for child cards.

Editing the source card does not change the text of an existing commitment.
Deleting the card preserves the action item without its link.

## Assignees and statuses

Facilitators select an assignee from known board participants who currently
have access. The person may be offline. Assignment alone does not unlock a
protected board or grant report download rights. The idea's author is not
assigned automatically.

Statuses:

- Open: created, but work has not started.
- In progress: the assignee has started work.
- Done: the commitment has been fulfilled.
- Cancelled: a facilitator has withdrawn the commitment.

Facilitators change statuses in any phase. An assignee with board access,
including an observer, can select the first three statuses. Cancellation and
returning from Cancelled are restricted to owners and moderators. Updating
status after a meeting does not reopen the retrospective.

Owners and moderators edit titles, descriptions, assignees, and due dates
during discussion and after completion. In those phases they can also delete
an action item after explicit confirmation.

From the task list, creating or editing an action item opens a separate dialog
above the list, for both current and earlier retrospectives. Saving, cancelling,
the close icon or Escape returns to the list.

A card's context menu opens only the creation form. Cancelling, the close icon
or Escape returns to the board. Successful creation opens the task list with
the new item expanded. A save error or unknown request outcome keeps the form
open for recovery.

Unsaved changes require a separate confirmation; Escape in that confirmation
declines it and keeps the editor open. Clicking outside either dialog does not
close it.

## Due dates

A due date is an optional calendar date without a time. Use the shared themed
calendar to select a date from 2000 through 2199 or clear it. Opening or
cancelling the calendar leaves the saved date unchanged, including older dates
outside the calendar's range. When assigning or changing a due date, it cannot
be earlier than today in the application time zone. Both the calendar and the
server enforce this rule. Editing other fields or changing status does not
require replacing an existing overdue date.

Open and In progress items become overdue according to the calendar day in the
application time zone. Cancellation or completion removes the overdue marker.
Overdue status does not delete anything or change the item's status automatically.
The overdue date uses bold text and an accent color in the row, including while
that item is expanded.

## Where to find action items

On the board, the Action items button opens a list over the columns without
reducing the main workspace. The shared refresh button sits beside the current
items heading, including when refreshing unfinished items from earlier retros.

A linked-card action for the current board closes the task dialog and navigates
to the card, expanding its stack if necessary. It uses the same highlighting as
board search: unrelated cards are dimmed, and the next click restores the usual
board appearance.

Clicking an expanded item's heading again collapses it. Only one item can be expanded in the entire dialog, including items from
previous retrospectives. When switching, the previous item smoothly collapses
before the next expands; unsaved input requires confirmation first.

Boards you participated in are determined by
[confirmed participation](participation_EN.md), rather than only cards or votes.
Being assigned an action item does not establish that participation.

On My boards, retrospectives with action items show an icon and a
“done / total” counter. It opens an action item dialog directly on that page.
Owners and moderators can edit fields during discussion and after completion,
and change statuses. Assignees can change the statuses allowed to them.
Other participants with access can view items. Creating new items is available
only on the board itself, not in this dialog.

Viewing or editing through this dialog does not connect you to the board,
occupy its active slot, or confirm attendance. My boards filters select boards
with any action items or only unfinished ones. A counter such as 3/3 means all
three counted items are done. Cancelled items are excluded from the counter,
but remain available in the list until deleted.

My action items lists assignments to the current account from accessible
boards. Open an item here and update its status. Viewing the list does not
connect you to every board or occupy their active slots. Accounts with the
same display name are not merged.

The personal list has Overdue and Action items sections, each with 20 records
per page. Overdue items appear first, ordered by due date, with a red left
border. Filters and pagination in the lower section do not hide overdue items.
The upper section is hidden when empty. Items due today, completed items, and
cancelled items are not overdue.

The status filter affects only the Action items section. It defaults to
unfinished items: Open and In progress. Select a single status or all statuses.
This section can be sorted by retrospective date, newest first, or by due date,
nearest first; items without a due date go last in due-date sorting. Conditions
apply to the entire accessible set before pagination. The retrospective name
shares the row with status and due date; on narrow screens these details wrap
below the title.

Expanding an item shows its linked card's text as loaded from the source.
A deleted source is not restored. Clicking the expanded heading again collapses
it. Only one item can be open across both sections. Switching smoothly
collapses the previous one before expanding the next.

The personal list and My boards dialog refresh on opening, returning to the tab,
reconnection, manual refresh, and your own changes. Other participants' updates
may not appear instantly. The server checks permissions on every request.
When a lost assignment or lost access is detected, the item disappears from
the personal list.

## Conflicts and unsaved input

If another participant has changed the same item, ordinary saving is blocked.
Load the latest data or explicitly apply your edits to the new version. You
must save separately after applying them. Other people's changes are never
overwritten automatically.

New input lives only in the open form's memory. Closing a changed form requires
confirmation. Reloading, signing out, or losing board access clears the input.
A temporary disconnection preserves it in the open form, but saving requires
reconnection and validation against the current data.

## Deleting action items

Owners and moderators can delete items during discussion and after completion.
The button is available in board details, the My boards dialog, and the personal
list when the user has facilitator permissions. Confirm the selected item
before deletion. If it changes meanwhile, refresh the data and confirm again.
The source card remains on the board.

Cancelled items are cleaned up automatically after seven uninterrupted days in
Cancelled status. Returning to another status stops the countdown; cancelling
again starts a new seven-day period. Editing the description or saving the
same status again does not extend it. Cleanup is periodic, so an item may
disappear slightly after the seven-day boundary.

On upgrade, existing cancelled items receive a full seven days from migration
to the new schema because their earlier cancellation time was not stored
reliably. Deleted items disappear from lists, counters, card links, and new
reports. Previously downloaded reports retain their content.

## Action items in a meeting series

In a [retrospective series](series_EN.md), the Action items dialog separates
current-meeting commitments from accessible unfinished items across the entire
previous chain. When no unfinished previous items are available, the entire
section is hidden. The shared refresh button remains available, so newly
available items can restore the section without reopening the dialog. Loading
errors are not hidden as an empty result.

Previous items are grouped by their source board. Only one
item can be expanded across the whole dialog, whether current or inherited.
Status, assignee, and due date appear in the row. If the source card is
available, its text appears under “Linked card”.

These are original records with their existing due dates, assignees, and
permissions; no copies are made. Done or Cancelled items leave the inherited
section. Moving the source board to Trash hides its action items until restoration;
permanent board deletion removes them.

## Board deletion and reports

Moving an ordinary board to [Trash](trash_EN.md) hides its action items, including
unfinished ones. Restoration makes them available again; permanent board
deletion removes them. Before deletion, the application shows their count and
requests confirmation. If the board changes after confirmation is displayed,
confirm deletion again. Guest boards are deleted permanently without Trash.

Full PDF and Markdown reports contain a separate action item section, including
items without a source card. Disabling card authors in a report does not hide
the explicitly assigned person responsible for the commitment.

If an action item changes while the report is being prepared, the download
may be cancelled. Requesting it again generates a fresh report.

[Report export](export_EN.md) · [Product overview](../README.md).
