# Task creation recovery

The web task form sends an `Idempotency-Key` UUID for a creation attempt. It keeps that key through failed confirmations and retries. Closing the form ends the draft's attempt; opening a separate draft uses a new key. Its pending browser save is aborted so an old confirmation cannot replace the new draft; this does not undo a server commit. Editing an existing task continues to use its version check.

The API scopes creation receipts to the authenticated user and project. A PostgreSQL transaction locks the project row before reading or writing the receipt. The task, assignment notification and receipt commit together. Receipts store a normalized-request fingerprint rather than a second copy of task text. Concurrent retries cannot create a second task or assignment notification.

| Request | Result |
| --- | --- |
| First valid keyed create | `201`, new task |
| Same actor/project/key and normalized details | `200`, current saved task |
| Same receipt, different details | `409`, `savedTaskId` for reviewing the existing task |
| Receipt whose task was deleted | `410`; no task is recreated |
| Revoked membership, inaccessible or archived project | `404`, without exposing receipt data |
| Invalid key | `400` |
| Request without a key | Existing non-idempotent `201` behavior, for compatibility |

Details are normalized by the existing task validator before comparison. Receipts persist for the lifetime of their user/project and retain a null task reference after task deletion. User/project deletion removes their receipts. There is no time-based expiry that could turn an old replay into a new create.

An interrupted confirmation retains every form field and offers **Retry creation**. If the task exists but the user revised the draft, the form retains those revisions and offers **Open saved task**. It does not silently apply those revisions to the original task. Starting a separate task is a new, explicit draft.

Deploy the migration and API before the updated web client. Older APIs ignore the header and cannot guarantee retry safety. This mechanism does not persist unsaved drafts across browser reloads or provide offline task creation.

Verification uses disposable PostgreSQL, concurrent API requests, receipt/notification counts, permission revocation, archive/deletion checks, migration drift checks and real desktop/mobile Chromium flows. Public deployment and real SMTP delivery require separate external configuration.
