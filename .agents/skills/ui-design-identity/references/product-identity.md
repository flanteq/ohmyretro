# OhMyRetro — product-specific visual direction

This document defines **intent**, not a mandatory palette. It should not flatten an existing approved interface into a new generic theme.

## Product character

OhMyRetro is a collaborative retrospective board, not a VPN console, business analytics dashboard, CRM, or marketing SaaS landing page.

Primary interaction: several people contribute ideas, gather similar cards into stacks, vote, discuss, and leave with meaningful next steps. A facilitator manages phases and timing, but the interface should remain comfortable for ordinary participants.

Desired feeling: **human, focused, composed, conversational, dependable**. Welcoming without childish sticky-note kitsch; professional without an enterprise-admin appearance.

## Visual hierarchy

1. **Board** — the working surface. Column structure and visible ideas dominate.
2. **Cards and stacks** — content and relationships. Long or multiline text remains readable, nested cards remain recognizable, comments expand independently from groups.
3. **Team and phase** — clear presence, current stage, availability of actions, timer; not decorative dashboard KPIs.
4. **Controls** — contextual and predictable. Owner/moderator management should not visually overwhelm contributors.

## How to make it distinct

Pick a coherent set of discriminators and follow them through related screens:

- Board-first composition instead of a generic sidebar+metrics/cards SaaS shell.
- Distinct typography rhythm and editorial hierarchy for long human-written ideas.
- Purposeful columns and card surfaces, not decorative nesting of panels inside panels.
- A restrained accent strategy that serves collaboration; optional user-defined template/column colors remain meaningful.
- Interaction character: clear, consistent drag/group feedback and subtle motion that preserves spatial orientation.
- Empty states and microcopy that sound like a collaborative retro, not a marketing dashboard.

These are design opportunities. Choose based on existing UI and the owner's preferences, not as an order to rewrite everything.

## TunnelSlate comparison policy

TunnelSlate is a separate infrastructure-management project. It is known to have felt too visually similar to an early version of OhMyRetro. That is a *design risk*, not evidence of its exact colors, spacing, typography, or component styles.

- When screenshots/source of TunnelSlate are actually provided, compare composition, color distribution, typography, density, radii, buttons, and navigation; document **observed** similarities.
- When absent, do not invent a visual audit or claim verified uniqueness relative to TunnelSlate.
- Instead, derive OhMyRetro's distinctive language from the board workflow and preserve owner-approved design choices.
- Differentiation does not mean every shared UI convention is a flaw; forms, accessible buttons, and familiar interaction affordances may be similar.

## Existing implementation clues (verify in code before applying)

At the time this skill was authored, OhMyRetro used Vue 3, a distinct board page, reusable `RetroCard` and `ParticipantsPanel` components, adjustable column colors, dark/light themes, RU/EN localization, and animated grouping/movement. These are not immutable specifications; inspect the current repository as source of truth.

Never break: card/group/comment independent folding; role- and phase-based actions; edit lock visibility; WebSocket-driven changes; draft persistence; mobile navigation; user-selected templates.
