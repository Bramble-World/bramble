import { z } from 'zod';
import { LIFE_STAGES } from '../stages';
import { CAST_MAX, CAST_MIN } from './draw';
import { TWISTS } from './ingredients';
import { BARS, FACT_LABEL_MAX, GENDERS, RARITIES, type LifeDraw } from './types';

/**
 * A life sheet: the life a player was dealt (the life game, unit B1). What the
 * draw decided (`draw.ts`) and what one model call wrote around it
 * (`life.deal`), in one record. Kept on the deal until the life starts
 * (`life_deals.sheet`), then on the storyline (`storylines.life_sheet`): a
 * storyline with a sheet is a life.
 *
 * Fiction, all of it: a dealt character, never the player's own details. Like
 * every story row it is the player's alone, sent to the AI provider only to
 * write their life, and never to analytics (invariants.md).
 */

/** How many times one deal may be re-rolled (the product owner's default, 2026-12-18). */
export const REROLLS_PER_DEAL = 2;

/** How long each written part may be. Longer is cut at a word, never refused. */
export const SHEET_LIMITS = {
  title: 60,
  premise: 420,
  line: 260,
  castDescription: 220,
  hook: 220,
} as const;

const text = (max: number) => z.string().min(1).max(max);
const bar = z.number().int().min(0).max(100);

/** One dealt ingredient as the sheet keeps it: which one, its own words, and how this life tells it. */
const dealtSchema = z.object({
  /** The ingredient's id (`src/lib/life/deal/ingredients`). */
  id: z.string().min(1),
  /** The ingredient's own hand-written words. */
  label: z.string().min(1),
  /** How the writer told it for this life. */
  text: text(SHEET_LIMITS.line),
});

export const lifeSheetSchema = z.object({
  version: z.literal(1),
  rarity: z.enum(RARITIES),
  /** The character's first name. Dealt, never the player's. */
  name: z.string().min(1).max(40),
  gender: z.enum(GENDERS),
  pronouns: z.enum(['she', 'he', 'they']),
  hometown: z.object({
    id: z.string().min(1),
    city: z.string().min(1),
    /** Two-letter state code. */
    state: z.string().length(2),
    /** Lives are set in the United States only. */
    country: z.literal('US'),
    kind: z.string().min(1),
  }),
  /** A short name for this life, lowercase, for its card. */
  title: text(SHEET_LIMITS.title),
  /** Who the character is at 16, in two or three sentences. */
  premise: text(SHEET_LIMITS.premise),
  family: dealtSchema,
  money: dealtSchema,
  gift: dealtSchema,
  /**
   * The scandal engine: what's waiting to come out. For the writer only: the
   * player is shown `tease`, the ingredient's hand-written line, and never
   * the label or the text (`lifeSheetView`).
   */
  twist: dealtSchema.extend({ tease: text(SHEET_LIMITS.line) }),
  /** What the ending judges the life against. */
  ambition: dealtSchema,
  cast: z
    .array(
      z.object({
        name: z.string().min(1).max(40),
        pronouns: z.enum(['she', 'he', 'they']),
        /** What they are to the character: "mom", "best friend", "rival". */
        relationship: z.string().min(1).max(40),
        description: text(SHEET_LIMITS.castDescription),
      })
    )
    .min(CAST_MIN)
    .max(CAST_MAX),
  /** Where the four bars start, each 0–100. Never shown as numbers. */
  bars: z.object({ happiness: bar, health: bar, money: bar, reputation: bar }),
  /**
   * What the life's bank account (tab) opens with, in cents: dealt with the
   * money background and bar (`balance.ts`), and the ledger's opening balance
   * for this life (`src/lib/phone/tab/ledger.ts`).
   */
  startingBalanceCents: z.number().int().min(0).max(5_000_000),
  /** One hook per life stage, first to last. */
  stageHooks: z
    .array(
      z.object({
        stage: z.number().int().min(1).max(LIFE_STAGES.length),
        fromAge: z.number().int(),
        toAge: z.number().int().nullable(),
        hook: text(SHEET_LIMITS.hook),
      })
    )
    .length(LIFE_STAGES.length),
});

export type LifeSheet = z.infer<typeof lifeSheetSchema>;

/** What the model writes around a draw (`life.deal`'s output). */
export type LifeWriting = {
  title: string;
  premise: string;
  family: string;
  money: string;
  gift: string;
  twist: string;
  ambition: string;
  /** One per cast member, in the draw's order. */
  cast: { description: string }[];
  /** One per life stage, first to last. */
  stageHooks: string[];
};

/** Why a writing can't be made into a sheet. A code, never the text. */
export class SheetUnusableError extends Error {
  constructor(public reason: 'cast_count' | 'hook_count' | 'empty' | 'invalid' | 'twist_leak') {
    super(`The written life sheet is unusable: ${reason}`);
    this.name = 'SheetUnusableError';
  }
}

/** One line, trimmed, cut at a word when too long. Empty stays empty. */
export function tidy(value: string, max: number): string {
  const line = value.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:]+$/, '');
}

/**
 * The sheet for a draw and what was written around it. Everything the draw
 * decided is taken from the draw, never from the writing: the model can't
 * rename the character, move the town or change a bar.
 *
 * Throws `SheetUnusableError` when the writing doesn't cover the draw (the
 * wrong number of cast members or hooks, or an empty part), or gives the
 * twist away where the player would read it (`twistLeak`).
 */
export function sheetFrom(draw: LifeDraw, writing: LifeWriting): LifeSheet {
  if (writing.cast.length !== draw.cast.length) throw new SheetUnusableError('cast_count');
  if (writing.stageHooks.length !== LIFE_STAGES.length) throw new SheetUnusableError('hook_count');

  const dealt = (part: { id: string; label: string }, told: string, max = FACT_LABEL_MAX) => ({
    id: part.id,
    // What the card shows: one line a fact. Every ingredient is written to
    // fit (`ingredients.test.ts`); one that didn't is cut at a word here.
    label: tidy(part.label, max),
    text: tidy(told, SHEET_LIMITS.line),
  });

  const sheet = {
    version: 1 as const,
    rarity: draw.rarity,
    name: draw.name,
    gender: draw.gender,
    pronouns: draw.pronouns,
    hometown: {
      id: draw.where.id,
      city: draw.where.city,
      state: draw.where.state,
      country: 'US' as const,
      kind: draw.where.kind,
    },
    title: tidy(writing.title, SHEET_LIMITS.title).toLowerCase(),
    premise: tidy(writing.premise, SHEET_LIMITS.premise),
    family: dealt(draw.family, writing.family),
    money: dealt(draw.money, writing.money),
    gift: dealt(draw.gift, writing.gift),
    // Never shown, so never cut: the writers read the twist whole.
    twist: { ...dealt(draw.twist, writing.twist, Infinity), tease: draw.twist.tease },
    ambition: dealt(draw.ambition, writing.ambition),
    cast: draw.cast.map((member, i) => ({
      name: member.name,
      pronouns: member.pronouns,
      relationship: member.relationship,
      description: tidy(writing.cast[i].description, SHEET_LIMITS.castDescription),
    })),
    bars: Object.fromEntries(BARS.map((b) => [b, draw.bars[b]])) as LifeSheet['bars'],
    startingBalanceCents: draw.startingBalanceCents,
    stageHooks: LIFE_STAGES.map((stage, i) => ({
      stage: stage.stage,
      fromAge: stage.fromAge,
      toAge: stage.toAge,
      hook: tidy(writing.stageHooks[i], SHEET_LIMITS.hook),
    })),
  };

  const parsed = lifeSheetSchema.safeParse(sheet);
  if (!parsed.success) {
    const empty = parsed.error.issues.some((issue) => issue.code === 'too_small');
    throw new SheetUnusableError(empty ? 'empty' : 'invalid');
  }
  // The twist is the writer's: a writing that gives it away in a part the
  // player is shown is thrown away, and another life is dealt.
  if (twistLeak(parsed.data, draw.twist.tells)) throw new SheetUnusableError('twist_leak');
  return parsed.data;
}

/** Every word of a sheet a reader could see, for the safety check. */
export function sheetText(sheet: LifeSheet): string {
  return [
    sheet.title,
    sheet.premise,
    sheet.family.text,
    sheet.money.text,
    sheet.gift.text,
    sheet.twist.text,
    sheet.ambition.text,
    ...sheet.cast.map((member) => member.description),
    ...sheet.stageHooks.map((stage) => stage.hook),
  ].join('\n');
}

/** A stored sheet, or null when this build can't read it (never thrown). */
export function readLifeSheet(value: unknown): LifeSheet | null {
  const parsed = lifeSheetSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Whether these words give a twist away: any of its tells matches. */
export function saysTwist(tells: readonly RegExp[], words: string): boolean {
  return tells.some((tell) => tell.test(words));
}

/**
 * Where a sheet gives its twist away in something the player is shown (the
 * title, the premise, the other dealt parts, the cast), or null. The twist's
 * own text and the stage hooks are never shown, so they may say it.
 *
 * A check on the twist's `tells` (`twists.ts`). It catches a writer that
 * states the twist in the usual ways; it cannot catch every paraphrase, which
 * is what the prompt's rule is for. The dealt labels are ours and are checked
 * against the tells by `spoilers.test.ts` instead.
 */
export function twistLeak(
  sheet: LifeSheet,
  tells: readonly RegExp[] = TWISTS.find((t) => t.id === sheet.twist.id)?.tells ?? []
): string | null {
  const shown: Array<[string, string]> = [
    ['title', sheet.title],
    ['premise', sheet.premise],
    ['family', sheet.family.text],
    ['money', sheet.money.text],
    ['gift', sheet.gift.text],
    ['ambition', sheet.ambition.text],
    ...sheet.cast.map((member): [string, string] => ['cast', member.description]),
  ];
  return shown.find(([, words]) => saysTwist(tells, words))?.[0] ?? null;
}
