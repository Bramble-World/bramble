/**
 * Merges players' duplicate people: the same person minted once per story
 * before recasting reused people across stories (two Ivos, each with their own
 * standing, memory and facts, both holding a main-cast place). For the players
 * `MERGE_PEOPLE` and `LIFE_STATE` cover. The rules are in
 * `src/lib/life/duplicates.ts`, the merge in
 * `src/lib/services/life/merge-people.service.ts`.
 *
 * Prints counts and ids only: never a name or anything from anyone's story.
 *
 *   porter app run bramble -- node dist/scripts/merge-duplicate-people.js --user <id> --dry-run
 *   porter app run bramble -- node dist/scripts/merge-duplicate-people.js --user <id>
 *   porter app run bramble -- node dist/scripts/merge-duplicate-people.js --email <admin email> --dry-run
 *   porter app run bramble -- node dist/scripts/merge-duplicate-people.js --limit 50
 *
 * `--dry-run` finds the duplicates and writes nothing. `--limit N` takes the
 * first N players with two people of the same name, in id order; `--after <id>`
 * starts after that player (the run prints `lastUserId` to carry on from);
 * `--user <id>` only that player (an admin's, to try it first).
 * `--email <email>` the same, found by email, and only for an admin account:
 * like show-life, it refuses anyone else's, so it is never a way to pick out a
 * player by their email.
 *
 * Safe to run again: a merged player has no duplicates left, so a second run
 * finds nothing to do.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/index';
import { users } from '@/db/schema/tables';
import { mergeDuplicatePeople } from '@/lib/services/life/merge-people.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const valueOf = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const limitArg = valueOf('--limit');
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  let userId = valueOf('--user');
  const email = valueOf('--email');
  const after = valueOf('--after');
  const values = new Set(
    ['--limit', '--user', '--after', '--email'].map((f) => args.indexOf(f) + 1).filter((i) => i > 0)
  );
  const known = args.every(
    (arg, i) =>
      arg === '--dry-run' ||
      arg === '--limit' ||
      arg === '--user' ||
      arg === '--after' ||
      arg === '--email' ||
      values.has(i)
  );
  if (
    !known ||
    (args.includes('--limit') && (limit === undefined || !Number.isInteger(limit) || limit < 1)) ||
    (args.includes('--user') && (!userId || !UUID.test(userId))) ||
    (args.includes('--after') && (!after || !UUID.test(after))) ||
    (args.includes('--email') && (!email || !email.includes('@') || args.includes('--user')))
  ) {
    console.error(
      'usage: merge-duplicate-people [--dry-run] [--limit N] [--after <id>] [--user <id> | --email <admin email>]'
    );
    process.exit(2);
  }

  if (email) {
    const [user] = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(and(eq(users.email, email.trim().toLowerCase()), isNull(users.deletedAt)));
    if (!user) {
      console.error('No such account.');
      process.exit(1);
    }
    if (user.role !== 'admin') {
      console.error('Not an admin account: --email is only for the team’s own accounts.');
      process.exit(1);
    }
    userId = user.id;
  }

  const run = await mergeDuplicatePeople({ dryRun, limit, userId, after });
  console.log(JSON.stringify({ event: 'merge_duplicate_people', dryRun, ...run }));
  process.exit(run.failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(
    JSON.stringify({ event: 'merge_duplicate_people_failed', as: error?.code ?? 'unknown' })
  );
  process.exit(1);
});
