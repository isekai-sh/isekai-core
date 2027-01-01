# Checks and repairs for the 2027-01 update

The release that adds the migration `20270101000000_reliability_release` changes much of the database. The scripts in [`scripts/ops`](../scripts/ops) check that nothing is lost, convert the times of automations, and lead back to the version before. For everything else about a deployment see [Deployment](deployment.md).

They only work on the schema they were written for, and stop with a line that starts with `STOP` if something is not as expected. Then nothing was changed. Whatever can change data shows first what it would do, and does it only with `--apply` or with the ids you name.

## Before you start

The scripts run inside the postgres container, which has all the tools. They are not in the images, so take the folder from the commit of the release, and copy it into the container:

```bash
compose() { docker compose -f docker-compose.prod.yml "$@"; }
compose cp scripts/ops/. postgres:/tmp/ops
compose exec -T postgres sh /tmp/ops/ops.sh        # lists the commands
```

The connection comes from `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE`. Without them it is the database of the container. No script prints a password, token or key. The list of `pre-check` and the dump belong to you alone: the list has titles of posts, and the dump has everything.

## Update

Keep the old compose file, the old `.env` and the old images until you are sure that you stay.

1. **Look, while everything still runs.** `pre-check` only reads.

   ```bash
   compose exec -T postgres sh /tmp/ops/ops.sh pre-check > look.jsonl
   ```

   The numbers and everything that needs a look appear on the screen, the list for the later checks goes into the file. Look at the posts that may already be live, and at rules without a weekday: those never ran, and the new version runs them every day.

2. **Stop** the services that write. Posts that are being sent get time to finish.

   ```bash
   compose stop frontend backend publisher media-worker
   ```

3. **Check again and compare.** `compare` stops if anything of the first list is gone. That can be right, if somebody deleted a post meanwhile, but find out before you go on.

   ```bash
   compose exec -T postgres sh /tmp/ops/ops.sh pre-check > before.jsonl
   compose cp look.jsonl postgres:/tmp/look.jsonl
   compose cp before.jsonl postgres:/tmp/before.jsonl
   compose exec -T postgres sh /tmp/ops/ops.sh compare /tmp/look.jsonl /tmp/before.jsonl
   ```

4. **Dump**, and prove that the dump can be restored. The copy goes into a new database; `restore` never uses one that exists. It needs as much room on the disk as the database, and stops if there is too little. Copy the dump to another machine.

   ```bash
   compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > before.dump
   compose exec -T postgres sh /tmp/ops/ops.sh restore isekai_copy /tmp/before.jsonl < before.dump
   compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" isekai_copy'
   ```

5. **Update the database** with the new compose file and the new `.env`, and check it at once, before anything else changes it. Compose can make the postgres container anew here because its settings changed, so copy the scripts and the list again.

   ```bash
   compose run --rm migrate
   compose cp scripts/ops/. postgres:/tmp/ops
   compose cp before.jsonl postgres:/tmp/before.jsonl
   compose exec -T postgres sh /tmp/ops/ops.sh post-check /tmp/before.jsonl
   ```

   `post-check` compares every row with the list. It names the changes that the update is meant to make, and stops at any other.

6. **Convert the times of the automations**, if they were typed for another time zone than the new one. See [below](#the-times-of-automations).

   ```bash
   compose exec -T postgres sh /tmp/ops/ops.sh convert-times UTC Asia/Jakarta
   compose exec -T postgres sh /tmp/ops/ops.sh convert-times UTC Asia/Jakarta --apply
   ```

7. **Cancel unfinished generation runs** that nobody waits for. Otherwise they are sent as soon as the ComfyUI server answers.

   ```bash
   compose exec -T postgres sh /tmp/ops/ops.sh cancel-runs
   compose exec -T postgres sh /tmp/ops/ops.sh cancel-runs <id> <id>
   ```

8. **Give the disk space back.** The update removes a copy of the workflow from every generation run, but the table only shrinks with this.

   ```bash
   compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "VACUUM FULL ANALYZE generation_runs"'
   ```

9. **Start**, the publisher last. Until it runs, nothing is posted and the way back is the easy one.

   ```bash
   compose up -d --wait frontend backend media-worker
   compose up -d --wait publisher
   ```

An automation skips a time that passes while the publisher is stopped. `convert-times` shows the next run of each, so start before the first of them. Posts that were scheduled for that time go out when the publisher starts.

## The times of automations

Up to this release the hours on an automation were in the time zone of the account, which was UTC unless somebody changed it in the database. Now they are in the time zone of the server, `TZ`. The migration leaves typed hours as they are, because only you know what was meant:

| What the hours on your automations mean                                                                   | What to do                                                                                 |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| They are UTC. You typed 13:00 to post at 20:00 in Jakarta, and it has to stay 20:00 in Jakarta.           | Run `convert-times UTC Asia/Jakarta`. 13:00 becomes 20:00, the real moment stays the same. |
| They are the hours you want in your own time zone, and it never mattered that they ran at another moment. | Do not run it. 13:00 stays 13:00, now in the time zone of `TZ`.                            |
| `TZ` is UTC, or you leave it out.                                                                         | Nothing to do.                                                                             |

`convert-times <old> <new>` moves the time of every automation and generator and, if the date changes, its weekdays: Friday 17:00 in UTC is Saturday 00:00 in Jakarta. It does so in one transaction, checks that the coming week has the same moments as before, and can be done only once. Run it before the new publisher starts.

It leaves alone:

- Times that the update made from "N a day". They are in the time zone of the server already.
- Rules such as "every 2 hours on Monday". Their hours do not change, but their Monday now starts at midnight in the new zone.

If one of the two zones changes its clocks in summer, the posts keep the new clock time from then on.

## Back to the version before

### Before the new publisher has started

Nothing was posted yet, so the dump is the exact way back. What people did in the new version since is lost.

```bash
compose stop frontend backend publisher media-worker
compose exec -T postgres sh /tmp/ops/ops.sh restore isekai_before /tmp/before.jsonl < before.dump
compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO isekai_updated" \
  -c "ALTER DATABASE isekai_before RENAME TO \"$POSTGRES_DB\""'
compose exec -T redis sh -s -- --apply < scripts/ops/clear-jobs.sh
```

Then start the old version with its own compose file and `.env`, with the same project name. Delete `isekai_updated` when you no longer need it.

### After the new publisher has started

**Do not restore the dump.** It does not know what was posted since, and the old version would post it again. Change the database back instead:

```bash
compose stop frontend backend publisher media-worker
compose exec -T postgres sh /tmp/ops/ops.sh rollback
compose exec -T postgres sh /tmp/ops/ops.sh rollback --apply
compose exec -T redis sh -s -- --apply < scripts/ops/clear-jobs.sh
```

Then start the old version with its own compose file and `.env`. Take a new dump first if you can.

- If `convert-times` was not used, add `--times-in` with the `TZ` of the new version, such as `--times-in UTC`.
- If posting is paused for an account, resume it in the app first. If the app does not work, add `--hold-paused`: the automations of the account are switched off and its scheduled posts become drafts, each with its planned time as a note.

`clear-jobs.sh` removes the waiting publish jobs from Redis. No post is lost by that: the old publisher makes a job for every scheduled post within about 12 minutes after its time. Without it, the old version would also publish posts that are no longer scheduled. People may have to sign in again.

What the old version gets:

- Posts that are live stay published. Posts that may be live, or of which some images are, wait as failed. Publish those by hand only after a look at DeviantArt. The old version shows failed posts on its dashboard and its schedule page. Drafts with an old date that the update made failed stay failed too.
- Scheduled posts keep their time and have all their tries.
- The times of automations are in the time zone of the account again. "N a day" stays a list of times. A time after 23:55 becomes 23:55, because the old version misses later ones.
- Sales with a typed price get the saved price "Typed price" and keep their amount.
- Generators that were paused after failures are off.

What is lost:

- Agent keys, their requests and their log. Agents need new keys after a second update.
- The pause of an account, notices on automations, and why a run posted nothing.
- Which posts were added together, and which were scheduled by an agent.
- The workflow of generation runs that failed or were cancelled. Such a run cannot be retried; start the generator again.
- Generation runs and images that the new version has deleted since.
- Saved prices that were put away are in the lists again, and posts from Review that were rejected come back as drafts if you restore them. Posts published by the new version have no small picture.

### Update a second time

Go through the whole [update](#update) again, with a new `pre-check`. After `post-check`, and before you start the services, add one step:

```bash
compose exec -T postgres sh /tmp/ops/ops.sh reapply
compose exec -T postgres sh /tmp/ops/ops.sh reapply --apply
```

It puts back what the old version had no place for and `rollback` kept aside in the schema `isekai_ops`: above all which files are on DeviantArt already, so that a retry does not send them again, and also kept pictures, put away prices and images that still have to be deleted from the storage.

When you are sure that you stay with a version, `DROP SCHEMA isekai_ops CASCADE` removes these notes. Without them `convert-times` no longer knows that it has run.

## Other commands

- `compare-workflows`, before the update, reads the workflow of every generation run and checks that runs with the same hash really have the same one, because the update keeps one for each hash. On a table of many gigabytes this takes a while; try it on a restored copy.

## Test the scripts

```bash
pnpm exec vitest run --root scripts/ops
```

The tests start a Postgres and a Redis container of their own and remove them again. They go the whole way on a made-up database with one of everything and 96,000 generation runs, and break something on purpose for each thing that `post-check` looks at. They are not part of `pnpm test`, because they need Docker, both images and the git history.
