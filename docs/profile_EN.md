# Personal settings

[Русский](profile_RU.md) | **English**

Open your profile by clicking your avatar in the header. The
**Personalization** tab contains your avatar, language, visual style, palette
and time zone. Your visual style, palette and time zone are saved for your
current account and are available on other devices.

## Appearance

Choose **Classic**, **Folio**, **Alloy**, or **Nexus** under **Visual style**.
Classic is the default. Folio uses paper textures and serif headings. Alloy
uses chamfered panels. Nexus uses ceramic surfaces and polished metal details.
The choice applies across the app.

Classic offers **Warm linen** (the default), **Blue porcelain**,
**Silver and saffron**, **Rosewood**, **Sage**, and **Lavender**.
The selector shows samples of the main colors. Folio, Alloy, and Nexus use
their own palettes, so the palette selector is disabled for these styles.
Switching back to Classic restores your saved palette. Column colors remain
board settings.

Switch between light and dark modes separately in the header. This choice
is stored in your browser.

## Time zone

The default is **Auto — the device's time zone**. You do not need to change your
profile when traveling or changing the system time zone. An open tab checks the
zone when you return to it and periodically, without reloading the page; the
zone is checked again before an export request.

You can choose the application time zone or a specific zone, such as
`Europe/Berlin`. An explicit choice applies on all devices using this account.
In automatic mode, each device uses its own zone. To find a zone quickly, open
the zone selector and start typing its name in the search field; no separate
search field in the profile is needed.

Your personal zone determines how board and meeting creation times are
displayed, the calendar search boundaries in **My boards**, and dates in
PDF/Markdown reports. Reports show the zone next to the time; changing your
settings does not change a document you have already downloaded. If the device
does not provide its zone, the application zone is used, followed by UTC.

**An Action item's due date is a calendar date.** Time zones do not shift it.
To give participants a consistent view of overdue items, the shared day in the
application time zone determines whether an item is overdue. The same day
boundary prevents setting a new or changed due date before today. An existing
overdue item remains available for editing other fields and changing status;
you do not need to move its due date to do so.

Timestamps remain stored in UTC in the database. Meeting timers, guest board
lifetimes and session expiration do not depend on your personal zone.

## Saving and multiple devices

The application retrieves saved settings the next time it loads or you return
to the tab. If another device saves first, your form keeps your edits and
refreshes the fields you left untouched. Review the current values and click
**Save** again to apply your edits.

A guest profile belongs to its own guest account. Signing in as a new guest with
the same name does not transfer the previous settings.

## AI settings

Permanent accounts have an **AI profiles** tab when AI features are enabled on
the server. You can create several generative profiles with different providers
or models. The list shows each profile type and marks the default. In the
editor, you can turn the default setting on or off when saving your changes.
Deletion requires confirmation.

OpenAI and Anthropic use predefined addresses. OpenAI-compatible connections
require your service address, and Cloudflare Workers AI requires an Account ID.
The administrator determines the available connection modes. If direct
connections are disabled, the list marks that option. Enter the connection
settings and save them first. If your authorization requires an API key, enter
it before saving. The model field and catalog then appear in
the same dialog. Choose a model or enter its identifier and save the selection.
Choose a personal profile or an available system route when requesting a
summary. Saving settings alone sends no meeting data. [AI Summary guide](ai-summary_EN.md)

When series analytics is available, choose **Embedding** as the profile type
to use an embedding model. For Cloudflare Workers AI, enter the Account ID and
a Workers AI API token, then select an embedding model from the catalog.
The server's analytics connection policy must allow the Cloudflare account's
AI endpoint and model catalog. [Server configuration](configuration_EN.md)

To request someone else’s connection, use their user ID. Copy your own ID
from the top of your profile. Open **Access** next to a profile to manage its
grants. Active connections granted to you appear under **Profiles shared with
me** in the **AI profiles** tab.

[Product overview and documentation](../README.md).
