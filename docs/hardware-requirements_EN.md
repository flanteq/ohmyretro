# Server sizing for OhMyRetro

[Русский](hardware-requirements_RU.md) | **English**

Updated **December 1, 2026** for a standalone installation: one OhMyRetro
instance, PostgreSQL and an HTTPS proxy. Participants means concurrently
connected board users, including observers, rather than all registered accounts.

## Verified capacity

**Synthetic testing confirmed comfortable operation with 1,000 concurrent
participants: 20 boards with 50 people each.** Checks covered card creation
and editing, votes, comments, timers, phase and role changes, avatars and delivery
to other participants. Synchronized requests and reconnection also passed.
Database and client-state checks found no lost changes or discrepancies.

Target latency for main actions and typical delivery is **p95 ≤300 ms,
p99 ≤1 second**. These are percentiles, not a maximum for every request.
During short bursts of simultaneous actions (**burst load**), individual
responses can exceed 300 ms; these brief peaks do not indicate sustained latency.
The verified comfortable capacity is the stated 1,000 participants; we make no
such claim for higher loads.

Test server:

- **AMD Ryzen 3 3200G, 4 cores / 4 threads**;
- **12 GB RAM**, with about 11.1 GiB available to the system;
- PostgreSQL on **two SSDs in RAID1**;
- application and database on the same host, alongside other services.

The application and PostgreSQL had no container CPU quotas. Their memory limits
were 1.5 GiB and 1 GiB respectively. These describe the test setup, not a
recommendation to restrict production CPU. A server with 6–8 GB RAM was not
tested separately.

The main load ran for 10 minutes, followed by short synchronization and
reconnection checks. The test used HTTP/Socket.IO clients, not 1,000 browsers.
WAN latency, interface rendering and multi-day operation were not tested.
Results also depend on card counts, discussion history and simultaneous activity.

## Starting configurations

These are approximate starting budgets for a dedicated server running the
application, PostgreSQL and an HTTPS proxy. Add resources for other services
separately. The estimates assume up to 50 connections per board.

| Concurrent participants | CPU | RAM | Basis |
| --- | --- | --- | --- |
| Up to 200 | 2 modern cores | 4 GB | Estimated starting configuration |
| Up to 500 | 2–4 modern cores | 4–6 GB | Estimate; prefer the upper end on a shared host |
| Up to 1,000 | 4 modern cores | 8–12 GB | Verified on a 12 GB server; the 8 GB variant was not tested separately |

Use an **SSD with consistent write performance** for PostgreSQL, particularly
for concurrent small writes. Consider NVMe for demanding workloads. Slow reads,
writes or synchronous persistence can increase latency and cause timeouts even
with CPU and memory available. The SSD result is not guaranteed for HDDs or
other slower storage. Allow space for board history, avatars, backups and
database maintenance.

Equal virtual core counts do not guarantee equal performance: core speed and
contention matter. Leave headroom on a shared server; for example, plan for
about 800 participants instead of 1,000. This illustrates a 20% reserve, not
another independently tested load point.

More cores alone do not speed up sequential work on one board. Test your chosen
server with representative data and activity before exceeding verified capacity;
raising a limit does not add resources.

## Installation limits

The defaults are **20 simultaneously occupied board slots and 50 connections
per board**. Explicit `boards.maxConcurrent` and `boards.maxConnectionsPerBoard`
values in `config.yml` take precedence. See the
[deployment guide](deployment_EN.md).

Boards can be created and stored regardless of free slots. A board occupies a
slot while connected users view it, including a completed retrospective; pending
authorized admissions and short reconnect reservations also count. Raising the
configured limits requires separate performance verification.
