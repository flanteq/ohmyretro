# AI summaries

[Русский](ai-summary_RU.md) | **English**

An AI summary is an optional overview of a retrospective, requested by its
owner from a selected AI provider. The feature is disabled by default.
Administrators configure permitted connections and run a separate worker using
the same OhMyRetro image. A local LLM or Redis is not required.

## Who can use it

Only the owner of a completed non-guest board can request a new summary.
Moderators, participants, and observers with current board access can read a
saved summary. A personal API key does not grant permission to generate a
summary for someone else's board. Guest boards do not support AI summaries.

A new generation requires at least one card. Empty boards cannot be submitted
for analysis: no job is created, no quota is consumed, and the board is not
locked. Existing summaries remain available for viewing and manual actions.

The summary and its section headings use the predominant language of the card
texts. The interface or installation language does not determine this choice.
If the cards have no identifiable natural language, column names provide the
fallback.

Open AI Summary from a retrospective card's menu on My boards. An icon next to
the access indicators shows its state: a summary icon with a small clock means
waiting or processing, the plain icon means a saved result, and a warning with
a red accent means an error. A tooltip explains the state; the icon itself does
not open the dialog. Viewing from the list does not connect you to the board.
Saved summaries remain available when an administrator disables new generations.

## Choosing a model

In a subjective comparison of 12 summaries of one Russian-language retrospective
(2026-11-26), **GPT-6 Sol** and **GPT-6 Luna** produced the best results.
For **Cloudflare Workers AI, we recommend Gemma 4 26B — 8.5/10**.
This evaluates specific responses, not a universal model ranking.

The following 10 models were tested through the live Cloudflare Workers AI API
in this comparison. The notes below generalize observations from those responses,
not guaranteed model characteristics; results may differ with other data or
repeated generations.

| Model                       | Strengths and weaknesses                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gemma 4 26B**             | Clearly structures achievements and difficulties while retaining technical details. May omit significant caveats from the meeting.                                                  |
| **Gemma SEA-LION v4 27B**   | Handles Russian text and significant caveats well. Conclusions may be too general, with few concrete suggestions.                                                                   |
| **GPT-OSS 120B**            | Produces detailed summaries with useful observations and discussion questions. May distort technical statements and omit important limitations; length does not guarantee accuracy. |
| **GLM 4.7 Flash**           | Provides substantive summaries of technical topics. May misinterpret individual statements and turn observations into inappropriate recommendations.                                |
| **GPT-OSS 20B**             | Suggests concrete improvements. May confuse quantitative metrics with categories and recommend rechecking already verified results.                                                 |
| **Mistral Small 3.1 24B**   | Covers problems and positive results in substance. May answer in English instead of the cards’ language.                                                                            |
| **Llama 3.3 70B**           | Preserves Russian and the general mood of the meeting. May overgeneralize, losing concrete achievements, limitations, and practical suggestions.                                    |
| **Llama 4 Scout**           | Identifies the main problems. May mix languages and omit significant achievements and limitations.                                                                                  |
| **Llama 3.1 8B Fast**       | Retains individual points from the source. Tends to retell rather than synthesize, repeat text and headings, and give insufficient attention to positive results.                   |
| **IBM Granite 4.0 H Micro** | Can identify process problems. Risks presenting identified problems as already resolved; mixed languages and unnatural phrasing are also possible.                                  |

API compatibility does not guarantee summary quality: check facts, significant
caveats, and the response language before using a summary in a report.

**Anthropic API** has not been tested against the live service; support has
been verified with mock tests.

## Settings and consent

The profile's **AI profiles** tab lets you save multiple personal profiles.
Each row shows the name, type, and available actions. **Edit** opens the
selected profile's settings. **Delete** removes the entire profile after
confirmation. Summaries use the **Generative** type. Embedding is currently
unavailable. The tab is available to registered users when the administrator
enables AI features. AI settings are saved separately from palettes and time zones.

Set a name, provider, authorization, and model for each profile. OpenAI and
Anthropic use their standard endpoints. For OpenAI-compatible connections,
enter your service address. Cloudflare Workers AI requires an Account ID.
OpenAI-compatible connections can use keyless authorization if the service
supports it. Administrators control the permitted destinations, direct
connections, and shared proxy. Key-based authorization lets you enter or
replace a key. With keyless authorization, a previously saved key can be
removed after confirmation. The interface never
returns the stored key. When you change providers, the editor warns that the
previous key will not carry over. Enter a new key before saving a profile that
uses key-based authorization. Renaming a profile or changing only its model can
keep the saved key.

When creating a profile, enter the connection settings and click **Continue**.
Model selection appears in
the same dialog. Open the model list or enter an identifier manually, then save
the selection. Closing the dialog after saving the connection leaves the profile
in the list without a model. The main application container loads the catalog
through the permitted route. Saving settings and loading the catalog send no
meeting data and create no generation job. The separate worker generates summaries.

In the generation dialog, choose a personal profile, a shared connection, or
an available system route. The last row shows today's remaining system quota.
This quota does not apply to personal profiles. If there is no default or no
personal profile is ready, the dialog selects the configured system route even
if its daily quota has run out. In that case the quota row shows when the
system route can be used again. To send a request before then, choose a ready
personal profile or a shared connection. Sending data requires explicit
confirmation. The choice applies to one request, and an accepted job keeps its
route when the default changes. On upgrade, the existing personal connection
becomes the default and retains its authorization.

The system route displays the service address without its internal path or
the administrator's account identifier. Cloudflare Workers AI supports text
in `response` and the chat completion format (`choices[].message.content`),
including identical text in both fields. Tool calls, empty responses, and
explicitly truncated responses are not used as summaries.

In the Cloudflare catalog, `($$$)` marks a model requiring a paid Workers plan.
The marker is informational: it does not check the account balance or change
the selected model identifier. Cloudflare catalog requests select Text
Generation models and exclude image generation and other model types.

Administrators must allow the catalog's actual address in outbound connection
rules. For OpenAI-compatible and Anthropic it is usually `<Endpoint>/models`;
Cloudflare uses `/client/v4/accounts/<Account ID>/ai/models/search`.
Allowing only `/ai/run` does not automatically allow the catalog. A policy
rejection leaves manual input available; there is no proxy bypass or automatic
expansion of permissions. Catalog methods are documented by
[OpenAI](https://developers.openai.com/api/reference/resources/models/methods/list),
[Anthropic](https://platform.claude.com/docs/en/api/models/list), and
[Cloudflare](https://developers.cloudflare.com/api/resources/ai/subresources/models/methods/list/).

Every new generation, including regeneration, shows the destination, provider,
model, route, and quota/cost conditions. Data is sent only after explicit owner
consent. Significant changes to settings or content may require fresh consent.

The provider receives columns, cards, their positions and groups, and vote and
comment counts. Authorship, the participant list, comment bodies, and action
items are not added to the request. Card text itself may contain names and
other personal information, even on anonymous boards. Check the content and
selected destination before sending.

Data is sent as JSON with named fields: column order, actual card counts,
group relationships and engagement counts are specified separately. Group
counts include the parent and its children, with each participant's vote
counted once per group. Changing the transfer format alone does not change
the freshness of saved summaries or start another generation.

## Shared connections

The owner of a completed non-guest board can request a connection in the
summary dialog. Select a participant or enter their user ID. Users can copy
their own ID from the top of their profile. The request notification opens the
requests in the **AI profiles** tab, where the recipient can decline or choose a
generative profile and set the number of available runs.

The board owner can use the permission on their own completed non-guest
boards. Before each run, the dialog shows the service address, model, data to
be sent, and remaining runs. **Profiles shared with me** lists active
connections. Approving another request for the same recipient and profile adds
those runs to the profile's quota. Connection owners can open **Access** next
to their profile to check usage or revoke all remaining runs for a recipient
on that profile. The API key stays on the server. Board and summary access
follows the usual rules.

A run is reserved when the job is queued. If the job stops before the first
dispatch, the reservation is released. Once dispatch is recorded, the run
counts toward the limit, including a timeout where the service may have
received the data. Repeating the same command uses the existing job. Charges
depend on the connection owner's provider plan.

## Waiting, cancellation, and errors

A queued job can be cancelled until sending begins. After that, including while
waiting for a retry, cancellation is unavailable. Closing the dialog does not
cancel the job.

Only one job may be active per board. While active, it prevents reopening the
retrospective. Action items, access management, and board deletion remain
available under their usual permissions. The wait expires after 24 hours and
releases the board even when the worker is not running.

Certain explicitly temporary errors allow up to three attempts in total.
An ambiguous network outcome never triggers an automatic resend. If generation
fails, the owner sees an error message. A previous successful result is kept;
without one, the board remains without a summary.

After a lost response, the application checks the state of the existing request.
This check does not create a new generation. If an action's outcome is still
unconfirmed, recover its state first. A new deliberate request still requires
separate consent.

## Quota and cost

The server provider allows a configurable number of new generations per calendar
day per owner across all their boards. The default is one; the administrator sets
`ai.summary.quotas.systemDailyLimit` to an integer from 1 to 1000 in `config.yml`.
The application time zone defines the day, including daylight saving transitions,
not the device zone. Reservations and consumed generations count toward the limit.
The interface shows when the next request becomes available.
Internal retries of the same job do not consume another daily allowance.

Changing the limit retains existing reservations and consumed quota. Raising it
permits additional requests; lowering it blocks new requests until capacity is
available. Accepted jobs continue under their original quota policy.

Cancellation before sending releases the reservation. Once sending begins,
the quota is consumed even if an error occurs; a failure may also occur before
the provider actually receives the request. This limits new generations and
does not promise one paid HTTP call or free processing.

Personal providers, including local endpoints without a key, are not subject
to this product-level daily limit. Provider limits, charges, and general server
limits still apply. The application never switches provider or route
automatically after a failure.

## Freshness and reports

One latest successful summary is stored. Changes to cards, columns, groups,
or counts included in the request make it stale. Freshness is checked against
the data at generation or the owner's latest confirmation. Restoring exactly
that data restores freshness. Regeneration can also be requested without data
changes, with fresh consent and the usual quota check.

The previous text remains available during a new generation. Only successful
completion replaces it; cancellation, failure, and expiry do not remove it.
New summaries are requested in Markdown: headings, paragraphs, bulleted and
numbered lists, and bold text. The interface, Markdown, and PDF preserve the
same content, order, and structure; wrapping and pagination depend on the
format. Summary headings stay inside the report's AI Summary section.

HTML, images, active links, tables, and code blocks are not interpreted.
Unsupported formatting is retained as literal text. Parser complexity limits
also cause safe plain-text display. Viewing summaries does not load external
resources.

Summaries saved before Markdown support remain plain text even if they contain
markup characters. For a formatted result, owners can request a new generation
with the usual consent and quota check. Updating the application neither
starts generation nor deletes saved summaries.

AI suggestions do not create action items automatically and are not commitments
accepted by the team.

PDF and Markdown include a saved, current summary by default, including during
a new generation. Clear “Include AI summary” in the export menu to omit it from
the selected report while keeping it on the board. The checkbox appears only
when a current summary is available. Stale summaries are omitted. Export never starts generation and
retains the usual participation and current-access requirements.

State refreshes during active processing, on returning to the page, and on
manual refresh. Instant AI summary state updates across every tab are not
guaranteed.

## Editing a summary

The board owner can edit a saved summary when no generation job is active.
Use the visual editor for headings, paragraphs, bold text, and lists, or switch
to the source view to edit Markdown. Other users can read the saved changes
under their existing access permissions. To turn a list entry into a heading,
first convert it to a paragraph.

**Save** also confirms freshness against the board state shown to the owner.
The owner is responsible for keeping the text consistent with the retrospective.
Saving does not contact a provider or consume the daily generation quota.
The edited version replaces the displayed text and the text in
PDF and Markdown reports. A badge identifies a manually edited summary only
in the summary dialog; reports do not include this notice.

A stale summary offers **Confirm freshness** without editing the text or
generating again. This does not consume quota either. Saving and confirmation
are owner-only, require no active job, and work in every meeting phase, even
when AI features are disabled or no provider is configured. Later changes to
the board data make the summary stale again.

If the board data changes during viewing or editing, saving or confirmation
is rejected. The draft stays in the editor: refresh the board data, review the
text, and retry the action. Refreshing alone neither confirms freshness nor
saves edits.

The original AI response is retained. **Restore original** discards all manual
changes and the owner's freshness confirmation after confirmation of the action.
The original is checked against the data at generation again and may be stale.
A successful new generation replaces both the
original and the edited version; a failed or cancelled generation keeps them.
Concurrent changes from another tab require reloading the current summary
before saving again.

## Deleting a summary

Owners can delete a saved AI summary after confirmation. It disappears from
view and subsequent PDF/Markdown reports. Stale results can also be deleted
in any meeting phase, even when new AI generations are disabled or the provider
is no longer configured.

Deletion is unavailable while a job is active. Cancel a queued job first or
wait for processing to finish. Confirmation applies to a specific summary;
if another tab changes it, fresh confirmation is required.

Job history and consumed quota are retained. Deletion does not start generation
or refund the consumed attempt. A new summary can be requested manually under
the usual consent, access, and quota rules.

## Worker diagnostics

View the worker log through Docker Compose:

```sh
docker compose logs --tail=100 -f ai-worker
```

Processing logs JSON events `ai_attempt_started`, `ai_provider_response`, and
`ai_attempt_finished`. Correlate a generation's stages by `jobId`. Logs contain
fixed codes, duration, HTTP status when available, and response structure
indicators. An accepted provider response is not yet a saved result: the
summary is validated separately. Rejected structures record a reason without
the response content.

Card and summary text, keys, connection addresses, and raw provider messages
are not logged. Polling an empty queue produces no entries. Do not enable
HTTP request debug printing for diagnostics: it can expose keys and board data.

[Connection settings and limits](configuration_EN.md#aisummary),
[worker setup](deployment_EN.md#optional-ai-worker),
[export rules](export_EN.md).
