/**
 * Prints an admin account's life state: their cast by tier, how each person in
 * their stories sees them, what changed and what they know. For checking that life state reads
 * true on the team's own accounts before players ever see it.
 *
 * It prints story text (names, lines, memories, facts), so it refuses any
 * account that isn't an admin: a player's life state is theirs alone
 * (invariants.md §3), and this is not a way to read it.
 *
 *   porter app run bramble -- node dist/scripts/show-life.js someone@brambleworld.com
 *
 * Locally: doppler run -- pnpm tsx src/scripts/show-life.ts someone@example.com
 */
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { db } from '@/index';
import {
  personFacts,
  personStandingChanges,
  personStandings,
  persons,
  users,
} from '@/db/schema/tables';
import { driftedRows } from '@/lib/services/life/drift.service';

async function main() {
  const [email] = process.argv.slice(2);
  if (!email || !email.includes('@')) {
    console.error('usage: show-life <email of an admin account>');
    process.exit(2);
  }

  const [user] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.email, email.trim().toLowerCase()), isNull(users.deletedAt)));
  if (!user) {
    console.error('No such account.');
    process.exit(1);
  }
  if (user.role !== 'admin') {
    console.error('Not an admin account: life state is only shown for the team’s own accounts.');
    process.exit(1);
  }

  const standings = await db
    .select({
      personId: personStandings.personId,
      name: persons.name,
      castTier: persons.castTier,
      closeness: personStandings.closeness,
      trust: personStandings.trust,
      tension: personStandings.tension,
      line: personStandings.line,
      memory: personStandings.memory,
      lastSeenAt: personStandings.lastSeenAt,
      chosenCloseness: personStandings.chosenCloseness,
      updatedAt: personStandings.updatedAt,
    })
    .from(personStandings)
    .innerJoin(persons, eq(persons.id, personStandings.personId))
    .where(eq(personStandings.userId, user.id))
    .orderBy(desc(personStandings.updatedAt));

  const cast = await db
    .select({ name: persons.name, castTier: persons.castTier })
    .from(persons)
    .where(and(eq(persons.userId, user.id), isNotNull(persons.castTier)))
    .orderBy(persons.castTier, persons.name);
  for (const tier of ['main', 'supporting', 'extra'] as const) {
    const names = cast.filter((p) => p.castTier === tier).map((p) => p.name);
    if (names.length) console.log(`${tier}: ${names.join(', ')}`);
  }

  if (standings.length === 0) {
    console.log('No life state yet.');
    process.exit(0);
  }

  const ids = standings.map((s) => s.personId);
  const [changes, facts] = await Promise.all([
    db
      .select()
      .from(personStandingChanges)
      .where(inArray(personStandingChanges.personId, ids))
      .orderBy(desc(personStandingChanges.createdAt)),
    db
      .select()
      .from(personFacts)
      .where(inArray(personFacts.personId, ids))
      .orderBy(desc(personFacts.createdAt)),
  ]);

  const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
  const drifted = await driftedRows(user.id, standings);
  for (const s of standings) {
    const now = drifted.get(s.personId);
    const drift = now && now.drift > 0 ? ` (drifted ${now.drift} to ${now.closeness})` : '';
    console.log(
      `\n${s.name}${s.castTier ? ` (${s.castTier})` : ''}  closeness ${s.closeness}${drift} · trust ${s.trust} · tension ${s.tension} · seen ${s.lastSeenAt.toISOString()}`
    );
    if (s.line) console.log(`  now: ${s.line}`);
    if (s.memory) console.log(`  remembers: ${s.memory}`);
    for (const f of facts.filter((f) => f.personId === s.personId)) {
      console.log(`  knows: ${f.content}`);
    }
    for (const c of changes.filter((c) => c.personId === s.personId).slice(0, 10)) {
      console.log(
        `  ${c.createdAt.toISOString()}  ${c.source === 'consequence' ? '' : `${c.source} `}${signed(c.closenessDelta)}/${signed(c.trustDelta)}/${signed(c.tensionDelta)}${c.line ? `  "${c.line}"` : ''}`
      );
    }
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(JSON.stringify({ event: 'show_life_failed', as: error?.code ?? 'unknown' }));
  process.exit(1);
});
