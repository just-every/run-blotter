# Adapt Blotter for a business

Start with `rer dev` in the checkout you intend to change. Open the private
`RER_OPEN` link and complete first-run setup as principal. Pick one recurring
process that needs a record per customer or partner, incoming documents and
human review. The [Saltmarsh example](../examples/saltmarsh-outdoor/README.md)
uses the wholesale shipment review at an outdoor retailer.

Before saving the public name, enroll an authenticator under **Team & safety →
Sign-in security**. In **Team & safety → Client and document permissions**,
choose **Confirm sensitive access** and enter an authenticator or recovery
code. That confirmation lasts five minutes. The segment CSV uses the same
confirmation and prompts for it when needed.

| Need | Where to configure it |
| --- | --- |
| Business name on client sign-in, upload links and message templates | **Clients & templates → Message templates → Firm name**. This saves the public name and supplies `{{firm_name}}` in templates. |
| Portal colour, logo and wording | **Team & safety → Client portal sign-in → Portal branding**. Save a hex accent and optional logo for client sign-in and upload links. The optional plain-text instructions appear while an upload link is collecting files. Blotter displays your wording as entered for all portal languages. |
| Workspace and lobby name | For a new checkout run `rer setup --answers PATH --non-interactive` with `OWNER_EMAIL`, `APP_NAME` and `PRIMARY_COLOR` in the private answers file. Setup writes these branding values to `src/branding.json`. See [local setup](../RUN-LOCALLY.md#install-for-a-real-owner). |
| A field on a client profile | **Clients & templates → Client fields → Add a field**. The key is stable and lowercase, with underscores allowed. Add a client to see the new input and its saved value on the client list. Optional fields can be left blank on older records. |
| Find or export a field | Use workspace **Search** for the stored text or **Segments** for an exact field value. The principal can download the live segment with a fresh second factor. The CSV contains client IDs, names and fields using `field:<key>` headers. See [Import a segment CSV](../IMPORTING.md#import-a-segment-csv) to bring those profiles into another Blotter installation. |
| Reusable checklist or schedule | **Clients & templates → Job templates → Add a template**, then **Recurring work → Approve a rule**. The template defines the cadence, checklist, and requests. The rule is per client and template. Enter the lead time, date source, and days after period end, and assign a preparer and reviewer. |

For an agent that applies settings, the example includes the JSON inputs for the
same native HTTP handlers the workspace uses. Use an authorized staff session.
The API root is `/api/blotter`.

| Method and path | Input or result |
| --- | --- |
| `POST /firm` and `POST /portal-branding` | Set the public name and portal appearance. An empty `accent` or `uploadNote` clears that setting. |
| `GET /portal-branding` | Read the current branding and upload instructions as principal. The public sign-in branding contains the firm name, logo and accent. |
| `POST /clients/fields` and `POST /clients` | Define the field, then put its value under `fields.<key>` on the client. |
| `GET /state` and `GET /search?type=client&q=VALUE` | List profiles and find visible clients by their saved field values. |
| `GET /clients/segment?field=KEY&value=VALUE` and `GET /clients/segment.csv?field=KEY&value=VALUE` | Apply the exact field filter to the list and to its CSV. The export requires the principal and step-up confirmation. |
| `POST /templates`, `POST /rules` and `POST /rules/run` | Save the template, approve a schedule using the returned template and client IDs, and run the scheduler now. |

Keep business settings and sample records in their own example directory, and
use the existing configuration where it fits. `edition.json` identifies source
components for the authoring tools. Runtime business settings live in the
checkout's app setup and database. If you extend the seed's product source,
exercise the normal app or HTTP path. If you add a migration, run `rer build`
and `rer run delivery:spec` to refresh the checked-in migration inventory,
then run `rer run check:deployment-spec`. Stage new files so the source lock includes
them, then run `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock` followed by
`node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check`.

To run the example's integration flow after a local build:

```sh
rer dev --stop
rer build
rer run test:blotter tests/blotter/saltmarsh.test.mjs
```
