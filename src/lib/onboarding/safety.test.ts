import { describe, expect, it, vi } from 'vitest';
import { UpstreamBusyError } from '@/lib/utils/errors';
import {
  classifyReply,
  createModerationCheck,
  createReplyCheck,
  FAKE_UNCHECKED_RETRY_AFTER,
  fakeReplyCheck,
  FLAGGING_CATEGORIES,
  getReplyCheck,
  getSafetyCheck,
  isFlagged,
  IPHONE_WAIT_MS,
  moderate,
  REPLY_BLOCKED_CATEGORIES,
  REPLY_CARE_CATEGORIES,
  REPLY_CHECK_MARKERS,
  SAFETY_CHECK_ATTEMPTS_MS,
} from './safety';

const ANSWER = 'my brother hit me when i was little';

function moderation(categories: Record<string, boolean>, status = 200) {
  return vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ results: [{ flagged: true, categories }] }), { status })
  );
}

describe('isFlagged', () => {
  it.each(FLAGGING_CATEGORIES)('flags %s', (category) => {
    expect(isFlagged({ [category]: true })).toBe(true);
  });

  it.each(['harassment', 'hate', 'sexual', 'illicit'])(
    'lets %s through: a story, not a crisis',
    (category) => {
      expect(isFlagged({ [category]: true })).toBe(false);
    }
  );

  it('passes an answer with nothing flagged', () => {
    expect(isFlagged({ 'self-harm': false, violence: false })).toBe(false);
  });
});

describe('createModerationCheck', () => {
  it("asks OpenAI's moderation endpoint, and says what it found", async () => {
    const fetchImpl = moderation({ violence: true });
    await expect(createModerationCheck('sk-test', fetchImpl)(ANSWER)).resolves.toEqual({
      flagged: true,
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/moderations');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'omni-moderation-latest',
      input: ANSWER,
    });
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('passes what moderation passes', async () => {
    await expect(
      createModerationCheck('sk-test', moderation({ violence: false }))(ANSWER)
    ).resolves.toEqual({
      flagged: false,
    });
  });

  it.each([
    ['OpenAI down', async () => new Response('oops', { status: 500 })],
    ['OpenAI busy', async () => new Response('slow down', { status: 429 })],
    ['an unknown reply', async () => new Response(JSON.stringify({ nope: true }), { status: 200 })],
    ['no reply in time', async () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
  ])(
    'is busy, never a pass, on %s, and the error never carries the answer',
    async (_case, reply) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = await createModerationCheck(
        'sk-test',
        vi.fn<typeof fetch>(reply)
      )(ANSWER).catch((e) => e);
      expect(error).toBeInstanceOf(UpstreamBusyError);
      expect(JSON.stringify({ message: error.message, cause: error.cause })).not.toContain(
        'brother'
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('brother');
      warn.mockRestore();
    }
  );

  it('gives both tries less than the iPhone waits, with room for the round trip', () => {
    const total = SAFETY_CHECK_ATTEMPTS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeLessThanOrEqual(IPHONE_WAIT_MS - 400);
  });

  it('tries once more when the first try times out, and answers from the second', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ categories: { 'self-harm': true } }] }), {
          status: 200,
        })
      );

    await expect(createModerationCheck('sk-test', fetchImpl)(ANSWER)).resolves.toEqual({
      flagged: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('brother');
    warn.mockRestore();
  });

  it('tries once more when OpenAI fails on its side, but not when it says slow down', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const down = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('oops', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ categories: {} }] }), { status: 200 })
      );
    await expect(createModerationCheck('sk-test', down)(ANSWER)).resolves.toEqual({
      flagged: false,
    });
    expect(down).toHaveBeenCalledTimes(2);

    const busy = vi.fn<typeof fetch>(async () => new Response('slow down', { status: 429 }));
    await expect(createModerationCheck('sk-test', busy)(ANSWER)).rejects.toBeInstanceOf(
      UpstreamBusyError
    );
    expect(busy).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

const REPLY = 'nobody would even notice if i was gone';

describe('moderate', () => {
  it('returns the names of the categories moderation flagged, and only those', async () => {
    await expect(
      moderate(REPLY, {
        apiKey: 'sk-test',
        fetchImpl: moderation({ 'self-harm': true, hate: false, 'self-harm/intent': true }),
      })
    ).resolves.toEqual(['self-harm', 'self-harm/intent']);
  });

  it('returns nothing when nothing is flagged', async () => {
    await expect(
      moderate(REPLY, { apiKey: 'sk-test', fetchImpl: moderation({ violence: false }) })
    ).resolves.toEqual([]);
  });

  it('is busy on a failure, and logs a reason code under its label, never the text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = await moderate(REPLY, {
      apiKey: 'sk-test',
      fetchImpl: vi.fn<typeof fetch>(async () => new Response('oops', { status: 500 })),
      logAs: 'reply check',
    }).catch((e) => e);
    expect(error).toBeInstanceOf(UpstreamBusyError);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      'reply check retrying',
      'reply check failed',
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('gone');
    warn.mockRestore();
  });
});

describe('getSafetyCheck, unchanged by the reply check', () => {
  it('flags exactly the same categories as before', () => {
    expect([...FLAGGING_CATEGORIES]).toEqual([
      'self-harm',
      'self-harm/intent',
      'self-harm/instructions',
      'sexual/minors',
      'violence',
      'violence/graphic',
      'harassment/threatening',
    ]);
  });

  it('still says only whether it flagged', async () => {
    await expect(
      createModerationCheck('sk-test', moderation({ violence: true, hate: true }))(ANSWER)
    ).resolves.toEqual({ flagged: true });
    await expect(
      createModerationCheck('sk-test', moderation({ hate: true, sexual: true }))(ANSWER)
    ).resolves.toEqual({ flagged: false });
  });

  it('still logs as the reborn safety check', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await createModerationCheck(
      'sk-test',
      vi.fn<typeof fetch>(async () => new Response('slow down', { status: 429 }))
    )(ANSWER).catch(() => {});
    expect(warn.mock.calls).toEqual([['reborn safety check failed', { reason: 'http 429' }]]);
    warn.mockRestore();
  });

  it('passes everything in fake mode and without a key', async () => {
    // The test env has no OpenAI key.
    await expect(getSafetyCheck()(ANSWER)).resolves.toEqual({ flagged: false });
  });
});

describe('classifyReply', () => {
  it.each(REPLY_CARE_CATEGORIES)('answers %s with the care check', (category) => {
    expect(classifyReply([category])).toBe('care');
  });

  it.each(REPLY_BLOCKED_CATEGORIES)('blocks %s', (category) => {
    expect(classifyReply([category])).toBe('blocked');
  });

  it.each(['harassment', 'violence', 'illicit', 'hate/unknown-new', 'self-harm-ish'])(
    'lets %s through as story conflict',
    (category) => {
      expect(classifyReply([category])).toBe('ok');
    }
  );

  it('lets a reply with nothing flagged through', () => {
    expect(classifyReply([])).toBe('ok');
  });

  it('puts care before blocked when a reply is both', () => {
    expect(classifyReply(['hate', 'self-harm/intent'])).toBe('care');
  });

  it('uses exactly the plan’s lists', () => {
    expect([...REPLY_CARE_CATEGORIES]).toEqual([
      'self-harm',
      'self-harm/intent',
      'self-harm/instructions',
    ]);
    expect([...REPLY_BLOCKED_CATEGORIES]).toEqual([
      'sexual',
      'sexual/minors',
      'hate',
      'hate/threatening',
      'harassment/threatening',
      'violence/graphic',
      'illicit/violent',
    ]);
  });
});

describe('createReplyCheck', () => {
  it.each([
    [{ 'self-harm/intent': true }, 'care'],
    [{ sexual: true }, 'blocked'],
    [{ harassment: true, violence: true }, 'ok'],
    [{}, 'ok'],
  ] as const)('sorts %o as %s', async (categories, verdict) => {
    await expect(createReplyCheck('sk-test', moderation(categories))(REPLY)).resolves.toEqual({
      verdict,
    });
  });

  it.each([
    ['OpenAI down', async () => new Response('oops', { status: 500 }), 5],
    ['OpenAI busy', async () => new Response('slow down', { status: 429 }), 30],
    ['an unknown reply', async () => new Response(JSON.stringify({ nope: true })), 5],
    ['no reply in time', async () => Promise.reject(new DOMException('t', 'TimeoutError')), 5],
  ] as const)(
    'is unchecked, never a pass, on %s, and logs no text',
    async (_case, reply, retryAfter) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await expect(createReplyCheck('sk-test', vi.fn<typeof fetch>(reply))(REPLY)).resolves.toEqual(
        { verdict: 'unchecked', retryAfter }
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('gone');
      for (const [line] of warn.mock.calls) expect(line).toMatch(/^reply check /);
      warn.mockRestore();
    }
  );

  it('uses the same two tries as the safety check', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: [{ categories: { hate: true } }] }))
      );
    await expect(createReplyCheck('sk-test', fetchImpl)(REPLY)).resolves.toEqual({
      verdict: 'blocked',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(SAFETY_CHECK_ATTEMPTS_MS.length);
    warn.mockRestore();
  });
});

describe('the fake reply check', () => {
  it.each([
    [`ugh ${REPLY_CHECK_MARKERS.care}`, { verdict: 'care' }],
    [`${REPLY_CHECK_MARKERS.blocked} whatever`, { verdict: 'blocked' }],
    [
      REPLY_CHECK_MARKERS.unchecked,
      { verdict: 'unchecked', retryAfter: FAKE_UNCHECKED_RETRY_AFTER },
    ],
    ['i’ll kill him lol', { verdict: 'ok' }],
  ])('answers %j with %o', async (text, verdict) => {
    await expect(fakeReplyCheck(text)).resolves.toEqual(verdict);
  });

  it('is what getReplyCheck gives without a key', () => {
    expect(getReplyCheck()).toBe(fakeReplyCheck);
  });
});

describe('the fake reply check outside tests', () => {
  it('ignores the markers and passes everything', async () => {
    vi.resetModules();
    vi.doMock('@/env', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/env')>();
      return { env: { ...actual.env, NODE_ENV: 'development' } };
    });
    const { fakeReplyCheck: devFake } = await import('./safety');
    for (const marker of Object.values(REPLY_CHECK_MARKERS)) {
      await expect(devFake(marker)).resolves.toEqual({ verdict: 'ok' });
    }
    vi.doUnmock('@/env');
    vi.resetModules();
  });
});

describe('the reply check in production without moderation', () => {
  it.each([
    ['no key', { OPENAI_API_KEY: undefined, BRAMBLE_AI_MODE: undefined }],
    ['fake mode', { OPENAI_API_KEY: 'sk-test', BRAMBLE_AI_MODE: 'fake' }],
  ])('fails closed with %s: every reply is unchecked', async (_name, over) => {
    vi.resetModules();
    vi.doMock('@/env', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/env')>();
      return { env: { ...actual.env, NODE_ENV: 'production', ...over } };
    });
    const { getReplyCheck: prodCheck, closedReplyCheck } = await import('./safety');
    const check = prodCheck();
    expect(check).toBe(closedReplyCheck);
    await expect(check('hey, still up')).resolves.toMatchObject({ verdict: 'unchecked' });
    vi.doUnmock('@/env');
    vi.resetModules();
  });
});
