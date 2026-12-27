<p><img src="public/brand/mark.svg" alt="Blotter's mark: a smiling day tile ringed in marigold marker" width="88" height="88"></p>

# Blotter

Blotter is practice management for a small bookkeeping and accounting firm:
recurring client jobs with their due dates, document requests that clients
answer through a private upload link, reviewer sign-off, staff capacity, and
time exported for your own billing. It runs in your own Cloudflare account.
100% free and open source, MIT licensed.

Blotter's contract is the practice manager a US firm moves to from Karbon,
TaxDome or Canopy: US firm setup in USD, calculated federal and state
deadlines, IRS e-file signatures, invoices and payments. [CONTRACT.md](CONTRACT.md)
and the run site's [/contract](https://run-blotter.com/contract) page show what
the code does today and what is next. Today's release records new amounts in
US dollars (records from the first release keep their Australian dollars),
takes due dates entered by people with their source, and does not file
returns, calculate tax, keep client books or give advice.

## Run Blotter

You need macOS, Linux or Windows with WSL2, and Git. These are the two steps on
[run-blotter.com/run](https://run-blotter.com/run). Install rer (it brings its
own Node if you have none; if the installer ends with a line to run, run it):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
```

Then start Blotter:

```sh
rer dev just-every/run-blotter
```

Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-blotter`
does both steps in one line. If you've already cloned the branch you want to
work on, run `rer dev` from that checkout. Use the same command to restart it.
If the installer finished but the shell cannot find `rer`, run
`export PATH="$HOME/.local/bin:$PATH"` in that shell.

`rer dev` installs the locked dependencies, selects pinned Node 22.20.0 and
pnpm 10.12.4, prepares a local D1 database and starts the app on a free port.
The first launch takes several minutes; if it is interrupted, run it again.
It prints `RER_READY` with the address and `RER_OPEN` with a sign-in link.
Open the `RER_OPEN` link on this computer: you are signed in as the principal.
Confirm **Finish setup**, then open the workspace at `/app`.
The link is a local credential; keep it private.

Use the [pinned runtime recovery](RUN-LOCALLY.md#recover-a-pinned-runtime-download)
when the automatic download fails and the npm registry is reachable. For setup
cleanup, see [first-run toolchain recovery](RUN-LOCALLY.md#first-run-toolchain-recovery).

In a Linux container where setup stops after claiming the owner, see
[launching with a child reaper](RUN-LOCALLY.md#launch-in-a-container-without-a-child-reaper).

If `rer dev` says the server limit is reached, stop a server you no longer need
with the command it prints, or start with `RER_SERVER_LIMIT=8 rer dev`.
Stop Blotter with `rer dev --stop`.

### Try the other roles locally

Local mail is suppressed, so team members sign in as local personas instead of
by email. In **Team & safety**, enrol a second factor for staff changes, then
save `reviewer@dev.localhost` as a reviewer and
`preparer@dev.localhost` as a preparer. Then stop the app and restart as one of them:

```sh
rer dev --stop
rer dev --as reviewer      # or: rer dev --as preparer
```

Open the new `RER_OPEN` link. `rer dev` with no `--as` returns to the principal.

The run site is live at [https://run-blotter.com](https://run-blotter.com), and
its run page is [https://run-blotter.com/run](https://run-blotter.com/run). The
local run entrypoint is `/run` in the static site built by `rer build --site`.
The [documentation](docs/README.md) is maintained as repository Markdown and
ships as `/docs` and its guide pages in that same static build.

## Do the first jobs

1. In **Team & safety**, enrol a second factor before adding staff or downloading
   exports. Confirm it when prompted. Set your own hourly rate in cents before
   tax (`15000` is $150.00), add a reviewer and a preparer, and set their rates.
   On a deployed installation, **Send an invitation** emails them a sign-in link.
2. **Clients & templates:** add a client with a contact email, and save the
   prefilled **Quarterly sales-tax return** template (checklist, document
   requests, fixed fee). Under **Start a job**, choose the client, template,
   period start (for example `2026-07-01`), the due date you have checked, where it comes
   from, the preparer and the reviewer.
3. **Jobs → open the job → Client documents:** **Send a reminder with an
   upload link.** Blotter mails the client the link (on a deployed
   installation) and shows it to you once. Open the link in a private window:
   that is the client's view. Upload a file for each request, then back in the
   job **Accept** each one or **Ask again**. For larger packets, staff use
   **Document packets → Add a packet or corrected version**: up to 20 MiB and
   2,000 declared pages, with confirmed-byte progress, pause/resume for seven
   days, immutable prior versions, internal page notes and review. Select the
   exact original to resume. Client details also expose searchable document
   folders by client/period. New packets start internal; corrections retain
   preceding contact grants and create no share links.
   For leave cover, [hand over the document checklist](docs/jobs.md#hand-over-a-document-checklist).
   **Jobs → My week** separates missing files from files ready to review.
4. **Checklist:** [Check saved days and current blockers](docs/jobs.md#read-a-weekly-checklist)
   in **Jobs → My week**. Finish the remaining applicable steps and
   **Submit for review**. As the assigned
   reviewer (or the principal, for someone else's work), choose **Sign off**
   with a note. Signing off closes the upload link.
5. **Roll forward:** on the signed-off job, record the next period's due date
   under **Roll forward to the next period**. Blotter creates the next period's
   job with the same client, template and people. It refuses a second copy.
6. **Time & billing:** record time on a job (**Time** section; it uses your
   current rate). In **Time & billing**, choose items, **Prepare export**, then
   as the principal **Approve** it with a note and **Download CSV**. An approved
   export cannot change; each time entry or fixed fee can be exported once.
7. **Preparations:** create an agent key in **Team & safety** and give it to
   your agent with [API.md](API.md). Its roll-forwards, reminders and exports
   wait here until you **Approve** or **Decline**; decisions are recorded.
8. **Move in:** load [the documented fixture](fixtures/client-list.csv) or your
   own list, map source columns, **Preview (dry run)**, review any duplicate
   choices and preview again, then **Import these clients**. **View
   journal** shows the original file and progress; **Undo import** removes the
   untouched imported clients/contacts while keeping native work and edited
   records. Native matches add source provenance without changing permissions. See
   [IMPORTING.md](IMPORTING.md) for the CSV shape.
9. **Team & safety:** **Download practice archive**, and **Erase a client file**
   by typing its name and a reason.

The exact first-release scope is in [ACCEPTANCE.md](ACCEPTANCE.md).

## Backup and restore

The archive holds clients, templates, jobs, document requests and files, time,
exports, imports and the audit log. Sign-in accounts, sessions, agent keys and
client upload links are not included: create new keys and send new reminders
after a move. Restore only into an empty installation, from **Team & safety** or
the command line:

```sh
rer export --output exports/practice.rer
# In a new, empty checkout: copy the archive into its exports/ folder first;
# --input must be a path inside the checkout.
rer import --input exports/practice.rer --yes
rer dev
```

The restored checkout gets a new local owner; your practice data, exports and
history come back unchanged.

After erasing a file, make a new archive and retire older ones. An older
archive is refused unless you also supply the newer archive that carries the
erasure journal (`--journal exports/newer.rer`, or the second file field in
**Restore**). `rer reset --yes` deletes local data; export first.

## Deploy your installation

You need a Cloudflare account with Workers and D1. The default deployment
keeps outbound mail off. Never put credentials in Git, commands, screenshots
or chat.

1. Stop local serving (`rer dev --stop`) and commit your changes. Keep the
   project, package, Worker and D1 names unchanged, and leave `AUTH_LOCAL` set
   to `false`. Set `MAIL_PROVIDER=none` for a Business without a mail provider.
2. In your shell's private environment, supply `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN`, and `OWNER_EMAIL`, `SESSION_SECRET`, `SETUP_TOKEN`
   and `VAULT_KEY` to use the client credential vault.
   Generate the session, setup and vault values as independent random strings
   of at least 32 characters, with your secret manager; keep `VAULT_KEY` with
   your backups, since archived credentials open only under the same key.
3. Run `MAIL_PROVIDER=none rer deploy --dry-run` to build and check the plan
   locally, then `rer deploy` when ready. Deploy creates or reuses the D1
   database, applies the migrations, deploys the Worker and its assets, checks
   health and prints the URL.
4. Run `rer signin` from the deployed checkout with its Cloudflare credentials.
   Open the one-time link and confirm **Finish setup** to enter the app.

With mail off, email sign-in is unavailable and outbound messages report
`mail_off`. To send email with Resend, supply `MAIL_PROVIDER=resend`, a verified
`MAIL_FROM`, and a private `MAIL_API_KEY` when deploying. Once mail is configured,
the owner can also request an email link at `/signin`.

[RUN-LOCALLY.md](RUN-LOCALLY.md) and [SEED-COMMAND-CONTRACT.md](SEED-COMMAND-CONTRACT.md)
describe every `rer` command. [OPERATIONS.md](OPERATIONS.md) covers running it.

## Develop

Start with [Adapting Blotter](ADAPTING.md) to find the settings for branding,
client fields and recurring work. The [Harbour & Vine example](examples/harbour-and-vine/README.md)
shows how a two-site business applies them in a fresh installation.
Start with [Adapt Blotter for a business](docs/adapt-blotter.md) to configure
customer branding, client fields and recurring work. The
[Saltmarsh Outdoor Co. example](examples/saltmarsh-outdoor/README.md) walks
through an outdoor retailer's wholesale workflow.

`rer verify` builds the Worker, typechecks, runs the integration flows in
`tests/` against the built Worker and local D1, and checks the hosted output.
After installing the checkout's dependencies, run
`pnpm exec playwright install chromium` for the browser checks.
[SOURCES.md](SOURCES.md) records where the code came from.
