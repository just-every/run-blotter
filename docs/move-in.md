# Move in

Bring your client list from a spreadsheet or another practice tool, with a preview before anything is imported.

Only the principal can import. For a general CSV, choose its source columns in **Map CSV columns**. For Karbon, use the contact details workbook.

## Move in from Xero

For a reviewed move of Xero client records, additional contacts and confirmed-current staff, use the [Xero import instructions](https://github.com/just-every/run-blotter/blob/main/IMPORTING.md#import-from-xero). The agent submits saved Accounting API JSON to the principal's import door. Preview lists what will carry and why any row or field cannot carry. Commit keeps people active without sending invitations.

## Move in from Karbon

In Karbon, open **Contacts → Export** and download the contact details `.xlsx` workbook. In Blotter, open **Move in**, select **Karbon contact details (.xlsx)** and choose the downloaded file. Run **Preview (dry run)**, review the warnings and any duplicate decisions, then choose **Import these clients**. [Karbon export help](https://help.karbonhq.com/s/articles/1524449-export-download-and-edit-contact-data)

Blotter imports businesses from **Organizations** and individuals from **People**, including their names, email and phone cards. Repeated Client Keys group cards under one client. The preview identifies omitted columns and sheets, including group memberships and birth dates, and flags skipped restricted clients and phone numbers that need a country code. Work and recurring schedules have separate exports. The limit is 2,000 contact rows and 1 MB.

Open **View journal** to download the original workbook or review undo. Approved client erasure withdraws the workbook from linked imports while preserving other clients' imported records.
Only the principal can import. You can map a client CSV or load a recognized export directly.

## TaxDome Accounts

In TaxDome, go to **Clients → Accounts** and choose the export icon. Download the ZIP from TaxDome’s email and open it in **Move in → Client list file**. You can also choose the CSV from inside the ZIP. Blotter detects the export and maps account IDs, names, types, tags and linked contact names. Preview, review duplicate choices and commit as usual. The journal keeps the original CSV name and SHA-256. [TaxDome export instructions](https://help.taxdome.com/article/278-how-do-i-back-up-all-my-account-data#export-accounts)

Account IDs distinguish accounts with the same name. Company accounts become businesses. Blank and `other` types become businesses with a preview warning. Linked names become contact records with no access or consent. Use the additional mapping controls for firm-defined client fields. Preview lists columns retained only in the protected CSV, which can include state, timestamps, billing figures, assignments, notes and login-related fields. Newly created clients start active. A match records provenance and keeps the existing client's fields and permissions. Contact details such as email addresses and phone numbers are in TaxDome’s separate Contacts export.

Use the UTF-8 export as downloaded. Move in accepts up to 2,000 CSV rows and 1 MB of uncompressed CSV data. A ZIP may be up to 2 MB and must contain a single CSV.

Client erasure withdraws any shared original TaxDome CSV that contains the erased account when the account and contact records are outside a hold. The journal keeps its digest, and other imported accounts keep their records and undo history. Export a fresh file without an erased account before importing again.

## Prepare your CSV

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

For a Blotter client profiles export, define matching client fields in the
destination and upload the original download. Keep the
`blotter_profile_csv_v1` column so Blotter can recover spreadsheet-escaped
values. The file carries client names, source IDs and custom fields. Use a
practice archive to move complete client records and their related data.

## Preview and import

1. Open **Move in → Client list file** and choose your CSV, or paste it into **CSV contents**.
2. Check the mapping under **Map CSV columns**. Press **Preview (dry run)** and check the client list, counts, warnings and errors. The preview writes no records.
3. Resolve any errors, preview again and press **Import these clients**. This imports exactly the file you reviewed. A changed file needs a new preview. Importing the same file again returns the same import instead of duplicating it.
4. Under **Import journal**, choose **View journal** to inspect progress, the original file's name and its SHA-256 hash. If a large import stops part-way, use **Resume**.

## Undo an import

Choose **Undo import** in the journal. Blotter removes imported clients unless they already have jobs or their details changed after import. The journal reports which clients were kept and why.

Imported clients work like any other client. Continue in [Clients & templates](/docs/jobs) when the list is ready.

## Import Karbon work

1. Export one-off work from Karbon and save the worksheet as a UTF-8 CSV. Include a stable **Work Item Key**, the work title, client name, work type, status, assignee, start date, and due date. Include the sub-status or the reviewer, manager, and partner when applicable.
2. Open **Move in → Karbon work import**, choose the CSV, and select **Preview Karbon work**. Blotter matches existing active clients, work types, open statuses, and staff. Check the mappings, omitted fields and reasons for every held row.
3. Import the mapped jobs. The result shows how many jobs were created, how many already existed, and which rows are still held. Open an imported job to see its Karbon key. Upload the same export again to reconcile it without creating duplicates.

The work import accepts up to 100 rows and 250 KB per file. Fix missing mappings in Blotter or correct the export before previewing again. Keep your source export for later reconciliation.
