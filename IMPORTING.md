# Move in: reviewed client and contact import

Blotter's first move-in kit brings a practice's client list across from a
spreadsheet or a previous practice tool. It runs on Base's import-kit: a dry run
first, an exact reviewed commit, a durable journal, resume for large files, and
undo. Generic CSV imports keep their original file in the journal.

For a generic client-list CSV, map source columns to the fields below in Move in without rewriting the file. The authenticated API also retains the original v1 fixed-column door for existing imports. See the [Move in guide](docs/move-in.md) for TaxDome Accounts CSV and ZIP imports.

## Import from Xero

The Xero import uses saved [Accounting API JSON responses](https://developer.xero.com/documentation/api/accounting/requests-and-responses). It reads the files offline. Save every page of [GET Contacts](https://developer.xero.com/documentation/api/accounting/contacts) with archived contacts included (`includeArchived=true`) and save the [GET Users](https://developer.xero.com/documentation/api/accounting/users) response. Collect them from the same Xero organization. The response `Id` identifies the request. Blotter relies on the exporter to supply the matching tenant ID in the manifest. Xero’s ordinary Contacts export downloads a CSV. The general CSV mapper can carry one contact card per row. Additional people in the same row (for example, `Person1Email`) stay in the archived CSV as unmapped columns. For a move that includes those people and current staff, this door requires the saved Accounting API responses. [Xero Contacts export](https://central.xero.com/0/article/Export-contacts-out-of-Xero)

Create a manifest like [the fictional practice example](fixtures/xero/move-in.json). `organizationId` is the source `xero-tenant-id`. `files` lists JSON paths relative to the manifest. In `currentStaff`, map each verified current Xero `UserID` to `principal`, `reviewer` or `preparer`. Check Xero's [Users screen](https://central.xero.com/0/article/View-the-users-in-an-organisation) for accepted membership. The Users response lacks that status. Omit pending, removed and unverified users. A principal mapping can only match the existing installation principal. Standard staff may map to preparer. A Xero financial adviser may map to preparer or reviewer. The existing principal must also have a supported current Xero role. Roles without a supported practitioner equivalent appear in the receipt. Existing accounts with a conflicting email, role or status stay as they are.

The company's agent can run the following from the Blotter checkout with an authorized principal session. Use a private mode-0600 file containing that session's Cookie header value. The principal must have completed Blotter's normal step-up before commit. Take a practice archive first if the destination already holds work.

```sh
node scripts/import-xero.mjs --origin "$BLOTTER_ORIGIN" --session-file "$SESSION_FILE" --manifest "$XERO_MANIFEST" --receipt preview.json
node scripts/import-xero.mjs --origin "$BLOTTER_ORIGIN" --session-file "$SESSION_FILE" --manifest "$XERO_MANIFEST" --approve "$REVIEWED_FINGERPRINT" --receipt applied.json
```

Review the first receipt before passing its fingerprint to the second command. The receipts name source rows by ID and file position and list field losses by name. They reconcile each entity's input, carried and reported-not-carried counts. Replaying the same approved input makes zero writes. Each approval belongs to the destination principal who previewed the files. A possible match to a client from another source is held for reconciliation. Changes to a previously imported identity that conflict with Blotter's current data are reported for reconciliation. Later exports can add new source IDs. The importer does not apply upstream edits or removals to records already in use.

| Source | Where it goes |
| --- | --- |
| Xero contact ID, name and status | A practice client with a stable identity scoped to the Xero organization. Active and archived states carry over. Privacy requests and merged identities are held. Use the surviving Xero contact after a merge. Xero doesn't identify Blotter's legal entity type. Imported records use Blotter's business default. |
| Xero account number, contact code, website, default currency and update timestamp | Labeled client profile fields. The source currency and timestamp are kept as recorded. The currency field has no effect on Blotter's billing settings. |
| Primary and additional contact cards | Entity-specific names, normalized email and the primary card's first usable international voice number. Same-email cards on separate clients stay separate. Accounting email-copy preferences convey no consent or portal grant. Archived clients' cards are inactive. |
| Confirmed-current users | Active members immediately after commit. Blotter creates no invitation, sign-in token or session. Current staff use the installation's normal sign-in and security policy. Xero's subscriber flag identifies its billing subscriber. |
| Optional `Invoices` and `Attachments` responses | The receipt counts each invoice, bill and attachment as not carried, including attachment listings embedded in contacts and invoices. Ledger history stays in the accounting archive. Attachment listings contain metadata and protected URLs, so the importer cannot produce Blotter documents from them. |

Blotter reads up to 50 responses, 2,000 top-level records and 1 MB of JSON per request. For paginated exports, compare each supplied file in `pages` with Xero’s `pageCount` and `itemCount`. Row totals cover the files supplied. Collect any missing pages before calling the move complete. A failed response, an unrecognized collection or outstanding source warnings produce a file-level error. Review optional unmapped fields such as accounting addresses, tax settings, unsupported phone numbers and accounting email preferences. Keep the original files in the practice's archive. Blotter stores the mapped records, their profile fields and the commit audit, with row-level details in the returned receipt.

## Import from Karbon

In Karbon, open **Contacts → Export** and download the contact details `.xlsx` workbook. In Blotter, sign in as principal, open **Move in**, select **Karbon contact details (.xlsx)**, and upload the workbook as downloaded. Run **Preview (dry run)**, review the warnings and duplicate decisions, then choose **Import these clients**. [Karbon export help](https://help.karbonhq.com/s/articles/1524449-export-download-and-edit-contact-data)

Blotter reads up to 2,000 rows across **Organizations** and **People** in a 1 MB workbook. It creates business and individual clients by their Karbon key and carries names, email and phone cards without granting access or consent. Repeated cards are grouped by key. Conflicts report the sheet and row. For a possible duplicate, an explicit match records provenance and leaves the native client and its permissions alone.

Preview lists omitted sheets and columns, such as groups, memberships, birth dates, addresses and other accounting fields. Explicitly private, hidden or unfamiliar visibility settings skip the client's rows. A phone Blotter cannot normalize is listed by sheet and row and can be added later in Clients with a country code. Work history and recurring schedules use separate exports.

The principal can download the exact workbook from the journal. Practice archives include these originals. Approved client erasure withdraws the entire original from each import linked to the erased record and fences older archives. Other clients' imported records stay. [Example workbook with fictional data](fixtures/karbon-contacts.xlsx)

## The shape

UTF-8 CSV (RFC 4180: quoted fields may contain commas, quotes and new lines),
one header row, 1 to 2,000 source rows, at most 1 MB. Repeated client IDs group contact rows into one entity when every mapped entity field agrees; conflicting entity or contact values block the whole preview.

| Column | Required | Rules |
| --- | --- | --- |
| `client_name` | yes | 1–200 characters |
| `client_id` | no | Your previous system's identifier, up to 200 characters. Without it, a client's identity is its name and tax ID (unchanged for legacy ABN rows). |
| `ein` | no | Empty, or 9 digits (spaces and hyphens allowed). Supply either EIN or legacy ABN, never both. |
| `abn` | no | Legacy Australian ABN only: empty, or 11 digits (spaces allowed); never relabelled as EIN. The checksum is not checked. |
| `contact_name` | no | Up to 200 characters |
| `contact_email` | no | Empty or one email address. Reminders go here. |
| `tags` | no | Up to 20 tags separated by semicolons, each up to 40 characters |
| `field:<key>` | when the field is required | One column per firm-defined client field, named by its key (for example `field:service_tier`). The value follows the field's type and choices; a required field must have a value. A column for an unknown key stops the file. |

The mapped format also accepts `entity_type` (individual, business or trust; default business), `contact_id` (stable within its entity, otherwise exact normalized email), `contact_phone`, `contact_roles` (primary;billing;tax;bookkeeping), `authorized`, `signer`, `portal`, `request_consent`, `email_consent` (literal true/false), and `consent_note`. These contact permission flags default false. A signer or portal contact requires explicit entity authority. Phone validation is the same as native contacts; a matching email on another entity never pools records or authority. Repeated contact identity with identical values is one relationship; differing values block preview. Up to thirty contacts belong to an imported entity. The single-contact v1 API retains its established entity collection authority for historical imports.

Possible duplicates (same normalized name or nonempty EIN/legacy tax id) require an explicit decision: keep a separate entity, or associate the source with a matching active entity of the same type. A match records source provenance only, never overwrites native fields or grants. Every supplied contact must exactly match that entity's existing contact values and permissions; conflicts need review in Clients or an explicit separate entity. CRM-004 remains the reviewed merge door. Source IDs and their associations survive later native merges and re-imports; changed source content or mapping is refused rather than overwriting the first import.

Any other column is kept in the stored original file and listed as a warning;
it is not imported. A conflicting identity or a row that breaks a rule stops the
whole file: the dry run lists every problem with its row number.

[fixtures/client-list.csv](fixtures/client-list.csv) is a complete example with
an extra `practice_notes` column.

### Bring in a Blotter client profiles export

A client profiles CSV contains names, source IDs and custom fields. Use a
practice archive for contacts, permissions, tags, jobs or other records. Before
importing into a different installation, define the same custom field keys,
types and choices. Move in preselects the matching columns, warns about any
unmapped columns and validates each value against the destination's rules.
Source IDs identify the imported records in the journal. The destination assigns
its own client IDs.

Upload the original download. Keep the `blotter_profile_csv_v1` column, which
lets Move in decode the spreadsheet-safe quoting and recover the saved values.
For a file above the 2,000-row or 1 MB import limit, split it into smaller
files and keep the full header in each one.

## Steps

1. **Move in → Client list file:** choose the CSV (or paste it), then choose each source column in Map CSV columns.
2. **Preview (dry run):** nothing is written. Check the counts, errors and
   warnings, entity/contact permissions and possible duplicates. Choose every duplicate decision and preview again.
3. **Import these clients:** commits exactly the file, field mapping and duplicate decisions you previewed. If the file
   or mapping/decisions changed since the preview, Blotter refuses and asks for a new preview.
   Importing the same file again returns the same import instead of duplicating it.
4. **View journal:** the job's state, the original file's name and SHA-256, and
   after an undo, what was removed and what was kept.
5. **Resume** finishes a large import that stopped part-way.
6. **Undo import** removes the imported clients, except any client that already
   has native dependent work, another source association, or whose entity/contact details changed since the import; the journal says which
   were kept and why.

Only the principal can import. Imported clients behave like any other client.

The mapped import journal retains the original UTF-8 bytes, selected mapping, duplicate decisions and stable source identities. Only the principal can read it. Practice archives carry the journal, original and relationships; source matches never make private originals public. Resume uses the retained reviewed plan, including after archive restore. Undo removes untouched newly created contacts/entities and source-only matches, preserving every matched native entity and all conflicting/native work.

## Import a segment CSV

Download a segment as the principal from **Clients & templates → Segments**.
The CSV carries client IDs as source identifiers, names and saved custom field
values. For contacts, tags, group membership, lifecycle or work history, use a
practice archive to restore the whole installation.
Erasure previews identify which segment downloads included the client and who
downloaded them. The downloader is responsible for the external copies.

Define the same field keys, types and choices at the destination, then choose
the original CSV in **Move in**. Blotter maps the profile columns automatically.
Keep the `blotter_segment_csv_v1` column in the file so the importer can reverse
the apostrophes used to escape spreadsheet formulas. Review any warnings,
missing required values or duplicate matches before committing. Use an export
of a narrower segment if it exceeds the import limits above.

## Explicit email marketing consent (MSG-002)

Marketing columns are never mapped automatically. Select the source columns explicitly:

| Field | Meaning |
| --- | --- |
| `marketing_opt_in` | Literal `true` records an evidenced opt-in; false/blank grants nothing. |
| `marketing_status` | `subscribed` alone grants nothing. `unsubscribed`, `bounced` and `complained` always record withdrawals, overriding an opt-in on the same row. |
| `marketing_captured_at` | ISO date/time with `Z` or an explicit offset; required for grants. A withdrawal without a capture date takes effect at import recording time. |
| `marketing_wording`, `marketing_wording_version` | Exact consent text and its version, required for grants. |
| `marketing_language` | Language label, default `en`. |
| `marketing_evidence` | Source evidence, required for grants; withdrawals otherwise retain their source status as evidence. |

Review the separate Imported marketing consent list. The principal must check the attestation before committing any grants; the API requires `marketingAttested: true` on `/api/blotter/import/commit`. Preview never writes. Editing the mapping clears the preview and attestation. Source file, mapping and decisions are bound to the exact fingerprint. A missing capture date, wording/version or evidence on an explicit opt-in blocks commit.

Grants belong to their contact relationship; withdrawals apply to that address across the firm. Neither grants nor withdrawals change ordinary email consent or portal access. A provenance-only match cannot add marketing grants: record the contact's evidence through the existing native consent door instead. Source withdrawals may apply to an exactly matched native contact without changing its permissions.

Consent and attributed client history share the import's atomic owner-guarded commit. Replay and resume add no duplicate consent. Undo retains append-only consent and the contact/entity it depends on, with a retained disposition in the journal. Practice archives retain consent and originals, exclude unsubscribe tokens, and hold marketing until the principal confirms the log—even when an import is resumed after restoring an empty log. Client-wide erasure, hashed suppression on erasure and full incumbent migration remain unfinished carriers for this consent mapping.

## Karbon work

In Karbon, export the Work view for the one-off work you want to move. Save
the work worksheet as a UTF-8 CSV and include a stable Karbon work item key
for each row. In Blotter, open **Move in → Karbon work import** and upload
the CSV. A file can contain up to 100 work rows and 250 KB. For a larger
export, split the rows into files with the same header.

| CSV column | Blotter mapping |
| --- | --- |
| Work Item Key | Stable, case-sensitive Karbon source ID. |
| Work Title | Title of the new job. |
| Client Name | Exact name of an existing active client, ignoring case. |
| Work Type | Exact name of an existing work type with a default template, ignoring case. |
| Status | An open Blotter stage or a unique permitted sub-status. Use an optional Sub-status column to supply the stage and sub-status separately. |
| Assignee | Active team member's email or exact display name. |
| Reviewer, Manager, Partner | Optional active staff emails or exact display names. The reviewer defaults to the principal. Supply the manager or partner when the work type requires one. |
| Start Date or Period Start, and Due Date | Use YYYY-MM-DD or US M/D/YYYY. Start Date is used as the job period start when Period Start is absent. |

Choose **Preview Karbon work** to see the mapped records, counts, ignored
columns, populated fields omitted from each row and the reasons for held rows.
When both an email and a name are supplied for a staff role, Blotter uses
the email. When Period Start and Start Date are both supplied, it uses Period
Start. Keep the export for fields that Blotter leaves out. A held row can be re-previewed after
fixing the export or setting up the missing record in Blotter. The import
holds duplicate source IDs, conflicting client/template/period combinations,
identified recurring work, and statuses that need native review or protected
e-file evidence. When the export does not identify recurring work, filter
it to one-off jobs in Karbon before saving the CSV.

**Import mapped jobs** writes the ready rows together. New jobs carry the
reviewed open stage and assignments, with the Blotter work type's default time
budget if configured. They start with zero fixed fees and no copied template
checklist, requests, or payment instructions. A Karbon job can join an
automation only when it appears in the saved rule preview and the principal
activates that version. Open a job from the report to
see its Karbon key as principal. The same file can be replayed safely and the
report links to the existing jobs. Keep your export for correcting held
rows and later reconciliation. Blotter retains the imported work key and
audit entry and carries them in a native archive.
