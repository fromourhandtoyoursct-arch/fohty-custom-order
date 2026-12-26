// The size group a set is in (issue #44): Petite (teens), Kids (pre-teens) or none,
// from the whole word in its Square name or from the four Square ids named in catalog.ts.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Imported after the hooks: a static import would resolve catalog.ts's extensionless imports first.
const { itemSizeGroup } = await import('../src/lib/catalog.ts');

const group = (name: string, id = 'OTHER') => itemSizeGroup({ id, name });

// Bug this catches: a match without word bounds puts "Competite" in Petite and "Kidsy" in Kids.
test('only the whole word counts: Competite and Kidsy are in neither group', () => {
  assert.equal(group('Competite Chrome'), null);
  assert.equal(group('Kidsy Glitter'), null);
  assert.equal(group('Skid Mark Matte'), null);
});

// Bug this catches: a case-sensitive or singular-only match misses "PETITES" or "kid".
test('Petite, Petites, Kids and Kid match in any letter case', () => {
  assert.equal(group('Converse Square (Petite)'), 'Petite');
  assert.equal(group('PETITES Pastel'), 'Petite');
  assert.equal(group('Rainbow kids set'), 'Kids');
  assert.equal(group('Kid Unicorn'), 'Kids');
});

// Bug this catches: the four sets whose names lack the word fall out of their group.
test('the four listed Square ids are in their group though their names lack the word', () => {
  assert.equal(group('Blue Denim w Cherries', 'GFWPN5OPNCJ4GFRLTG65WVWY'), 'Petite');
  assert.equal(group("St. Patty's Luck", 'HLHKSHC3JDFSVNEITNNEXCFS'), 'Petite');
  assert.equal(group('Ice Cream Sprinkles', 'O22V2BTTN55J6SHTPXURFMAA'), 'Kids');
  assert.equal(group('Mocha Ghosts & Webs Square', 'EQOXDDHZGD5BD62IYAEXCRZ3'), 'Kids');
});

// Bug this catches: a default group given to every set takes the XS through XL line off it.
test('a set with neither word and an unlisted id is in no group', () => {
  assert.equal(group('Gold Sparkle Almond'), null);
});
