# Visual review rubric — OhMyRetro

Use this as a **small evidence-based checklist**, not as a mechanical demand to redesign every screen. Review only areas affected by the task, plus adjacent regressions.

## Identity (1–5, with evidence)

- Does the screen read as a *collaborative retrospective board*, or a generic admin dashboard?
- Can its layout/typography/motion be explained by user workflows, rather than fashion?
- Is there a coherent visual vocabulary across board, login, My Boards, profile and dialogs?
- Do color, spacing and shape choices avoid accidental "same template, different logo" syndrome?
- If supplied, what *specific observed* TunnelSlate similarities should be avoided? If absent, mark comparison **not performed**.

## Functional clarity (pass / issue with location)

- Current phase, timer and participant status can be understood at a glance.
- Columns, parents, children, votes and comments have distinguishable affordances.
- Card text stays readable with long, multiline content and multilingual labels.
- Grouping and moving previews reflect actual eventual actions; no surprise visual jump.
- Disabled or restricted actions are not visually misleading; roles and phases still govern availability.
- Loading, disconnected, error, empty and closed board states remain legible.

## Accessibility and adaptive design

- Keyboard focus is visible; controls have discernible labels and usable hit areas.
- Contrast is adequate in **both** themes; color is not the only information channel.
- Reduced-motion preferences remove nonessential animation.
- Mobile widths (~390px, optionally 320px) do not clip cards, menus, text, controls or column affordances.
- Long names and Russian translations do not break layout.

## Common model-generated design smells — inspect, don't blindly ban

- Repeated glowing gradients, gratuitous glass panels and accent-purple everywhere.
- Every content item embedded in another large rounded white card.
- Decorative icons where labels or hierarchy would communicate better.
- Excessive whitespace that hides active board content below the fold.
- One-off CSS overrides accumulating without a design-token rationale.
- A sidebar, topbar and KPI row copied from dashboard conventions when the board itself needs space.
- Animations purely for impressiveness instead of tracking actual object movement.

## Suggested evidence / handoff format

| Finding | Evidence (component, state, viewport) | Impact | Proposed fix | Status |
|---|---|---|---|---|
| Example: comment contrast too low | `RetroCard`, dark mode, 390px | Hard to read discussion | Adjust text token and verify contrast | Proposed |

For completed implementation, report actual verification performed. If no browser access was available, say **not visually verified**; don't substitute confident prose for observation.
