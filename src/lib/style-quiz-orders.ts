/**
 * Style quiz (Nail Tech's Pick) orders: the plan prices and tier rule, and the
 * studio and customer emails sent once Square reports the payment.
 *
 * Flow: /style-quiz/submit saves the answers in style_quiz_orders, then makes a
 * Square payment link through createPaymentLink (src/lib/checkout.ts) with cart id
 * `quiz:<id>`. The payment webhook claims that checkout_attempts row once and, for a
 * `quiz:` cart id, calls sendQuizPaidEmails.
 */
import { escapeHtml, sendEmail } from './email';
import { alertFirstName, sendStudioAlert } from './alerts';
import { STUDIO_EMAIL } from './admin';
import { shippingCentsFor } from './checkout';
import { formatMoneyCents } from './money';
import { sizesLine, type NailSizesAnswer } from './nail-sizes';
import type { Env } from '../types';

export const TIER_DATA = {
  classic: { name: 'Classic', label: 'Classic Plan', p3: { perSet: 40, total: 120 }, p6: { perSet: 36, total: 216 } },
  luxe:    { name: 'Luxe',    label: 'Luxe Plan',    p3: { perSet: 50, total: 150 }, p6: { perSet: 45, total: 270 } },
};
export type Tier = keyof typeof TIER_DATA;

/**
 * The plan tier from the quiz answers (CLAUDE.md): solid or simple = Classic,
 * bold = Luxe. LUXE_WHEN is the one source of this rule: the server uses it for
 * the order, and the quiz page prints it (#sq-tier-rule) for public/js/style-quiz.js,
 * which shows the price of the same tier.
 */
export const LUXE_WHEN = { type: 'design', design: 'bold' };
export function tierFor(type: string, design: string): Tier {
  return type === LUXE_WHEN.type && design === LUXE_WHEN.design ? 'luxe' : 'classic';
}

/** The checkout_attempts cart_id of a quiz order: this prefix and the style_quiz_orders id. */
export const QUIZ_CART_PREFIX = 'quiz:';

/** The answers and contact details saved in style_quiz_orders.answers_json. */
export interface QuizAnswers {
  mode: string; shape: string; length: string;
  /** The nail size answer (src/lib/nail-sizes.ts); absent on an order saved before the question, which shows no size line. */
  nailSizes?: NailSizesAnswer;
  type: string; tone: string; design: string; scope: string; colors: string;
  phone: string; first: string; last: string; street: string; apt: string; city: string; state: string; zip: string;
}

interface QuizOrderRow {
  email: string;
  tier: string;
  commitment: number;
  shipping: string;
  answers_json: string;
}

/**
 * Marks the quiz order paid and sends the studio brief, the customer's confirmation
 * and the studio phone alert. Called once per paid order by the payment webhook.
 */
export async function sendQuizPaidEmails(env: Env, quizId: string): Promise<void> {
  const row = await env.DB.prepare(
    `UPDATE style_quiz_orders SET status = 'paid', updated_at = unixepoch() WHERE id = ?
       RETURNING email, tier, commitment, shipping, answers_json`
  ).bind(quizId).first<QuizOrderRow>();
  if (!row) {
    console.warn('style-quiz.paid.no_row', { quiz_id: quizId });
    return;
  }
  const a = JSON.parse(row.answers_json) as QuizAnswers;
  const tier = TIER_DATA[row.tier === 'luxe' ? 'luxe' : 'classic'];
  const plan = tier.name;
  const term = `${row.commitment} months`;

  const studioHtml = `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:24px;">
    <table style="max-width:640px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
      <tr><td>
        <h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px;color:#2c4a38;">Paid ${escapeHtml(plan)} subscription · Nail Tech's Pick</h1>
        <table style="width:100%;border-collapse:collapse;">
          ${row_('Plan', `${plan} · ${term} (paid on Square)`)}
          ${row_('Customer', `${a.first} ${a.last} · ${row.email}${a.phone ? ` · ${a.phone}` : ''}`)}
          ${row_('Ship to', `${a.street}${a.apt ? ', ' + a.apt : ''}, ${a.city}, ${a.state} ${a.zip}`)}
          ${row_('Shipping', `${row.shipping === 'rush' ? 'Rush' : 'Standard'} (${formatMoneyCents(shippingCentsFor(row.shipping))})`)}
          ${row_('Shape', a.shape)}
          ${row_('Length', a.length)}
          ${row_('Nail sizes', sizesLine(a.nailSizes))}
          ${row_('Type', a.type)}
          ${a.tone ? row_('Tone', a.tone) : ''}
          ${a.design ? row_('Design', a.design) : ''}
          ${a.scope ? row_('Scope', a.scope) : ''}
          ${row_('Colors', a.colors)}
        </table>
      </td></tr>
    </table>
  </body></html>`;

  await Promise.all([
    sendEmail(env, {
      to: STUDIO_EMAIL,
      subject: `Paid ${plan} subscription brief: ${a.first} ${a.last}`,
      html: studioHtml,
      replyTo: row.email,
    }),
    sendEmail(env, {
      to: row.email,
      subject: `Your ${plan} subscription is confirmed`,
      html: `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;color:#2c4a38;background:#F5F0E8;padding:40px;">
        <table style="max-width:520px;margin:0 auto;background:#fefdfb;border-radius:12px;padding:32px;border:1px solid #b8d4c4;">
          <tr><td>
            <h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px;color:#2c4a38;">You're all set, ${escapeHtml(a.first)}!</h1>
            <p style="font-size:15px;line-height:1.55;">Thank you for your payment. Your ${escapeHtml(plan)} plan (${escapeHtml(term)}) is confirmed and your style brief is with our nail technician.</p>
            <p style="font-size:15px;line-height:1.55;">We'll be in touch within 1-2 business days about your first set.</p>
            <p style="font-style:italic;color:#96c8aa;margin-top:32px;font-family:Georgia,serif;">With love,<br>From Our Hand To Yours</p>
          </td></tr>
        </table>
      </body></html>`,
    }),
  ]).catch((err) => console.warn('style-quiz.email.failed', err instanceof Error ? err.message : String(err)));
  // Phone alert beside the studio email; a failed alert never fails the webhook.
  await sendStudioAlert(env, {
    title: 'Subscription brief',
    message: `${alertFirstName(a.first) || 'A customer'} paid for a subscription brief. ${tier.label}, ${term}.`,
  }).catch((err) => console.warn('style-quiz.alert.failed', err instanceof Error ? err.message : String(err)));
}

function row_(label: string, value: string): string {
  if (!value) return '';
  return `<tr><td style="padding:6px 12px 6px 0;color:#5a7a68;font-size:13px;width:140px;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:6px 0;color:#2c4a38;font-size:14px;">${escapeHtml(value)}</td></tr>`;
}
