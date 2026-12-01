# Retrospective series

[Русский](series_RU.md) | **English**

A series connects successive meetings of one team. It has a name, history,
and unfinished action items from previous retrospectives. You can maintain
several independent series; identical names do not merge them automatically.

## Starting and continuing a series

The owner or a moderator of a completed non-guest board can choose “Continue
series”. On the first continuation, give the series a name: the previous board
becomes its beginning and the new board becomes the next meeting. Ordinary
board creation still creates a standalone retrospective.

Set the new meeting's name separately. Columns and colors come from the previous
board and can be changed before creation. The new meeting starts in preparation
with a stopped timer. Cards, votes, and comments stay on the previous board.

A password is optional, just as when creating an ordinary board. Leave it blank
for access by link or enter a new password. The previous password is not copied.
The owner and all current moderators are inherited at creation; other
participants need a new invitation. A moderator who creates the continuation
remains a moderator, and the owner is preserved. Later role changes in one
meeting do not automatically change roles in another.

Guest boards cannot start or continue a series. This restriction belongs to the
board; a facilitator using a registered account does not override it.

A meeting can have only one continuation. Concurrent attempts by facilitators
do not create parallel branches. On a temporary error, retry the same operation;
a completed request does not create its result a second time.

Creating a board does not occupy an active retrospective slot until someone
connects. The usual active-board and connection limits apply.

## History and access

The **Series meetings** dialog shows a separate **Series: …** line.
The **Refresh** button sits beside it near the top and refreshes
the current history page.

History shows accessible meetings in the series. Passwords and permissions are
checked separately for each board: participating in a new meeting does not
unlock protected previous boards or their action items. Deleted and
inaccessible records are hidden from history.

Different sign-in methods may represent different accounts. Matching names do
not transfer roles or access between them.

## Previous meetings' action items

The Action items dialog contains two sections:

- Current retrospective action items.
- Unfinished action items from previous retrospectives.

The second section collects accessible commitments from the entire previous
chain, including its earliest meetings. It includes Open and In progress items.
Done and Cancelled items leave this section but remain in their source meeting
until ordinary deletion. Large lists are paginated; on each page, items are
grouped by source meeting. Only one item can be expanded in the entire dialog,
including both current and previous meetings. Switching smoothly collapses
the previous item.

These are the same action items, with their due dates, assignees, and statuses
preserved. No copies are created. Changes follow the source board's permissions.
For example, becoming a moderator of the current meeting does not grant the
right to edit a previous commitment.

The current board's counters and markers refer to its own action items.
Each retrospective's report also includes only its own action items.

## Deleting a meeting

Deleting a middle meeting preserves later meetings. For example, deleting the
third meeting from “first → second → third → fourth → fifth” leaves
“first → second → fourth → fifth” in history.

Moving a board to [Trash](trash_EN.md) hides its cards, comments, and action items.
Its items leave the inherited section; other meetings' items remain. Restoration
returns the meeting to its position in the series, including when a newer
continuation has been created. Permanent deletion removes its content without
breaking the remaining series.

A parallel replacement cannot be created while a live continuation exists after
the deleted meeting. If its entire subsequent branch is deleted, a facilitator
of an existing previous completed board can explicitly create a new continuation.

## Searching My boards

Title search matches part of the text, ignoring case. Creation date, phase,
series, current role, and action item filters work together. Select a specific
series, boards without a series, or the entire list.

Free slots and limits appear in a compact line above the list. Wide screens
show role and phase controls next to search. “Any” leaves that criterion
unrestricted; phases range from preparation through completion. “More filters”
reveals additional conditions without overlaying board cards. On mobile,
filters are grouped under a button. Filter names and selected values appear
inside icon buttons.

A single popup calendar selects a date range from 2000 through 2199. Choosing
one date sets an open-ended lower boundary. Applied conditions can be removed
individually or reset together.

Calendar boundaries use the application time zone and include both selected
dates. The filter uses the board's creation date, not its intended meeting time.
Filters apply to the entire accessible list before pagination, with 12 boards
per page. Boards with different roles appear together without duplicates;
each card shows your current role. Sort by creation date newest or oldest
first and jump to a numbered page. Changing a filter or sort order returns
to page one; ordinary refresh keeps the selected page while it still exists.

A card shows your role and the board's registered membership, including offline
participants, card count, creation date, and action item counter. Dates use
`dd.mm.yyyy` in Russian and `mm/dd/yyyy` in English, in the application time zone.
If there are no action items, the counter's space remains empty so metadata
stays aligned across cards.

[Action items](action-items_EN.md) · [Participation and access](participation_EN.md) ·
[Product overview](../README.md).
