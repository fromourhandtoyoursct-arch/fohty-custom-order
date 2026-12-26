import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const usStatesSrc = readFileSync(new URL('../../public/js/us-states.js', import.meta.url), 'utf8');

/**
 * Runs a page script against a stub `globals` (document, window and so on) after
 * public/js/us-states.js, as the page loads it with stateLookupTag, so its usStateCode is there.
 */
export function runPageScript(src: string, globals: object): void {
  const context = createContext(globals);
  runInContext(usStatesSrc, context);
  runInContext(src, context);
}
