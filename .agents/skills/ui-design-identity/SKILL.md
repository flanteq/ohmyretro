---
name: ui-design-identity
description: Use for OhMyRetro Vue UI design, redesign, visual polish, component styling, layout, responsive UX, accessibility, or design review. Preserve the product's distinct visual identity; avoid generic AI-generated SaaS/dashboard aesthetics. Do not use for backend-only changes.
---

# OhMyRetro — UI design identity

You are the design-thinking workflow used by the **Frontend** subagent, not a separate agent.
Your goal is to make OhMyRetro recognizable and coherent, not merely "modern".
Use the existing interface and the product's real workflows as the primary evidence.
Read `references/product-identity.md` for design direction. For visual review, read `references/review-checklist.md`.

## Trigger and scope

Use this skill when a task changes or evaluates **visual design, UX, layout, component styling, interactions, motion, accessibility, responsive states, or visual consistency**.
Do not invoke for an unrelated backend bug, SQL migration, or purely mechanical change with no UI impact.
A one-line CSS fix does not require a design workshop; apply the principles proportionately.

## Ground rules

1. **Do not copy a default AI look.** No automatic purple/blue gradients, glassmorphism, giant rounded cards, decorative glows, stock hero sections, or universal SaaS dashboards. None is categorically forbidden; each needs a product-specific reason.
2. **Do not hallucinate references.** TunnelSlate is a *different product*, but its source code and screenshots may not be available. Never claim to have compared its palette/layout without actually seeing it. If references are unavailable, explicitly say so and use OhMyRetro's own product goals and current UI as your baseline.
3. **Preserve accepted behavior.** Do not remove, redesign away, or weaken existing board functionality to chase aesthetics: guest login, templates and column colors, phases, server timers, sorting, grouping, comments, votes, permissions, presence, edit locks, draft persistence, light/dark themes, and RU/EN translations. Confirm the relevant behavior in current code; do not assume this list replaces project requirements.
4. **No surprise redesigns.** For a large visual rework, provide 2–3 genuinely different directions with rationale, tradeoffs, and a recommended approach, then request owner/PM approval *before* broad implementation. For scoped fixes and preapproved directions, implement without unnecessary ceremony.
5. **Keep changes scoped.** Respect existing Vue components, reactive state, server-side authorization and WebSocket contracts. Prefer coherent styling tokens and reusable patterns over one-off overrides. Avoid dependencies or image assets unless they solve a demonstrated problem.
6. **Honest evidence.** If no browser/screenshot tools are available, report that visual verification is unperformed. Never invent screenshots, pass results, or reference comparisons.

## Workflow

### 1. Understand the real screen

- Read the user task, relevant project instructions, and current component/style code.
- Identify the primary user action and states (empty, populated, loading, disconnected, permissions, error, dark/light, mobile).
- Distinguish *function* from *decoration*: phase controls, card hierarchy, participant status, and voting are functional hierarchy.
- Inspect existing tokens in `frontend/src/style.css`, `frontend/src/pages/`, and `frontend/src/components/`; identify which decisions are already established.
- Gather optional user-provided screenshots/reference images. Do not require TunnelSlate access to proceed.

### 2. Establish a product-specific design intention

State briefly:
- What should a participant recognize first?
- What should feel different from an admin/control panel?
- Which 2–3 visual decisions create identity (e.g., board composition, typography rhythm, card hierarchy, color distribution, navigation behavior)?
- Which existing decisions must remain stable?

Do **not** define originality as merely selecting a different accent hue.

### 3. Choose the right level of intervention

- **Small fix / new component:** follow approved patterns; make the change directly and explain any deviation.
- **Design review:** identify concrete issues with file/component/viewport evidence, propose prioritized, testable remedies, and avoid editing unless requested.
- **Broad redesign:** offer 2–3 differentiated directions (not three palettes of the same dashboard); show implications for board, cards, roles, mobile and themes; wait for approval.

### 4. Implement consistently

- Use and rationalize design tokens for color, spacing, type, radii and transitions; avoid repeated magic values when an established token fits.
- Let columns and cards remain the main workspace. The interface should support a live multi-person retrospective rather than visually competing with it.
- Color must convey structure and state; templates and custom column colors must retain their meaning. Do not make semantic information color-only.
- Keep a clear visual difference between *idea*, *vote count*, *comment*, *group stack*, *edit lock*, and *current phase*.
- Maintain keyboard focus visibility, semantic controls, usable hit targets, reasonable contrast, screen-reader cues, and `prefers-reduced-motion` behavior.
- Respect Russian and English text expansion, long cards, long names, multi-line content and compact/mobile layouts. No fixed heights that silently truncate important content.
- Animations should help people track changes in position/state; not make the board feel like a promo landing page.

### 5. Verify the result

Whenever tooling exists, inspect at least the affected screen in **light + dark**, **desktop + narrow mobile**, and the states the change touches. Suggested widths: ~1440px and ~390px; use ~320px for compact layouts if relevant.

Run relevant existing checks where feasible (for example, `pnpm run test:client` and targeted Playwright tests), noting the actual commands and results. Prefer the repository's isolated test environment when tests write data; never aim write-capable browser tests at a production board or database.

Use `references/review-checklist.md` to review visual identity and regressions. A screenshot alone does not replace interaction testing.

## Required handoff

For a design implementation or review, report succinctly:

1. **Intent:** how the result fits OhMyRetro specifically.
2. **Changes / findings:** affected components, tokens, states.
3. **Originality check:** which generic-template habits were avoided, and whether any actual TunnelSlate reference was available.
4. **Verification:** real viewport/theme checks and test results, plus unverified aspects.
5. **Owner decisions:** only unresolved design tradeoffs, if any.

Do not claim an inaccessible reference was checked. Do not replace the user's product taste with your own unapproved brand guidelines.
