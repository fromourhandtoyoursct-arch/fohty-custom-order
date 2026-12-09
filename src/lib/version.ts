/**
 * Version stamp shown at the bottom left of every page.
 *
 * Reads Cloudflare's version metadata binding at run time, so a preview
 * uploaded with `wrangler versions upload` shows its own version ID.
 * Example output: "84c39f05 · Nov 26, 2026 1:05 PM EST".
 */
const TIME_ZONE = 'America/New_York';

export function versionLabel(meta: WorkerVersionMetadata | undefined): string | null {
  if (!meta || typeof meta.id !== 'string' || meta.id === '') return null;
  const shortId = meta.id.slice(0, 8);
  const when = new Date(meta.timestamp);
  if (!meta.timestamp || Number.isNaN(when.getTime())) return shortId;
  return `${shortId} · ${formatEastern(when)}`;
}

/** A date and time in Eastern time, for example "Nov 26, 2026 1:05 PM EST". */
export function formatEastern(when: Date): string {
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, month: 'short', day: 'numeric', year: 'numeric',
  }).format(when);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(when);
  return `${date} ${time}`;
}

/** The calendar date in Eastern time as YYYY-MM-DD, for example "2026-12-09". */
export function easternDate(when: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(when);
}
