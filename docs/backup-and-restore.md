# Backup and restore

A complete practice archive carries native business data and original file bytes. Keep it with the exact source revision that produced it and the private configuration you need for recovery.

## Make a complete backup

As the principal, open **Team & safety → Client and document permissions → Confirm sensitive access** and enter an authenticator or recovery code. Then choose **Practice archives → Create practice archive**. When it finishes, choose **Download complete archive**. If you leave while it builds, confirm sensitive access again if needed and choose **Resume export**. Store the resulting `.rer` file in a private backup location. It contains customer records and documents.

Under a completed export, select **Choose records to export**, pick a table in **Records to export separately**, and choose **Download selected records as NDJSON**. Confirm your second factor if prompted. For custom fields, download both **client fields** (definitions) and **clients** (values in the `fields` JSON column). The first line of each file describes the selection. Join the field keys to the definitions when using the extracts outside Blotter. Use the complete archive to restore.

The complete archive includes client data, field definitions and values, templates, jobs, originals, financial records, audit history, practice settings, product staff records and client grants. Keep these alongside it:

- The exact Git commit and applied migration files. Keep application branding from `src/branding.json` and any business-specific files with that revision. Firm name and client-account portal branding saved in Blotter travel in the archive.
- Your private setup, provider inputs and the original `VAULT_KEY` if the archive contains deliberately included, encrypted vault credentials. Keep these separately in your secret manager.
- The latest archive carrying the erasure journal. After an erasure, make a new archive and retire outdated copies.

Staff sign-in accounts, sessions, second factors, agent keys, active client upload/share links and unfinished uploads are excluded. Client-portal accounts and grants travel, with fresh authentication and second-factor enrollment required.

Shared agent activity and private decision evidence are outside the practice archive. To keep a copy of the available activity history, open **Team & safety → Inspect shared agent activity**, clear any filters and choose **Download matching JSON**. This saves the audit fields you can read for reference outside Blotter.

## Restore through the app

1. Set up and finish setup on an empty installation using the matching source revision. Leave mail and other providers off during a recovery rehearsal. Use the same principal email if the same person should retain ownership of email-attributed work.
2. As principal, open **Team & safety → Practice archives → Restore or resume into this empty installation**. Select the complete archive. When restoring from an older backup, supply the newer archive carrying the latest erasure journal. Without a newer journal, review and acknowledge the unverified erasure history before continuing.
3. Type `RESTORE` and choose **Restore or resume**. If interrupted, select the same original archive and repeat. Confirmed parts are retained and verified.

An older archive is refused if the newer journal shows an erasure it does not contain. Recover using the latest valid archive.

## Restore a local checkout from the command line

From the source checkout, stop the app before exporting:

```sh
rer dev --stop
rer export --output exports/practice.rer
```

Create a separate checkout at the archived source revision. From the source checkout:

```sh
git worktree add --detach ../blotter-recovery <archived-commit>
mkdir -p ../blotter-recovery/exports
cp exports/practice.rer ../blotter-recovery/exports/
cd ../blotter-recovery
```

In the recovery checkout:

```sh
rer install
rer import --input exports/practice.rer --yes
rer setup --owner-email owner@example.test --port 8790
# Reapply checkout branding here if setup changed it.
rer dev
```

Use the intended owner email and a free port. Check `src/branding.json` after setup, and reapply your saved business branding if setup wrote different values. Open the private sign-in link from `rer dev` and finish setup. To check another archive against the latest erasure journal, add `--journal exports/newer.rer` to the import command. If restoration reports a migration mismatch, retry from the exact source revision that created the archive. For an upgrade, restore there first and then upgrade that checkout.

## Check the recovered installation

- Sign in as principal. Check client fields, templates, jobs and financial totals. Open a recovered original and confirm it matches the source. Re-export and compare representative records or the archive inventory.
- Re-invite staff using the addresses in the restored roster. Re-enroll second factors. As a preparer, open an assigned job and verify that unrelated jobs and owner-only settings are unavailable.
- Issue fresh customer links, re-create any agent keys still needed and reauthorize providers. Review saved recurring rules, notifications, automation and consents before reactivating anything. Restored recurring rules are paused, and unsent historical notifications stay held.

`rer reset --yes` removes local state. Use a separate checkout for the drill and keep the source installation and backup available until the recovered copy is checked.
