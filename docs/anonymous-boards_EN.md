# Anonymous boards

[Русский](anonymous-boards_RU.md) | **English**

An anonymous board helps people discuss ideas without attaching them to an
author's name. The application does not send card or comment authors, or the
identity of the current editor, to other participants. This rule applies
equally to participants, Observers, moderators and the board owner.

## Creation and series

Enable anonymity when creating a board. This setting cannot be changed after
creation, even if there are no cards yet or the retrospective has ended.
Existing ordinary boards remain ordinary.

When continuing a series, the previous meeting's setting is preselected. You
can change it before creating the new board. The new meeting's mode does not
change earlier meetings: an anonymous board keeps its authorship protection
when viewed from another meeting in the series.

Access passwords, guest lifetimes and hidden ideas or votes are separate
settings. They do not determine whether the board is anonymous.

## Cards, comments and votes

Authors can still recognize their own cards and comments. Other people's
contributions have no name, avatar or persistent pseudonym. Cards show only
**You** or **Anonymous**. In **My boards**, anonymity is indicated by a shared
mask icon next to the password-protection indicator, if present. Participants
manage their own cards according to the current phase's rules; the owner and
moderators keep their usual management permissions without being able to reveal
authors.

Vote counts and your own choices are visible, but the list of voters is not.
If blind voting is also enabled, totals are hidden under its usual rules.
[More about hidden modes](hidden-modes_EN.md).

During an edit, the neutral **This card is being edited** status appears. Locks,
draft preservation and permission checks work as before. The editor's name
does not appear on either parent or child cards.

## Participants, Action items and presentation

The participant list, roles and presence remain visible. The list does not link
a user to someone else's card or comment.

An explicitly assigned Action item assignee remains visible: this is a
commitment to complete the Action item, not an indication of who authored the
original idea. When viewing Action items from earlier meetings, the source
board's access permissions still apply.

In presentation mode, the hand-raise queue still shows names. Quick reactions
appear without an author; send-rate limits remain in effect.

## Reports and protection limits

PDF and Markdown reports for anonymous boards do not contain card or comment
authors. The include-authors option cannot override this rule. Names of assigned
Action item assignees remain included. [Report access](export_EN.md).

The server stores actual authorship for permission checks; an administrator
with database access technically has this data. Writing style, the time a card
appeared or names written in the text itself may allow people to make guesses.
The application does not remove personal information that a participant writes
in a card or comment.
