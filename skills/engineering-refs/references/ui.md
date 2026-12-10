# User interface

This file helps with decisions about usability, accessibility (WCAG 2.2) and visual hierarchy in back-office and customer-facing screens.

## System status and errors with a way out (heuristics 1 and 9)

- **Source**: Jakob Nielsen, "10 Usability Heuristics for User Interface Design", NN/G (revised 2024-01-30), <https://www.nngroup.com/articles/ten-usability-heuristics/>, checked on 2026-12-10.
- **What it teaches**: The system shows what is happening, in reasonable time. The error message uses plain language, says what went wrong and suggests a way out, without an error code.
- **When to use**: In every card, table and screen that loads data or can fail.
- **When not to use**: These are rules of thumb, not a specification. They give the direction, not the right text or timing.

## Confirm before deleting and leave an exit (heuristics 3 and 5)

- **Source**: Jakob Nielsen, "10 Usability Heuristics for User Interface Design", NN/G, <https://www.nngroup.com/articles/ten-usability-heuristics/>, checked on 2026-12-10.
- **What it teaches**: Someone who makes a mistake needs a clearly marked exit (Cancel, undo). Better still is preventing the error, or asking for confirmation before the user commits. Priority: costly errors first, then annoyances.
- **When to use**: In destructive or irreversible actions (deleting a key, cancelling, resending).
- **When not to use**: Do not put a confirmation on every action. Too many confirmations train automatic clicking (our opinion).

## Status messages reach screen readers (WCAG 4.1.3)

- **Source**: W3C WAI, "Understanding SC 4.1.3 Status Messages" (WCAG 2.2, level AA), <https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html>, checked on 2026-12-10.
- **What it teaches**: A message about a result, waiting, progress or error that appears without moving focus must be exposed through a role or property, so assistive technology announces it without interrupting. A change of context, which already moves focus, is out of scope.
- **When to use**: In loading skeletons, success notices and field errors that appear on screen.
- **When not to use**: A list of search results is not a status message; only the short text about it ("18 results") is.

## Pointer targets of at least 24 px (WCAG 2.5.8)

- **Source**: W3C WAI, "Understanding SC 2.5.8 Target Size (Minimum)" (WCAG 2.2, level AA), <https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html>, checked on 2026-12-10.
- **What it teaches**: The pointer target is at least 24 by 24 CSS pixels, or has enough space around it. There are exceptions (a link inside a sentence, a browser-provided control). The page recommends aiming above the minimum for important controls.
- **When to use**: In icon buttons, table row actions and any new small control.
- **When not to use**: Do not treat 24 px as a comfortable target on screens used mostly on phones.

## Do not ask again for what the user already entered (WCAG 3.3.7)

- **Source**: W3C WAI, "Understanding SC 3.3.7 Redundant Entry" (WCAG 2.2, level A), <https://www.w3.org/WAI/WCAG22/Understanding/redundant-entry.html>, checked on 2026-12-10.
- **What it teaches**: Within the same process, data already entered comes prefilled or is available to select. Exceptions: when re-entering is essential, for security, or when the data is no longer valid. Browser autofill is not enough.
- **When to use**: In multi-step flows (changing a card, cancelling, editing an address).
- **When not to use**: The rule applies within a process; it does not require storing data between sessions.

## Labels are a last resort, not a starting point

- **Source**: Adam Wathan and Steve Schoger, "Labels are a last resort", Refactoring UI, <https://refactoringui.com/previews/labels-are-a-last-resort>, checked on 2026-12-10.
- **What it teaches**: The "label: value" pair gives everything the same weight. Often the format says what it is (email, price), or label and value can be combined ("12 in stock"). When the label is needed, it is a supporting element: smaller, lower contrast. On a lookup page, where the user scans for the label, it is worth emphasizing it.
- **When to use**: In customer, order and subscription detail views, where a lot of database data appears in rows.
- **When not to use**: In forms, which the page itself excludes, and in lookup screens where the user scans by label.

## Action hierarchy, borders and emphasis

- **Source**: Adam Wathan and Steve Schoger, "7 Practical Tips for Cheating at Design", Medium (Refactoring UI), 2018-02-20, <https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886>, checked on 2026-12-10.
- **What it teaches**: Build hierarchy with color and weight, not only font size. Separate elements with space or a different background before reaching for a border. In buttons, the primary action is obvious, the secondary is clear but quiet, and the tertiary looks like a link. A destructive action is not always red; strong red is kept for when it is the main action, as in a confirmation.
- **When to use**: When building a new screen and when reviewing a button that "shouts" without being the main action.
- **When not to use**: As dogma about color. The source is from 2018 and has two authors; it is a reading criterion, not a standard.

## Not checked

- The book Refactoring UI: read only the preview "Labels are a last resort", the table of contents on the site and the Medium article (tips 1, 4 and 7; the others only by title).
- The full WCAG 2.2 Quick Reference: opened and read only the start. Criteria 2.5.8, 4.1.3 and 3.3.7 were read in their own "Understanding" pages.
- WCAG 1.4.3 (contrast) and 2.4.11 (focus not obscured): not opened.
- Full NN/G articles for each heuristic: read only the summary page (up to the start of heuristic 10).
