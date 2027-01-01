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
workspaces can check again. Workspace creation does not yet have the project/task
API idempotency receipt contract. A new form or a retry after uncertain creation
can still create a separate workspace; this change does not promise deduplication
or persistence of an abandoned draft.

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

No API, schema, migration or external credentials are required. Verification uses
real PostgreSQL-backed sessions and committed-but-held responses in desktop/mobile
Chromium, alongside existing workspace/API/keyboard/navigation coverage.
