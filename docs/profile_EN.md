# Personal settings

[Русский](profile_RU.md) | **English**

Open your profile by clicking your avatar in the header. The
**Personalization** tab contains your avatar, language, palette and time zone.
Your palette and time zone are saved for your current account and are available
on other devices. One participant's settings do not change anyone else's
appearance or displayed times.

## Appearance

The palette changes interface colors while preserving the layout of columns,
panels and actions. **Warm linen** is the default; **Blue porcelain**,
**Silver and saffron**, **Rosewood**, the soft green **Sage** and the lilac
**Lavender** are also available. Color samples in the selector show the main
colors. Column colors remain board settings.

Switch between light and dark themes separately in the header. This choice
remains a browser setting; your palette is stored in your account.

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
to the tab. If two devices change the profile simultaneously, a stale save is
rejected: review the current settings and explicitly save your choice again.
Changes are not silently overwritten.

A guest profile belongs to its own guest account. Signing in as a new guest with
the same name does not transfer the previous settings.

## AI settings

Permanent accounts have an **AI-features** tab when AI features are enabled on
the server. It contains AI settings: a system or personal provider, model,
API key and permitted connection mode. These are saved independently of
appearance and time zone. Saving settings alone does not send retrospective
data. See the [AI Summary guide](ai-summary_EN.md) for details about confirmation,
keys and quota.

The **AI connection** field selects server or personal settings. The
administrator determines the available connection options: if direct
connections are prohibited, that option is absent from the list and an
explanation appears nearby.

Personal connection settings are saved separately from the model selection.
After saving, you can find a model in the provider's list or enter its identifier
manually; an unavailable list does not prevent manual entry. Cloudflare requires
an Account ID without a separate Endpoint; OpenAI-compatible connections require
a custom address. Removing a required API key hides model selection until
authorization is restored. These actions alone do not create an AI Summary.

[Product overview and documentation](../README.md).
