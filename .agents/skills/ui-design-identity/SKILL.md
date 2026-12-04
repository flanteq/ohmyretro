---
name: ui-design-identity
description: Use for OhMyRetro Vue UI design, redesign, visual polish, component styling, layout, responsive UX, accessibility, or design review. Preserve the product's distinct visual identity; avoid generic AI-generated SaaS/dashboard aesthetics. Do not use for backend-only changes.
---

# OhMyRetro — UI design identity

You are the design-thinking workflow used by the Frontend subagent, not a separate agent.
Your goal is to make OhMyRetro recognizable and coherent, not merely "modern".
Use the existing interface and the product's real workflows as the primary evidence.
Read `references/product-identity.md` for design direction. For visual review, read `references/review-checklist.md`.

This skill applies equally to any agent performing visual design work, including the PM / Tech Lead when implementing UI changes directly. Delegation is not required for minor changes, but the same visual quality standards apply regardless of the implementing agent.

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
7. **Design complete compositions, not isolated components.** A visually attractive button, card or panel is not sufficient if it looks inconsistent within the complete screen. Evaluate the relationships between elements, their alignment, hierarchy, proportions and surrounding whitespace.
8. **Treat visual consistency as a product-wide property.** When the PO identifies an inconsistency in one component, inspect other instances of the same semantic or visual pattern. Propose a systematic correction rather than waiting for the PO to identify each occurrence individually. Keep implementation within the approved scope.
9. **Do not confuse originality with unnecessary decoration.** Familiar, well-executed interaction patterns are preferable to novel but less usable alternatives. Visual identity must emerge from coherent design decisions, not arbitrary differences between components.
10. **Respect current approved decisions.** Approved visual decisions and current product requirements take precedence over historical assumptions in this skill and its references. Do not revive rejected design directions or introduce additional visual styles without explicit approval.

Use the full-button rules in [AGENTS.md](../../../AGENTS.md#product-and-interface-constraints)
when designing or reviewing a screen. Match existing buttons by what they do
and check the visible label, accessible name, icon and enabled, disabled and
focus states. Apply the same convention in forms, lists and confirmation dialogs.

## Workflow

### 1. Understand the real screen

- Read the user task, relevant project instructions, and current component/style code.
- Identify the primary user action and states (empty, populated, loading, disconnected, permissions, error, dark/light, mobile).
- Distinguish *function* from *decoration*: phase controls, card hierarchy, participant status, and voting are functional hierarchy.
- Inspect existing tokens in `frontend/src/style.css`, `frontend/src/pages/`, and `frontend/src/components/`; identify which decisions are already established.
- Gather optional user-provided screenshots/reference images. Do not require TunnelSlate access to proceed.
- Inspect the rendered screen as a whole before concentrating on individual components. Identify its dominant alignment axes, surface hierarchy, visual rhythm and distribution of attention.
- Compare equivalent actions and components across related screens. Check whether their visual appearance, wording, iconography, dimensions and interaction behavior communicate the same meaning.
- Distinguish a visual defect from a subjective design preference. Report both honestly, but do not present personal aesthetic choices as objective requirements.

### 2. Establish a product-specific design intention

State briefly:

- What should a participant recognize first?
- What should feel different from an admin/control panel?
- Which 2–3 visual decisions create identity (e.g., board composition, typography rhythm, card hierarchy, color distribution, navigation behavior)?
- Which existing decisions must remain stable?

Do **not** define originality as merely selecting a different accent hue.

Prefer an evolved, mature visual language over a collection of unrelated decorative styles. The current design direction should prioritize calm density, restrained depth, coherent geometry, readable content and purposeful color accents. Treat these as design principles, not permission to redesign the approved interface.

### 3. Choose the right level of intervention

- **Small fix / new component:** follow approved patterns; make the change directly and explain any deviation.
- **Design review:** identify concrete issues with file/component/viewport evidence, propose prioritized, testable remedies, and avoid editing unless requested.
- **Broad redesign:** offer 2–3 differentiated directions (not three palettes of the same dashboard); show implications for board, cards, roles, mobile and themes; wait for approval.

For substantial visual changes, establish the direction on complete representative screens before implementing isolated component changes across the application. Use comparable fixtures, content, viewport and interaction states. An approved board mockup establishes a visual direction; it does not by itself establish the scope of implementation or constitute acceptance of the entire application.

For iterative visual work, retain approved decisions between revisions. Do not reopen previously accepted geometry, typography or component behavior without a concrete reason. Each iteration should address the outstanding findings while preserving the accepted baseline.

### 4. Implement consistently

- Use and rationalize design tokens for color, spacing, type, radii and transitions; avoid repeated magic values when an established token fits.
- Let columns and cards remain the main workspace. The interface should support a live multi-person retrospective rather than visually competing with it.
- Color must convey structure and state; templates and custom column colors must retain their meaning. Do not make semantic information color-only.
- Keep a clear visual difference between *idea*, *vote count*, *comment*, *group stack*, *edit lock*, and *current phase*.
- Maintain keyboard focus visibility, semantic controls, usable hit targets, reasonable contrast, screen-reader cues, and `prefers-reduced-motion` behavior.
- Respect Russian and English text expansion, long cards, long names, multi-line content and compact/mobile layouts. No fixed heights that silently truncate important content.
- Animations should help people track changes in position/state; not make the board feel like a promo landing page.

#### 4.1. Composition and alignment

- Establish a coherent layout grid before adjusting individual visual details. Related panels should share meaningful horizontal and vertical alignment axes.
- Adjacent surfaces of equivalent hierarchy should have consistent external gaps, alignment and proportions unless their functional requirements justify a difference.
- Text, headings, metadata, form fields and actions belonging to the same content hierarchy should align to a common visual axis. Avoid accidental indentation caused by nested wrappers or redundant padding.
- Inspect the complete silhouette of the screen. Avoid awkward gaps, unexplained offsets, misaligned panel edges and nested rectangles that do not contribute to functional hierarchy.
- Use optical alignment when necessary. Equal CSS values are a means of achieving visual balance, not a substitute for judging the rendered result.

#### 4.2. Geometry and border radii

- Use a small, coherent hierarchy of radius tokens for major surfaces, nested cards, interactive controls and deliberately circular elements.
- Equivalent components should use equivalent radii. Differences between component categories must be intentional and visually understandable.
- Nested surfaces should have compatible geometry: their radii, padding and borders should produce coherent corners rather than conflicting silhouettes.
- Do not apply pill-shaped controls indiscriminately. Reserve fully rounded shapes for components whose purpose or established visual language justifies them.
- Prefer moderate, harmonious rounding over either arbitrary sharpness or excessive softness. Do not introduce global radius changes without considering their effect on complete screens.

#### 4.3. Surface hierarchy and depth

- Use borders, surface colors and shadows as complementary tools for communicating hierarchy and containment.
- Prefer a restrained elevation system with a limited number of meaningful levels. Shadows should distinguish surfaces rather than decorate every element.
- Avoid excessively heavy shadows, unnecessary floating cards and contradictory elevation between adjacent panels.
- Evaluate shadows and borders in dark mode separately. A shadow that provides clear depth in light mode may not provide sufficient separation on dark surfaces.
- Preserve functional subdivision within components. In particular, do not remove useful separation between card content and its author, voting, comment and action metadata solely to achieve a cleaner appearance.

#### 4.4. Density, spacing and typography

- Prioritize useful content density without sacrificing readability, comfortable interaction or clear hierarchy.
- Remove redundant headings, duplicated metadata, unnecessary wrappers and excessive spacing before reducing font sizes.
- Use a consistent spacing scale. Distinguish spacing within a semantic group from spacing between independent groups.
- Maintain a clear typographic hierarchy between page titles, section headings, primary content, labels and secondary metadata. Avoid unnecessary variations in font size and weight.
- Keep ordinary interface controls compact and proportionate. Larger controls should be justified by their importance, interaction requirements or accessibility.
- Distinguish the visible dimensions of a control from its effective interaction area. Compact iconography must not result in unreliable or inaccessible touch targets.

#### 4.5. Semantic consistency and control grouping

- Actions with equivalent meaning and importance should use consistent wording, iconography, component variants and visual treatment throughout the application. For example, creation actions should follow the same approved language pattern rather than mixing unrelated labels such as "New board", "Create task" and "Create profile". Apply the same principle independently to each supported language.
- Use consistent primary, secondary, destructive and contextual action variants. Do not assign primary styling merely because an action appears on a particular page.
- Functionally related inputs and actions should form visually coherent groups when appropriate. For example, timer values and their associated controls, or a numerical limit and its apply action, should not appear as unrelated floating elements.
- Keep control groups visually connected while preserving the individual accessibility, focus and interaction semantics of each control.
- Do not allow user-provided labels to determine the geometry of unrelated interface elements. Use appropriate wrapping, truncation and access to full content according to the purpose of the control.

#### 4.6. Color and visual accents

- Use color to reinforce information hierarchy, orientation and meaningful state. Avoid both excessive decoration and a monotonous interface in which important distinctions disappear.
- Retain the expressive and functional role of user-selected column colors. Column headers, counters and surfaces should provide sufficient visual distinction while allowing the cards themselves to remain readable.
- Keep personal palettes, light/dark mode and board-specific colors conceptually independent. Do not introduce accidental coupling between these settings.
- Check accent colors, secondary text, borders, hover states, selected states and disabled controls against their actual neighboring surfaces.
- Do not make an interface visually quiet by reducing the contrast of everything. Secondary information should remain readable, and interactive controls should remain recognizable.

#### 4.7. Visual architecture

- Translate approved visual patterns into shared components, common CSS rules and semantic tokens where this provides a concrete benefit. Avoid reproducing the same appearance through unrelated local declarations.
- Document legitimate contextual exceptions instead of forcing every component into one universal size or variant.
- Do not create a new UI framework, duplicate existing components or introduce speculative abstractions solely to prepare for hypothetical future styles.
- For appearance-only changes, avoid unnecessary coupling between presentation details and backend or database schema. New visual capabilities should not automatically require unrelated architectural changes. Escalate actual persistence and API requirements separately.
- If a visual setting is approved as application-wide, apply its design language consistently across all applicable pages, forms, dialogs and shared components. If its scope is narrower, state that scope explicitly.

### 5. Verify the result

Whenever tooling exists, inspect at least the affected screen in **light + dark**, **desktop + narrow mobile**, and the states the change touches. Suggested widths: ~1440px and ~390px; use ~320px for compact layouts if relevant.

Run relevant existing checks where feasible (for example, `pnpm run test:client` and targeted Playwright tests), noting the actual commands and results. Prefer the repository's isolated test environment when tests write data; never aim write-capable browser tests at a production board or database.

Use `references/review-checklist.md` to review visual identity and regressions. A screenshot alone does not replace interaction testing.

#### 5.1. Independent visual critique before handoff

Before presenting a design iteration to the PO, inspect the rendered result critically rather than merely confirming that the requested CSS changes were applied.

Ask:

- Do equivalent panels align and use coherent gaps?
- Do nested surfaces have compatible geometry and radii?
- Are buttons proportionate and consistent in appearance and meaning?
- Are functionally related controls visually grouped?
- Do headings, metadata and content align where expected?
- Is any heading, label, border or container redundant?
- Does the typography establish a clear hierarchy?
- Do shadows communicate meaningful depth without becoming excessive?
- Are column accents expressive without overwhelming the content?
- Does the complete screen look like a coherent product rather than a collection of independently styled components?
- Have previously accepted visual decisions been preserved?
- Could the PO's previous feedback apply to another instance of the same pattern?

Correct obvious inconsistencies within the approved scope before handoff. Present genuinely subjective tradeoffs as alternatives instead of guessing the PO's preference.

For substantial visual changes, provide comparable before/after screenshots. Inspect actual rendered pages rather than relying exclusively on source code, CSS values or isolated component mockups. Passing functional tests does not establish visual quality.

Apply verification proportionately. A minor spacing correction does not require a new design workshop or exhaustive screenshot matrix. Broad changes to shared tokens and components require broader visual regression coverage.

### 6. Optional complementary design skills

When Impeccable or another approved UI design skill is available, use its relevant critique, layout, typography, polish or extraction workflow where it adds value. External design guidance complements this skill rather than replacing it.

The priority is:

1. Current approved product requirements and PO decisions.
2. OhMyRetro's established visual identity and shared design system.
3. Relevant general design guidance from complementary skills.

Do not install additional skills, dependencies or tools without authorization. Do not introduce external design conventions merely because a complementary skill recommends them.

## Required handoff

For a design implementation or review, report succinctly:

1. **Intent:** how the result fits OhMyRetro specifically.
2. **Changes / findings:** affected components, tokens, states.
3. **Originality check:** which generic-template habits were avoided, and whether any actual TunnelSlate reference was available.
4. **Verification:** real viewport/theme checks and test results, plus unverified aspects.
5. **Owner decisions:** only unresolved design tradeoffs, if any.
6. **Visual self-review:** summarize any composition, alignment, geometry, density or semantic consistency issues identified and corrected before handoff. For substantial changes, include representative before/after screenshots.
7. **Systemic consistency:** identify whether the change establishes or modifies a reusable visual rule and which other components were checked for the same inconsistency. Report remaining intentional exceptions.

Do not claim an inaccessible reference was checked. Do not replace the user's product taste with your own unapproved brand guidelines.

**The goal is not to maximize the number of design changes. The goal is to achieve a coherent, visually mature and usable product with the smallest justified intervention.**
