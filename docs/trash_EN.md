# Board trash

[Русский](trash_RU.md) | **English**

Deleting an ordinary board moves it to Trash instead of immediately removing
its contents. Only the owner can view their trash, restore a board, or delete
it permanently. Guest sessions have no Trash entry; guest boards retain their
existing permanent-deletion and expiry rules.

## Moving a board to Trash

Delete a board through its usual menu and confirm the action. The board and
its action items disappear from normal lists, searches, reports, and inherited
action item sections. Nobody can open or join it while it is in Trash, including
the owner. Restore it first to view its content.

Previously downloaded reports are not affected.

## Restoring or permanently deleting

Open Trash using the link below the board list on My boards. The link appears
only when your trash is not empty. Each entry shows its deletion time and
restoration deadline. The list contains only boards you own and supports pagination.

- Restore requires confirmation. It brings back the board with its original
  cards, comments, votes, action items, password, roles, and meeting phase.
- Permanent deletion requires a separate confirmation. It removes the board's
  content and cannot be undone through Trash.

Restoration does not open the board automatically or occupy an active-board
slot. Open it normally when ready. The timer remains stopped and presentation
and AI generation do not restart. Previously open tabs and old editing sessions
do not resume automatically.

A cancelled action item's ordinary cleanup is paused while its board is in
Trash. After restoration, cleanup resumes using the original cancellation
time; an item already past its seven-day period may therefore be removed soon.

## Meeting series

Removing a meeting does not break its series. A trashed meeting and its action
items are hidden, while accessible earlier and later meetings remain available.
Restoring it puts it back into its original position.

For example, a series starts as A → B. Move B to Trash, then continue A to
create C: the visible history is A → C. Restoring B produces A → B → C, with C
still the latest meeting. Permanent deletion of B leaves the remaining series
connected; its deleted content cannot be restored.

## Retention

Boards are kept for **14 days by default**. Administrators can set
`boards.trashRetentionDays` in [configuration](configuration_EN.md#boards).
The deadline is fixed when the board is deleted. Changing the setting affects
future deletions, not entries already in Trash. Each day means 24 hours,
independent of the display time zone.

After the deadline, restoration is unavailable even if background cleanup has
not yet physically removed the board. Trash is a safeguard against accidental
deletion, not a substitute for database backups.

[Retrospective series](series_EN.md) · [Action items](action-items_EN.md) ·
[Product overview](../README.md).
