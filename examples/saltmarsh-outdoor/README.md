# Saltmarsh Outdoor Co.

Saltmarsh is a fictional online outdoor-gear retailer. Two staff at its Biddeford, Maine warehouse handle returns for products sold through the company store. Blotter tracks the monthly evidence packet for each gear brand that reimburses warranty returns. Each brand is a client record for this workflow.

Use a local rehearsal checkout. Work as principal until the staff check. All names and addresses below are examples.

## Customer presentation

Finish the initial Blotter setup first. Setup can write the seed name and colour to `src/branding.json`. Stop the app, apply [branding.json](branding.json) from the checkout root, then start it again:

```sh
rer dev --stop
cp examples/saltmarsh-outdoor/branding.json src/branding.json
rer dev
```

Commit the applied branding in your business checkout so a recovery worktree can use the same revision. The application name appears on the private upload page. Set up an authenticator under **Team & safety → Sign-in security** and use **Client and document permissions → Confirm sensitive access** before saving the firm name. For the client-account accent, go to **Team & safety → Sign-in security → Client portal sign-in** and save `#23584C` under **Portal branding**. Save **Saltmarsh Outdoor Co.** in **Clients & templates → Message templates → Firm name used in {{firm_name}}**. Under **New template**, select **Firm template** and enter these values:

| Field | Value |
| --- | --- |
| Name | Warranty evidence reminder |
| Category | Warranty returns |
| Subject | {{firm_name}} warranty evidence for {{period}} |
| Message | Please upload a legible return authorization and the carrier receipt. Include the carton count on the receipt. {{portal_link}} |

## Client category and records

In **Clients & templates → Client fields**, add an optional **Choice** named **Returns route**, key `returns_route`, with choices **Maine consolidation** and **Vendor direct**. A Maine consolidation return passes through Biddeford before reimbursement. Vendor-direct returns go straight to the supplier.

Create **Pine Reach Packs** with contact **Morgan Hill** at `morgan@pine-reach.example` and choose **Maine consolidation**. Create **Granite Cove Gear** with **Vendor direct**. Confirm the two values in the client list. Under **Segments**, set **Field** to **Returns route**, **Field value** to `Maine consolidation` and select **Filter clients**. It should return only Pine Reach Packs. This is the field-value search in this checkout.

## Monthly warranty evidence

Save a new template in **Clients & templates** with these values. Use it for returns work instead of the prefilled tax workflow.

| Field | Value |
| --- | --- |
| Name | Warranty return evidence |
| Recurrence | Monthly |
| Checklist | Match return authorizations to Shopify refunds<br>Reconcile cartons against the carrier receipt |
| Client document requests | Return authorization with the retailer order number<br>Carrier receipt with the carton count |
| Fixed fee | 0 cents, USD |

Save **Casey Ward** (`preparer@dev.localhost`) as preparer and **Jamie Bell** (`reviewer@dev.localhost`) as reviewer. Use [Confirm sensitive access](../../docs/getting-started.md#try-reviewer-and-preparer-roles-locally) before saving staff. In **Recurring work → Approve a rule**, select Pine Reach Packs and the new template, choose the first day of the current month, enter **0** months ahead and **4** days after period end. Use **Saltmarsh warehouse close calendar** as the due-date source. Assign Casey and Jamie, approve, then choose **Run now**. The rule produces one job per month. The November job is due December 4. Under **Start a job**, use the same template, period and due-date rule for Granite Cove Gear, with Jamie as preparer and the principal as reviewer. Enter the due date and source for this job.

Open the Pine Reach job under **Jobs → Client documents → Send a reminder with an upload link**. Select the **Warranty evidence reminder** template, check the preview and choose **Send this message**. Open the returned private link in a separate browser profile. Check the Saltmarsh name, job title and request labels, then upload a small sample carrier receipt. The separate client-account sign-in page displays the portal accent.

Follow [the local persona instructions](../../docs/getting-started.md#try-reviewer-and-preparer-roles-locally) to sign in as Casey in a separate local browser profile. Casey should see the Pine Reach job, open it and tick its first task. Check that Granite Cove Gear is absent from Jobs and Search and that Team & safety has no practice archive controls. The reviewer keeps sign-off authority.

## Recovery rehearsal

After the receipt upload and Casey's checklist update, create and download a complete practice archive as principal. In the completed export, choose **Choose records to export** and download **client fields** and **clients** as NDJSON. Skip the selection header on the first line of each file. Check that the client fields file defines `returns_route` and that Pine Reach Packs has `"returns_route":"Maine consolidation"` in its decoded `fields` column.

Follow [Backup and restore](../../docs/backup-and-restore.md) to recover the complete archive into a separate local checkout. Confirm the restored client field, receipt, checklist state, staff assignment and paused monthly rule. Re-establish staff sign-in and repeat Casey's assignment check before reviewing the rule for reactivation.

The example uses existing setup, message, client field, segment and recurrence settings. The branding file is the only business change to a tracked application file when you apply this example. Apply the example explicitly in your business checkout.

## Release merge rehearsal

The example directory and the applied branding file merged cleanly from `v0.1.0` to `v0.1.1`, and from `v0.1.1` to seed commit `3ad96eb`. A trial customization to shared firm defaults in `src/blotter/firm.ts` conflicted when merging `3ad96eb`, which changes that same code. The Saltmarsh settings are stored through the application instead. Neither comparison changed the core SQL migrations. See [Upgrade an adapted Blotter copy](../../docs/upgrading-an-adapted-copy.md) for the upgrade and recovery procedure.
