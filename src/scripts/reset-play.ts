/**
 * Wipes an admin account's play and keeps the account, so the team can start
 * over on their own account as a new player would: every story, the people
 * met in them, life state, the phone's apps and the stories written for them
 * go; the account, its Clerk identity and role, preferences, notification
 * settings, devices, invites and its own person (name and pronouns) stay.
 * What exactly is in `src/lib/services/users/reset-play.ts`.
 *
 * Refuses any account that isn't an admin: never a way to touch a player's.
 *
 *   porter app run bramble -- node dist/scripts/reset-play.js someone@brambleworld.com --dry-run
 *   porter app run bramble -- node dist/scripts/reset-play.js someone@brambleworld.com --confirm
 *
 * Without --confirm (or with --dry-run) it runs every delete in a transaction
 * and rolls it back, printing what it would delete. Locally:
 *
 *   doppler run -- pnpm tsx src/scripts/reset-play.ts someone@example.com [--dry-run] [--confirm]
 *
 * Prints counts only: never a name or story text, and the email only as given.
 */
import { resetPlay } from '@/lib/services/users/reset-play';

async function main() {
  const args = process.argv.slice(2);
  const email = args.find((a) => !a.startsWith('--'));
  const unknown = args.filter((a) => a.startsWith('--') && a !== '--dry-run' && a !== '--confirm');
  if (!email || !email.includes('@') || unknown.length) {
    console.error('usage: reset-play <email of an admin account> [--dry-run] [--confirm]');
    process.exit(2);
  }
  const write = args.includes('--confirm') && !args.includes('--dry-run');

  const result = await resetPlay(email, { write });
  if (result.outcome === 'no_account') {
    console.error('No such account.');
    process.exit(1);
  }
  if (result.outcome === 'not_admin') {
    console.error('Not an admin account: play is only reset on the team’s own accounts.');
    process.exit(1);
  }

  console.log(`account ${result.userId}`);
  for (const [table, rows] of Object.entries(result.deleted)) {
    if (rows > 0) console.log(`  ${table.padEnd(26)} ${rows}`);
  }
  const total = Object.values(result.deleted).reduce((sum, n) => sum + n, 0);
  console.log(`  ${'total'.padEnd(26)} ${total}`);
  console.log(`stories for two left: ${result.duetsLeft}`);

  if (result.outcome === 'dry_run') {
    console.log(
      '\nDry run: nothing was written. Re-run with --confirm (and no --dry-run) to reset.'
    );
  } else {
    console.log('\nReset. The account now has no story. To start as a new player, reinstall the');
    console.log('app, play the first screen as a guest and sign in at the save sheet.');
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(JSON.stringify({ event: 'reset_play_failed', as: error?.code ?? 'unknown' }));
  process.exit(1);
});
