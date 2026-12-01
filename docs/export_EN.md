# Exporting a completed retrospective

[Русский](export_RU.md) | **English**

After a meeting finishes, download its full report as **PDF** or **Markdown**.
It includes all columns, cards and their stacks, comments, and vote counts.
Collapsed cards and comments are included too. A separate section contains
[action items](action-items_EN.md), including manually created items and those
whose source card was deleted. There is no abbreviated report.

If the board has a saved, current [AI summary](ai-summary_EN.md), the export
menu shows an enabled-by-default “Include AI summary” checkbox. Clear it to
download a report without the summary while keeping it on the board.
An included summary appears before the columns with its creation time. During a new generation, the previous
current summary is included. Stale summaries are omitted. Export does not
contact an AI provider; disabling new generations or stopping the worker does
not prevent inclusion of an already saved, current summary.

New AI summaries preserve structured headings, paragraphs, lists, and bold
text. Hierarchy and content match across the interface, Markdown, and PDF;
line and page breaks may differ. Older summaries remain plain text. Summary
formatting does not change card or comment text or turn model suggestions
into accepted action items.

## Downloading

1. On My boards, click the download icon on a completed retrospective's card.
   Alternatively, open the board and use the export menu in its toolbar.
2. Clear “Include authors” if needed. Card and comment author attribution is
   enabled by default. If a current summary is available, you can also clear
   “Include AI summary”.
3. Choose PDF or Markdown. Download starts after the document is generated.
   Preparation can be cancelled.

PDF is intended for reading and printing. It supports Cyrillic and long text
spanning pages. Markdown is a UTF-8 document readable in a text editor, GitHub,
or another Markdown viewer. As in PDF, each board column becomes a section,
containing cards and child cards with authors and votes. Comments appear
separately. Column and card order are preserved, including empty columns.

Ordinary punctuation remains ordinary text. Only characters that could turn
user content into markup are escaped. Long paragraphs wrap at word boundaries
to roughly 96 characters per source line. Original line breaks are preserved.
Long words, links, and identifiers are not split; visual wrapping depends on
the viewer. Emoji and combined characters stay intact. Card text is not put
into tables or code blocks.

Both formats use the same data. Disabling authors removes attribution, but
does not change names people wrote in card text. An action item's explicitly
assigned person also remains in the report: this is responsibility for a
commitment, not authorship of an idea.

## Participants

Both formats list saved retrospective participants in the header. Owners and
appointed moderators are included by role; others by recorded participation.
Demotion does not erase participation already recorded. The list is independent
of author attribution and appears in anonymous reports too, without revealing
links between a person and a specific card, comment, or vote. It uses saved
records, not the people online at download time.

Older participation records display “The participant list may be incomplete”.
A missing saved roster displays “Participants: no saved data”; it does not mean
nobody attended. Long lists wrap without truncating names.

“Board created” and “Report generated” use `YYYY-MM-DD HH:mm` with a time zone,
without seconds or milliseconds. The zone comes from
[personal settings](profile_EN.md): by default the current device zone, or an
explicit user selection. If the device zone is unavailable, the fallback is
`app.displayTimeZone` from configuration, then UTC. The zone is fixed when a
report is requested; concurrent users' requests do not change each other's
zone. Calendar due dates retain the selected date without a time-zone shift.

## Who has access

Reports are available to users with [confirmed participation](participation_EN.md).
Regular participants, including observers, qualify after presence during idea
collection, voting, or discussion. Board actions are not required. Visiting
only preparation or a completed board does not establish participation.

Owners and appointed moderators receive confirmation without a personal visit.
Demoting a moderator does not erase participation already confirmed.

The retrospective must be completed, the session valid, and current board
access available. Historical participation does not restore revoked access.
Guest boards are also subject to their lifetime; export is unavailable after
expiry.

Upgrades preserve eligibility recorded previously. Historical visits without
such a record are not reconstructed from cards or votes. New participation
is also recorded after reopening when the person is connected during an
active phase.

## Preparation and errors

A report is generated on request and sent directly for download. The application
does not store the report file on the server or create a permanent link. PDF
fonts ship with the application; no external generation services are required.

Access, completion, and board version are checked before delivery. If someone
reopens or changes the board during preparation, the download is cancelled;
request a fresh report. Revoked access or session expiry before delivery also
cancels it. Previously downloaded files remain with the recipient.

One report is prepared at a time per application instance, without a queue.
If busy, retry later. Each user has a budget of three accepted generation
attempts per minute; rejection because the generator is busy does not consume
that budget.

Protective limits per report:

| Parameter | Limit |
| --- | --- |
| Columns / cards / comments / votes | 100 / 5000 / 10000 / 250000 |
| Participants in the report | 10000 |
| Prepared input data | 2 MiB UTF-8 |
| Downloaded file | 10 MiB |
| PDF pages | 200 |
| Generation / entire request | 20 / 30 seconds |

Exceeding a limit returns an error instead of a truncated report. Errors and
cancellation do not change the board. A slow connection can also interrupt
delivery when the total request time limit is reached.

[Product overview and documentation](../README.md).
