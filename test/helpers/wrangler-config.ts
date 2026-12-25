// wrangler.jsonc as the Worker deploys it. Its only comments are whole `//` lines;
// any other shape fails JSON.parse here.
import { readFileSync } from 'node:fs';

export function wranglerConfig() {
  const text = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
  return JSON.parse(text.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n'));
}
