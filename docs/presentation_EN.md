# Card presentation

[Русский](presentation_RU.md) | **English**

Presentation mode helps the whole team focus on one idea during discussion.
The owner or a moderator opens the menu of a standalone card or a stack's parent
card and chooses **Present**. The mode is available only in the discussion
phase.

The card expands and moves to the center. Its height is limited to 75% of the
visible viewport: long content, including the stack and comments, scrolls above
the fixed comment form. The entire stack expands, and the parent card's comments
are visible immediately. Long content can be scrolled; on a phone, the card is
limited by the screen's width and height. Participants who join later also see
the current presentation.

Comment entry follows the usual permissions. An **Observer** can send reactions
and raise a hand, but does not gain permission to comment or change cards. If a
child card has existing comments, you can expand them with its comment-count
button: they open only for you and are read-only. The input form and delete
buttons are hidden on child cards in this mode. Other card controls are hidden.
You cannot close the presentation only for yourself.

After you successfully post a comment, you see the new message. If you are
reading earlier history, other people's messages do not shift your reading
position; a separate button takes you to them. Each participant has an
independent reading position.

## Panels and card selection

On a wide screen, participants appear on the left, and presenters have a card
list on the right. The panels can be collapsed. On a phone, buttons open them
one at a time. The reaction bar sits below the card in the central area, while
the side panels extend to the bottom of the workspace.

The participant list has a separate **Want to speak** queue; a person appears
either in the queue or among the other participants. Presenters can change
roles through the standard participant menu within their usual permissions.
Assigning a role and lowering a raised hand are separate actions.

The **Presentation** button is available to presenters only while a presentation
is running. The list is divided by board columns, with the usual sorting
options inside each column. If you become a moderator during a presentation,
the list opens automatically. Search includes the text of parent and child
cards. Selecting another card changes it for the whole team without ending the
presentation or resetting the timer. The **Previously shown** marker helps navigation
but does not prevent selecting a card again.

The timer is always visible to everyone in the board toolbar and during
presentations.
A clock with a play or stop marker shows its state. Before the first start and
after a manual stop it shows `--:--`. When time runs out, `0:00` remains for one
minute, then changes to `--:--` unless a new timer starts. The indicator does not
open settings. A presenter can open the usual settings
and change the timer while keeping the presentation active. One panel is open
on the right: either cards or settings. Switching between panels preserves
their space, so the presented card does not move. Explicitly closing a panel
releases that space.

Owners and moderators can turn off **Automatic phase transitions** in the
timer controls. When disabled, expiry keeps the current phase and presentation,
which is useful for discussing individual topics. When enabled, expiry advances
the meeting to the next phase, or finishes it after discussion. The next phase's
timer never starts automatically. This shared board setting survives reloads.
Changes apply to a timer that has not expired; an ended timer is neither restarted
nor used to advance the phase retroactively.

During the final ten seconds, a short tone sounds once per second. The control
beside the indicator lets each participant, including observers, mute their own
sound. This personal preference is saved in the current browser. A click or tap
may be required to enable browser audio; the control indicates when audio is not
yet available. Sounds are not guaranteed in a hidden tab or on a sleeping device,
and missed sounds are never replayed when returning.

## Reactions and asking to speak

Reaction and hand-raise buttons are available to all connected participants,
including Observers. Reactions appear briefly for the team; frequent clicks
are rate-limited. The menu contains, in order: like, dislike, heart, anger,
celebration, applause and thinking. Buttons and effects use vector icons.
Animations spread across the workspace between the side panels.

**Ask to speak** adds you to the queue. The eye button hides reaction effects
only for you; its appearance indicates whether they are enabled. With reduced
motion enabled in your device settings, reactions appear without flying
animations. Joining late does not replay reactions that have already finished.

Clicking your raised hand again lowers it. A presenter can also lower someone
else's hand in the queue. Switching cards preserves the queue; raising a hand
again after lowering it puts the person at the end. Explicitly leaving removes
the hand; an accidental disconnection allows 8 seconds to reconnect.

## Ending a presentation

The owner and moderators have an **End presentation** button above search in the
**Presentation** panel. It returns the whole team to the normal board. Each
participant's panels, sorting, expanded sections and scroll positions are
restored for cards that still exist. Board data is not rolled back. Reloading
the page does not restore the previous local layout.

There is no automatic card queue: the presenter selects cards manually in the
presentation controls.

Changing the phase also ends the presentation. If the last presenter
unexpectedly disconnects, they have 15 seconds to reconnect. A confirmed exit,
session expiration or loss of role ends the presentation if no other presenters
remain. Opening the board again with the same account still replaces that
account's old connection; this replacement alone should not end the
presentation. Restarting the application ends it.

Presentation state exists only in application memory: the selected target,
presented-card markers, hands and reactions are not saved in the database.
Ending the presentation clears its temporary state; published cards and
comments remain saved as usual.

## Data protection and unfinished edits

The presented card and cards in its stack cannot be deleted, moved or regrouped.
Indirect changes are also prohibited, such as attaching another card to the
presented stack. End the presentation before manually deleting the board itself.
The usual permissions for other cards and Action items remain in effect;
presentation mode does not extend a guest board's retention period.

Editing card text is entirely prohibited during the discussion phase. If an edit
was already in progress, its text may remain in the current editor as read-only.
Ending the presentation does not automatically resume editing. Do not rely on
retaining this input after closing the tab, reloading, switching accounts or
losing access. Copy it yourself beforehand if needed. Drafts for new cards and
comments are separate existing mechanisms.

After an application update, an old open tab may require **Refresh page**.
Your sign-in and account are preserved, but finish or copy any unsaved edits
before refreshing.
