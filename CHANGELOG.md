# Changelog

## 0.1.9 — 2026-12-27

My week counts each open task once, shows every day it is planned and names its period and task number. Opening a task goes straight to its row in the job’s Checklist, where the current blockers are listed even when the plan shows no document wait. All jobs returns to the same entry in the same week.

An earlier week still lists only document requests whose latest status was recorded by the end of that Sunday, so it does not rebuild that Sunday’s checklist. Read the current blockers in Checklist. After a full page reload, choose the week again and press Show week.

Keep rer 0.2.245 and existing installation settings. No new migrations.

To go back, serve v0.1.8 again on the same data and settings. Jobs, tasks, planned days and document requests stay. The single task count, the link to the exact checklist row and the return to the same week go away until you update again. Reload open tabs after either switch.

## 0.1.8 — 2026-12-27

A reassigned document checklist appears in the new preparer’s week, with distinct collection and review actions. Accepted requests clear from the plan. Office-window and monthly Inbox calculations use the firm’s local clock.

Keep rer 0.2.245 and existing installation settings. No new migrations.

To go back, serve v0.1.7 again on the same data and settings. Jobs, document requests and assignments stay. The former preparer's week can show collection work that has moved to someone else again, so read the assignee on the job until you return.

## 0.1.7 — 2026-12-16

Inbox puts work that needs a look first. Jobs lists active work ahead of signed-off jobs, with options to sort by due date or show completed jobs first. The workspace groups daily work and practice settings, with all available destinations visible on phones.

No database migration is needed from 0.1.6.

## 0.1.6 — 2026-12-13

Business can verify the active practice owner and revoke individual agent tokens. Blotter adds company setup, staff filters and workload balancing, portal uploads and reminders, signed scope changes, filing corrections, notice responses, bank reconciliation, installment plans and Karbon and TaxDome imports. A settings refresh now preserves edits to the document review threshold and request limit.

The update also includes consultation booking, reviewed Form 433-F and handwritten Form 8879 records, transaction questions, portal triage, recurring onboarding work and practice branding. Existing owners establish mailbox proof on a verified sign-in.

- Set up with rer 0.2.245 and company answers. Open the named practice with a bookkeeping template, checklist and document requests. Add a public welcome for the client portal if the company supplies one.
- Use the refreshed MCP door to read practice context and prepare work for human review. The installed catalogue lists the tools.
- Follow Base’s inherited agent instructions to adapt the seed, prove the changes and take later releases. See [RELEASE.json](RELEASE.json) for the additive migrations since 0.1.3.

## 0.1.3 — 2026-12-01

rer 0.2.163: setup finishes inside an agent sandbox that refuses ps.

The agent door and Business settings move to Base 729ab12a: no Business token is admitted before a signed policy envelope binds the Business, and two additive migrations (0124 retired policy references and relay privacy, 0125 value-free roster tombstones) bring the schema up from 0.2.96.

## 0.1.2 — 2026-12-01

Firm owners can save their default currency, time zone and locale independently.
The optional US tax profile has its own save action.

## 0.1.1 — 2026-11-30

Release carries the site bundle for the Run Edit Run catalogue.

## 0.1.0 — 2026-11-26

The first release. Blotter is practice management for a small bookkeeping and accounting firm, and it runs in your own Cloudflare account.

Prepare Blotter for hosted installation with a digest-bound setup manifest, explicit deployment and recovery policy, and Managed or direct-provider mail configuration. Existing practice workflows and migration history are preserved.

### What a practice gets

- **Recurring client jobs.** Jobs roll forward from a template with due dates entered by people, each with its source.
- **Document requests.** Clients answer through a private upload link; reviewers sign off.
- **Staff capacity and time.** See who has room, and export time for your own billing.
- **Your data stays yours.** It lives in your own D1 database, with owner-authenticated backup and restore and erasure on request.
- **Mail optional.** A Business can run Blotter with mail off, or set Managed or direct-provider mail.

### Not in this release

Blotter does not file returns, calculate tax, keep client books or give advice. New amounts are recorded in US dollars; records from earlier builds keep their Australian dollars.

### Upgrading

This is the first tagged release; every migration under `migrations/core` counts as added. Use the committed deployment specification and setup manifest. Retain the vault key and latest erasure journal when moving an existing practice.
