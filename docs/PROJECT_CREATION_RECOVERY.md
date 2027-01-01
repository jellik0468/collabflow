# Project creation confirmation recovery

`POST /api/workspaces/:workspaceId/projects` accepts an optional UUID
`Idempotency-Key` header. The browser keeps one key for an open creation form,
including retries and revised drafts. Each new form gets a separate intent.

| Result | Status | Behavior |
| --- | --- | --- |
| First valid intent | 201 | Atomically creates one project and receipt. |
| Matching replay | 200 | Returns current saved metadata, including an archive state. |
| Same intent, different normalized fields | 409 | Returns `savedProjectId`; retains the revised draft for review. |
| The saved project was deleted | 410 | Retains its receipt tombstone; never recreates it. |
| Invalid key or fields | 400 | Does not consume the intent. |
| Current actor is not a workspace owner | 404 | Does not disclose a receipt or saved project. |

Keys are normalized to lowercase. Fingerprints use a canonical array of trimmed
name and description fields, independent of JSON property order. Receipts store
fingerprints, not project names/descriptions. Receipts are scoped by actor and
workspace, with database uniqueness and a workspace row lock serializing keyed
attempts. The project and receipt commit in one PostgreSQL transaction. Permission
is checked before looking up a receipt, including after owner demotion or removal.
Replays do not update project timestamps, undo edits or restore archived projects.
User/workspace deletion cleans up receipts; project deletion leaves a nullable
reference for a tombstone. Receipts remain for the actor/workspace lifetime.

The form retains its name, description and length hints after failed confirmation.
Retry creation confirms the same intent. Revised drafts after a committed attempt
show a keyboard-accessible Open saved project link and guidance for starting a
separate project; the form cannot implicitly resubmit that known conflict. A removed
project instead asks the user to close the form and start separately. Recovery uses
light/dark indigo styling and a restrained fade disabled by prefers-reduced-motion.
Leaving a form still aborts its browser wait; this does not undo a server commit.
Refreshing the list while a form is open may reveal a saved project; confirmation
upserts that project into the local collection without duplicating its entry.
A confirmed conflict/removal also refreshes the collection so recovery does not
leave a known-outdated empty or deleted-project entry on screen.

Limits: open-form keys/drafts do not survive closing the form or page reloads.
Legacy calls without a key remain independent creations. This protocol does not
provide concurrent-edit protection for PATCH operations. Apply the migration and
API before shipping the client; an older API ignores the header and cannot provide
these guarantees. No external credentials or public deployment are required for
local verification.
