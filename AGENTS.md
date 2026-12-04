# Blotter: agent instructions

Blotter is a Run Edit Run seed at just-every/run-blotter with the run site run-blotter.com.
Run commands from the seed root. Use the exact `@runeditrun/rer` version in
`package.json` for package-mode seeds. For example, run
`npx -y --cache .rer-home/npm @runeditrun/rer@PIN dev` with the recorded pin.

## Launch for review

Run `rer dev` for a local look. It sets up a fresh checkout on its own.
Share the ready address and keep `RER_OPEN`, a sign-in credential, private to
the owner. Stop with `rer dev --stop` before building or verifying.

## Set up for a company

Run `rer install`, then `rer setup --answers PATH --non-interactive` with
a private mode-0600 JSON file keyed by `rer-setup.json`. Use the company's
approved details and owner mailbox. Keep answers, credentials and sign-in
links out of Git and logs. Use `rer dev` to check setup and sign-in locally.
Follow [bring-it-up](https://github.com/runeditrun/agent-harness/blob/main/skills/bring-it-up/SKILL.md)
for handover and owner approvals.

## Change, deploy and prove

Read `CONTRACT.md` and the seed notes below. Change the UI, rules, schema or
infrastructure to meet the company’s requirements. Run typecheck, the affected
journeys and `rer build`. Use the owner-approved account and settings for
`rer deploy`. After an authorized deployment, run `rer smoke` against that
environment and check the declared job and its cleanup. Use synthetic records
and local mail sinks during development. The owner handles provider sign-in
and payments.

## Take an update

Follow [take-update](https://github.com/runeditrun/agent-harness/blob/main/skills/take-update/SKILL.md)
to merge the release tag and rehearse schema changes on restored data.
For a rer pin move, run `node /path/to/base/foundation/pin-move.mjs --to VERSION`
from the seed root. Review the reported migrations and run the door tests.
Regenerate the edition source lock after the last source or documentation change.

## Agent door and data

Keep the shared [agent door](https://github.com/runeditrun/base/blob/main/modules/agent-door/ADOPTING.md)
and its declared conformance journey current with the rer pin. Enforce live
authority, scoped grants and consent at the server. Require native human
approval when the door declares it. Preserve audit and erasure guarantees.

Keep applied migrations byte-for-byte and put schema changes in new numbered
files. Back up before destructive work and rehearse restore in an empty
destination. Use the product’s signed-in move-in flow to review and reconcile
incoming records. Keep exports private and follow
[backup-and-restore](https://github.com/runeditrun/agent-harness/blob/main/skills/backup-and-restore/SKILL.md).

<!-- The sections above are Base's, regenerated from Base's foundation/template/AGENTS.md. Everything below is this seed's own and is kept as it is. -->

## Work on Blotter

- Read [ADAPTING.md](ADAPTING.md) for the practice settings, public doors
  and tests. Company answers take a name, time zone, locale (en-US/en-AU)
  and currency (USD/AUD). In `src/first-run.json`, the welcome and offers
  are optional and the starter job template has a default. Only use
  owner-approved public copy for the client portal welcome.
- Product handlers live in `src/blotter/` and screens in `src/ui/`.
  Use the native role and client grant checks for each server read and
  `atomic()` for writes that must recheck authority in the same D1 batch.
  Preserve owner confirmation and MFA at sign-in.
- The practice coordinator's tools and grants are in `agent-surface.json`.
  Agents prepare proposals. The appropriate person approves effects,
  including reminders, work roll-forwards and billing exports.
- Keep money in integer cents with its recorded currency. Historical AUD
  stays AUD. Record due dates and their source from the practitioner
  (WORK-002, DUE-001, DUE-003). Filing, tax calculation, client bookkeeping
  and tax advice are outside Blotter's scope.
- Before restoring, keep the latest erasure journal and the vault key.
  Follow [the restore guide](docs/backup-and-restore.md) and use an empty
  practice. Keep migration bytes and recorded Base copies intact.
- Run the affected Worker journeys in `tests/blotter/` and keep the count
  within `test-budget.json`. Keep mock provider calls at the test boundary.

Lander-Regenerate: node scripts/contract-docs.mjs write
