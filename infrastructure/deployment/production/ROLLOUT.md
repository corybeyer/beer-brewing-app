# UI/API production rollout

M1/UI-04 operations under [proposed ADR-0008](../../../docs/architecture/decisions/0008-production-rollout-and-baseline-backups.md) and the tested [ADR-0007 candidate](../../../docs/architecture/decisions/0007-production-serving-candidate.md). This is an administrator installation, followed by automatic event-driven releases. The recipe follow-up introduces only the reviewed draft schema under [proposed ADR-0010](../../../docs/architecture/decisions/0010-recipe-rollout-and-snapshot-backups.md); no physical equipment control is introduced.

## Before installation

Review the production Compose template, `install.py`, and `rollout.py` in this directory and the owning PR's CI. The `Production rollout and verified restore` job tests the real images in a disposable project, including populated backup restoration, failed-candidate rejection, legacy rollback, and retained data. Other CI jobs check ARM64 builds, live UI/API browser behavior, roles, migrations, and source policy. Root `app.py` and Dockerfile remain the legacy smoke image.

Publication now produces three tags for each validated main commit: `sha-<commit>` (legacy), `app-sha-<commit>` (UI/API), and `operator-sha-<commit>` (provision/migrate). The application and operator carry the source-commit label. Deployment resolves both to immutable digests. Until the administrator installs the new deployer, Actions continues using the original deployer and legacy image. Merging this PR alone does not activate PostgreSQL or the UI/API.

Wait for publication/deployment of the reviewed main commit to finish before one-time installation; do not merge another deployment while the installer is running. Update the local checkout to that exact reviewed main commit. Then, from the repository root, run:

```sh
sudo python3 infrastructure/deployment/production/install.py --commit FULL_MAIN_COMMIT_SHA
```

Replace `FULL_MAIN_COMMIT_SHA` with the full published merge SHA shown in Actions, not a PR head SHA. No password belongs in the command or chat. The local operating system may prompt the administrator for sudo authentication. The Codex development account currently cannot perform this root operation: `sudo -n` requires a password and Docker's socket denies access.

The installer refuses an unexpected host topology, writable/unowned legacy files, symlinks, unrelated administrative commands, or a pre-existing production volume without a matching staged installation. It recognizes the current one-service smoke Compose project and port 8080. It resolves both published images before changing host files. The root Compose and `.env` remain unchanged; private exact copies of them and the original deployer are retained in `/opt/beer-brewing-app/runtime/legacy-*`.

The reviewed Compose and standard-library deployer are installed privately under `/opt/beer-brewing-app/runtime`. Three independent password files are generated there with a private parent and read-only per-service mounts. The API receives only its application credential. No production credentials enter GitHub or source control. The new `/usr/local/sbin/brewery-deploy` keeps the existing SHA-only Actions/SSH contract and uses isolated Python execution. No sudoers, SSH, Tailscale, or public routing changes are made.

## Upgrading installed operations before the recipe release

The already installed baseline deployer rejects recipe images. After the PR's full CI passes and the exact source commit is reviewed, check out that commit in a **clean** repository and run from its root:

```sh
sudo python3 infrastructure/deployment/production/upgrade.py --commit FULL_REVIEWED_COMMIT_SHA
```

This operation installs deployment/backup code only; it does not run migrations, pull images, restart containers, change credentials, or modify the timer. It requires the exact reviewed clean commit, private owned installed files, unchanged Compose/launchers, intact legacy files, and either the known baseline operations hash or the exact current script. It rejects unrelated administrator changes. The existing deployment/backup lock excludes an active operation. The previous script is retained privately in `runtime/operations-history`; `runtime/operations.json` records the source commit and installed hash. Receipt-write failure restores the previous script; re-running the same reviewed update is safe. Do not replace root files manually or relax a failed preflight.

Perform this update **before merging** the recipe change. Then normal successful main CI/publication invokes the same SHA-only deploy command automatically. Do not merge/deploy concurrently with the administrator update. If publication occurred first, keep production on its baseline image and perform the reviewed updater before retrying the validated deployment. Do not widen the baseline script's gate by hand. This account still requires terminal sudo authentication for the root operation.

A fresh installation uses the current installer and current policy directly. The earlier `install.py` resume path intentionally refuses source differences in an already staged runtime; use `upgrade.py` for the reviewed installed-operations update.

## Upgrading installed operations before the catalogue release

`0003_fermentable_catalogue` adds four sourced, append-only catalogue tables under [proposed ADR-0012](../../../docs/architecture/decisions/0012-fermentable-catalogue.md). The installed recipe deployer accepts only baseline/recipe revisions and must be updated before this migration release merges. Wait for the catalogue PR's full CI (including real rollout/restore) to pass and review its exact source commit. From a clean checkout at that commit, run:

```sh
sudo python3 infrastructure/deployment/production/upgrade.py --commit FULL_REVIEWED_COMMIT_SHA
```

This uses the same guarded updater as the recipe release. It accepts the known baseline predecessor, the reviewed recipe script hash `545c7bcf971327a054981c6bbdd6c228f5b048808d147d13f3a68bb1e04790f4`, or the exact new script. It preserves all credentials, state, Compose, launchers, timer, and legacy fallback, and records/retains operations history. It does not migrate, deploy, restart services, or fetch images. Unknown/modified installed operations still require review; do not widen a failed gate manually. Check the private operations receipt and installed script hash against the reviewed source before merging. Administrator sudo authentication belongs in the terminal, never in source/chat.

After the root operations update, merge the reviewed schema PR. Main CI/publication invokes the existing SHA-only deployment automatically. Verify the resulting schema `0003_fermentable_catalogue`, four catalogue tables alongside retained recipe tables, source image label, `/health`, `/api/v1/readiness`, frontend serving, and a fresh verified snapshot backup. Catalogue tables start empty; no assumed manufacturer data is seeded. Whole-host/off-device recovery remains separate. If adoption fails after migration, a schema-incompatible recipe API is not restored; the retained smoke service can run until a corrected catalogue release succeeds.

## Upgrading installed operations before the proposal-retention release

`0004_conversion_proposals` adds immutable proposal history under [proposed ADR-0014](../../../docs/architecture/decisions/0014-conversion-proposal-retention.md). Installed catalogue operations accept revisions only through `0003_fermentable_catalogue`. After full PR CI (including the real rollout/restore check) passes and the exact source is reviewed, check out that clean commit and run:

```sh
sudo python3 infrastructure/deployment/production/upgrade.py --commit FULL_REVIEWED_COMMIT_SHA
```

The guarded updater accepts the reviewed catalogue operations hash `ed1e827d15a6cfebc9a736d26e6aba33ddd3f2d2314a8415deb1861dcde4ec9a`, the earlier explicit predecessors, or the exact replacement. It retains prior operations and preserves credentials, state, Compose, launchers, timer, and fallback. It does not migrate, deploy, fetch images, or restart services. Verify the installed script hash and private receipt against the reviewed source **before merging** this schema release. Unknown or modified installed operations remain rejected; do not relax that gate. Administrator authentication belongs in the terminal.

After merge, normal main CI/publication deploys the matching proposal application/operator pair. Verify source commit, `/health`, `/api/v1/readiness`, frontend, revision `0004_conversion_proposals`, the proposal table alongside retained recipe/catalogue data, and a fresh verified snapshot backup. The proposal table starts empty; no production fixtures are seeded. An incompatible prior catalogue API is never restored over the new schema; retained smoke remains the fallback. Whole-host/off-device recovery is still separate.

## Upgrading installed operations before the recipe-details release

`0005_recipe_details` adds version-owned recipe source, tags, and volume targets. Installed proposal operations accept revisions only through `0004_conversion_proposals`. After full PR CI (including the real rollout/restore check) passes and the exact source is reviewed, install the matching operations update from that clean commit before merging:

```sh
sudo python3 infrastructure/deployment/production/upgrade.py --commit FULL_REVIEWED_COMMIT_SHA
```

The guarded updater accepts the current proposal operations hash `c69a1d68eb579828c23c0ba17aae8ab57989f5a5695d9cf21a55e548b5815f50`, earlier explicitly reviewed predecessors, or the exact replacement. It retains operation history and preserves credentials, state, Compose, launchers, timer, and legacy fallback. It does not migrate, deploy, fetch images, or restart services. Verify the installed script hash and private receipt against the reviewed source before merging. Unknown or modified installed operations remain rejected; do not relax that gate. Administrator authentication belongs in the terminal.

After merge, normal main CI/publication deploys the matching details application/operator pair. Verify source commit, `/health`, `/api/v1/readiness`, frontend, revision `0005_recipe_details`, the three detail tables alongside retained recipe/catalogue/proposal data, and a fresh verified snapshot backup. Existing recipes remain valid; detail rows start empty and are not backfilled with invented source, tags, or volume estimates. If migration or cutover fails, the incompatible proposal API is not restored over the new schema; retained smoke remains the fallback. PostgreSQL and its volume remain intact, with no automatic downgrade or live restore.

## Upgrading installed operations before the step timing release

`0006_step_timing` adds nullable duration and offset columns to recipe steps. After CI and review pass, a Pi administrator installs operations from the clean, exact reviewed commit with `sudo python3 infrastructure/deployment/production/upgrade.py --commit FULL_REVIEWED_COMMIT_SHA` and verifies its installed hash and private receipt before merging. The updater accepts the exact prior details operations hash `37454b2590e3649360c3c4a61d6f92a10672d25d0cf69084502b0bb0874ab97e`.

Normal publication backs up before applying the timing migration. Verify `0006_step_timing` readiness, the frontend, retained draft and proposal data, and a fresh verified snapshot after rollout. If cutover fails after migration commits, the retained smoke app serves liveness. The operator rejects reverse transitions. The migration's development downgrade refuses to remove populated timing from either live steps or retained conversion proposals.

## Upgrading installed operations before recipe publication

Migration `0007_recipe_publication` allows publication and protects published recipe data from edits. Once CI and review pass, the Pi administrator installs operations from the exact reviewed publication commit using the guarded procedure above. The updater accepts the reviewed timing operations hash `0de343815a0e76343bc2c4c843499f0eb91650776476e86deecaae5c636aed88` as a predecessor. Verify the installed hash and receipt before merging.

Check the matching readiness revision and a verified backup after deployment. A failed cutover after the migration can fall back to the retained smoke service. The operator rejects reverse transitions. Development downgrade refuses to discard a database's published versions.

## Upgrading installed operations before numbered recipe revisions

Migration `0008_recipe_revisions` adds immutable parent links for new numbered drafts. The guarded updater accepts the publication operations hash `6406b740a5c64c188c7313ba913d65481189a24269b8a67f8623ab5e2c5b3b88`. After CI and review, install operations from the exact reviewed commit and verify the installed hash and receipt before merging. The development downgrade refuses when parent links exist.

Migration `0009_batch_plans` adds saved manual plans. Verify the pre-upgrade backup and the reviewed operations hash before rollout. Downgrade refuses when plans exist. Preserve the database for forward repair or rehearse a restore to an isolated database before any reviewed recovery.

Migration `0010_batch_review` preserves existing equipment text and marks no planning checks complete on upgrade. Downgrade refuses to remove saved profile names or checks. Verify restored settings and review items before recovery.

Migration `0011_batch_substitutions` leaves older plans without replacements. Verify the restored ingredient reference, quantity text and notes. Downgrade refuses to discard substitutions.

Migration `0012_batch_preparation` leaves earlier plans with null preparation. Before merging, install the reviewed operations update from the reviewed commit on the Pi using the upgrade procedure above. Verify the backup and rehearse a restore with vessel names and exact portions. Downgrade refuses to discard preparation data.

Migration `0013_brew_sessions` adds session start and completion records and the append-only brew event log. Existing plans remain planned. After CI passes, install the reviewed operations update and verify its receipt and hash before merging. Verify restored session timestamps, ordered event IDs, payloads and batch references. Downgrade refuses when sessions exist. Preserve the database for forward repair or reviewed recovery from the verified backup.

## Startup and failure behavior

The deployment serializes with backups, permits only matching application/operator pairs through `0013_brew_sessions`, starts private PostgreSQL 17 on the persistent `brewery-production-postgres` volume, provisions roles, creates a verified pre-migration backup, and runs the explicit migrator. It then checks Docker health, `/health`, `/api/v1/readiness`, and `/` on a temporary loopback candidate before switching service `brewery` on port 8080.

Each release accepts an empty database, its matching revision, and the explicitly reviewed predecessors in `rollout.py`. The recipe revisions release accepts all prior supported revisions through `0007_recipe_publication`. The deployer rejects reverse transitions, unknown revisions, and mismatched pairs. The post-migration revision must match the application contract.

If a candidate or production switch fails, the prior UI/API is restored only if its declared revision matches the resulting database. A baseline API is incompatible after the recipe migration, a recipe API after the catalogue migration, a catalogue API after proposal retention, and a proposal API after recipe details: in that case, or if the migration result cannot be determined, recovery uses the retained health-only smoke service. Schema adoption can briefly make the old API unavailable before cutover. A failed adoption may leave the smoke service running until a corrected release succeeds. PostgreSQL and its volume are retained. No automatic schema downgrade or live database restore occurs. Future migrations require an explicit compatibility-policy update before this deployer will accept them. Preserve the root legacy image until controlled adoption passes.

On success, open `http://appHomebrew:8080/` (or the Pi's existing LAN address). `/health` remains liveness; `/api/v1/readiness` verifies the schema/database. Available recipe controls depend on the deployed image; catalogue authoring and conversion suggestions are not exposed by this storage slice. Existing port exposure is preserved; do not add public inbound access. D-07 authentication/concurrent-use decisions remain separate.

If initial rollout or timer setup fails, retain the failure output without copying credentials. Rerunning the same reviewed installer can resume when its installed operations exactly match source; it preserves credentials/data. Unexpected staged contents require administrator review. Do not delete the volume or regenerate credentials to fix authentication.

## Backups and recovery

`brewery-backup.timer` runs daily, with persistent catch-up and up to 15 minutes of jitter. Every deployment also takes a backup. Sets under `/var/backups/beer-brewing-app` are root-private and contain `database.dump`, private credential copies, and revision/image metadata. A read-only REPEATABLE READ psql transaction exports a snapshot; source revision and deterministic table-content fingerprints are read in that transaction, and `pg_dump --snapshot` finishes before it closes. The dump is restored into a generated `brew_verify_*` database and compared with those captured values before publication. Writes committed after the snapshot remain live but do not invalidate verification. Fingerprint formatting uses UTC and fixed numeric/date formatting. Snapshot sessions are bounded and closed on failure; no failed verification prunes prior sets. Only that scratch database is dropped. Failed verification never prunes prior sets.

Keep the newest seven verified sets; frequent deployments can shorten their calendar coverage. This is a local SSD policy, not protection against SSD loss. Off-device storage, encryption/transport, long-term retention, and whole-host recovery remain D-06/M4 work. The snapshot implementation covers the current recipe/catalogue tables and the versioned proposal-history document under concurrent writes. It does not independently fingerprint roles, sequence counters, large objects, or host files; future capabilities must extend coverage when they introduce those data types. AC-14 is not marked complete.

Manual backup:

```sh
sudo /usr/local/sbin/brewery-backup
```

Application rollback to the retained legacy service:

```sh
sudo /usr/local/sbin/brewery-rollback-legacy
```

This retains PostgreSQL and backups. A subsequent normal release can adopt the UI/API again without losing data. Do not run `down -v`, change the PostgreSQL major, or restore a dump over the live database as an application rollback.

For disaster recovery, preserve a verified set and its credentials securely. An administrator must restore into a **new** PostgreSQL 17 volume/database, recreate matching roles from the saved credentials with the explicit operator, restore the custom dump with PostgreSQL 17 tools, validate revision/contents/permissions, then make a separate cutover decision. The tooling deliberately provides no unattended overwrite-live-database command. Test whole-host recovery and choose off-device retention before relying on this for future brew history.

## Disposable verification

With Docker access, from the repository root:

```sh
python3 -m scripts.development.check_production_rollout
```

This uses unique project/volume/image names, temporary synthetic credentials, and a random loopback port. Cleanup removes only those test resources. It never runs the root installer or reads production `.env`/password files. The expanded Docker check starts baseline and recipe contract fixtures, tests failed baseline-to-recipe, recipe-to-catalogue, and catalogue-to-proposal candidates with health-only recovery, adopts the proposal API, creates runtime-role draft/catalogue/proposal fixtures, verifies their populated snapshot restore, rejects reverse transitions, and re-adopts with retained data. Fixtures reproduce baseline readiness/migration behavior; they are not claims about a historical published image. Local native PostgreSQL tests and mocked failure tests do not replace this Docker run or the actual Pi trial.
