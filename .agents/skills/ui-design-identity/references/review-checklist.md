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

## Classic verification

- Check the 10/7/6 px panel, card, and control hierarchy across the board, lists, forms, profile, and dialogs. Inspect how closely nested corners meet and where shadows end at a scrolling edge.
- Compare the same cards, columns, and open states before and after shared token changes. Check leading and trailing column shadows, expanded stacks and comments, and the same author-and-action surface on nested and standalone cards.
- Sample existing palettes in light and dark modes. Verify the contrast of column headings, card counts, phases, roles, and active states against their rendered surfaces. Color reinforces the visible labels for columns and controls.
- Check narrow screens at 320, 390, and 430 px and desktop at 1440 px, including RU/EN text, focus return in overlay panels, and usable touch targets. Record clipped or shortened labels with the exact width and state.

## Follow-up audit and classification

- Verify previously agreed changes against their acceptance criteria. Explore additional user journeys in a separate pass and record their findings separately.
- Compare Nielsen scores using the same journeys, application states, viewports, and criteria. Give any expanded assessment its own scope and score. Record which baseline was tested, which cases were comparable, and which comparisons remain unverified.
- Classify findings as reproduced functional defects, measured accessibility or readability failures, confirmed regressions, pre-existing behavior, expert hypotheses or preferences, or deliberate product trade-offs. Reproduce a claimed regression on the candidate and check the same steps on the agreed baseline before assigning that label.
- Use detector flags and expert proposals as leads for verification. Implementation scope follows evidence and Product Owner decisions. Preserve approved interactions, density, and the Classic design system. The audit checks the quality of the changes against the agreed criteria.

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
