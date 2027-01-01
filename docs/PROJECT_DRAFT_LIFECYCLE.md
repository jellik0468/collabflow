# Project form navigation and field guidance

Project create/edit forms own their browser save request. Leaving the form aborts
that wait, and the parent checks the signal before updating the project collection,
success feedback or route. A confirmation from an abandoned form cannot redirect a
new draft or replace metadata saved in a later editor.

This is browser lifecycle protection, not cancellation of a database write. A
project may already have been saved when the user leaves. The pending status says
so explicitly; returning to or refreshing the project list reads saved data.
Project creation retries now use the receipt contract documented in
[Project creation confirmation recovery](PROJECT_CREATION_RECOVERY.md). Leaving
a form does not persist its abandoned draft or prevent concurrent editors from
overwriting each other on the server.

Name and optional description fields show their existing 100/1,000-character
limits with draft counts linked through `aria-describedby`. The count uses the
same JavaScript string-length units as the input and API limits. Counts are not
live regions, avoiding announcements on every keystroke. Name validation gives
its specific error priority, then restores the count description after correction.
Drafts and counts remain in place after a failed save. Hints use light/dark text
colors and tabular numerals; they add no animation and preserve existing reduced
motion, focus, loading and validation behavior.

Navigation and field guidance alone need no database changes; confirmation
recovery requires its migration and API rollout as documented above. Browser
coverage uses a disposable
PostgreSQL database, holds real successful writes, navigates between project forms,
and verifies browser-request abort, saved data and the newer draft/metadata. It
also checks field descriptions, long drafts, failed saves and mobile overflow.
