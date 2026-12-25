import { html } from 'hono/html';
import { NAIL_SIZES, SIZE_FINGERS, type NailSizesAnswer } from '../lib/nail-sizes';

/**
 * The per-finger size fields (#40) shared by the custom order form's size box and the account
 * Settings "My nail sizes" card: the "Left hand" label, the left row, the right hand's row and the
 * "My left and right hands are different" checkbox. public/js/nail-sizes.js shows the right row and
 * the label when the box is checked. `saved` fills the selects, and opens the right row when it has one.
 */
export function sizeFields(saved: NailSizesAnswer | null) {
  const sizes = saved && saved !== 'all24' ? saved : null;
  const differ = !!sizes?.right;
  return html`<p class="sz-hand" data-sz-hand${differ ? '' : ' hidden'}>Left hand</p>
                    ${sizeRow('left', sizes?.left)}
                    <div class="sz-right" data-sz-right${differ ? '' : ' hidden'}>
                      <p class="sz-hand">Right hand</p>
                      ${sizeRow('right', sizes?.right ?? undefined)}
                    </div>
                    <label class="sz-diff"><input type="checkbox" name="sizes_differ" value="1" data-sz-differ${differ ? ' checked' : ''}> My left and right hands are different</label>`;
}

/** One hand's five finger selects, each with the saved size selected. */
function sizeRow(side: 'left' | 'right', values: string[] = []) {
  return html`<div class="sz-grid">
                      ${SIZE_FINGERS.map(([key, label], i) => html`<label class="sz-f"><span>${label}</span><select name="size_${side}_${key}">
                        <option value="">Select</option>
                        ${NAIL_SIZES.map((s) => (s === values[i] ? html`<option selected>${s}</option>` : html`<option>${s}</option>`))}
                      </select></label>`)}
                    </div>`;
}
