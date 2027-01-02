# Workspace form navigation and refresh

Workspace editors belong to the navigation entry in which they were opened.
Rename editors also belong to their workspace and require the current owner role.
Leaving that entry or losing that scope removes the old editor and aborts its
browser save wait during layout cleanup, before an old response can select a
workspace or navigate to the dashboard. Pending controls are released on cleanup;
an abandoned request cannot unlock or close a later editor. Opening a new workspace
is a global action, so its own successful selection does not invalidate the form.

Aborting a browser wait does not undo a server write. The hook reconciles the list
after an abandoned save without selecting a new workspace or changing the current
route. If that immediate read finishes before the server commits, Refresh
workspaces can check again. A mounted create form now retains one UUID intent key
through retries, backed by the workspace creation receipt contract below. A new
form starts a distinct intent; an abandoned draft/key is not persisted across
navigation, cancellation, reload or sign-out.

Refresh workspaces is a real GET of the current memberships, exposed as a labelled
icon in the switcher heading. The initial idle view stays compact and quiet; read
feedback appears after an explicit refresh or reconciliation. An initial read
failure retains the initial retry flow; later refresh failures keep the last
loaded choices, selection and draft visible, with linked error/retry feedback.
Pending refreshes keep keyboard focus and block duplicate manual refreshes.
Successful writes abort older list reads before applying confirmed metadata, so a
delayed snapshot cannot undo a rename or remove a newly created workspace from
the picker. Refreshing memberships closes an unavailable/unauthorized rename
editor and lets existing route guards clear an inaccessible workspace view.

Workspace names keep their existing 80-character limit and show a draft count
linked through aria-describedby. Validation errors take precedence, then restore
the count description after correction. Counts are not live regions. Drafts stay
controlled through refresh. Inline form entry uses the existing restrained motion
and global prefers-reduced-motion override. Hints, read states and errors support
both themes; mobile navigation still owns focus containment and scroll recovery.

## Creation recovery

A create form sends its intent UUID as `Idempotency-Key`. POST /api/workspaces
validates the optional key and trimmed name, then serializes keyed attempts on the
actor's User row inside a transaction. Workspace, OWNER membership and
WorkspaceCreation receipt commit together. Receipts are unique by actor/key and
store a name fingerprint, not an extra plaintext name.

The first successful attempt returns 201. The same normalized name/key returns
200 with current workspace metadata without rewriting it. Reusing the key with a
changed name returns 409 and a savedWorkspaceId. Current ownership is checked
before revealing a result or conflict; lost membership/ownership returns 404.
A removed workspace leaves a null-target receipt and returns 410 without
recreating it. Deleting the actor cascades their receipts. Keyless callers retain
existing distinct-create behavior. No expiration/receipt cleanup is introduced.

Network/server errors keep the name and expose Retry creation. A revised draft
that conflicts stays visible, blocks further creation from that intent and offers
Open saved workspace. That action fetches current memberships before selecting
and navigating; read failures keep the recovery action and draft. It also obeys
existing navigation cleanup, so leaving cannot trigger a delayed redirect. A
removed result permits cancellation and a new, separate intent. These safeguards
apply to one mounted form, not unrelated keys, tabs, reloads or new forms.

Migration 20270102000000_workspace_creation_recovery adds the receipt table and
constraints. No external credentials are required. Verification uses disposable
PostgreSQL, concurrent API requests, committed-but-lost responses, name conflicts,
permission revocation and deletion tombstones, plus desktop/mobile Chromium,
keyboard navigation, reduced motion and production HTTPS smoke coverage.
