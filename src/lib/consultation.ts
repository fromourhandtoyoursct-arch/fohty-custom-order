import type { Env } from '../types';

const CALENDLY_PREFIX = 'https://calendly.com/';

/**
 * The free consultation's booking page, or undefined while CONSULTATION_URL is empty or
 * not an https://calendly.com/ address: the site then offers no booking it cannot take.
 */
export function consultationUrl(env: Pick<Env, 'CONSULTATION_URL'>): string | undefined {
  const url = env.CONSULTATION_URL;
  return url?.startsWith(CALENDLY_PREFIX) ? url : undefined;
}
