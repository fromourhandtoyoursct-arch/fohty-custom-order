// The HIDDEN_ITEM_IDS list wrangler.jsonc deploys (issues #10, #28): the consult
// item and the sets that wait for a styled photo stay off the website.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wranglerConfig } from './helpers/wrangler-config.ts';
import { hiddenItemIds } from '../src/lib/catalog.ts';

// Bug (#28): a set with no styled photo missing from the list shows in the shop.
test('HIDDEN_ITEM_IDS in wrangler.jsonc holds the consult item and the five sets with no styled photo', () => {
  const hidden = hiddenItemIds(wranglerConfig().vars);
  for (const id of [
    'SKNBHDXYDUFXDKJRQ2Q2PRBF', // Merch consult (issue #10)
    'LN6CZ3W6RFZUKODMS3FRMAMX', // Converse Square (Petite)
    'NFRYM4FGZLJF5QANQZ4OOU7Z', // Hello Kitty Square (Petite)
    'XEYA5YKOCIAELXHX232TWTSW', // Red Square Chrome w Hearts
    'TSXJGU3LYJTCYR4GTUDH47CM', // Red/White/Love/Hearts Square
    'FWHARUTR3FQQAYVHY7NH6ZUJ', // Coral & White Flowers/Dots/Lines
  ]) {
    assert.ok(hidden.has(id), `wrangler.jsonc HIDDEN_ITEM_IDS lacks ${id}`);
  }
});
