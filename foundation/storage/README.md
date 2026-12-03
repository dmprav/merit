# Store and read private files

Use `createFileStorage` from `@merit/storage` with the
[server’s S3 adapter](../../app/src/server/file-objects.server.ts). The foundation
stores immutable bytes in a private bucket. Each capability owns its attachment
rows, including the relationship to its resource, filename, media type, uploader,
version history, and access rules.

## Write an attachment

Authorize the upload on the owning resource. For a file that must not outlive a failed
registration, call `storage.prepareFile(bytes)`, persist that `FileReference` in the
attachment row, then `storage.putFile(reference, bytes)`. If the write fails, delete
the row. `storage.writeFile(bytes)` still creates the object immediately; use it only
when a later reconciliation pass may delete an unreferenced object. The reference
contains the server-generated object key, byte length, and SHA-256 digest.
Applications reserves a private reference in `application_pdfs` before writing bytes.
Demo samples store a sample name and no object. Saving intake binds the file to its
application. A material version or working revision carries the file ID, filename,
and size. Earlier material versions keep their original files.

Each real upload creates a fresh object, including uploads with identical bytes. The owner
handles request retries and concurrent saves using its command receipt or a unique
constraint in its transaction. When a prior request committed, return the saved
attachment. A reserved row with no object can remain if the process stops after the
reservation and before the write; reading it fails, and the unattached cap bounds how
many such rows a workspace can hold.

## Read an attachment

Look up the attachment through the capability’s authorized resource query. Pass
its persisted reference to `storage.readFile(reference)` after releasing the
database connection. The S3 adapter validates the object key, bounds the download
to the recorded length, and rejects incomplete reads. The foundation checks the
length and digest before returning the bytes. Keep bucket credentials and
reference resolution on the server.

## Configure a bucket

Use a dedicated private bucket that accepts path-style S3 GET and conditional PUT
with Signature Version 4, supports `If-None-Match: *`, and denies anonymous reads.
Writes use `application/octet-stream`. Bucket names must exclude adjacent periods.
The bucket and any intervening proxy must honor `Accept-Encoding: identity` on
GET and return the original object length. Give the server credentials to create, read,
delete, and list objects under `files/`. Production provider selection and provisioning belong to
deployment.

Set `FILE_STORAGE_ENDPOINT`, `FILE_STORAGE_REGION`, `FILE_STORAGE_BUCKET`,
`FILE_STORAGE_ACCESS_KEY_ID`, and `FILE_STORAGE_SECRET_ACCESS_KEY` in the Node
server environment. Restart the server after changing these settings. Missing or
invalid settings cause file operations to fail. Use HTTPS outside loopback. For
local development, `docker compose up -d --wait` starts a private SeaweedFS bucket
in a named volume.
The [environment example](../../app/.env.example) contains the matching settings.

## Retention and recovery

Each attachment owner decides how long its current and historical references
must stay readable. Retain recoverable object copies for the lifetime of database
backups that refer to them. After a restore, verify the referenced bytes before
resuming cleanup.

Deleting an `application_pdfs` row, including a cascade from its round, case, or
demo workspace, inserts the object key into `pending_file_deletions` in the same
transaction. Sample rows have no key and enqueue nothing.
`vp run @merit/app#demo:cleanup` invokes the Applications maintenance command
after removing expired demos and guest accounts. Applications deletes queued
objects before acknowledging them. It also deletes objects under `files/` that
are at least a day old and have no `application_pdfs` reference. That age leaves
an in-flight upload alone.
Run it only with the maintenance credential of the PostgreSQL primary that owns
this bucket, together with that bucket's file-storage settings. The command stops
when row security would hide attachment rows. A restored, copied, or staging
database does not account for every object in the live bucket, so leave cleanup
pointed at the primary.
Do not delete a key that is still in `application_pdfs`, including a staged upload
a manager can still save from a local draft.
