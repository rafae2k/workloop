# Product and interface design

An interface is right when a user gets their job done without thinking about the interface. Judge screens by tasks completed, not by how they look in a screenshot.

## Rules

1. **Start from the user's task and the states it goes through.** For each screen: what the user is trying to do, and how it looks when loading, empty, partially filled, in error, and done. Most UI bugs are missing states.

2. **Follow the usability heuristics** [1]: show system status; speak the user's language; let them undo and leave; be consistent; prevent errors before reporting them; recognition over recall; error messages say what went wrong and how to fix it; help is findable.

3. **Accessibility is a requirement, not a polish step.** Meet WCAG 2.2 AA [2]: every control works with the keyboard and has a visible focus; text contrast at least 4.5:1; images and icons have text alternatives; form fields have labels; nothing depends on color alone; touch targets are large enough.
   Enforced by: an automated accessibility check (axe-core) on each changed screen [6]; it catches part of the problems, the review questions cover the rest.

4. **Use the design system; do not invent.** Colors, spacing, type sizes, radii and shadows come from design tokens, and components from the existing library [5]. A one-off value is a bug unless the design step justifies it.
   Enforced by: lint against raw color and spacing values where the stack allows it.

5. **Hierarchy by size, weight and color, not by more boxes.** One primary action per view; secondary actions look secondary; group with spacing before adding borders; limit the type scale and palette [3].

6. **Respect familiar patterns.** Users spend most of their time in other products; match platform conventions [4][7][8] unless you have evidence that a new pattern works better.

7. **Copy is part of the design.** Buttons say the action ("Save address", not "OK"); errors say what to do; no internal jargon or IDs shown to users.

8. **Check it rendered, at the sizes people use.** Look at each changed screen at a phone width and a desktop width, in every state from rule 1, before calling it done. A visual snapshot catches regressions later [9].

## For the design step

- For each screen: the user task, the states (loading, empty, error, success, partial), and which existing components and tokens it uses.
- Any new component or token is justified, or replaced by an existing one.

## Review questions

- Which state (loading, empty, error, long text, many items) is missing or broken?
- Can it be used with the keyboard only, and does a screen reader get labels for every control?
- Is any color, spacing or font size hard-coded instead of a token?
- Is there more than one primary action competing on the screen?
- Does any message expose internal terms, codes, or blame the user without saying how to fix it?

## Sources

1. Jakob Nielsen, 10 Usability Heuristics for User Interface Design — https://www.nngroup.com/articles/ten-usability-heuristics/
2. W3C, Web Content Accessibility Guidelines (WCAG) 2.2 — https://www.w3.org/TR/WCAG22/
3. Adam Wathan, Steve Schoger, Refactoring UI — https://www.refactoringui.com/
4. Jon Yablonski, Laws of UX — https://lawsofux.com/
5. W3C Design Tokens Community Group — https://www.designtokens.org/
6. axe-core — https://github.com/dequelabs/axe-core
7. Apple Human Interface Guidelines — https://developer.apple.com/design/human-interface-guidelines
8. Material Design 3 — https://m3.material.io/
9. Playwright, Visual comparisons — https://playwright.dev/docs/test-snapshots
