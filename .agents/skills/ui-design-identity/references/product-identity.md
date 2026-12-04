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

## Classic visual system

- Panels and dialog shells use a 10 px radius, cards use 7 px, and buttons and inputs use 6 px. Badges use 4 px and small color markers use 2 px. Keep these shared roles when adding or reviewing components.
- Panel, card, menu, and dialog shadows have different purposes. Use the existing shadow tokens and check their separation in both modes. Standalone and nested ideas share a card surface and an author-and-action row. Indentation and stack layers convey the grouping.
- The column heading and counter carry most of the column color. The column body uses a 7% tint in both modes. Keep the heading and counter colors independent of the body tint through `--column-heading-tint`, `--column-count-tint`, and `--column-tint`. The card edge remains another cue for column membership. Keep radius, type, and spacing independent of the selected palette and column colors.
- Use the accepted Classic screens as a visual baseline. Read `frontend/src/style.css` for the live tokens. When available, `docs-internal/1.0.0/r01-02-visual-system.md` records the approval, exact values, and comparison screens.

## TunnelSlate comparison policy

TunnelSlate is a separate infrastructure-management project. It is known to have felt too visually similar to an early version of OhMyRetro. That is a *design risk*, not evidence of its exact colors, spacing, typography, or component styles.

- When screenshots/source of TunnelSlate are actually provided, compare composition, color distribution, typography, density, radii, buttons, and navigation; document **observed** similarities.
- When absent, do not invent a visual audit or claim verified uniqueness relative to TunnelSlate.
- Instead, derive OhMyRetro's distinctive language from the board workflow and preserve owner-approved design choices.
- Differentiation does not mean every shared UI convention is a flaw; forms, accessible buttons, and familiar interaction affordances may be similar.

## Existing implementation clues (verify in code before applying)

At the time this skill was authored, OhMyRetro used Vue 3, a distinct board page, reusable `RetroCard` and `ParticipantsPanel` components, adjustable column colors, dark/light themes, RU/EN localization, and animated grouping/movement. These are not immutable specifications; inspect the current repository as source of truth.

Never break: card/group/comment independent folding; role- and phase-based actions; edit lock visibility; WebSocket-driven changes; draft persistence; mobile navigation; user-selected templates.
