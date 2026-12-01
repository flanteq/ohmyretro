# Blind idea collection and voting

[Русский](hidden-modes_RU.md) | **English**

Blind mode helps reduce the influence of other people's ideas and current
ratings in the retrospective interface. Hiding applies equally to the owner,
moderators, participants and Observers. It does not provide confidentiality or
anonymity: all data continues to synchronize normally and remains accessible
through the API and browser developer tools.

## Settings

Board creation and series continuation offer a shared **Blind mode** switch,
off by default. It enables hiding other people's ideas during idea collection
and results during voting in advance. After creation, presenters manage these
two settings independently in the available phases.

The modes are stored in the database separately for each board. They survive
page reloads, reconnects and application restarts. The server also determines
the current phase; the browser only determines what to display.

The owner and moderators can control both modes in any retrospective phase.
Data can be revealed at any time.

Returning to preparation preserves both modes unchanged: an enabled mode stays
enabled, and a disabled one stays disabled. During preparation, data continues
to be hidden according to the saved settings.

Hiding can be enabled again in any phase if the corresponding data is currently
absent from the entire board:

- For ideas: there are no cards.
- For voting: there are no votes.

Cards by any author and child cards count. The conditions are independent:
cards without votes do not prevent hiding voting results. Deleting the last
card or removing the last vote immediately makes the corresponding mode
available again, without changing phases. Previous reveals are not taken into
account. The rules for creating cards and voting remain unchanged.

The configured mode determines what is displayed in the relevant phases: ideas
are hidden during preparation and idea collection; votes are hidden during
those phases and voting. Automatic reveals at phase transitions remain in
effect.

A **Blind mode** badge next to the phase indicates active hiding. During idea
collection it refers to cards, during voting to votes, and during preparation
it shows the saved hidden modes. An explanation is available on hover and
keyboard focus.

## Idea collection

With hiding enabled during idea collection, each person sees only their own
cards. Other people's cards and their associated comments and counters are not
displayed. Your own cards remain visible even in mixed stacks. The structural
rules for child cards still apply: for example, new comments on a child card
are prohibited until it is detached from the stack.

A presenter can turn hiding off and reveal cards to everyone. While cards
exist, they cannot be hidden again. Your own unfinished edit is preserved.

Moving to voting, discussion or closing reveals ideas and resets their hiding
setting. Returning to idea collection after such a reveal leaves cards visible.
Returning to preparation alone does not change the selected mode. Enabling it
again requires the absence of all cards, regardless of the current phase.

## Voting

When the mode is enabled during voting, you can see your own choices and
remaining vote allowance, while totals and rankings are hidden. A hidden result
is not replaced with zero. Sorting by votes becomes available when results are
shown. A presenter can reveal results. While votes exist, they cannot be hidden
again.

Returning from voting to idea collection preserves the flag: other people's
votes remain hidden. A presenter can reveal them manually. Advancing to
discussion or closing resets hiding and makes the results visible.

Vote hiding can be enabled in any phase while there are no votes. Removing the
last vote makes it available again, including during voting itself. After
returning from discussion, the mode stays off until a presenter enables it when
there are no votes.

## Limits of the mode

Switching modes changes the display; it does not delete data or votes already
cast. Enabling a mode does not require reloading the entire board: it continues
to synchronize in the background as usual. Hiding cannot undo what participants
have already seen or saved.

Authorship remains visible on displayed cards. Permissions for cards, comments
and Action items continue to apply as before. The full report remains available
after the retrospective ends under the usual participation and access rules.
