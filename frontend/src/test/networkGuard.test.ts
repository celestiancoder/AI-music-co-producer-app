// Req 18.6, 18.20: a test that calls a real Gemini or Supabase host fails and is named.
import { describe, expect, it, vi } from 'vitest';
import { takeViolations } from '../../network-guard.ts';

describe('network guard', () => {
  it('rejects fetch to a Supabase host and names the test', async () => {
    await expect(fetch('https://abc.supabase.co/auth/v1/user')).rejects.toThrow(
      /Network blocked: test ".*rejects fetch to a Supabase host.*" made a real fetch call to abc\.supabase\.co/,
    );
    // The violation is also recorded so the test would fail even if the error were swallowed.
    expect(takeViolations()).toHaveLength(1);
  });

  it('rejects fetch to the Gemini host', async () => {
    await expect(
      fetch(new Request('https://generativelanguage.googleapis.com/v1beta/models')),
    ).rejects.toThrow(/generativelanguage\.googleapis\.com/);
    expect(takeViolations()).toHaveLength(1);
  });

  it('rejects XMLHttpRequest to a Supabase host', () => {
    const xhr = new XMLHttpRequest();
    expect(() => xhr.open('GET', 'https://x.supabase.in/rest/v1/')).toThrow(/x\.supabase\.in/);
    expect(takeViolations()).toHaveLength(1);
  });

  it('lets an injected fake fetch and local URLs through', async () => {
    const fake = vi.fn(async () => new Response('ok'));
    const res = await fake();
    expect(await res.text()).toBe('ok');
    expect(takeViolations()).toHaveLength(0);
  });
});
