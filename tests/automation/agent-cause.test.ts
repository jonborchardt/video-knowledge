import { describe, expect, it } from 'vitest';
import { agentCause } from '../../src/orchestration/run/agent-cause';

const NOW = new Date('2026-12-13T00:00:00Z');
const FABLE = "You've hit your Fable limit · resets Dec 16, 1pm (America/Los_Angeles).";
const res = (over: Partial<Parameters<typeof agentCause>[0]> = {}) => ({
  stderrTail: '',
  isError: false,
  text: '',
  errors: [] as string[],
  ...over,
});
const failed = (text: string) => res({ isError: true, text });
const cause = (r: ReturnType<typeof res>, now = NOW) => agentCause(r, now)?.cause ?? null;

describe('agentCause: where it reads', () => {
  it('a successful result that quotes a limit message has no cause', () => {
    expect(agentCause(res({ text: FABLE, errors: [FABLE] }), NOW)).toBeNull();
  });
  it('the same text on an error result is a usage limit', () => expect(cause(failed(FABLE))).toBe('usage-limit'));
  it('the stderr tail is read whatever the result says', () => {
    expect(cause(res({ stderrTail: `starting\n${FABLE}\n` }))).toBe('usage-limit');
  });
  it('a limit line only in errors counts on an error result', () => {
    expect(cause(res({ isError: true, text: 'stopped', errors: ['x', 'Claude AI usage limit reached'] }))).toBe(
      'usage-limit',
    );
  });
});

describe('agentCause: the order', () => {
  it('a rate-limit line and a later usage-limit line answer usage-limit', () => {
    expect(cause(failed(`API Error: 429 rate_limit_error\n${FABLE}`))).toBe('usage-limit');
  });
  it('a signed-out line and a limit line answer signed-out', () => {
    expect(cause(failed(`${FABLE}\nPlease run /login`))).toBe('signed-out');
  });
  it('a rate limit comes before an unreachable API', () => {
    expect(cause(failed('API Error: 529 overloaded\nAPI Error: 429 Too Many Requests'))).toBe('rate-limit');
  });
});

describe('agentCause: signed-out forms', () => {
  it.each([
    'Failed to authenticate. API Error: 401',
    'OAuth token has been revoked',
    'OAuth token has expired. Please obtain a new token',
    '{"type":"error","error":{"type":"authentication_error","message":"x"}}',
    'Invalid API key · Please run /login',
    'Please run /login',
    'API Error: 401 Unauthorized',
    'unauthorised (status 401)',
  ])('%s', (line) => expect(agentCause(failed(line), NOW)).toEqual({ cause: 'signed-out' }));
  it('401 without "unauthorized" is not signed-out', () => {
    expect(agentCause(failed('fetch of https://example.org/a returned 401'), NOW)).toBeNull();
  });
});

describe('agentCause: the reset of a usage limit', () => {
  it('the epoch form answers the epoch as printed and its instant', () => {
    expect(agentCause(failed('Claude AI usage limit reached|1765918800'), NOW)).toEqual({
      cause: 'usage-limit',
      resetsAt: '1765918800',
      resetsAtIso: '2025-12-16T21:00:00.000Z',
    });
  });
  it("Claude's real Fable message: the worded reset without the closing period, in its zone", () => {
    expect(agentCause(failed(FABLE), NOW)).toEqual({
      cause: 'usage-limit',
      resetsAt: 'Dec 16, 1pm (America/Los_Angeles)',
      resetsAtIso: '2026-12-16T21:00:00.000Z',
    });
  });
  it('a reset in January read on Dec 30 is next year', () => {
    const r = agentCause(
      failed("You've hit your limit · resets Jan 2, 9am (America/Los_Angeles)"),
      new Date('2026-12-30T12:00:00Z'),
    );
    expect(r).toMatchObject({ resetsAtIso: '2027-01-02T17:00:00.000Z' });
  });
  it('"Dec 31, 11pm" read at 01:00Z on Jan 1 is an hour ago, not a year ahead', () => {
    const r = agentCause(failed('Weekly limit reached · resets Dec 31, 11pm'), new Date('2027-01-01T01:00:00Z'));
    expect(r).toMatchObject({ resetsAt: 'Dec 31, 11pm', resetsAtIso: '2026-12-31T23:00:00.000Z' });
  });
  it('a time of day not after now is tomorrow', () => {
    const r = agentCause(failed('5-hour limit reached · resets 7:30pm'), new Date('2026-12-13T20:00:00Z'));
    expect(r).toMatchObject({ resetsAt: '7:30pm', resetsAtIso: '2026-12-14T19:30:00.000Z' });
  });
  it('no reset text answers null for both', () => {
    expect(agentCause(failed("You've hit your usage limit"), NOW)).toEqual({
      cause: 'usage-limit',
      resetsAt: null,
      resetsAtIso: null,
    });
  });
  it('a reset it cannot read keeps the printed text and a null instant', () => {
    expect(agentCause(failed('Claude usage limit reached. Your limit resets soon'), NOW)).toEqual({
      cause: 'usage-limit',
      resetsAt: 'soon',
      resetsAtIso: null,
    });
  });
});

describe('agentCause: one real message per cause', () => {
  it('rate limit', () => {
    const line = 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}';
    expect(agentCause(failed(line), NOW)).toEqual({ cause: 'rate-limit' });
    expect(cause(failed("You've hit your rate limit"))).toBeNull(); // not a spent allowance, and not a known form
  });
  it.each([
    'Error: getaddrinfo ENOTFOUND api.anthropic.com',
    'API Error: 503 Service Unavailable',
    '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
  ])('unreachable: %s', (line) => {
    expect(agentCause(res({ stderrTail: line }), NOW)).toEqual({ cause: 'api-unreachable' });
  });
  it('an ordinary failure has no cause', () => {
    const r = res({
      isError: true,
      text: 'I could not read topics/heat-pumps/scripts/x/script.json: the file is not valid JSON.',
      errors: ['error_during_execution'],
    });
    expect(agentCause(r, NOW)).toBeNull();
  });
});
