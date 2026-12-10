import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { storyTemplateSchema } from '@/lib/pool/template';
import { keepsDashes, noDashes, withoutDashes, withoutDashesFitting } from './noDashes';

const EM = '—';
const EN = '–';
const TRAIL = '\u2026';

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
    [`i just ${EM}`, `i just${TRAIL}`],
    [`i just${EM}`, `i just${TRAIL}`],
    ['i just --', `i just${TRAIL}`],
    ['i just--', `i just${TRAIL}`],
    [`i just ${EN}`, `i just${TRAIL}`],
    [`"I just ${EM}" she starts.`, `"I just${TRAIL}" she starts.`],
    [`“I just${EM}” she starts.`, `“I just${TRAIL}” she starts.`],
    [`(or maybe ${EM})`, `(or maybe${TRAIL})`],
    [`so ${EM}\nanyway`, `so${TRAIL}\nanyway`],
    // Before punctuation.
    [`you ${EM}?`, `you${TRAIL}?`],
    [`and then ${EM}.`, `and then${TRAIL}`],
    [`hold on ${EM}, wait`, 'hold on, wait'],
    [`well, ${EM} no`, 'well, no'],
    [`fine. ${EM}`, 'fine.'],
    // At the start of a text, a line or a quote.
    [`${EM} hey`, 'hey'],
    [`${EM}hey`, 'hey'],
    [`-- hey`, 'hey'],
    [`Dear you,\n\n${EM} Maya`, 'Dear you,\n\nMaya'],
    [`"${EM} what?" she asks.`, '"what?" she asks.'],
    [`${EM}`, TRAIL],
    [`"${EM}"`, `"${TRAIL}"`],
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
    [`$1,000${EM}$2,000`, `$1,000${EN}$2,000`],
    [`$5 ${EN} $10`, `$5 ${EN} $10`],
    [`mon ${EN} fri`, `mon ${EN} fri`],
    [`Mon${EM}Fri`, `Mon${EN}Fri`],
    [`jan 5 ${EN} jan 9`, `jan 5 ${EN} jan 9`],
    [`june${EM}august`, `june${EN}august`],
    [`april ${EN} may`, `april ${EN} may`],
  ])('keeps the range in %j', (text, expected) => {
    expect(noDashes(text)).toBe(expected);
  });

  it.each([
    [`see https://example.com/a${EM}b ${EM} ok`, `see https://example.com/a${EM}b, ok`],
    [`https://x.test/--/y`, `https://x.test/--/y`],
    [`you may ${EM} or may not`, 'you may, or may not'],
  ])('leaves links alone, and the verb "may": %j', (text, expected) => {
    expect(noDashes(text)).toBe(expected);
  });

  it.each([
    [`ok${EM}fine`, 'ok,fine'],
    [`Maya${EM}of all people${EM}is typing.`, 'Maya,of all people,is typing.'],
    [`wait ${EM} you saw him?`, 'wait, you saw him?'],
    [`i just ${EM}`, `i just${TRAIL}`],
  ])('compactly: %j becomes %j, never longer', (text, expected) => {
    const compact = noDashes(text, { compact: true });
    expect(compact).toBe(expected);
    expect(compact.length).toBeLessThanOrEqual(text.length);
  });

  it('compactly, is never longer than the text, whatever it is', () => {
    const pieces = [
      'a',
      'B',
      ' ',
      EM,
      EN,
      '--',
      '.',
      ',',
      '?',
      '"',
      '\u201D',
      '(',
      '\n',
      '3',
      'pm',
      '\u00DF',
    ];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
    for (let i = 0; i < 5000; i += 1) {
      const text = Array.from(
        { length: 1 + (next() % 12) },
        () => pieces[next() % pieces.length]
      ).join('');
      const compact = noDashes(text, { compact: true });
      expect({ text, length: compact.length <= text.length }).toEqual({ text, length: true });
      expect(compact).not.toMatch(/[\u2014]/);
    }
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
      notifications: [{ senderCharacterId: `c${EM}1`, text: `are you up${TRAIL}` }],
      choices: [{ label: 'Text back, fast', reply: 'ok, coming', description: null }],
      bankWhen: `fri, 9 pm ${EN} late`,
      clockTime: `1:47 ${EM} am`,
      openingLines: [`it's late${TRAIL}`, 'nothing yet'],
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

describe('withoutDashesFitting', () => {
  const template = () => ({
    title: 'the night before',
    hook: 'a wedding weekend, and a text you did not expect',
    openingLines: [
      'the night before the wedding',
      'your phone lights up',
      // 40 characters, the limit, ending on a dash.
      `she texts the one thing you dreaded ${EM}`.padStart(40, 'x'),
    ],
    setting: 'A lake house, late summer.',
    tone: 'tender',
    self: { description: 'You.', want: 'Peace.', avoids: 'Scenes.' },
    cast: [
      {
        name: 'Maya',
        pronouns: 'she' as const,
        relationshipType: 'your best friend',
        role: 'supporting' as const,
        description: 'Your best friend.',
        want: 'You there.',
        avoids: 'The truth.',
        voiceTone: null,
        closeness: null,
        tension: null,
      },
    ],
    opening: [
      { title: 'Before', description: 'Things were fine.', engagementScore: 5 },
      // 80 characters, the limit, with an unspaced dash.
      { title: `the toast${EM}${'x'.repeat(70)}`, description: 'Now.', engagementScore: 7 },
    ],
    background: [],
  });

  it('keeps a 40-character opening line ending on a dash within its limit', () => {
    const written = template();
    expect(written.openingLines[2]).toHaveLength(40);
    expect(storyTemplateSchema.safeParse(written).success).toBe(true);
    const cleaned = withoutDashesFitting(written, storyTemplateSchema);
    expect(cleaned.openingLines[2]).toHaveLength(39);
    expect(cleaned.openingLines[2].endsWith(`dreaded${TRAIL}`)).toBe(true);
    expect(storyTemplateSchema.safeParse(cleaned).success).toBe(true);
  });

  it('cleans compactly when an unspaced dash at the limit would overflow', () => {
    const written = template();
    expect(written.opening[1].title).toHaveLength(80);
    // Cleaned the usual way, the title would be one past its limit.
    expect(withoutDashes(written).opening[1].title).toHaveLength(81);
    const cleaned = withoutDashesFitting(written, storyTemplateSchema);
    expect(cleaned.opening[1].title).toBe(`the toast,${'x'.repeat(70)}`);
    expect(storyTemplateSchema.safeParse(cleaned).success).toBe(true);
    expect(JSON.stringify(cleaned)).not.toMatch(/\u2014/);
  });

  it('cleans the usual way when everything fits', () => {
    const schema = z.object({ text: z.string().max(240) });
    expect(withoutDashesFitting({ text: `ok${EM}fine` }, schema)).toEqual({ text: 'ok, fine' });
  });
});
