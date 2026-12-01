# Upgrade an adapted Blotter copy

Keep business settings in the app and keep any repeatable setup notes or fixtures under your own directory, such as `examples/your-business/`. Save the configured application name and colour written by setup to `src/branding.json` in a small business commit. Keep that commit separate from changes to shared application code so you can review it on every upgrade. Keep private inputs in your secret manager.

## Rehearse the merge

1. Record the last seed tag or commit you integrated and the exact commit running your business. Review the new release's changelog and its changes since that seed revision.
2. Create a current practice archive and restore it into a disposable checkout of the running business commit. Keep the original installation and archive available. Use an isolated port and keep delivery providers off during the rehearsal. See [Backup and restore](/docs/backup-and-restore).
3. From your business checkout, fetch the upstream tags and merge the chosen release on a temporary local branch. Use the official seed remote, even if your `origin` points at your own fork.

```sh
git remote add seed https://github.com/just-every/run-blotter.git  # once, if needed
git fetch seed --tags
git switch -c upgrade/rehearsal
git merge --no-commit --no-ff <release-tag>
git status --short
```

Business-only files normally merge cleanly. Settings saved in the database do not take part in the Git merge. Review changes to `src/branding.json`, setup manifests, and any shared screens or handlers you changed, even when Git merges them cleanly. If the release and the business changed the same code, reconcile the new upstream behavior and reapply the smallest business change. Use `git merge --abort` to discard the unfinished merge if necessary.

## Check the merged installation

- Keep the names and bytes of migrations already applied to either installation. Review the new SQL and its order. If a new business migration and a new release migration use the same filename, give the unapplied migration a unique name and check its dependencies. If both names already identify different applied SQL, stop and plan a migration for that history before continuing.
- Refresh the deployment spec after any migration change. Run `rer build` to build with the pinned tools. Use the version in `.node-version` for `node scripts/build-deployment-spec.mjs` and `node scripts/build-deployment-spec.mjs --check`, then stage `management/integration/deployment-spec.json`. Regenerate any contract views required by `AGENTS.md`. Stage the resolved inputs and run `node scripts/edition-authoring/cli.mjs lock` last, then run the same command with `check` to verify the lock. Stage the resulting `sources.lock.json` and commit the merge. Review lock conflicts through their source files, then regenerate the lock from the resolved tree.
- In the rehearsal checkout that holds the restored copy, stop the server and check out the reviewed merged commit. Run `rer install` for the merged lockfile and `rer setup --owner-email <rehearsal-owner-email>` to apply local migrations with the same saved owner and port. Check the branding file after setup, then start `rer dev`. Confirm the branded customer journey, search for a business field, open a restored original, and try a real assignment as the narrower staff role. Check that notifications and restored schedules stay held until reviewed.
- Stop the rehearsal server and run the checks in `AGENTS.md` and `rer verify`. Keep the pre-upgrade source and archive until the upgraded installation has been checked. To recover after a migration, restore the pre-upgrade archive into a fresh installation of the pre-upgrade commit. Check the restored copy before returning it to use.
