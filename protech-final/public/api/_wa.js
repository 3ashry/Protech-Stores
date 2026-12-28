// protech-final/public/api/_wa.js
// Shared WhatsApp Business Cloud API helpers, used by:
//   - wa-confirm.js  (manual "send confirmation now" from the dashboard)
//   - wa-cron.js     (automatic send 6 hours after the order is placed)
// The leading underscore tells Vercel NOT to expose this file as its own
// endpoint — it's an internal module only.
//
// Env vars (set in Vercel):
//   WA_TOKEN            permanent WhatsApp access token (System User token)
//   WA_PHONE_NUMBER_ID  the Phone Number ID from Meta (not the phone number)
//   WA_TEMPLATE_NAME    approved template name (default "order_confirmation")
//   WA_TEMPLATE_LANG    template language code (default "ar")
const WA_TOKEN = process.env.WA_TOKEN;
const WA_PHONE_NUMBER_ID = process.env.WA_PHONE_NUMBER_ID;
// The original template names were deleted in Meta, which locks a deleted
// name for weeks, so the templates live under new names. A leftover env
// value that still holds an old (deleted) name is ignored.
const tplName = (envVal, deleted, current) => (envVal && envVal !== deleted) ? envVal : current;
const WA_TEMPLATE_NAME = tplName(process.env.WA_TEMPLATE_NAME, 'order_confirm', 'order_confirmation');
const WA_TEMPLATE_LANG = process.env.WA_TEMPLATE_LANG || 'ar';
// Post-delivery feedback template. Approved separately in Meta Business Manager.
const WA_FEEDBACK_TEMPLATE = tplName(process.env.WA_FEEDBACK_TEMPLATE, 'order_feedback', 'order_delivered_feedback');
// Abandoned-cart recovery template. Approved separately in Meta Business
// Manager. Default 2 body vars: {{1}} customer name, {{2}} items summary.
// Override the name via WA_CART_TEMPLATE if yours is named differently.
const WA_CART_TEMPLATE = process.env.WA_CART_TEMPLATE || 'cart_recovery';
// Phase-12 status templates. Approved separately in Meta Business Manager.
//   order_prepared: {{1}} name, {{2}} order code  + 1 Cancel quick-reply.
//   order_shipped:  {{1}} name, {{2}} tracking code, {{3}} amount to pay
//                   + 1 "I have a problem" quick-reply.
const WA_PREPARED_TEMPLATE = process.env.WA_PREPARED_TEMPLATE || 'order_prepared';
const WA_SHIPPED_TEMPLATE = tplName(process.env.WA_SHIPPED_TEMPLATE, 'order_shipped', 'order_handed_to_bosta');
// "Out for delivery" template — fired when Bosta marks the parcel heading to
// the customer. Body: {{1}} name {{2}} tracking code {{3}} amount. Call button only.
const WA_OUTDELIVERY_TEMPLATE = tplName(process.env.WA_OUTDELIVERY_TEMPLATE, 'order_out_for_delivery', 'order_on_the_way');
// Confirmation REMINDER template — same confirm/cancel buttons as order_confirmation,
// sent when the customer hasn't answered. Body vars: {{1}} name {{2}} code {{3}} total.
const WA_REMINDER_TEMPLATE = tplName(process.env.WA_REMINDER_TEMPLATE, 'order_reminder', 'order_confirm_reminder');

export function waConfigured() {
  return !!(WA_TOKEN && WA_PHONE_NUMBER_ID);
}

// The number an order's WhatsApp messages go to: the number we've confirmed is
// on WhatsApp (wa_phone, set after a fallback), else the main phone the customer
// gave. The webhook switches wa_phone to the second number if the first fails.
function orderWaTo(o = {}) {
  return waPhone(o.wa_phone || o.phone);
}

// Egypt: turn a local 01XXXXXXXXX into international 201XXXXXXXXX (no +).
export function waPhone(p) {
  let s = String(p || '').replace(/\D/g, '');
  if (s.startsWith('0')) s = '20' + s.slice(1);
  else if (!s.startsWith('20')) s = '20' + s;
  return s;
}

// Send a plain text message. Only allowed within the 24h customer-service window
// (i.e. right after the customer messages us) — which is exactly when we use it,
// to auto-reply after a confirm/cancel. Returns { ok, data }.
export async function sendText(to, body) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: waPhone(to),
      type: 'text',
      text: { body: String(body || '') },
    }),
  });
  const data = await r.json().catch(() => null);
  return { ok: r.ok, data };
}

// Send an interactive reply-buttons message (max 3 buttons). Only valid inside
// the 24h customer-service window — which is exactly when we use it, right after
// the customer taps a template button. buttons = [{ id, title }] (title ≤ 20 ch).
// Returns { ok, data }.
export async function sendButtons(to, bodyText, buttons = []) {
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: waPhone(to),
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: String(bodyText || '') },
        action: {
          buttons: buttons.slice(0, 3).map(b => ({
            type: 'reply',
            reply: { id: String(b.id), title: String(b.title).slice(0, 20) },
          })),
        },
      },
    }),
  });
  const data = await r.json().catch(() => null);
  return { ok: r.ok, data };
}

// Number with thousands separators, Latin digits (safe inside a template var).
function fmtNum(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US');
}

// Build the single-line items summary for {{2}}. Meta forbids newlines, tabs and
// runs of >4 spaces inside a template variable, so products are comma-joined on
// one line: "اسم المنتج × 2 — 1,000 ج.م ، منتج آخر × 1 — 500 ج.م".
function itemsSummary(products) {
  const list = Array.isArray(products) ? products : [];
  const s = list
    .map(p => `${p.name || p.code || 'منتج'} × ${p.qty || 1} — ${fmtNum((p.sell_price || p.price || 0) * (p.qty || 1))} ج.م`)
    .join(' ، ')
    .replace(/[\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return s || '—';
}

// Send the approved order-confirmation template. Pass an order row (DB shape).
// Matches the live `order_confirmation` template body (5 params, in order):
//   {{1}} customer name  {{2}} order code  {{3}} items summary
//   {{4}} grand total    {{5}} delivery address
// Buttons: index 0 -> CONFIRM, index 1 -> CANCEL quick-replies.
// Returns { ok, msgId, error }.
// The confirmation with the shipping-cost notice. Tried first; if WhatsApp
// hasn't approved it yet (or it's missing/paused) the original is sent.
const WA_TEMPLATE_V2 = process.env.WA_TEMPLATE_V2 || 'order_confirmation_v2';
export async function sendConfirmTemplate(order = {}) {
  if (WA_TEMPLATE_V2 && WA_TEMPLATE_V2 !== 'off' && WA_TEMPLATE_V2 !== WA_TEMPLATE_NAME) {
    const r2 = await sendConfirmWith(order, WA_TEMPLATE_V2);
    if (r2.ok) return r2;
    const code = r2.error && r2.error.error && r2.error.error.code;
    // 132001 not found/not approved, 132015 paused, 132016 disabled, 132000/132012 param mismatch.
    if (![132000, 132001, 132012, 132015, 132016].includes(code)) return r2;
  }
  return sendConfirmWith(order, WA_TEMPLATE_NAME);
}
async function sendConfirmWith(order, templateName) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.code || ''),
    itemsSummary(order.products),
    fmtNum(order.total || 0),
    String(order.address || '—'),
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        name: templateName,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'CONFIRM' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'CANCEL' }] },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data, template: templateName };
  return { ok: true, msgId: data?.messages?.[0]?.id || null, template: templateName };
}

// Confirmation reminder — fired when the customer never answered the first
// confirmation. Uses the dedicated `order_reminder` template:
//   {{1}} customer name   {{2}} order code   {{3}} grand total
// Same buttons as order_confirmation: index 0 -> CONFIRM, index 1 -> CANCEL (the
// template's 3rd "call us" button is static and needs no parameter).
// Returns { ok, msgId, error }.
export async function sendReminderTemplate(order = {}) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.code || ''),
    fmtNum(order.total || 0),
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        name: WA_REMINDER_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'CONFIRM' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'CANCEL' }] },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}

// Phase 12 — "your order is prepared and ships soon" + a Cancel quick-reply
// (a cancel here triggers the post-prep cancellation flow). Body params:
//   {{1}} customer name   {{2}} order code
// Button index 0 -> CANCEL (payload the webhook reads back). Returns { ok, msgId, error }.
export async function sendPreparedTemplate(order = {}) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.code || ''),
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        name: WA_PREPARED_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'CANCEL' }] },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}

// "Handed to Bosta / on its way" — four body vars and a static call button only
// (no quick-reply). Body, in order:
//   {{1}} customer name  {{2}} order code  {{3}} tracking code  {{4}} amount to pay
// Returns { ok, msgId, error }.
export async function sendShippedTemplate(order = {}) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.code || ''),
    String(order.ship_code || order.code || ''),
    fmtNum(Math.max(0, (parseFloat(order.total) || 0) - (parseFloat(order.prepaid_amount) || 0))),   // amount to pay = total − deposit
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        // Aramex orders get the Aramex wording; older Bosta orders keep theirs.
        name: order.courier === 'aramex' ? (process.env.WA_SHIPPED_TEMPLATE_ARAMEX || 'order_handed_to_aramex') : WA_SHIPPED_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}

// "Out for delivery" — the courier is heading to the customer today. Static call
// button only. Body, in order:
//   {{1}} customer name  {{2}} tracking code  {{3}} amount to pay
// Returns { ok, msgId, error }.
export async function sendOutForDeliveryTemplate(order = {}) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.ship_code || order.code || ''),
    fmtNum(Math.max(0, (parseFloat(order.total) || 0) - (parseFloat(order.prepaid_amount) || 0))),   // amount to pay = total − deposit
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        name: WA_OUTDELIVERY_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}

// Abandoned-cart recovery. Fired 3h after a cart went idle so the customer
// gets a gentle nudge with a one-line items summary. Two body vars:
//   {{1}} customer name (falls back to "عميلنا العزيز")
//   {{2}} items summary — "منتج × 2 ، منتج آخر × 1"
// The cart shape is Supabase-native: { name, phone, items: [{ name/code, qty }] }.
export async function sendCartRecoveryTemplate(cart = {}) {
  const cartItems = (Array.isArray(cart.items) ? cart.items : [])
    .map(i => `${i.name || i.code || 'منتج'} × ${i.qty || 1}`)
    .join(' ، ')
    .replace(/[\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  const params = [
    String(cart.name || 'عميلنا العزيز'),
    cartItems || '—',
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: waPhone(cart.phone),
      type: 'template',
      template: {
        name: WA_CART_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}

// Post-delivery feedback template. Two body variables (customer name, order
// code) + three quick-reply rating buttons. Payloads RATING_5/3/1 are handled
// by wa-webhook.js which auto-saves the rating and sends a thank-you back.
// Returns { ok, msgId, error }.
export async function sendFeedbackTemplate(order = {}) {
  const params = [
    String(order.customer_name || 'عميلنا العزيز'),
    String(order.code || ''),
  ];
  const r = await fetch(`https://graph.facebook.com/v21.0/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WA_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: orderWaTo(order),
      type: 'template',
      template: {
        name: WA_FEEDBACK_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'RATING_5' }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: 'RATING_3' }] },
          { type: 'button', sub_type: 'quick_reply', index: '2', parameters: [{ type: 'payload', payload: 'RATING_1' }] },
        ],
      },
    }),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: data };
  return { ok: true, msgId: data?.messages?.[0]?.id || null };
}
