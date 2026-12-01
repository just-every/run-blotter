# Getting started

Run Blotter on your computer and set up the people who will prepare and review the first job.

## Run Blotter

[Run Blotter](/run) has the same line. Paste it into your terminal to start Blotter:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-blotter
```

macOS, Linux or Windows with WSL2. git is required; rer brings Node and pnpm. Already have Node 22 or later? `npx -y @runeditrun/rer dev just-every/run-blotter` does the same. To start Blotter again later, run the same line from the same folder.

The first launch installs the locked dependencies, selects the project's pinned runtime, prepares a local database and starts the app on a free port. It can take several minutes. If interrupted, run `rer dev` again to resume.

rer gets Blotter, installs everything, makes you the owner and prints a link that opens Blotter signed in. Open that link on this computer. Keep it private: it signs you in as the principal.

Review your owner account on **Finish setup**, tick the confirmation and press **Finish setup**. The workspace opens at `/app`.

## Set up your team

In **Team & safety**, open **Add or change a person** to save a reviewer and a preparer. Set an hourly rate for yourself and each person under **Set an hourly rate**. Rates are integer cents, before tax, in US dollars unless you choose otherwise, from an effective date: `15000` means $150.00 per hour. Service and client rates override a person's rate; see [Time and billing](/docs/time-and-billing).

The principal manages people, approves billing exports, imports clients and handles archives. Reviewers can work across jobs. Preparers see only jobs assigned to them. Deactivating a person removes access immediately.

On a deployed installation, **Send an invitation** emails a saved person a sign-in link. Local mail is suppressed; use the local personas to try the other roles.

## When someone leaves

As the principal, open **Team & safety → Offboard a person**. Choose the departing person, a successor for their work (jobs they prepare, their named tasks, tax notices, open discussions and tasks named in templates) and, if different, a successor for their reviews (jobs they review or manage, and agent preparations waiting for them). **Preview transfer** lists everything that will move, their running timer (discarded, nothing recorded) and their time not yet approved (submitted on their behalf for approval). Press **Transfer and deactivate** to move it all and deactivate them in one step. Messages, reminders, decisions and recorded time keep their original author.

Deactivating a person, here or with **Add or change a person**, ends every session and revokes their agent keys at once. Reactivating them needs a new sign-in and new keys. If you had to deactivate someone urgently, offboard them afterwards to move their work.

## Require a second factor

Under **Team & safety → Sign-in security**, anyone can press **Add an authenticator app or passkey**. For an authenticator app, add the key shown to the app (or open the setup link on the same device), then enter its 6-digit code. For a passkey or security key, press **Use a passkey or security key** and follow your browser. After your first factor, Blotter shows ten one-time recovery codes; store them safely, because they are shown only once. From then on, every new sign-in asks for a code from the app or your passkey, or a recovery code if you lose both. **New recovery codes** replaces the old set.

As the principal, press **Require a second factor for every staff sign-in**. From then on, nobody sees client work until they have set up an authenticator, and every session, including ones that were already open, must confirm a code first. Agent keys stop working while the person who created them has no second factor. Five wrong codes in 15 minutes pause verification for 15 minutes.

Under **Session lifetime and idle timeout**, the principal can sign everyone out a set number of minutes after they sign in, and after a number of idle minutes. Leave either empty to keep the standard limit.

If someone loses their authenticator and recovery codes, open **Reset someone's lost second factor**, choose the person and record a reason. Their factors and recovery codes are removed and every session they have is signed out; the audit shows who reset it and why. They set up a new authenticator at their next sign-in. The principal recovers their own factor with a recovery code.

**Download enrollment report (CSV)** lists each person, whether they are enrolled and since when, when they last verified and how many recovery codes they have left, as evidence for your WISP and the FTC Safeguards Rule's multi-factor control. It records facts; it does not certify compliance.

## Try reviewer and preparer roles locally

As principal, enroll an authenticator under **Team & safety → Sign-in
security**. When you first save a person, confirm sensitive access with a
current authenticator code or an unused recovery code. The confirmation lasts
five minutes in that session. Sign-in verification and sensitive-access
confirmation are separate steps.

Save `preparer@dev.localhost` as a preparer and optionally
`reviewer@dev.localhost` as a reviewer. Start one job assigned to the preparer
and another assigned to someone else.

Keep `rer dev` running. In a separate local browser profile you control, open
the principal's private `RER_OPEN` link, then go to `/signin` on the app
address. Choose `preparer@dev.localhost` from the local persona list. This
changes the session in that profile. Keep the principal link for your own
local testing. On a hosted installation, use **Send an invitation** in
**Team & safety** so staff receive their own links.

In **Jobs**, open the assigned job, tick a checklist item and submit for
review when the checklist is complete. Check that the other job is absent
from Jobs and Search. The principal or assigned reviewer signs off. The
preparer can see their own rate and sign-in settings under **Team & safety**.
Practice archives and staff management are principal actions. Use the same
local sign-in page to try the reviewer.

Some rer versions issue a scoped link for `rer dev --as preparer` that
requires the seed to redeem it. If that command waits for readiness on this
seed, use the local sign-in page above.

## Start the first client

Open **Clients & templates**, add a client and save a job template. [Jobs and templates](/docs/jobs) walks through the first recurring job.

## Client fields, tags and groups

Under **Client fields → Add a field**, the principal or a reviewer defines a field such as *Fiscal year end* (a date) or *Service tier* (a choice). Tick the required box and every client added or changed afterwards, in the app, through the API or by CSV import, must have a value. Values are checked against the field's type and choices everywhere.

Add tags when adding a client, separated by commas. Under **Client groups → Group related clients**, name a group and mark each member as parent, subsidiary, household or member.

Under **Segments**, filter clients by group, tag or field value. The segment is preselected in **Schedule work in bulk**, so you can start its next period's work in one batch. **Change a field for this segment** previews each client's current and new value: an invalid value is rejected on its line, and applying the preview changes only the lines marked *change*. Clients outside the preview are never touched.

To stop local serving, run:

```sh
rer dev --stop
```

## Use your own installation

The [hosting guide](/docs/hosting) walks through putting Blotter online, with help or on your own Cloudflare account.

A production installation needs your own Cloudflare account and a verified sending address with your mail provider. Before deploying, edit `vars.MAIL_PROVIDER` and `vars.MAIL_FROM` in `deploy.json`, then commit that file. The sender must use a domain verified by that provider. Required private deployment inputs are `OWNER_EMAIL`, `SESSION_SECRET`, `SETUP_TOKEN` and `MAIL_API_KEY`; `VAULT_KEY` is optional and must be retained with any encrypted vault backup. Supply those values through your private environment or secret manager. The hosted setup form also supports RER managed mail, Resend, SendGrid and Cloudflare Email Sending. Follow the repository's [deployment instructions](https://github.com/just-every/run-blotter#deploy-your-installation) and [operations guide](https://github.com/just-every/run-blotter/blob/main/OPERATIONS.md). Keep credentials in your private environment or secret manager.
