import { LIFE_STAGES } from '../stages';
import type { LifeWriting } from './sheet';
import type { LifeDraw } from './types';

/**
 * What the fake generator writes around a draw (`life.deal`'s fixture): plain
 * sentences built from the draw's own words, so a sheet dealt with no model is
 * still this draw's sheet, and every test downstream of the model runs on
 * something production could have produced.
 */
export function fakeLifeWriting(draw: LifeDraw): LifeWriting {
  const town = `${draw.where.city}, ${draw.where.state}`;
  const bestFriend = draw.cast.find((m) => m.relationship === 'best friend');
  const rival = draw.cast.find((m) => m.relationship === 'rival');
  return {
    title: `${shortOf(draw.family.label)} in ${draw.where.city}`,
    premise: `You are ${draw.name}, sixteen, growing up in ${town}, ${draw.where.kind}. At home it is ${draw.family.label}. What you want is simple to say and hard to do: ${draw.ambition.label}.`,
    family: `At home: ${draw.family.label}.`,
    money: `Money: ${draw.money.label}.`,
    gift: `Your gift is ${draw.gift.label}.`,
    twist: `What nobody has told you yet: ${draw.twist.label}.`,
    ambition: `You want to ${draw.ambition.label}.`,
    cast: draw.cast.map((member) => ({
      description: `${member.name} is your ${member.relationship}, and ${CAST_LINES[member.relationship] ?? 'knows you better than you would like'}.`,
    })),
    stageHooks: LIFE_STAGES.map(
      (stage, i) =>
        [
          `Junior year in ${draw.where.city}: ${rival?.name ?? 'someone'} wants what you want, and the first crack shows in what your family has kept quiet.`,
          `Leaving home, or not: the first real money, the first real mistake, and ${bestFriend?.name ?? 'your best friend'} asking what you are running from.`,
          `The years it either starts working or does not: a job with your name on it, someone worth staying for, and the secret finally catching up.`,
          `Everything you built gets tested at once: the money, the name, the people who knew you at sixteen.`,
          `Time to decide what it was all for, and whether you still want to ${draw.ambition.label}.`,
          `Looking back from ${stage.fromAge}: what you kept, what you gave away, and who is still at the table.`,
        ][i]
    ),
  };
}

const CAST_LINES: Record<string, string> = {
  mom: 'notices everything you hope she will miss',
  dad: 'says less than he knows',
  'best friend': 'has covered for you more than once',
  classmate: 'sits two rows over in most of your classes',
  rival: 'has wanted to beat you at something since sixth grade',
  grandma: 'runs the house from one chair',
};

function shortOf(label: string): string {
  const first = label.split(/[:,]/)[0].trim();
  return first.length > 40 ? first.slice(0, 40).trim() : first;
}
