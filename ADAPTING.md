# Adapt Blotter to a business

Run `rer dev` in a fresh checkout and finish setup before applying an example. Use a separate local installation for the example so its client records and settings stay separate. To reproduce a small adaptation, keep its settings, sample data and steps together under `examples/`.

## Choose the settings for each change

| Change | Where to make it | What to check |
| --- | --- | --- |
| Customer-facing name, accent, logo and welcome message | As principal, open **Team & safety → Client portal sign-in → Portal branding**. | Open `/client` signed out and a real job's upload link. The saved wording is public and displayed as entered. Leave a value blank to restore its fallback. |
| Document reminder wording and sender's business name | Under **Clients & templates → Message templates**, set the **Firm name** and save a firm template. | Choose that template under a job's **Client documents** and preview it before sending. `{{firm_name}}` and `{{portal_link}}` fill in the saved name and secure link. |
| Name and accent on the installed Lobby and staff sign-in | Supply `APP_NAME` and `PRIMARY_COLOR` in a private, mode-0600 answers file to `rer setup --answers PATH --non-interactive` on a fresh installation, along with `OWNER_EMAIL`. | Setup writes `src/branding.json` before building. Use a separate checkout if you are trying out this source-level branding. For changes to the Lobby's own description or the static run site's copy, see `src/identity.ts`. |
| Client-specific category or value | Open **Clients & templates → Client fields → Add a field**. Choose a stable lowercase key. Use a **Choice** field for a small fixed list. | Add a client, check its row, search for the value in the top search box, filter an exact value under **Segments**, and download the client profiles or segment CSV. [Move in](IMPORTING.md#bring-in-a-blotter-client-profiles-export) can import these values into an installation with matching field definitions. |
| Default checklist, new requests, cadence or due date for a workflow | Under **Clients & templates → Job templates**, replace the starter values or create a second template. Under **Recurring work → Approve a rule**, pair a client with the template and set the creation lead time and due days. | Preview dates before approving, then **Run now** and inspect the generated job. A due date is the last day of the period plus the number of calendar days entered. Different staff members can prepare and review each job. |

The edition recipe (`edition.json`) tracks source composition and its lock. Installation settings and client records live in the local database, so these examples can use the ordinary app without producing another edition or changing the seed's source defaults.

## Automate and verify an example

Use the [HTTP API](API.md#configuration-for-a-business) with a native staff session for repeatable integration checks. The browser flows use the same routes, and the test harness exercises those routes against the built Worker and real local D1.

```sh
rer dev --stop
rer build
pnpm exec playwright install chromium
node scripts/test-blotter.mjs tests/blotter/business-adaptation.test.mjs
```

Use the pinned Node version in `package.json` for direct test commands. See [toolchain recovery](RUN-LOCALLY.md#first-run-toolchain-recovery) if the normal launch cannot fetch it.

## Start with the company's content

Pass a private, mode-0600 answers file to `rer setup --answers PATH --non-interactive`.
Supply the practice's approved owner mailbox in `OWNER_EMAIL`, and the
practice name in `company.name`. Blotter supports `en-US` or `en-AU` and
`USD` or `AUD`. Give the firm's IANA time zone when its local clock should
differ from the setup computer's. Optional offer names become firm service
lines, up to 30 entries. Only supply public copy in `company.about`, which
appears on the client portal at `/client` (up to 280 characters).

Open the signed-in dev link and confirm the owner at `/setup`. The Inbox
shows the ready template and links to **Clients & templates**. The default
**Monthly bookkeeping** template has three checklist steps and two document
requests. Override it with `company.starterTemplate` using `name`,
`recurrence` (`monthly`, `quarterly` or `annual`), `steps` and `requests`.
Supply 1–30 nonempty strings of up to 200 characters in each list. The
template starts with a zero fixed fee in the firm's currency. The practice
adds its clients, sets job due dates and assigns reviewers through the
normal workflow.

Setup records its initial writes in the practice audit. It leaves existing
firm settings, portal branding and job templates in place. For a
whole-practice restore, start with a checkout without company content so
the destination is empty. See [Backup and restore](docs/backup-and-restore.md).
