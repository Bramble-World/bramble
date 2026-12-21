import { monthsBetween } from '@/lib/life/clock';
import { duetCheckPrompt, duetWritePrompt } from './prompts/duet.prompt';
import { DUET_PREMISES } from '@/lib/duets/seeds';
import { FakeGenerator } from './generator.fake';
import { allTurnParts, turnPrompt, turnPromptFor, type TurnVars } from './prompts/turn.prompt';
import {
  consequencePrompt,
  duetConsequencePrompt,
  lifeConsequencePrompt,
  lifeDuetConsequencePrompt,
  lifeDuetYouConsequencePrompt,
  lifeYouConsequencePrompt,
  lifeDuetPlansConsequencePrompt,
  lifeDuetYouPlansConsequencePrompt,
  lifePlansConsequencePrompt,
  lifeYouPlansConsequencePrompt,
  type ConsequenceVars,
} from './prompts/consequence.prompt';
import { shortId } from './prompts/short-ids';
import { extractionPrompt } from './prompts/extraction.prompt';
import { arcPrompt } from './prompts/arc.prompt';
import { checkPrompt, rewritePrompt } from './prompts/pool.prompt';
import { personalCheckPrompt, personalRewritePrompt } from './prompts/personal.prompt';
import { endingLifePrompt, endingPrompt, type EndingVars } from './prompts/ending.prompt';
import { lifeBackfillPrompt } from './prompts/life-backfill.prompt';
import { castPrompt } from './prompts/cast.prompt';
import { standingsBackfillPrompt } from './prompts/standings-backfill.prompt';
import { recastPrompt, type RecastVars } from './prompts/recast.prompt';
import { cardPrompt } from './prompts/card.prompt';
import { lifeDealPrompt } from './prompts/life-deal.prompt';
import { lifeEndingPrompt } from './prompts/life-ending.prompt';
import { fakeLifeWriting } from '@/lib/life/deal/fake';
import {
  LIFE_CHOICE_BLANK,
  LIFE_TURN_BLANK,
  lifeConsequencePrompt as lifeOutcomePrompt,
  lifeStagePrompt,
  lifeTurnPrompt,
} from './prompts/life-play.prompt';
import { LIFE_KINDS } from '@/lib/life/play';
import { audiencePrompt } from './prompts/audience.prompt';
import { relationshipKind } from '@/lib/life/standing';
import { MAX_LINK_SITUATIONS, situationsPrompt } from './prompts/situations.prompt';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { textingPrompt } from './prompts/texting.prompt';
import { TEXTING_VERSION, type TextingProfile } from '@/lib/voices/texting';
import type { ModelAct } from '@/lib/phone/acts';
import { SURFACE_GROUPS, type SurfaceGroupName, type SurfaceKind } from '@/lib/surfaces';

/**
 * Canned output for every prompt, so the loop runs with no key and no spend.
 *
 * These deliberately read ids and orders out of the context they are given
 * rather than inventing them. A fixture returning made-up ids would exercise
 * only the path where the service discards what the model said, and the write
 * path — participants attached, relationship states anchored, a beat slotted
 * into a real gap — would never run at all. The point of playing the loop
 * against the fake is that everything downstream of the model is real.
 *
 * They vary by seed so a session does not read as the same beat four times, but
 * the same input always gives the same output: reproducible, not random.
 */
export function registerFixtures(fake: FakeGenerator): void {
  fake.register(turnPrompt, turnFixture);
  // A dealt life's sheet, written from its draw alone: every fact is the draw's.
  fake.register(lifeDealPrompt, ({ vars }) => fakeLifeWriting(vars.draw));
  // A life's situations (the life game): texts from the first person in the
  // life on every other beat, two months after the last, with one choice of
  // each risk so every path of the roll is played. A crisis when a bar is out.
  fake.register(lifeTurnPrompt, ({ vars }) => {
    const first = vars.history.recent.length === 0 && vars.history.summaries.length === 0;
    const texter = vars.cast[0];
    const n = vars.decision.inStage;
    const asTexts = texter !== undefined && n % 2 === 1;
    const handle = texter ? shortId(texter.characterId) : null;
    return {
      ...LIFE_TURN_BLANK,
      kind: vars.crisis.length ? 'crisis' : LIFE_KINDS[(n - 1) % 4],
      revealsTwist: false,
      // The stage's turning point as soon as one may land: its 12th situation.
      endsStage: vars.decision.turning !== 'no',
      stageHook: vars.decision.turning !== 'no' ? 'things are about to change.' : null,
      // Two months on, or what the stage has left when that is less.
      sinceAmount: first ? 0 : Math.min(2, monthsBetween(vars.date, vars.decision.latest.date)),
      sinceUnit: 'months' as const,
      headline: `${texter?.name ?? 'Someone'} wants an answer by tonight.`,
      surfaceKind: asTexts ? ('imessage_notifications' as const) : ('none' as const),
      clockTime: asTexts ? '9:41' : null,
      notifications: asTexts
        ? [
            { senderCharacterId: handle!, text: 'so are you in or not' },
            { senderCharacterId: handle!, text: 'hey' },
          ]
        : [],
      narrative: `You are ${vars.age} and this one is your call.`,
      choices: [
        {
          label: 'say yes',
          description: 'it could cost you',
          reply: asTexts ? 'ok. i am in' : null,
          risk: 'risky' as const,
          leansOn: 'reputation' as const,
          involvesCharacterId: handle,
          usesGift: false,
          romance: 'none' as const,
          ...LIFE_CHOICE_BLANK,
        },
        {
          label: 'say no',
          description: null,
          reply: asTexts ? 'not this time' : null,
          risk: 'safe' as const,
          leansOn: null,
          involvesCharacterId: null,
          usesGift: false,
          romance: 'none' as const,
          ...LIFE_CHOICE_BLANK,
        },
        {
          label: 'do it your way',
          description: null,
          reply: null,
          risk: 'some' as const,
          leansOn: 'money' as const,
          involvesCharacterId: null,
          usesGift: true,
          romance: 'none' as const,
          ...LIFE_CHOICE_BLANK,
        },
      ],
    };
  });
  // What a choice in a life came to: steps that already agree with the tier
  // rolled, a line, the first person moved, and a fact on some decisions.
  fake.register(lifeOutcomePrompt, ({ vars, seed }) => {
    const { tier } = vars.roll;
    const none = {
      happinessStep: null,
      happinessReason: null,
      healthStep: null,
      healthReason: null,
      moneyStep: null,
      moneyReason: null,
      moneyCategory: null,
      reputationStep: null,
      reputationReason: null,
    };
    const byTier = {
      great: {
        line: 'It came off. People noticed.',
        steps: { happinessStep: 4, happinessReason: 'win', moneyStep: -1, moneyReason: 'gas' },
      },
      fine: {
        line: 'It went about how you thought.',
        steps: { happinessStep: 1, happinessReason: 'relief' },
      },
      bad: {
        line: 'It went wrong. People talked.',
        steps: { reputationStep: -3, reputationReason: 'rumor', happinessStep: -1 },
      },
      disaster: {
        line: 'It blew up. You are still paying for it.',
        steps: { healthStep: -5, healthReason: 'stress', moneyStep: -4, moneyReason: 'fees' },
      },
    }[tier];
    const person = vars.cast[0];
    const up = tier === 'great' || tier === 'fine';
    return {
      line: byTier.line,
      ...none,
      ...byTier.steps,
      standing: person
        ? [
            {
              characterId: shortId(person.characterId),
              closeness: up ? 4 : -4,
              line: up ? 'warming to you' : 'keeping their distance',
              memory: null,
            },
          ]
        : [],
      facts:
        seed % 3 === 0 ? [`you made a call at ${vars.beat.age} that stuck (${seed % 997})`] : [],
      newPeople: [],
      castChanges: [],
    };
  });
  // A finished stage of a life, summed up.
  // A finished life's page: the first three choices offered, the ambition met
  // on an even seed.
  fake.register(lifeEndingPrompt, ({ vars, seed }) => ({
    title: `the life of ${vars.sheet.name.toLowerCase()}`,
    summary: `You started out in ${vars.sheet.hometown.city}. You made your choices and lived with them. You were ${vars.age} when it ended.`,
    ambitionMet: seed % 2 === 0,
    ambitionLine: seed % 2 === 0 ? 'you got there in the end.' : 'you never quite got there.',
    keyChoices: [1, 2, 3],
    cause: vars.reason === 'old_age' ? `in your sleep, at ${vars.age}` : `suddenly, at ${vars.age}`,
    line: 'you lived it your way.',
  }));
  fake.register(lifeStagePrompt, ({ vars }) => ({
    summary: `You got through stage ${vars.stage} in ${vars.beats.length} decisions.`,
  }));
  // Every other writer (turnPromptFor): the same beat, with each part's own.
  // In episodes: ends each episode as soon as it may, on a hook, so a test
  // reaches a break in the fewest beats the window allows. With an email and
  // a boarding pass on offer (MORE_SURFACES): the beats that aren't texts
  // arrive on the laptop or by the passport in turn, so both paths are played.
  for (const parts of allTurnParts()) {
    const writer = turnPromptFor(parts);
    if (writer === turnPrompt) continue;
    // Each group offered has its own fixture (a new group adds its entry).
    const groups = SURFACE_GROUPS.filter((g) => g.kinds.some((k) => parts.kinds.includes(k)));
    fake.register(writer, (args) => ({
      // One group today; a second composes onto the first's beat.
      ...groups.reduce(
        (beat, group) => GROUP_FIXTURES[group.name](args, beat as ReturnType<typeof turnFixture>),
        turnFixture(args) as ReturnType<(typeof GROUP_FIXTURES)[SurfaceGroupName]>
      ),
      ...(parts.episode ? episodeFixture(args) : {}),
    }));
  }

  const GROUP_FIXTURES: Record<
    SurfaceGroupName,
    (
      args: { vars: TurnVars; seed: number },
      beat: ReturnType<typeof turnFixture>
    ) => Omit<ReturnType<typeof turnFixture>, 'surfaceKind'> & { surfaceKind: SurfaceKind }
  > = {
    more_surfaces: (args, beat) => moreSurfacesFixture(args, beat),
    // With phone apps on offer (PHONE_APPS): every third beat of texts is
    // the same messages as DMs; of the plain beats, every third is someone
    // asking in tab to be paid back (a choice that pays, one that declines),
    // and another third an invite in soon (a yes and a no), so every path is
    // played too.
    phone_apps: (args, beat) => phoneAppsFixture(args, beat),
  };

  function phoneAppsFixture(
    args: { vars: TurnVars; seed: number },
    beat: ReturnType<typeof turnFixture>
  ) {
    const none = {
      bankKind: null,
      bankCharacterId: null,
      bankMerchant: null,
      bankAmount: null,
      bankNote: null,
      bankWhat: null,
      bankWhen: null,
      inviteFromCharacterId: null,
      inviteTitle: null,
      inviteDay: null,
      inviteWeekday: null,
      inviteInDays: null,
      inviteMonth: null,
      inviteDayOfMonth: null,
      inviteTime: null,
      invitePlace: null,
      inviteNote: null,
      inviteGoingCharacterIds: [] as string[],
    };
    const acts = (written: ModelAct[]) =>
      beat.choices.map((choice, i) => ({ ...choice, act: written[i] ?? ('none' as const) }));
    // A reply owed since a pause comes in the app the conversation was in.
    const reply = args.vars.reply;
    if (
      beat.surfaceKind === 'imessage_notifications' &&
      (reply ? reply.channel === 'dms' : args.seed % 3 === 0)
    ) {
      return { ...beat, ...none, surfaceKind: 'dm_messages' as const, choices: acts([]) };
    }
    const others = args.vars.storyline.characters.filter((c) => !c.isSelf);
    const asker = others[0];
    if (beat.surfaceKind !== 'none' || beat.isEnding || !asker || reply || args.seed % 3 === 0) {
      return { ...beat, ...none, choices: acts([]) };
    }
    if (args.seed % 3 === 1) {
      return {
        ...beat,
        ...none,
        headline: `${asker.name} asked for the pizza money.`,
        surfaceKind: 'bank_transaction' as const,
        clockTime: '1:41',
        dateLabel: null,
        bankKind: 'request' as const,
        bankCharacterId: shortId(asker.id),
        bankAmount: 18,
        bankNote: '🍕 pizza night',
        choices: [
          {
            label: `Pay ${asker.name} back`,
            description: null,
            reply: null,
            act: 'bank_pay' as const,
          },
          { label: 'Not right now', description: null, reply: null, act: 'bank_decline' as const },
        ],
      };
    }
    return {
      ...beat,
      ...none,
      headline: `${asker.name} just invited you to something.`,
      surfaceKind: 'calendar_invite' as const,
      clockTime: '1:47',
      dateLabel: null,
      inviteFromCharacterId: shortId(asker.id),
      inviteTitle: `party at ${asker.name.toLowerCase()}'s`,
      inviteDay: 'weekday' as const,
      inviteWeekday: 'saturday' as const,
      inviteTime: '21:00',
      invitePlace: `${asker.name.toLowerCase()}'s place`,
      inviteNote: 'bring snacks or bring vibes',
      inviteGoingCharacterIds: others.slice(1, 3).map((c) => shortId(c.id)),
      // A pause is never an invite.
      replyLater: 'none' as const,
      choices: [
        { label: "I'm in", description: null, reply: null, act: 'calendar_accept' as const },
        {
          label: "Can't make it",
          description: 'They will notice.',
          reply: null,
          act: 'calendar_decline' as const,
        },
      ],
    };
  }

  function episodeFixture({ vars }: { vars: TurnVars }) {
    const plan = vars.episode;
    const endsEpisode = plan !== undefined && !plan.last && plan.phase !== 'open';
    return {
      endsEpisode,
      episodeHook: endsEpisode ? 'Nobody has said who was in the car.' : null,
    };
  }

  function turnFixture({ vars, seed }: { vars: TurnVars; seed: number }) {
    // Never from someone who blocked the reader, as the prompt says (blocks.ts).
    const others = vars.storyline.characters.filter(
      (c) => !c.isSelf && !vars.blockedBy?.includes(c.id)
    );
    const other = others[seed % Math.max(others.length, 1)]?.name ?? 'they';
    const beat = vars.storyline.timeline.at(-1);

    const openings = [
      `The message sits there, unsent. ${other} has not said anything for a while.`,
      `You read it back twice. ${other} is still typing, then stops.`,
      `There is a pause long enough to notice. ${other} is waiting on you.`,
    ];

    // Every other turn arrives as texts, from a met character other than you,
    // so the surface path is exercised end to end. No one to text you, no phone.
    // A story for two's crossing opens the beat with the other player's texts.
    // A reply owed since a pause opens with them, as the prompt says.
    const partnerId = vars.crossing?.partnerCharacterId ?? vars.reply?.fromCharacterId;
    const partner = partnerId
      ? vars.storyline.characters.find((c) => c.id === partnerId)
      : undefined;
    const texter = partner ?? others[seed % Math.max(others.length, 1)];
    const onPhone = texter !== undefined && (partner !== undefined || seed % 2 === 0);

    // Ends as soon as it may, so a test reaches an ending in the fewest beats
    // the closing window allows.
    // An early ending too (`mayEndEarly`), for the same reason.
    const isEnding = vars.phase !== 'open' || vars.mayEndEarly === true;

    return {
      isEnding,
      headline: onPhone
        ? `${texter.name} just texted you.`
        : other === 'they'
          ? 'Everything has gone quiet.'
          : `${other} has gone quiet.`,
      surfaceKind: onPhone ? ('imessage_notifications' as const) : ('none' as const),
      clockTime: onPhone ? '1:47' : null,
      dateLabel: onPhone ? 'Saturday, June 14' : null,
      notifications: onPhone
        ? vars.reply?.unanswered?.length
          ? // A morning follow-up: only the new text, as the prompt says (the
            // server puts what went unanswered under it).
            [{ senderCharacterId: shortId(texter.id), text: 'you there?' }]
          : [
              { senderCharacterId: shortId(texter.id), text: 'are you up' },
              { senderCharacterId: shortId(texter.id), text: 'i have to tell you something' },
            ]
        : [],
      narrative: [
        openings[seed % openings.length],
        beat ? `After ${beat.title.toLowerCase()}, nothing has quite settled.` : '',
        'You could say the true thing, or the easy one.',
      ]
        .filter(Boolean)
        .join(' '),
      // Pauses whenever it's allowed, so the reply-later path is exercised.
      replyLater: vars.pausesAllowed ? ('soon' as const) : ('none' as const),
      // Nobody blocks the reader unless a test's own generator says so.
      blockedByCharacterId: null,
      choices: [
        { label: 'Say the true thing', description: 'It will not be taken well.', reply: null },
        // A text back on a phone beat, so the reply path is played too.
        onPhone
          ? { label: 'Text back: "i\'m here"', description: null, reply: "i'm here" }
          : { label: 'Say the easy thing', description: null, reply: null },
        { label: 'Say nothing yet', description: 'Let the silence do the work.', reply: null },
      ].slice(0, isEnding ? 0 : 2 + (seed % 2)),
    };
  }

  function moreSurfacesFixture(
    args: { vars: TurnVars; seed: number },
    usual: ReturnType<typeof turnFixture>
  ) {
    const none = {
      emailFromCharacterId: null,
      emailFrom: null,
      emailTimeLabel: null,
      emailSubject: null,
      emailBody: null,
      tripFromCode: null,
      tripFromCity: null,
      tripToCode: null,
      tripToCity: null,
      tripDateLabel: null,
      tripBoardsLabel: null,
      tripGate: null,
      tripSeat: null,
      tripFlight: null,
      tripWhenLabel: null,
    };
    if (usual.surfaceKind !== 'none') return { ...usual, ...none };
    if (args.seed % 4 < 2) {
      return {
        ...usual,
        ...none,
        headline: 'An email just landed.',
        surfaceKind: 'email' as const,
        emailFrom: 'housing office',
        emailTimeLabel: '9:12 am',
        emailSubject: 'your room for next term',
        emailBody: 'hi, we need your answer about next term by friday. reply to keep your room.',
        // Writing back is a reply, as a text back is, so post's "sent" is played too.
        choices: usual.choices.map((choice, i) =>
          i === 1
            ? {
                label: 'Write back to keep it',
                description: null,
                reply: 'yes, keeping it. thanks',
              }
            : choice
        ),
      };
    }
    return {
      ...usual,
      ...none,
      headline: 'Your flight is booked.',
      surfaceKind: 'boarding_pass' as const,
      tripFromCode: 'JFK',
      tripFromCity: 'new york',
      tripToCode: 'LIS',
      tripToCity: 'lisbon',
      tripDateLabel: 'FRI 10/03',
      tripBoardsLabel: '9:40 PM',
      tripGate: 'B12',
      tripSeat: '14A',
      tripFlight: 'BR 214',
      tripWhenLabel: 'six days from now',
    };
  }

  fake.register(consequencePrompt, (args) => consequenceFixture(args));
  // A story for two: everything crosses except keeping quiet.
  fake.register(duetConsequencePrompt, (args) => {
    const value = consequenceFixture(args);
    const crosses = !args.vars.decision.chosenLabel.startsWith('Say nothing');
    return { ...value, events: value.events.map((event) => ({ ...event, partnerKnows: crosses })) };
  });

  // With life state: the same consequences, and the first person shown moves.
  fake.register(lifeConsequencePrompt, (args) => ({
    ...consequenceFixture(args),
    standing: standingFixture(args),
  }));
  fake.register(lifeDuetConsequencePrompt, (args) => {
    const value = consequenceFixture(args);
    const crosses = !args.vars.decision.chosenLabel.startsWith('Say nothing');
    return {
      ...value,
      events: value.events.map((event) => ({ ...event, partnerKnows: crosses })),
      standing: standingFixture(args),
    };
  });

  // With "your life" too: the reader's own scales move on two decisions in three.
  fake.register(lifeYouConsequencePrompt, (args) => ({
    ...consequenceFixture(args),
    standing: standingFixture(args),
    ...youFixture(args.seed),
  }));
  fake.register(lifeDuetYouConsequencePrompt, (args) => {
    const value = consequenceFixture(args);
    const crosses = !args.vars.decision.chosenLabel.startsWith('Say nothing');
    return {
      ...value,
      events: value.events.map((event) => ({ ...event, partnerKnows: crosses })),
      standing: standingFixture(args),
      ...youFixture(args.seed),
    };
  });

  // With plans on offer (soon, phone apps): the same, and every third
  // decision that changes something makes a plan with whoever is in it.
  fake.register(lifePlansConsequencePrompt, (args) => ({
    ...consequenceFixture(args),
    standing: standingFixture(args),
    plans: plansFixture(args),
  }));
  fake.register(lifeYouPlansConsequencePrompt, (args) => ({
    ...consequenceFixture(args),
    standing: standingFixture(args),
    ...youFixture(args.seed),
    plans: plansFixture(args),
  }));
  fake.register(lifeDuetPlansConsequencePrompt, (args) => {
    const value = consequenceFixture(args);
    const crosses = !args.vars.decision.chosenLabel.startsWith('Say nothing');
    return {
      ...value,
      events: value.events.map((event) => ({ ...event, partnerKnows: crosses })),
      standing: standingFixture(args),
      plans: plansFixture(args),
    };
  });
  fake.register(lifeDuetYouPlansConsequencePrompt, (args) => {
    const value = consequenceFixture(args);
    const crosses = !args.vars.decision.chosenLabel.startsWith('Say nothing');
    return {
      ...value,
      events: value.events.map((event) => ({ ...event, partnerKnows: crosses })),
      standing: standingFixture(args),
      ...youFixture(args.seed),
      plans: plansFixture(args),
    };
  });

  function plansFixture({ vars, seed }: { vars: ConsequenceVars; seed: number }) {
    if (seed % 3 !== 2) return [];
    const other = vars.storyline.characters.find((c) => !c.isSelf);
    return [
      {
        title: 'study session',
        day: 'tomorrow' as const,
        weekday: null,
        inDays: null,
        month: null,
        dayOfMonth: null,
        time: '16:00',
        place: 'the library',
        peopleCharacterIds: other ? [shortId(other.id)] : [],
      },
    ];
  }

  function youFixture(seed: number) {
    if (seed % 3 === 0) return { moodStep: null, socialStep: null };
    return seed % 2 === 0 ? { moodStep: 2, socialStep: 1 } : { moodStep: -3, socialStep: null };
  }

  function standingFixture({ vars, seed }: { vars: ConsequenceVars; seed: number }) {
    const person = vars.standings?.[0];
    if (!person || seed % 3 === 0) return [];
    return [
      {
        characterId: shortId(person.characterId),
        closeness: seed % 2 === 0 ? 3 : -2,
        trust: seed % 2 === 0 ? 1 : -3,
        tension: seed % 2 === 0 ? -1 : 4,
        line: seed % 2 === 0 ? 'warming up to you again' : 'a little wary of you now',
        memory: null,
        facts: ['knows you said it out loud'],
      },
    ];
  }

  function consequenceFixture({ vars, seed }: { vars: ConsequenceVars; seed: number }) {
    // Every third decision changes nothing permanent, which is the realistic
    // shape and the one most likely to be handled wrongly.
    const changesCanon = seed % 3 !== 0;
    const cast = vars.storyline.characters;
    const relationship = vars.storyline.relationships[0];

    if (!changesCanon) {
      return {
        events: [],
        contextEntries: [],
        relationshipStates: [],
        aboutReader: NOTHING_ABOUT_THE_READER,
      };
    }

    return {
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'A different answer',
          description: `You said something you did not say the first time, and it landed.`,
          stakes: 'Whatever was unsaid is now said.',
          // Written back as the model writes them: short handles (short-ids.ts).
          participantCharacterIds: cast.slice(0, 2).map((c) => shortId(c.id)),
          actorCharacterId: shortId(cast.find((c) => !c.isSelf)?.id ?? '') || null,
        },
      ],
      contextEntries: [
        {
          content: 'This has been building for longer than either of them has admitted.',
          characterId: null,
        },
      ],
      relationshipStates: relationship
        ? [
            {
              relationshipId: shortId(relationship.id),
              closeness: 'closer, uncomfortably so',
              tension: 'lower, but not gone',
              powerBalance: null,
            },
          ]
        : [],
    };
  }

  fake.register(extractionPrompt, ({ vars }) => {
    // Names and handles are read off the transcript rather than invented, so the
    // person-resolution path — hash the handle, reuse the row next time — is the
    // real one. A fixture with made-up handles would exercise none of it.
    // By sender, not by thread: in a group chat every message shares one handle,
    // so deriving from it would give every participant the same contact hash and
    // resolve them all to one persons row.
    const others = [...new Set(vars.messages.filter((m) => !m.isFromMe).map((m) => m.sender))];
    const selfName = vars.user.self?.name ?? 'Blossom';
    const otherName = 'Maya';

    return {
      title: 'The Unsent Apology',
      tone: 'wistful and a little raw',
      setting: null,
      arcSummary: 'Started with something said badly, ended with it still unsaid.',
      cast: [
        {
          name: selfName,
          existingPersonId: vars.user.self?.id ?? null,
          sourceHandle: null,
          role: 'protagonist' as const,
          description: null,
          voiceTone: 'direct, then apologetic',
          want: 'to have the thing she said taken back properly',
          avoids: 'saying it plainly in front of anyone else',
        },
        {
          name: otherName,
          existingPersonId: vars.user.persons.find((p) => p.name === otherName)?.id ?? null,
          sourceHandle: others[0] ?? null,
          role: 'supporting' as const,
          description: 'Deflects when cornered.',
          voiceTone: 'clipped, changes the subject',
          // Incompatible with the protagonist's want, which is exactly what the
          // extraction rule asks for: only one of them can have theirs.
          want: 'to get through the week without the subject coming up',
          avoids: null,
        },
      ],
      relationships: [
        {
          betweenNames: [selfName, otherName],
          relationshipType: 'siblings',
          closeness: 'were inseparable',
          tension: 'unspoken',
          powerBalance: null,
        },
      ],
      // Scores are spread deliberately, and deterministically. A fixture that
      // returned one number for every beat would let a ranked read pass while
      // ordering by nothing at all — the tests would be asserting against a
      // single-valued column, which is no order.
      beats: [
        {
          title: 'Where things stood',
          description: 'Something said in front of other people had not been taken back.',
          stakes: 'Whether it gets named at all.',
          occurredAt: vars.messages[0]?.sentAt ?? null,
          participantNames: [selfName, otherName],
          engagementScore: 3,
        },
        {
          title: 'The apology that landed wrong',
          description: 'An apology was offered and waved away before it finished.',
          stakes: null,
          occurredAt: vars.messages.at(-1)?.sentAt ?? null,
          participantNames: [selfName, otherName],
          engagementScore: 9,
        },
      ],
      background: [
        {
          content: 'This is not the first time one of them has changed the subject.',
          aboutName: null,
        },
      ],
      motifs: [
        {
          label: 'the lasagna',
          description: 'Invoked whenever a conversation needs to end.',
          participantNames: [selfName, otherName],
        },
      ],
    };
  });

  fake.register(arcPrompt, ({ vars }) => ({
    arcSummary: `Across ${vars.storyline.timeline.length} beats, what began unsaid is now partly said, and neither of them has decided what that means.`,
  }));

  // A short answer is declined, as the real writer is told to; anything longer
  // becomes a story that shares no words with it — a seed, retitled — so a test
  // can assert nothing from the answer survives.
  fake.register(rewritePrompt, ({ vars, seed }) => {
    if (vars.answer.text.trim().length < 20) {
      return { verdict: 'declined' as const, declineCode: 'too_thin' as const, story: null };
    }
    const seeds = Object.values(SEED_STORIES);
    const base = seeds[seed % seeds.length];
    return {
      verdict: 'story' as const,
      declineCode: null,
      story: { ...base, title: `${base.title} (${vars.answer.question})` },
    };
  });

  // The first person is main, the rest supporting, and the last of three or
  // more an extra: every tier is written, by the handles the prompt showed.
  fake.register(castPrompt, ({ vars }) => ({
    cast: vars.cast.map((person, i, all) => ({
      characterId: shortId(person.characterId),
      tier: i === 0 ? 'main' : all.length >= 3 && i === all.length - 1 ? 'extra' : 'supporting',
    })),
  }));

  // The standings backfill: the first person it may record has warmed a
  // little, by the handle the prompt showed; everyone else is left as they are.
  fake.register(standingsBackfillPrompt, ({ vars }) => ({
    people: vars.people.slice(0, 1).map((person) => ({
      characterId: shortId(person.characterId),
      closeness: 4,
      trust: null,
      tension: null,
      line: 'warming to you',
      memory: null,
      facts: [],
    })),
  }));

  // Names the beats the reader actually chose on, so the server's check that a
  // key choice is a real answered turn is exercised; plus one beat that isn't.
  fake.register(endingPrompt, ({ vars }) => endingFixture(vars));
  // With the life screen's line: one that names the reader's first person met.
  fake.register(endingLifePrompt, ({ vars }) => ({
    ...endingFixture(vars),
    line: vars.people.length ? `you stayed up with ${vars.people[0]}` : 'you saw it through',
  }));

  // The backfill: a quiet mood and a line for each story that needs one.
  fake.register(lifeBackfillPrompt, ({ vars }) => ({
    mood: 'kind of meh',
    social: 'in the mix',
    lines: vars.stories
      .filter((story) => story.needsLine)
      .map((story) => ({ story: story.key, line: `you saw ${story.title.toLowerCase()} through` })),
  }));

  function endingFixture(vars: EndingVars) {
    const chosen = vars.session.turns
      .map((turn, i) => ({ beat: i + 1, label: turn.selectedChoiceLabel }))
      .filter((turn) => turn.label !== null)
      .slice(0, 2);
    return {
      title: 'the long way home',
      summary: 'you said the true thing in the end. it cost you the easy version of the night.',
      keyChoices: [
        ...chosen.map((turn) => ({
          beat: turn.beat,
          label: `you chose to ${turn.label!.toLowerCase()}`,
        })),
        { beat: 999, label: 'you did something that never happened' },
      ].slice(0, 3),
      storyNights: 1,
    };
  }

  fake.register(checkPrompt, () => ({
    verdict: 'pass' as const,
    rejectCode: null,
    qualityScore: 4,
  }));

  // A seed with the people it was given in place of the seed's own, so a test
  // can see the names kept.
  fake.register(personalRewritePrompt, ({ vars, seed }) => {
    if (vars.context.about.trim().length < 20) {
      return { verdict: 'declined' as const, declineCode: 'too_thin' as const, story: null };
    }
    const seeds = Object.values(SEED_STORIES);
    const base = seeds[seed % seeds.length];
    const cast = vars.context.people.map((person, i) => ({
      ...base.cast[i % base.cast.length],
      name: person.name,
      relationshipType: person.relationship,
    }));
    return {
      verdict: 'story' as const,
      declineCode: null,
      story: { ...base, title: `${base.title} (yours)`, cast },
    };
  });

  // One situation per paragraph of 20 characters or more, about the first
  // capitalised word after its first, so a test can send a note and see which
  // paragraphs became stories and that the name was kept.
  // When none is long enough, the first short one naming someone is the
  // fallback, as the prompt asks.
  const nameIn = (about: string) =>
    about
      .split(/\s+/)
      .slice(1)
      .find((word) => /^[A-Z][a-z]+$/.test(word));
  const asSituation = (about: string) => ({
    about,
    people: [{ name: nameIn(about) ?? 'Sam', relationship: 'friend', details: '' }],
    you: null,
  });
  fake.register(situationsPrompt, ({ vars }) => {
    const paragraphs = vars.text
      .split(/\n\s*\n/)
      .map((paragraph) => paragraph.trim())
      .filter((paragraph) => paragraph.length > 0);
    const situations = paragraphs
      .filter((paragraph) => paragraph.length >= 20)
      .slice(0, MAX_LINK_SITUATIONS)
      .map(asSituation);
    const thin = paragraphs.find((paragraph) => paragraph.length < 20 && nameIn(paragraph));
    return {
      situations,
      fallback: situations.length === 0 && thin ? asSituation(thin) : null,
      // A short paragraph is too thin to keep, and says so.
      skipped: vars.text
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter((paragraph) => paragraph.length > 0 && paragraph.length < 20)
        .map(() => 'too_thin' as const),
    };
  });

  // A seed premise retitled, so each one written is its own.
  fake.register(duetWritePrompt, ({ vars, seed }) => {
    const seeds = Object.values(DUET_PREMISES);
    const base = seeds[seed % seeds.length];
    const title = `${base.a.title} ${vars.existing.length + 1}`.slice(0, 60);
    return { a: { ...base.a, title }, b: { ...base.b, title } };
  });

  fake.register(duetCheckPrompt, () => ({
    verdict: 'pass' as const,
    rejectCode: null,
    qualityScore: 4,
  }));

  fake.register(personalCheckPrompt, () => ({
    verdict: 'pass' as const,
    rejectCode: null,
    qualityScore: 4,
  }));

  // Casts each role the first unused person of the same kind of relationship
  // (never a fixed one), and writes them in wherever the original was named,
  // keeping lowercase where the story is lowercase: what a good recast does,
  // so everything downstream of it (checks, copy, carried standings) runs.
  fake.register(recastPrompt, ({ vars }) => fakeRecast(vars));

  // Every story reads as a twist, with a line naming nobody.
  fake.register(cardPrompt, () => ({
    weight: 'twist' as const,
    teaser: 'something you said is about to come back.',
  }));

  // Every story fits the audience, and never genders "you".
  fake.register(audiencePrompt, () => ({ verdict: 'fits' as const, youPronouns: null }));

  // Each person a different one of a few profiles, by their place in the list,
  // answered by the id they were shown.
  fake.register(textingPrompt, ({ vars }) => ({
    people: vars.people.map((person, i) => ({
      id: person.id,
      texting: FIXTURE_TEXTING[i % FIXTURE_TEXTING.length],
    })),
  }));
}

/** A few profiles that differ from each other, for the fixtures: current ones (`TEXTING_VERSION`). */
export const FIXTURE_TEXTING: TextingProfile[] = [
  {
    case: 'all lowercase',
    punctuation: 'none, "??" when impatient',
    shape: 'bursts of 2 to 4 short texts',
    length: 'a few words',
    abbreviations: 'a lot',
    emoji: ['💀'],
    emojiHowOften: 'rarely',
    words: ['wait', 'ok but'],
    slang: ['gang'],
    feelings: 'jokes it off',
    samples: ['nah gang, wbu?', 'wait WHAT'],
    version: TEXTING_VERSION,
  },
  {
    case: 'normal capitals',
    punctuation: 'periods, always',
    shape: 'one text at a time',
    length: 'a sentence or two',
    abbreviations: 'never',
    emoji: ['👍'],
    emojiHowOften: 'rarely',
    words: [],
    slang: [],
    feelings: 'over-explains',
    samples: ['Ok. Call me when you get there.', 'Love, Mom'],
    version: TEXTING_VERSION,
  },
  {
    case: 'all lowercase',
    punctuation: 'none',
    shape: 'one text at a time',
    length: 'a few words',
    abbreviations: 'some',
    emoji: [],
    emojiHowOften: 'never',
    words: ['lol', 'ok'],
    slang: [],
    feelings: 'goes quiet',
    samples: ['lol ok', 'idk'],
    version: TEXTING_VERSION,
  },
];

/** The fixture's recast; see `registerFixtures`. Exported for tests that build on it. */
// The reader's canon: the fixture establishes nothing about them, so a test
// that wants a fact registers its own answer.
export const NOTHING_ABOUT_THE_READER = {
  source: 'story' as const,
  relationship: null,
  partnerCharacterId: null,
  home: null,
  schoolOrWork: null,
  household: [],
};

export function fakeRecast(vars: RecastVars) {
  const used = new Set<string>();
  const assignments = vars.story.cast.map((member, i) => {
    if (vars.fixed.includes(i)) return null;
    const kind = relationshipKind(member.relationshipType);
    const person = vars.people.find(
      (p) => !used.has(p.personId) && kind !== null && relationshipKind(p.toYou) === kind
    );
    if (!person) return null;
    used.add(person.personId);
    return person;
  });
  let text = JSON.stringify(vars.story);
  vars.story.cast.forEach((member, i) => {
    const person = assignments[i];
    if (!person) return;
    const escaped = member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), (found) =>
      found === found.toLowerCase() ? person.name.toLowerCase() : person.name
    );
  });
  const story = JSON.parse(text) as RecastVars['story'];
  story.cast = story.cast.map((member, i) =>
    assignments[i]?.pronouns ? { ...member, pronouns: assignments[i]!.pronouns! } : member
  );
  // About the person the story is for, or the first cast, by name; nobody cast, no line.
  const about =
    assignments.find((p) => p && p.personId === vars.focus) ?? assignments.find(Boolean);
  return {
    assignments: assignments.map((person, i) => ({
      role: i + 1,
      person: person ? shortId(person.personId) : null,
    })),
    story,
    teaser: about ? `${about.name.toLowerCase()} hasn't forgotten.` : null,
  };
}
