import { describe, expect, it } from 'vitest';
import { keepsDashes, noDashes, withoutDashes } from './noDashes';

const EM = '—';
const EN = '–';

describe('noDashes', () => {
  it.each([
    // Between clauses.
    [`wait ${EM} you saw him?`, 'wait, you saw him?'],
    [`You read it twice ${EM} she knows.`, 'You read it twice, she knows.'],
    [`ok${EM}fine`, 'ok, fine'],
    [`hey ${EN} are you up`, 'hey, are you up'],
    ['hey -- are you up', 'hey, are you up'],
    // A pair around an aside.
    [
      `Maya ${EM} your best friend since fifth grade ${EM} has not replied.`,
      'Maya, your best friend since fifth grade, has not replied.',
    ],
    [`Maya${EM}of all people${EM}is typing.`, 'Maya, of all people, is typing.'],
    // Several, and doubled.
    [`one ${EM} two ${EM} three ${EM} four`, 'one, two, three, four'],
    [`wait ${EM}${EM} what`, 'wait, what'],
    [`wait ${EM} ${EM} what`, 'wait, what'],
    // At the end of a text, of a line, before a closing quote.
    [`i just ${EM}`, 'i just...'],
    [`i just${EM}`, 'i just...'],
    ['i just --', 'i just...'],
    ['i just--', 'i just...'],
    [`i just ${EN}`, 'i just...'],
    [`"I just ${EM}" she starts.`, '"I just..." she starts.'],
    [`“I just${EM}” she starts.`, '“I just...” she starts.'],
    [`(or maybe ${EM})`, '(or maybe...)'],
    [`so ${EM}\nanyway`, 'so...\nanyway'],
    // Before punctuation.
    [`you ${EM}?`, 'you...?'],
    [`and then ${EM}.`, 'and then...'],
    [`hold on ${EM}, wait`, 'hold on, wait'],
    [`well, ${EM} no`, 'well, no'],
    [`fine. ${EM}`, 'fine.'],
    // At the start of a text, a line or a quote.
    [`${EM} hey`, 'hey'],
    [`${EM}hey`, 'hey'],
    [`-- hey`, 'hey'],
    [`Dear you,\n\n${EM} Maya`, 'Dear you,\n\nMaya'],
    [`"${EM} what?" she asks.`, '"what?" she asks.'],
    [`${EM}`, ''],
    // After a sentence ends.
    [`Okay. ${EM} fine.`, 'Okay. Fine.'],
    [`ok. ${EM} fine`, 'ok. fine'],
    [`Wait! ${EM} no.`, 'Wait! No.'],
    [`wait... ${EM} no`, 'wait... no'],
    [`Wait… ${EM} no`, 'Wait… no'],
    // Before an opening quote.
    [`he said ${EM} "hi"`, 'he said, "hi"'],
    // Emoji and capitals are left as they are.
    [`lol ${EM} \u{1F62D}`, 'lol, \u{1F62D}'],
    [`You tell Maya ${EM} Jordan already knows.`, 'You tell Maya, Jordan already knows.'],
    [`You wait ${EM} I mean it.`, 'You wait, I mean it.'],
  ])('%j becomes %j', (text, expected) => {
    expect(noDashes(text)).toBe(expected);
  });

  it.each([
    // Ranges keep, or get, an en dash.
    [`3${EN}4 people`, `3${EN}4 people`],
    [`3 ${EN} 4 people`, `3 ${EN} 4 people`],
    [`from 1998${EM}2001`, `from 1998${EN}2001`],
    [`9 pm ${EN} late`, `9 pm ${EN} late`],
    [`9pm${EN}11pm`, `9pm${EN}11pm`],
    [`9:30 ${EM} 11`, `9:30 ${EN} 11`],
    [`8 pm ${EN} midnight`, `8 pm ${EN} midnight`],
    [`pages 12${EN}14, then ${EM} nothing`, `pages 12${EN}14, then, nothing`],
  ])('keeps the range in %j', (text, expected) => {
    expect(noDashes(text)).toBe(expected);
  });

  it.each([
    'are you up',
    'well-known, mid-sentence hyphens stay',
    'a single - hyphen stays',
    'Paris–London',
    'the 90s were  weird',
    '',
  ])('leaves %j as it is', (text) => {
    expect(noDashes(text)).toBe(text);
  });

  it('never leaves an em dash, and is stable', () => {
    const texts = [
      `${EM}${EM}${EM}`,
      `a ${EM} b ${EM}`,
      `"${EM}"`,
      `x―y`,
      `x ⸺ y`,
      `x⸻y`,
      `${EM} a ${EM} b ${EM}\n${EM} c ${EM}`,
      `So ${EM} anyway ${EM} I left.`,
    ];
    for (const text of texts) {
      const once = noDashes(text);
      expect(once).not.toMatch(/[—―⸺⸻]/);
      expect(noDashes(once)).toBe(once);
    }
  });
});

describe('withoutDashes', () => {
  it('cleans every string at any depth, and keeps ids, names and time labels', () => {
    const value = {
      headline: `Maya texts ${EM} again.`,
      notifications: [{ senderCharacterId: `c${EM}1`, text: `are you up ${EM}` }],
      choices: [{ label: `Text back ${EM} fast`, reply: `ok ${EM} coming`, description: null }],
      bankWhen: `fri, 9 pm ${EN} late`,
      clockTime: `1:47 ${EM} am`,
      openingLines: [`it's late ${EM}`, 'nothing yet'],
      cast: [{ name: `Mary${EM}Kate`, description: `your ${EM} cousin` }],
      count: 3,
      flag: true,
    };
    expect(withoutDashes(value)).toEqual({
      headline: 'Maya texts, again.',
      notifications: [{ senderCharacterId: `c${EM}1`, text: 'are you up...' }],
      choices: [{ label: 'Text back, fast', reply: 'ok, coming', description: null }],
      bankWhen: `fri, 9 pm ${EN} late`,
      clockTime: `1:47 ${EM} am`,
      openingLines: ["it's late...", 'nothing yet'],
      cast: [{ name: `Mary${EM}Kate`, description: 'your, cousin' }],
      count: 3,
      flag: true,
    });
    // A new value; the model's output is not changed in place.
    expect(value.headline).toBe(`Maya texts ${EM} again.`);
  });

  it('keeps exactly the keys the server reads back or prints as written', () => {
    for (const key of [
      'senderCharacterId',
      'inviteGoingCharacterIds',
      'tripFromCode',
      'participantNames',
      'aboutName',
      'betweenNames',
      'name',
      'sourceHandle',
      'clockTime',
      'dateLabel',
      'emailTimeLabel',
      'tripDateLabel',
      'tripBoardsLabel',
      'bankWhen',
      'inviteTime',
      'time',
    ]) {
      expect(keepsDashes(key)).toBe(true);
    }
    for (const key of [
      'headline',
      'narrative',
      'text',
      'label',
      'reply',
      'emailSubject',
      'emailBody',
      'emailFrom',
      'bankNote',
      'bankWhat',
      'bankMerchant',
      'inviteTitle',
      'inviteNote',
      'invitePlace',
      'tripWhenLabel',
      'tripFromCity',
      'title',
      'summary',
      'teaser',
      'hook',
      'openingLines',
      'line',
      'memory',
      'facts',
      'episodeHook',
      'description',
    ]) {
      expect(keepsDashes(key)).toBe(false);
    }
  });
});
