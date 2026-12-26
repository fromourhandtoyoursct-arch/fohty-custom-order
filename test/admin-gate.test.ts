// /admin/orders: the gate's email check and the brief reader the page lists
// from. Direct calls: the route itself needs the in-memory D1 harness of card
// c20261209T170320, which adds the end-to-end cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STUDIO_EMAIL, customOrderStatusLabel, isAdminEmail } from '../src/lib/admin.ts';
import { readBrief } from '../src/lib/custom-orders.ts';

// Catches: a gate that lets another account, or a missing email, into /admin.
test('only the studio email passes the admin check', () => {
  for (const email of [STUDIO_EMAIL, STUDIO_EMAIL.toLowerCase(), `  ${STUDIO_EMAIL.toUpperCase()} `]) {
    assert.equal(isAdminEmail(email), true, `isAdminEmail(${JSON.stringify(email)})`);
  }
  for (const email of ['someone@example.test', '', `x${STUDIO_EMAIL}`, `${STUDIO_EMAIL}.evil.test`, null, undefined]) {
    assert.equal(isAdminEmail(email), false, `isAdminEmail(${JSON.stringify(email)})`);
  }
});

// Catches: the customer's /account/custom-orders badge printing a raw saved
// status ("awaiting review", "spam") instead of the studio's label for it.
test('customOrderStatusLabel shows each saved status by its label', () => {
  for (const [saved, label] of [
    ['awaiting-review', 'New'], [null, 'New'], ['new', 'New'], ['in-progress', 'In progress'],
    ['done', 'Done'], ['spam', 'Spam'], ['confirmed', 'Confirmed'], ['paid', 'Paid'], ['closed', 'Closed'],
  ] as const) {
    assert.equal(customOrderStatusLabel(saved), label, `customOrderStatusLabel(${JSON.stringify(saved)})`);
  }
});

// Catches: a field the form saves that the orders page drops or misreads.
test('readBrief returns every field the form saves', () => {
  const brief = {
    firstName: 'Olive', lastName: 'Old', email: 'olive@example.test', phone: '555-0100', state: 'CT',
    shape: 'Almond', length: 'Short', quantity: '2', deadline: '2026-12-20',
    nailSizes: { left: ['L', 'M', 'M', 'S', ''], right: null },
    styles: ['French Tip', 'Foil'], finishes: ['Matte'], uniformity: 'No, I want variety',
    fingers: { thumb: 'crystals', index: 'dots', middle: 'gold', ring: 'stripe', pinky: 'plain' },
    fingerColors: { thumb: '#A1B2C3' },
    dreamDesign: 'Winter frost', photoNames: ['nails.png', 'idea.jpg'], attachedPhotos: [1],
  };
  assert.deepEqual(readBrief(JSON.stringify(brief)), {
    name: 'Olive Old', email: 'olive@example.test', phone: '555-0100', state: 'CT',
    shape: 'Almond', length: 'Short', sizes: 'Thumb L, Pointer M, Middle M, Ring S, Pinky not given', quantity: '2', deadline: '2026-12-20',
    styles: 'French Tip, Foil', finishes: 'Matte', uniformity: 'No, I want variety',
    // [label, text, color] (#43): a finger with no color has ''.
    fingers: [['Thumb', 'crystals', '#A1B2C3'], ['Index', 'dots', ''], ['Middle', 'gold', ''], ['Ring', 'stripe', ''], ['Pinky', 'plain', '']],
    dreamDesign: 'Winter frost', photos: ['nails.png', 'idea.jpg'],
    // The photos attached to the studio email (#49), by place in photos.
    attached: [1],
  });
});

// Catches: blank, missing or unreadable fields that are dropped instead of shown empty.
test('readBrief gives every field blank for an empty or unreadable brief', () => {
  const blank = {
    name: '', email: '', phone: '', state: '', shape: '', length: '', sizes: '', quantity: '', deadline: '',
    styles: '', finishes: '', uniformity: '',
    fingers: [['Thumb', '', ''], ['Index', '', ''], ['Middle', '', ''], ['Ring', '', ''], ['Pinky', '', '']],
    // An order saved before #49 has no attachedPhotos: none attached, so it reads as before.
    dreamDesign: '', photos: [], attached: [],
  };
  for (const json of ['{}', 'not json', '[]', 'null', '{"phone":5,"styles":"x","fingers":null,"state":"ZZ"}']) {
    assert.deepEqual(readBrief(json), blank, `readBrief(${json})`);
  }
});
