# Move in

The principal can bring in a client list or one-off Karbon work. Both imports offer a preview before writing records.

## Import Karbon work

1. Export one-off work from Karbon and save the worksheet as a UTF-8 CSV. Include a stable **Work Item Key**, the work title, client name, work type, status, assignee, start date, and due date. Include the sub-status or the reviewer, manager, and partner when applicable.
2. Open **Move in → Karbon work import**, choose the CSV, and select **Preview Karbon work**. Blotter matches existing active clients, work types, open statuses, and staff. Check the mappings, omitted fields and reasons for every held row.
3. Import the mapped jobs. The result shows how many jobs were created, how many already existed, and which rows are still held. Open an imported job to see its Karbon key. Upload the same export again to reconcile it without creating duplicates.

The work import accepts up to 100 rows and 250 KB per file. Fix missing mappings in Blotter or correct the export before previewing again. Keep your source export for later reconciliation.

## Prepare a client list CSV

Use UTF-8 CSV with one header row, 1–2,000 client rows and a maximum file size of 1 MB. Quoted fields may contain commas, quotes and new lines.

| Column | Required | Rules |
| --- | --- | --- |
| `client_name` | Yes | 1–200 characters. |
| `client_id` | No | Previous system's identifier, up to 200 characters. Without it, identity is the client's name and tax ID. |
| `ein` | No | The client's EIN: empty or 9 digits; spaces and hyphens allowed. Give an EIN or a legacy ABN, not both. |
| `abn` | No | A legacy Australian Business Number from the first release: empty or 11 digits; spaces allowed. It is never relabeled as an EIN. The checksum is not checked. |
| `contact_name` | No | Up to 200 characters. |
| `contact_email` | No | Empty or one email address. Reminders go here. |
| `tags` | No | Up to 20 tags separated by semicolons. |
| `field:<key>` | When the field is required | One column per [client field](/docs/getting-started), named by its key, such as `field:service_tier`. Values follow the field's type and choices. A column for an unknown key stops the file. |

Additional columns stay in the stored original file and produce a warning; they are not imported. Duplicate identities or invalid rows stop the whole file, with row numbers in the preview.

The repository includes an [example client list](https://github.com/just-every/run-blotter/blob/main/fixtures/client-list.csv), including an extra column to demonstrate the warning.

## Preview and import

1. Open **Move in → Client list file** and choose your CSV, or paste it into **CSV contents**.
2. Press **Preview (dry run)**. Check the client list, counts, warnings and errors. No records are written by the preview.
3. Resolve any errors, preview again and press **Import these clients**. This imports exactly the file you reviewed. A changed file needs a new preview. Importing the same file again returns the same import instead of duplicating it.
4. Under **Import journal**, choose **View journal** to inspect progress, the original file's name and its SHA-256 hash. If a large import stops part-way, use **Resume**.

## Undo an import

Choose **Undo import** in the journal. Blotter removes imported clients unless they already have jobs or their details changed after import. The journal reports which clients were kept and why.

Imported clients work like any other client. Continue in [Clients & templates](/docs/jobs) when the list is ready.
