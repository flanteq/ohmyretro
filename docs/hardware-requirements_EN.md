# What server does OhMyRetro need?

[Русский](hardware-requirements_RU.md) | **English**

Recommendations dated **November 17, 2026** for OhMyRetro **0.5.0**. They apply
to one OhMyRetro instance with PostgreSQL and an HTTPS proxy. Here, users means
**simultaneously connected board participants**, including observers, rather
than all registered accounts.

## What testing has confirmed

**Comfortable operation with 1500 concurrent participants was confirmed by
synthetic tests: 30 boards with 50 people each.** Checks covered card creation
and editing, votes, comments and state updates for other participants, beyond
merely keeping connections open.

Test server:

- **AMD Ryzen 3 3200G, 4 cores / 4 threads** processor;
- **12 GB of RAM** — about 11.1 GiB was available to the system;
- database on **two SSDs mirrored in RAID1**;
- application and database on the same server, alongside other services.

During the successful check, the application could use up to one core and
1.5 GiB of memory, and PostgreSQL up to one and a half cores and 1 GiB. These
are test installation limits, rather than a requirement to buy separate servers
for each component. A smaller server with 6–8 GB of memory was not tested.

**2000 participants — 40 boards with 50 people each — completed the test without
widespread failure after application and database CPU limits were removed.
However, comfortable operation was not confirmed.** Latency exceeded the target
bounds: at least 95% of actions and their display to another participant should
complete within **300 ms**, and at least 99% within **1 second**. Under this load,
some operations were slower and occasional background state update timeouts
occurred. Therefore, 2000 cannot be treated as a confirmed comfortable capacity.

Tests were synthetic and ran for 10 minutes per load step. They did not assess
users' internet speeds, browser rendering or continuous operation over multiple
days. Actual load also depends on the number of cards, discussion history and
how frequently participants act simultaneously.

## Guidelines for choosing a server

The table gives an **approximate starting budget for a dedicated server** running
the application, PostgreSQL and an HTTPS proxy. Add resources for other services
separately. Participant counts assume distribution across boards with **up to
50 people per board**; other load distributions should be tested separately.

| Concurrent participants | CPU | RAM | How to use this recommendation |
| --- | --- | --- | --- |
| Up to 200 | 2 modern cores | 4 GB | Estimated starting configuration |
| Up to 500 | 2–4 modern cores | 4–6 GB | Estimate; prefer the upper end for a shared server |
| Up to 1000 | 4 modern cores | 6–8 GB | Estimated budget with headroom for the OS and database |
| Up to 1500 | 4 modern cores | 8 GB | Based on successful tests on a 12 GB server; the 8 GB variant was not tested separately |
| Up to 2000 | 6 fast cores | 8–12 GB | Only a preliminary configuration for the next test; comfortable operation on it is unconfirmed |

For PostgreSQL, use an **SSD with sustained write performance**, preferably one
that maintains performance during simultaneous small writes. Consider NVMe for
high loads. Running the database on an HDD may significantly change the result;
the confirmed capacity above does not apply to HDDs. Size the disk for board
history, avatars, backups and free space for database maintenance.

The same number of virtual cores from different providers does not mean equal
performance. Single-core speed and CPU availability without heavy contention
from neighbors matter. If the server hosts other applications, leave headroom:
for example, plan for about **1200 participants instead of 1500**. This illustrates
20% headroom, rather than another tested load level.

## Why latency increases under load

Actions within one board are processed sequentially so participants see a
consistent state. A burst of simultaneous actions grows that queue. The database
also checks access and durably saves changes; time spent on these checks and
writes adds to the queue wait.

Container CPU limits amplified the problem. Removing them allowed the test with
2000 participants to complete, but did not bring all latency back within target
bounds. This means allocated core count is not the only factor: sequential
processing speed, database access and disk writes also matter. The tests
performed cannot isolate each cause's contribution. No signs of memory shortage
were observed; simply adding RAM is not a proven solution.

For **another 500 participants beyond the tested 1500**, a reasonable next test
environment is a dedicated server with **6 fast cores, 8–12 GB of memory and a
fast SSD/NVMe**. A database guideline is the ability to use about **2 cores** with
40 full boards. This is an engineering estimate with headroom, **not an actual
test result for that configuration or a guarantee of support for 2000 participants**.
More cores alone do not speed up processing within one board; further application
changes may be needed. Before increasing production limits, repeat the test on
the selected server with the expected volume of data and activity.

## Installation limits

The defaults chosen based on testing are **30 simultaneously open boards and
50 connections per board**. Administrators can configure them; see the
[operations guide](deployment_EN.md).

Boards can be stored and created regardless of the number of free slots. An
open board occupies a slot, including a completed board currently being viewed;
a short reconnect reservation also counts. Raising limits does not increase
the server's actual performance. There is no confirmed configuration for
2500 participants yet.
