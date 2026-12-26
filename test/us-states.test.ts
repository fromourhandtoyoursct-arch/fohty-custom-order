// Issue #45 D2: the guest checkout's State box cut "Connecticut" to "Co", which passed as Colorado,
// and the style quiz sent any typed text to Square. stateCode reads a code or full name, or refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateCode } from '../src/lib/us-states.ts';

// Catches: a full name, a lower-case code or trailing space refused, or a name read by its first two letters.
test('stateCode: Connecticut, "connecticut ", ct and CT give CT; Co gives CO; "new  york" gives NY', () => {
  for (const typed of ['Connecticut', 'connecticut ', 'ct', 'CT']) assert.equal(stateCode(typed), 'CT', JSON.stringify(typed));
  assert.equal(stateCode('Co'), 'CO');
  assert.equal(stateCode('  new   york '), 'NY');
  assert.equal(stateCode('district of columbia'), 'DC');
  assert.equal(stateCode('Puerto Rico'), 'PR');
});

// Catches: a prefix, a misspelling, an unknown code or an empty box taken as a state.
test('stateCode: Conn, XX and empty are refused', () => {
  for (const typed of ['Conn', 'XX', '', '   ', 'Connecticutt']) assert.equal(stateCode(typed), null, JSON.stringify(typed));
});
