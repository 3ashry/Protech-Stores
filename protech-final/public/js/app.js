// Short beep used only by the "cancelled after prep — DO NOT SHIP" alarm.
// (The cash-register sound for new orders was removed at the owner's request.)
function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = ctx.createOscillator();
    const gainNode = ctx.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(ctx.destination);
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, ctx.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.3);
    gainNode.gain.setValueAtTime(0.5, ctx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    oscillator.start(ctx.currentTime);
    oscillator.stop(ctx.currentTime + 0.5);
  } catch(e) {}
}
// Add this function anywhere in app.js:
function printInvoice(id) {
  const o = cache.orders.find(x => x.id === id);
  if (!o) return;
  generateInvoicePDF(o);
}
// ── UTILS ──
const fmt = n => parseFloat(n || 0).toLocaleString('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const genCode = p => p + '-' + Date.now().toString(36).toUpperCase().slice(-6);
const today = () => new Date().toLocaleDateString('en-GB');
const phoneOk = p => /^01[0-9]{9}$/.test(p);

function showToast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2800);
}
// Public tracking page for an order's parcel (Aramex now, Bosta for old orders).
function courierTrackUrl(o) {
  if (o && o.courier === 'aramex' && o.ship_code) return 'https://www.aramex.com/eg/ar/track/results?ShipmentNumber=' + encodeURIComponent(o.ship_code);
  return 'https://bosta.co/en-eg/tracking-shipments';
}

// Create (or retry) the Aramex shipment for an order that has none yet.
async function sendToAramex(id) {
  const o = (cache.orders || []).find(x => x.id === id);
  if (!o) return;
  if (o.ship_code) { showToast('Already has a tracking number: ' + o.ship_code); return; }
  if (!confirm(`Create the Aramex shipment for ${o.code}?\nCOD ${fmt(o.total)} EGP · ${o.city || ''}`)) return;
  showToast('Sending to Aramex…');
  try {
    const r = await fetch('/api/bosta', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: id, retry: true }) });
    const d = await r.json().catch(() => ({}));
    const fresh = await dbFetch('orders', { filter: `id=eq.${encodeURIComponent(id)}` }).catch(() => null);
    if (Array.isArray(fresh) && fresh[0]) {
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...fresh[0] };
    }
    renderAllKeepScroll();
    if (d.success) showToast('✅ Aramex shipment created: ' + (d.trackingNumber || ''));
    else showToast('⚠️ Aramex: ' + (d.aramexError || d.error || 'failed'));
  } catch (e) { showToast('Error: ' + e.message); }
}
window.sendToAramex = sendToAramex;

function updateSendShipBtn(orderId) {
  const shipCode = document.getElementById('o-shipcode')?.value?.trim();
  const existing = document.getElementById('send-ship-btn');
  if (existing) existing.remove();
  if (!shipCode) return;

  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;

  const products = Array.isArray(o.products)
    ? o.products.map(p => `• ${p.name || p.code} × ${p.qty || 1} — ${((p.sell_price || p.price || 0) * (p.qty || 1)).toLocaleString('ar-EG')} ج.م`).join('\n')
    : '';

  const shipping = o.est_shipping || 80;
  const total = o.total || 0;

  const msg = encodeURIComponent(
`مرحباً ${o.customer_name}

شكراً لطلبك من *بروتيك*
تم تجهيز طلبك وجاري الشحن.

*تفاصيل الطلب:*
${products}

رسوم الشحن: ${shipping} ج.م
*الإجمالي الكلي: ${total} ج.م*

فتح الشحنة قبل الاستلام: ${o.allow_open ? 'متاح' : 'غير متاح'}

*كود الشحن: ${shipCode}*
تتبع شحنتك: ${courierTrackUrl(o)}

بروتيك — الشغل عليك والعدة علينا
protechstores.com

برجاء تأكيد الطلب بإرسال كلمة *تأكيد* في رسالة`
  );

  const waPhone = (o.phone || '').startsWith('0') ? '2' + o.phone : o.phone;
  const waLink = `https://wa.me/${waPhone}?text=${msg}`;

  const btn = document.createElement('div');
  btn.id = 'send-ship-btn';
  btn.style.cssText = 'margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;';
  btn.innerHTML = `
    <button onclick="generateInvoicePDF(${JSON.stringify({...o, ship_code: document.getElementById('o-shipcode').value.trim()}).replace(/'/g, "\\'")})"
      style="display:inline-flex;align-items:center;gap:8px;background:#f97316;color:white;padding:11px 20px;border-radius:8px;border:none;cursor:pointer;font-weight:700;font-size:14px;">
      🧾 Print invoice PDF
    </button>`;

  const shipGroup = document.getElementById('o-shipcode')?.closest('.form-group');
  if (shipGroup) shipGroup.after(btn);
}

// ── NAVIGATION ──
const SCREENS = ['home', 'inventory', 'orders', 'returns', 'financials', 'invoices', 'invoice-match', 'carts', 'accounts', 'tasks', 'analytics'];
const ADMIN_ONLY_SCREENS = ['financials', 'invoices', 'analytics', 'accounts', 'inventory', 'invoice-match'];
function go(id) {
  // Phase 1: money/cost screens are admin-only. The DB already blocks the
  // data for non-admins; this stops a non-admin even opening the screen.
  if (typeof isAdminRole === 'function' && !isAdminRole() && ADMIN_ONLY_SCREENS.includes(id)) {
    id = 'home';
  }
  if (id === 'analytics' && !analyticsCache.loaded) loadAnalytics();
  if (id === 'carts') loadAbandonedCarts();
  if (id === 'invoice-match') initInvoiceMatch();
  SCREENS.forEach(s => {
    document.getElementById('screen-' + s)?.classList.toggle('active', s === id);
  });
  document.querySelectorAll('#top-nav .nav-tab').forEach((t, i) => t.classList.toggle('active', SCREENS[i] === id));
  document.querySelectorAll('.bnav-btn').forEach((t, i) => t.classList.toggle('active', SCREENS[i] === id));
  // Sticky orders-screen FABs live at <body> root (above every stacking
  // context) — toggle their stack visibility based on the active screen.
  const fabStack = document.getElementById('orders-fab-stack');
  if (fabStack) fabStack.style.display = id === 'orders' ? 'flex' : 'none';
  // Draw the screen just opened if its data changed since it was last drawn.
  if (_staleScreens.has(id) || !_renderedOnce.has(id)) { renderScreen(id); _renderedOnce.add(id); }
}
const _renderedOnce = new Set();

// ── CAIRO MONTH HELPER ─────────────────────────────────────────────
// All "which month does this belong to" logic uses Africa/Cairo, per the
// business rule — never the browser's local clock. Returns { y, m } (m is
// 1..12) or null.
//   • A date-only string (YYYY-MM-DD or DD/MM/YYYY) is already a calendar
//     date, so its month is taken literally — no timezone shift.
//   • A full timestamp (e.g. created_at ending in Z) is a point in time, so
//     we convert that instant to Cairo and read the month there. This is what
//     fixes rows near a month boundary (e.g. a 23:30 UTC order on the last of
//     the month falls into the next month in Cairo, +2/+3).
// Building an Intl.DateTimeFormat is expensive; Financials used to build one
// per call (52k per redraw, ~3 s). Build each once and memoise results.
const CAIRO_YM_FMT = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }); } catch { return null; } })();
const CAIRO_DAY_FMT = (() => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { return null; } })();
const CAIRO_WD_FMT = (() => { try { return new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', weekday: 'short' }); } catch { return null; } })();
const _cairoYMCache = new Map();
function cairoYM(value) {
  const key = String(value == null ? '' : value);
  const hit = _cairoYMCache.get(key);
  if (hit !== undefined) return hit ? { y: hit.y, m: hit.m } : null;
  const r = _cairoYMCompute(value);
  if (_cairoYMCache.size > 20000) _cairoYMCache.clear();
  _cairoYMCache.set(key, r);
  return r ? { y: r.y, m: r.m } : null;
}
function _cairoYMCompute(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return { y: +m[1], m: +m[2] };
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return { y: +m[3], m: +m[2] };
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  try {
    const parts = CAIRO_YM_FMT.formatToParts(d);
    return { y: +parts.find(p => p.type === 'year').value, m: +parts.find(p => p.type === 'month').value };
  } catch {
    return { y: d.getFullYear(), m: d.getMonth() + 1 };
  }
}
// Cairo "YYYY-MM" string for bucketing (e.g. monthly Excel tabs).
function cairoMonthKey(value) {
  const ym = cairoYM(value);
  return ym ? `${ym.y}-${String(ym.m).padStart(2, '0')}` : 'unknown';
}
// ═══════════════════════════════════════════════════════════════════
//  PROTECH ADMIN — Order Actions (WhatsApp Message + PDF Invoice)
//  Paste these functions into app.js BEFORE your renderOrders() call
// ═══════════════════════════════════════════════════════════════════

// ── 1. Build the WhatsApp message text ──────────────────────────────
function buildWhatsAppMessage(order) {
  const products = Array.isArray(order.products)
    ? order.products
        .map(p => `• ${p.name} × ${p.qty || 1} — ${((p.price || 0) * (p.qty || 1)).toLocaleString('ar-EG')} ج.م`)
        .join('\n')
    : 'لا توجد منتجات';

  const shipping = order.est_shipping ?? 0;
  const total = order.total ?? 0;

  const message =
`مرحباً ${order.customer_name} 👋

شكراً لطلبك من *بروتيك* 🛠️
تم تأكيد طلبك وجاري التجهيز.

📦 *تفاصيل الطلب:*
${products}

🚚 رسوم الشحن: ${shipping.toLocaleString('ar-EG')} ج.م
💰 *الإجمالي الكلي: ${total.toLocaleString('ar-EG')} ج.م*

📬 *كود الشحن: ${order.ship_code || 'سيتم إرساله قريباً'}*

سيتم التواصل معك فور شحن طلبك.
بروتيك — الشغل عليك والعدة علينا 🧡
protechstores.com`;

  return encodeURIComponent(message);
}

// ── 2. Generate and print PDF Invoice ───────────────────────────────
function generateInvoicePDF(order) {
  const rows = Array.isArray(order.products) ? order.products : [];
  const productRows = rows.length
    ? rows.map(p => `
        <tr>
          <td class="code">${esc(p.code) || '—'}</td>
          <td class="name">${esc(p.name) || '—'}</td>
          <td>${p.qty || 1}</td>
          <td>${(p.price || 0).toLocaleString('en-US')}</td>
          <td><strong>${((p.price || 0) * (p.qty || 1)).toLocaleString('en-US')}</strong></td>
        </tr>`).join('')
    : '<tr><td colspan="5" style="padding:20px;color:#999">لا توجد منتجات</td></tr>';

  const shipFee = Number(order.est_shipping) || 0;
  const shipRow = shipFee > 0 ? `
    <tr class="ship-row">
      <td colspan="3"></td>
      <td class="ship-label">الشحن</td>
      <td>${shipFee.toLocaleString('en-US')}</td>
    </tr>` : '';

  const d = order.created_at || order.date;
  let orderDate = '—';
  if (d) {
    const dt = new Date(d);
    if (!isNaN(dt)) {
      const dd = String(dt.getDate()).padStart(2, '0');
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      orderDate = `${dd}/${mm}/${dt.getFullYear()}`;
    }
  }

  const invoiceHTML = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8"/>
  <title>فاتورة — ${esc(order.code || order.id)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Cairo', 'Segoe UI', Arial, sans-serif; padding: 40px 44px 0; color: #222; direction: rtl; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet { max-width: 720px; margin: 0 auto; }

    /* HEADER — logo left, big فاتوره right */
    .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 26px; }
    .logo { height: 70px; width: auto; object-fit: contain; }
    .invoice-title { font-size: 56px; font-weight: 900; color: #b34500; letter-spacing: -2px; line-height: 1; }

    /* INFO — two columns of label / value pairs, orange labels */
    .info { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 40px; margin-bottom: 24px; padding: 16px 0; border-top: 1px solid #ececec; border-bottom: 1px solid #ececec; }
    .info-row { display: grid; grid-template-columns: minmax(90px, auto) 1fr; gap: 6px 18px; align-items: baseline; font-size: 12.5px; }
    .info-row .lbl { color: #f97316; font-weight: 700; }
    .info-row .val { color: #222; font-weight: 700; text-align: end; }

    /* PRODUCT TABLE */
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    thead th { background: #f97316; color: #fff; padding: 10px 8px; text-align: center; font-weight: 700; font-size: 12px; }
    tbody td { padding: 12px 8px; text-align: center; border-bottom: 1px solid #f0f0f0; vertical-align: middle; }
    tbody td.code { font-weight: 700; letter-spacing: .02em; }
    tbody td.name { text-align: start; }
    tbody .ship-row td { border: 0; padding-top: 14px; padding-bottom: 4px; color: #f97316; font-weight: 700; }
    tbody .ship-row td.ship-label { text-align: end; padding-inline-end: 12px; }

    /* GRAND TOTAL — orange top rule, big number with جم suffix */
    .grand { display: flex; justify-content: space-between; align-items: center; border-top: 2px solid #f97316; margin-top: 8px; padding: 18px 8px 22px; }
    .grand .lbl { color: #f97316; font-weight: 700; font-size: 15px; }
    .grand .val { font-family: 'Cairo', sans-serif; font-size: 36px; font-weight: 900; color: #222; line-height: 1; }
    .grand .val span { color: #f97316; font-size: 20px; font-weight: 800; margin-inline-start: 6px; }

    /* DARK FOOTER — orange tagline right, contact left */
    .footer { background: #2b2b2b; color: #fff; padding: 22px 30px; margin: 30px -44px 0; display: flex; justify-content: space-between; align-items: center; gap: 20px; }
    .footer .tag { font-weight: 800; font-size: 17px; line-height: 1.4; }
    .footer .tag .or { color: #f97316; }
    .footer .contact { text-align: start; font-size: 12px; line-height: 1.7; }
    .footer .contact a { color: #f97316; text-decoration: none; font-weight: 700; }

    /* Print controls */
    .no-print { text-align: end; margin: 0 auto 16px; max-width: 720px; }
    .no-print button { background: #f97316; color: #fff; padding: 10px 20px; border: 0; border-radius: 6px; font-family: inherit; font-size: 14px; font-weight: 700; cursor: pointer; }

    @page { size: A4; margin: 0; }
    @media print {
      body { padding: 20mm 20mm 0; }
      .no-print { display: none !important; }
      .footer { margin: 30px -20mm 0; padding: 22px 20mm; }
    }
  </style>
</head>
<body>

  <div class="no-print"><button onclick="window.print()">🖨️ طباعة / حفظ PDF</button></div>

  <div class="sheet">

    <div class="header">
      <img src="/favicon.png" alt="Protech" class="logo">
      <div class="invoice-title">فاتوره</div>
    </div>

    <div class="info">
      <div>
        <div class="info-row"><span class="lbl">رقم الفاتوره</span><span class="val">${esc(order.code || order.id)}</span></div>
        <div class="info-row"><span class="lbl">تاريخ الاصدار</span><span class="val">${orderDate}</span></div>
        <div class="info-row"><span class="lbl">كود الشحن</span><span class="val">${esc(order.ship_code) || '—'}</span></div>
      </div>
      <div>
        <div class="info-row"><span class="lbl">العميل</span><span class="val">${esc(order.customer_name) || '—'}</span></div>
        <div class="info-row"><span class="lbl">عنوان الشحن</span><span class="val">${esc((order.city || '') + (order.address ? ' — ' + order.address : '')) || '—'}</span></div>
        <div class="info-row"><span class="lbl">تليفون العميل</span><span class="val" style="direction:ltr;unicode-bidi:embed">${esc(order.phone) || '—'}</span></div>
        ${order.second_phone ? `<div class="info-row"><span class="lbl">تليفون إضافي</span><span class="val" style="direction:ltr;unicode-bidi:embed">${esc(order.second_phone)}</span></div>` : ''}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:120px">كود المنتج</th>
          <th style="text-align:start">وصف المنتج</th>
          <th style="width:70px">الكمية</th>
          <th style="width:90px">سعر الوحدة</th>
          <th style="width:100px">الاجمالي</th>
        </tr>
      </thead>
      <tbody>
        ${productRows}
        ${shipRow}
      </tbody>
    </table>

    <div class="grand">
      <div class="lbl">الاجمالي</div>
      <div class="val">${(order.total ?? 0).toLocaleString('en-US')}<span>جم</span></div>
    </div>

  </div>

  <div class="footer">
    <div class="tag">
      <span class="or">الشغل عليك</span><br>
      و العده علينا
    </div>
    <div class="contact">
      للتواصل كلما علي: <a href="tel:01034482071">01034482071</a><br>
      <a href="mailto:Support@protechstores.com">Support@protechstores.com</a>
    </div>
  </div>

</body>
</html>`;

  const win = window.open('', '_blank', 'width=850,height=1000');
  if (win) {
    win.document.write(invoiceHTML);
    win.document.close();
  } else {
    alert('يرجى السماح بالنوافذ المنبثقة لطباعة الفاتورة');
  }
}

// ═══════════════════════════════════════════════════════════════════
//  HOW TO USE IN YOUR renderOrders() FUNCTION
//  Find where you build the HTML string for each order card and
//  add the following HTML block inside each order card:
// ═══════════════════════════════════════════════════════════════════
//
//  Step 1: Store the order object on the button using data attribute
//  Step 2: Add the buttons HTML to the order card
//
//  EXAMPLE — inside your renderOrders map/forEach:
//
//    const orderDataAttr = JSON.stringify(order).replace(/'/g, "\\'");
//
//    const actionsHTML = `
//      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;border-top:1px solid #f0f0f0;padding-top:12px">
//        <a
//          href="https://wa.me/2${(order.phone||'').replace(/^0/,'')}?text=${buildWhatsAppMessage(order)}"
//          target="_blank"
//          style="display:inline-flex;align-items:center;gap:6px;background:#25D366;color:white;
//                 padding:9px 18px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:13px"
//        >
//          📲 إرسال واتساب
//        </a>
//        <button
//          onclick='generateInvoicePDF(${JSON.stringify(order).replace(/\\/g,"\\\\").replace(/'/g,"\\'")})'
//          style="display:inline-flex;align-items:center;gap:6px;background:#f97316;color:white;
//                 padding:9px 18px;border-radius:8px;border:none;cursor:pointer;font-weight:bold;font-size:13px"
//        >
//          🧾 فاتورة PDF
//        </button>
//      </div>
//    `;
//
//  Then append actionsHTML to your order card HTML string.
// ═══════════════════════════════════════════════════════════════════


// ── RENDER ALL ──
// Rendering every screen took ~3 s (Financials alone ~2.9 s) and ran every
// 30 s, after every save and on every tab click, freezing the panel. Now only
// the screen on display is drawn; the others are marked stale and drawn
// when opened (go()).
const SCREEN_RENDERERS = {
  home: () => renderHome(), inventory: () => renderInventory(), orders: () => renderOrders(),
  returns: () => renderReturns(), financials: () => renderFinancials(),
  invoices: () => renderInvoices(), analytics: () => renderAnalytics(),
};
const _staleScreens = new Set();
function activeScreenId() {
  const el = document.querySelector('.screen.active');
  return el ? el.id.replace(/^screen-/, '') : 'home';
}
function renderScreen(id) {
  const fn = SCREEN_RENDERERS[id];
  if (!fn) return;
  try { fn(); } catch (e) { console.error('render ' + id + ' failed', e); }
  _staleScreens.delete(id);
}
function renderAll() {
  Object.keys(SCREEN_RENDERERS).forEach(id => _staleScreens.add(id));
  renderScreen(activeScreenId());
  if (typeof renderPostPrepCancelAlert === 'function') renderPostPrepCancelAlert();
  // If the abandoned-carts view is already loaded, re-render it too so a cart
  // disappears as soon as its owner's order lands in the 30s data refresh.
  if (typeof cartsCache !== 'undefined' && cartsCache.loaded) renderAbandonedCarts();
}

// Modal save-paths rebuild every section via renderAll() and the browser
// snaps the viewport back to the top because the orders table briefly
// collapses to its initial height. Snapshot the scroll position and
// restore it on the next frame so the admin stays on the same row.
function renderAllKeepScroll() {
  const y = window.scrollY;
  renderAll();
  requestAnimationFrame(() => window.scrollTo(0, y));
}

// ── HOME ──
function renderHome() {
  const orders = cache.orders;
  const total = orders.length;
  const delivered = orders.filter(o => o.status === 'Delivered').length;
  const inTransit = orders.filter(o => ['In Transit', 'Processing', 'Heading to Customer'].includes(o.status)).length;
  const fbs = cache.feedbacks;
  const isSatisfied = f => f.general === 'Satisfied' || f.general === 'راضي';
  const satPct = fbs.length ? Math.round(fbs.filter(isSatisfied).length / fbs.length * 100) : 0;

  document.getElementById('home-stats').innerHTML = `
    <div class="stat-card orange"><div class="stat-val">${total}</div><div class="stat-label">Total Orders</div></div>
    <div class="stat-card green"><div class="stat-val">${delivered}</div><div class="stat-label">Delivered</div></div>
    <div class="stat-card blue"><div class="stat-val">${inTransit}</div><div class="stat-label">In Transit</div></div>
    <div class="stat-card ${satPct >= 70 ? 'green' : 'red'}"><div class="stat-val">${satPct}%</div><div class="stat-label">Satisfaction</div></div>`;

  const hf = document.getElementById('home-feedback');
  if (!fbs.length) { hf.innerHTML = '<div class="empty"><div class="empty-icon">💬</div>No customer feedback yet</div>'; return; }
  hf.innerHTML = fbs.map(f => `
    <div class="fb-card">
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:6px">
        <strong style="font-size:13px">${esc(f.order_code || f.orderCode) || '—'}</strong>
        <span class="badge ${(f.general === 'Satisfied' || f.general === 'راضي') ? 'b-success' : 'b-danger'}">${esc(f.general)}</span>
      </div>
      <div class="fb-pills">
        <span class="badge b-gray">Service: ${esc(f.service)}</span>
        <span class="badge b-gray">Quality: ${esc(f.quality)}</span>
        <span class="badge b-gray">Delivery: ${esc(f.delivery)}</span>
        <span class="badge b-gray">Packing: ${esc(f.packing)}</span>
        <span class="badge ${(f.recommend === 'Yes' || f.recommend === 'أنصح') ? 'b-success' : 'b-danger'}">Recommend: ${esc(f.recommend)}</span>
      </div>
      ${f.comment ? `<div style="font-size:13px;color:var(--muted);font-style:italic;margin-top:6px">"${esc(f.comment)}"</div>` : ''}
    </div>`).join('');

  if (typeof renderHomeTopProductsChart === 'function') renderHomeTopProductsChart();
  if (typeof renderFlashOfferPanel === 'function') renderFlashOfferPanel();
}

// ═══════════════════════════════════════════════════════════════════
//  ⚡ FLASH OFFER — countdown-banner config
//  Reads/writes a single row in `site_settings` (key='flash_offer',
//  value jsonb {enabled, end_at}). The storefront reads the same row.
// ═══════════════════════════════════════════════════════════════════
const SB_REST = (typeof SUPABASE_URL === 'string' ? SUPABASE_URL : 'https://wljxplbcfoorqpoflcdz.supabase.co') + '/rest/v1';

async function fetchFlashOfferConfig() {
  try {
    const res = await fetch(`${SB_REST}/site_settings?key=eq.flash_offer&select=value`, { headers: sbHeaders(), cache: 'no-store' });
    if (!res.ok) return null;
    const rows = await res.json();
    return rows[0]?.value || null;
  } catch { return null; }
}

async function renderFlashOfferPanel() {
  const enabledEl = document.getElementById('flash-offer-enabled');
  const endAtEl = document.getElementById('flash-offer-end-at');
  const statusEl = document.getElementById('flash-offer-status');
  if (!enabledEl || !endAtEl) return;
  const cfg = await fetchFlashOfferConfig();
  const now = Date.now();
  if (cfg) {
    enabledEl.checked = !!cfg.enabled;
    if (cfg.end_at) {
      // Convert stored ISO to the datetime-local input's expected format
      // (YYYY-MM-DDTHH:MM in local time).
      const d = new Date(cfg.end_at);
      const pad = n => String(n).padStart(2, '0');
      endAtEl.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }
  if (statusEl) {
    const flagged = (cache.products || []).filter(p => p.is_flash_offer === true).length;
    if (!cfg?.enabled) statusEl.textContent = `${flagged} products flagged · banner OFF`;
    else if (!cfg.end_at) statusEl.textContent = `${flagged} products flagged · deadline not set`;
    else if (new Date(cfg.end_at).getTime() < now) statusEl.textContent = `${flagged} products flagged · timer expired`;
    else statusEl.textContent = `${flagged} products flagged · banner LIVE`;
  }
}

async function saveFlashOfferConfig() {
  const enabled = !!document.getElementById('flash-offer-enabled')?.checked;
  const raw = document.getElementById('flash-offer-end-at')?.value || '';
  // datetime-local gives "YYYY-MM-DDTHH:MM" in the admin's local zone; new
  // Date() parses that as local and .toISOString() emits the UTC equivalent.
  const end_at = raw ? new Date(raw).toISOString() : null;
  const value = { enabled, end_at };
  try {
    // Try PATCH first (existing row). If nothing was updated, INSERT.
    const patchRes = await fetch(`${SB_REST}/site_settings?key=eq.flash_offer`, {
      method: 'PATCH',
      headers: sbHeaders({ 'Prefer': 'return=representation' }),
      body: JSON.stringify({ value })
    });
    if (!patchRes.ok) throw new Error(await patchRes.text());
    const patched = await patchRes.json();
    if (!Array.isArray(patched) || patched.length === 0) {
      const insRes = await fetch(`${SB_REST}/site_settings`, {
        method: 'POST',
        headers: sbHeaders({ 'Prefer': 'return=minimal' }),
        body: JSON.stringify({ key: 'flash_offer', value })
      });
      if (!insRes.ok) throw new Error(await insRes.text());
    }
    showToast('Flash offer banner saved ✓');
    renderFlashOfferPanel();
  } catch (e) {
    showToast('Save failed: ' + (e.message || 'unknown'));
  }
}

// ═══════════════════════════════════════════════════════════════════
//  📊 INVOICE MATCH — reconcile a day's orders vs supplier invoice
//  Left: aggregated product totals across every order created on the
//        picked day (customer name / order code / ship code / brief
//        product list + a sum-per-code table at the bottom).
//  Right: paste (or upload text of) the supplier's invoice; parser
//        finds each ordered code in the pasted text and picks up the
//        nearest integer to it — that's the invoice qty for that
//        code. Bottom card shows a per-code match / mismatch table.
// ═══════════════════════════════════════════════════════════════════
const _im = { ordersByDate: {}, dates: [], selectedDate: '', invoiceMap: {}, priceMap: {}, adjustments: {} };
const IM_ADJUSTMENTS_KEY = 'protech_invoice_match_adjustments_v1';
function _imLoadAdjustments() {
  try { _im.adjustments = JSON.parse(localStorage.getItem(IM_ADJUSTMENTS_KEY) || '{}') || {}; }
  catch { _im.adjustments = {}; }
}
function _imSaveAdjustments() {
  try { localStorage.setItem(IM_ADJUSTMENTS_KEY, JSON.stringify(_im.adjustments || {})); }
  catch {}
}

function initInvoiceMatch() {
  _im.ordersByDate = {};
  _im.viewingSaved = null;
  _imLoadAdjustments();
  document.getElementById('im-viewing-saved') && (document.getElementById('im-viewing-saved').style.display = 'none');
  loadSavedInvoices();
  // Group by the date the picker confirmed / prepared the order — that is
  // the day the goods actually leave the supplier's warehouse and belong on
  // Elashry's invoice. Orders that haven't been prepared yet are skipped.
  const orders = (cache.orders || []).slice();
  for (const o of orders) {
    if (!o.picker_prepared_at) continue;
    const d = String(o.picker_prepared_at).slice(0, 10);
    if (!d) continue;
    (_im.ordersByDate[d] = _im.ordersByDate[d] || []).push(o);
  }
  _im.dates = Object.keys(_im.ordersByDate).sort().reverse();
  const sel = document.getElementById('im-date-select');
  if (!sel) return;
  const options = _im.dates.map(d => {
    const list = _im.ordersByDate[d];
    return `<option value="${d}">${d} · ${list.length} prepared</option>`;
  });
  sel.innerHTML = options.length ? options.join('') : '<option value="">No prepared orders yet</option>';
  _im.selectedDate = _im.dates[0] || '';
  sel.value = _im.selectedDate;
  renderInvoiceMatch();
}

function renderInvoiceMatch() {
  const sel = document.getElementById('im-date-select');
  _im.selectedDate = sel?.value || _im.selectedDate;
  const list = _im.ordersByDate[_im.selectedDate] || [];
  const products = cache.products || [];
  const byCode = new Map(products.map(p => [String(p.code || '').toUpperCase(), p]));

  // Left column — one row per order.
  const rows = list.map(o => {
    const items = Array.isArray(o.products) ? o.products : [];
    const brief = items.map(p => `${p.name || p.code} ×${p.qty || 1}`).join(' · ');
    return `<tr>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(o.code || '')}</td>
      <td>${esc(o.customer_name || '—')}</td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px;color:var(--muted)">${esc(o.ship_code || '')}</td>
      <td style="font-size:12px;color:var(--muted)">${esc(brief)}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="4" style="padding:20px;text-align:center;color:var(--muted)">No orders prepared on this day</td></tr>`;

  document.getElementById('im-orders-body').innerHTML = `
    <div class="table-wrap"><table style="width:100%">
      <thead><tr><th style="width:110px">Code</th><th>Customer</th><th style="width:100px">Ship</th><th>Products</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  document.getElementById('im-orders-count').textContent = `${list.length} prepared`;

  // Aggregate — sum qty per code across every order this day.
  const agg = new Map();
  for (const o of list) {
    for (const p of (Array.isArray(o.products) ? o.products : [])) {
      // Expand bundles → components: Elashry's invoice lists the real products,
      // so the batch totals must be at the component level, not the bundle.
      for (const it of expandBundleLine(p)) {
        const code = it.code;
        if (!code || code === '(no code)') continue;
        const cur = agg.get(code) || { code, name: it.name || byCode.get(code)?.name || '', qty: 0 };
        cur.qty += it.qty;
        if (!cur.name && it.name) cur.name = it.name;
        agg.set(code, cur);
      }
    }
  }
  // Manual adjustments — for orders whose products were split across two
  // supplier invoices (a product picked yesterday but the order not fully
  // prepared until today). Positive qty adds, negative subtracts.
  const adj = _im.adjustments?.[_im.selectedDate] || [];
  for (const a of adj) {
    const code = String(a.code || '').toUpperCase();
    if (!code) continue;
    const q = parseInt(a.qty || 0) || 0;
    if (!q) continue;
    const name = a.name || byCode.get(code)?.name || '';
    const cur = agg.get(code) || { code, name, qty: 0, adjusted: true };
    cur.qty += q;
    if (!cur.name && name) cur.name = name;
    cur.adjusted = true;
    if (cur.qty <= 0) agg.delete(code);
    else agg.set(code, cur);
  }
  _im.aggregated = Array.from(agg.values()).sort((a, b) => b.qty - a.qty);
  // Render the adjustments list.
  const adjEl = document.getElementById('im-adjustments-list');
  if (adjEl) {
    adjEl.innerHTML = adj.length ? adj.map((a, i) => {
      const orderChip = a.order_code
        ? `<span class="badge b-orange" style="font-size:10px">↔ ${esc(a.order_code)}</span>`
        : '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--line);flex-wrap:wrap">
        <span style="font-family:var(--f-mono,monospace);font-size:12px;min-width:110px">${esc(a.code)}</span>
        <b style="font-family:var(--f-mono,monospace);color:${a.qty >= 0 ? '#16a34a' : '#dc2626'};min-width:50px;text-align:center">${a.qty >= 0 ? '+' : ''}${a.qty}</b>
        ${orderChip}
        <span style="flex:1;font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">${esc(a.note || '')}</span>
        <button class="btn btn-ghost btn-xs" onclick="removeInvoiceAdjustment(${i})" title="Remove">✕</button>
      </div>`;
    }).join('') : '<div style="color:var(--muted);font-size:12px">No adjustments — the totals below come straight from the prepared orders above.</div>';
  }
  const totalUnits = _im.aggregated.reduce((s, r) => s + r.qty, 0);
  document.getElementById('im-day-summary').textContent = `${list.length} prepared · ${_im.aggregated.length} SKUs · ${totalUnits} pieces`;
  document.getElementById('im-orders-totals').innerHTML = _im.aggregated.length
    ? _im.aggregated.map(r => `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line)">
        <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</span>
        <span style="flex:1;padding:0 10px;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name || '')}</span>
        <b style="font-family:var(--f-mono,monospace);color:#F26A21">× ${r.qty}</b></div>`).join('')
    : '<div style="color:var(--muted)">No products to aggregate.</div>';

  // Rebuild the comparison table if there's already a scanned invoice.
  if (Object.keys(_im.invoiceMap).length) renderInvoiceCompare();
  if (typeof renderBatchesBoard === 'function') renderBatchesBoard();
}

// Phase 2: the Batches board — every preparation day is a batch. Shows its
// order count, units and buy total, and whether it's been matched to a
// supplier invoice yet (pending batches are the ones still to reconcile
// against Elashry's invoice). Clicking a batch loads it below.
function renderBatchesBoard() {
  const host = document.getElementById('im-batches'); if (!host) return;
  const summary = document.getElementById('im-batches-summary');
  const dates = _im.dates || [];
  if (!dates.length) {
    host.innerHTML = '<div class="empty" style="padding:24px"><div class="empty-icon">🗂️</div>No prepared orders yet — once the picker prepares orders they form a batch for that day</div>';
    if (summary) summary.textContent = '';
    return;
  }
  const savedByDate = {};
  for (const r of (_im.saved || [])) {
    const d = String(r.prepared_date || '').slice(0, 10);
    if (d) (savedByDate[d] = savedByDate[d] || []).push(r);
  }
  const products = cache.products || [];
  const buyOf = finBuyCostOf;  // single source of truth
  let pending = 0;
  const rows = dates.map(d => {
    const list = _im.ordersByDate[d] || [];
    const units = list.reduce((s, o) => s + (o.products || []).reduce((a, p) => a + expandBundleLine(p).reduce((x, it) => x + it.qty, 0), 0), 0);
    const buyTotal = list.reduce((s, o) => s + buyOf(o), 0);
    const saved = savedByDate[d] || [];
    const matched = saved.length > 0;
    if (!matched) pending++;
    const serials = saved.map(s => s.invoice_serial ? '#' + esc(s.invoice_serial) : (s.name ? esc(s.name) : 'saved')).join(', ');
    const statusBadge = matched
      ? `<span class="badge b-success">✅ Matched${serials ? ' · ' + serials : ''}</span>`
      : '<span class="badge b-warning">⚠️ Not matched yet</span>';
    const isSel = d === _im.selectedDate;
    return `<div onclick="selectBatch('${d}')" style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--line);cursor:pointer;${isSel ? 'background:#fff7ed' : ''}">
      <span style="font-family:var(--f-mono,monospace);font-weight:800;min-width:100px">${esc(d)}</span>
      <span style="font-size:12px;color:var(--muted);min-width:140px">${list.length} orders · ${units} pcs</span>
      <span style="font-size:12px;min-width:120px">Buy: <b>EGP ${fmt(buyTotal)}</b></span>
      <span style="margin-inline-start:auto">${statusBadge}</span>
      <button class="btn ${matched ? 'btn-ghost' : 'btn-primary'} btn-xs" onclick="event.stopPropagation();selectBatch('${d}')">${matched ? 'View' : 'Match now'}</button>
    </div>`;
  }).join('');
  host.innerHTML = rows;
  if (summary) summary.textContent = `${dates.length} batch${dates.length === 1 ? '' : 'es'} · ${pending} pending match`;
}
window.renderBatchesBoard = renderBatchesBoard;

// Load a batch (prep day) into the match area below.
function selectBatch(d) {
  const sel = document.getElementById('im-date-select');
  if (sel) sel.value = d;
  _im.selectedDate = d;
  renderInvoiceMatch();
  document.getElementById('im-two-cols')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.selectBatch = selectBatch;

function addInvoiceAdjustment() {
  if (!_im.selectedDate) { showToast('Pick a date first'); return; }
  const codeRaw = prompt('Product code (as it appears on the invoice, e.g. TMT516003):');
  if (!codeRaw) return;
  const qtyRaw = prompt('Qty change — positive to ADD to today\'s totals, negative to SUBTRACT (e.g. +2 or -1):');
  const qty = parseInt(qtyRaw);
  if (!qty) { showToast('Invalid qty — nothing added'); return; }
  const orderCodeRaw = prompt('Customer order code this ties to (optional, e.g. ORD-052KY). Leaving this empty just adjusts the totals without linking to a specific order.');
  const orderCode = (orderCodeRaw || '').trim().toUpperCase();
  const note = prompt('Note (optional, e.g. "2A battery from returned stock, originally on this invoice"):') || '';
  const code = codeRaw.trim().toUpperCase();
  const products = cache.products || [];
  const match = products.find(p => String(p.code || '').toUpperCase() === code);
  const name = match?.name || '';
  // Validate the order code if provided — warn on typo but keep the value.
  if (orderCode) {
    const found = (cache.orders || []).some(o => String(o.code || '').toUpperCase() === orderCode);
    if (!found) showToast(`No order matches "${orderCode}" — saving the link anyway.`);
  }
  _im.adjustments = _im.adjustments || {};
  const arr = (_im.adjustments[_im.selectedDate] = _im.adjustments[_im.selectedDate] || []);
  arr.push({ code, qty, note, name, order_code: orderCode });
  _imSaveAdjustments();
  renderInvoiceMatch();
  showToast(`Adjustment recorded${orderCode ? ' · linked to ' + orderCode : ''}`);
}

function removeInvoiceAdjustment(idx) {
  const arr = _im.adjustments?.[_im.selectedDate];
  if (!arr || idx < 0 || idx >= arr.length) return;
  arr.splice(idx, 1);
  if (!arr.length) delete _im.adjustments[_im.selectedDate];
  _imSaveAdjustments();
  renderInvoiceMatch();
}

function onInvoiceFileChosen(e) {
  const f = e.target.files?.[0];
  if (!f) return;
  const ta = document.getElementById('im-invoice-text');
  const type = f.type || '';
  // Stash the raw file too so Save can archive the original alongside
  // the extracted text — the admin can re-download it later. Encoded
  // as base64 (data-URL prefix included) so it round-trips through
  // JSON/jsonb without escape issues.
  const reader = new FileReader();
  reader.onload = () => {
    _im.pendingFile = {
      name: f.name || 'invoice',
      type: type || 'application/octet-stream',
      data_url: reader.result || '',
      size: f.size || 0,
    };
  };
  reader.readAsDataURL(f);
  if (type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    extractPdfText(f).then(txt => {
      if (txt && txt.trim()) { ta.value = txt; showToast('Loaded PDF text · press Scan'); }
      else showToast('PDF has no embedded text — copy the invoice text and paste it here.');
    }).catch(err => showToast('PDF read failed: ' + err.message));
  } else if (type.startsWith('text/') || /\.txt$/i.test(f.name)) {
    f.text().then(t => { ta.value = t; showToast('Loaded · press Scan'); });
  } else if (type.startsWith('image/')) {
    showToast('Image loaded — OCR not wired yet, paste text manually. Original will still be saved for download.');
  } else {
    showToast('File loaded — paste the extracted text manually. Original will still be saved for download.');
  }
}

async function extractPdfText(file) {
  // Use pdf.js if it's already on the page (jspdf doesn't parse — it writes).
  // Fall back to a raw byte scan for text objects if pdf.js isn't loaded.
  if (typeof pdfjsLib !== 'undefined') {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      out.push(content.items.map(x => x.str).join(' '));
    }
    return out.join('\n');
  }
  // Naive fallback — pull ASCII/UTF-8 runs from between "BT ... ET" markers.
  const buf = new Uint8Array(await file.arrayBuffer());
  let s = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  const chunks = [];
  const re = /\(([^)]+)\)\s*Tj/g;
  let m; while ((m = re.exec(s))) chunks.push(m[1]);
  return chunks.join(' ');
}

// Pure Elashry-invoice parser: raw text + the codes to look for → { invoiceMap
// (code→qty), priceMap (code→{list,total,qty}), serial }. No DOM / no _im, so
// both the purchase (prep-batch) match and the return-invoice flow reuse it.
function parseElashryInvoice(raw, codes) {
  const invoiceMap = {}, priceMap = {};
  let serial = null;
  if (!raw || !Array.isArray(codes) || !codes.length) return { invoiceMap, priceMap, serial };

  // 1. Normalise Arabic-Indic digits (٠-٩) to Latin so we can regex numbers.
  const arNumMap = { '٠':'0','١':'1','٢':'2','٣':'3','٤':'4','٥':'5','٦':'6','٧':'7','٨':'8','٩':'9' };
  const norm = raw.replace(/[٠-٩]/g, d => arNumMap[d] || d);
  const upper = norm.toUpperCase();

  // 2. Elashry's invoice PDF has Latin codes inside RTL Arabic text, so
  //    pdf.js extracts Latin codes embedded in RTL Arabic text with their
  //    letter/digit RUNS reversed as whole segments — not just letters-
  //    then-digits swapped. "TMT516003" (2 runs) comes out as "516003TMT",
  //    but "TACIM72PH265" (4 runs: TACIM, 72, PH, 265) comes out as
  //    "265PH72TACIM" (reversed run order). The variant builder below
  //    reverses the run array for every code so both orientations resolve
  //    back to the canonical code.
  //
  //    Also handles combo SKUs with "+" by splitting on it, adding each
  //    half's variants, and adding the parts-reversed combo form (e.g.
  //    "TG1091366+TG10911576" also as "TG10911576+TG1091366").
  const reverseRuns = (s) => {
    const runs = s.match(/[A-Za-z]+|\d+/g);
    return runs ? runs.reverse().join('') : s;
  };
  const addVariants = (map, upperCode, canonical) => {
    map.set(upperCode, canonical);
    const rev = reverseRuns(upperCode);
    if (rev && rev !== upperCode) map.set(rev, canonical);
  };
  const variants = new Map();  // upperVariant → canonicalCode
  for (const code of codes) {
    const upper = code.toUpperCase();
    addVariants(variants, upper, code);
    if (code.includes('+')) {
      const parts = code.split('+').map(s => s.trim()).filter(Boolean);
      for (const part of parts) addVariants(variants, part.toUpperCase(), code);
      // Combo form with parts reversed (sometimes the invoice lists the
      // halves in the other order).
      if (parts.length > 1) {
        addVariants(variants, parts.slice().reverse().join('+').toUpperCase(), code);
      }
    }
  }

  // Elashry's stable item codes (كود الصنف) → canonical T-code, for the rows
  // where the embedded T-code is garbled on the invoice. Short numeric codes,
  // matched with digit boundaries and only as a fallback (below), so they never
  // get picked out of the middle of a price.
  const prodByCode = new Map((cache.products || []).map(p => [String(p.code || '').toUpperCase(), p]));
  const elashryVariants = new Map();
  for (const code of codes) {
    const prod = prodByCode.get(code.toUpperCase());
    const ec = prod && prod.elashry_code ? String(prod.elashry_code).toUpperCase().trim() : '';
    if (ec) elashryVariants.set(ec, code);
  }

  // 2.5. Pull the invoice serial number ("مسلسل اذن البيع") out of the
  //      header. pdf.js often extracts the label and its number separated
  //      by whitespace or newlines; the number is the first digit run
  //      that follows the Arabic label (with/without hamza variations).
  //      User can override via the input afterwards.
  try {
    const serialMatch = norm.match(/مسلسل\s*(?:إ|أ|ا)?ذ[نهة]?\s*ا?ل?بيع[^0-9]{0,40}(\d{3,})/)
      || norm.match(/(?:إ|أ|ا)?ذن\s*بيع[^0-9]{0,40}(\d{3,})/);
    if (serialMatch) serial = serialMatch[1];
  } catch {}

  // 3. Split the invoice into "row blocks". Elashry invoices have a
  //    checkbox character "ü" at the start of every row. If pdf.js
  //    extracts them, one block per row is the cleanest cut. If ü isn't
  //    present (rare), fall back to slicing ±150 chars around each code
  //    occurrence and treating each slice as a block.
  let blocks = [];
  const uCount = (norm.match(/ü/gi) || []).length;
  if (uCount >= 2) {
    blocks = norm.split(/ü/i).slice(1);
  } else {
    const positions = [];
    for (const v of variants.keys()) {
      let idx = upper.indexOf(v);
      while (idx !== -1) { positions.push(idx); idx = upper.indexOf(v, idx + 1); }
    }
    positions.sort((a, b) => a - b);
    for (const pos of positions) {
      blocks.push(norm.slice(Math.max(0, pos - 150), Math.min(norm.length, pos + 200)));
    }
  }

  // 4. Per block: find the code (longest variant match wins so a bundle
  //    SKU like "TCKLI202598" isn't confused for "TCKLI20595"). Then
  //    pick the quantity via, in order:
  //       a) "N.NN عدد" pattern if present in the block
  //       b) smallest "N.00" value where N ∈ [1, 99] and N ≠ 3
  //          (3.00 is always the discount rate in Elashry invoices)
  //       c) if every N.00 in the block equals 3, use 3 (real qty=3)
  //    A block that already claimed a code doesn't claim another.
  for (const block of blocks) {
    const blockUpper = block.toUpperCase();
    let matchedCode = null, longest = 0;
    for (const [variant, canonical] of variants) {
      if (blockUpper.includes(variant) && variant.length > longest) {
        longest = variant.length;
        matchedCode = canonical;
      }
    }
    // Fallback: the T-code was garbled on this row — match by Elashry's stable
    // item code instead, bounded by non-digits so it isn't pulled from a price.
    if (!matchedCode && elashryVariants.size) {
      for (const [ec, canonical] of elashryVariants) {
        if (invoiceMap[canonical]) continue;
        const esc2 = ec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp('(?<![0-9])' + esc2 + '(?![0-9])').test(blockUpper)) { matchedCode = canonical; break; }
      }
    }
    if (!matchedCode) continue;
    if (invoiceMap[matchedCode]) continue;

    // Pull every price-shaped number in the block (any digit count,
    // optional thousands commas, up to 3 decimals). Keep duplicates so a
    // "830 830" no-discount pair can be spotted for special rows like WAAC.
    const priceRe = /\b(\d+(?:,\d{3})*(?:\.\d{1,3})?)\b/g;
    const prices = [];
    let pm;
    while ((pm = priceRe.exec(block))) {
      const num = parseFloat(pm[1].replace(/,/g, ''));
      // Below 5 → tax %, disc %, small counters. Above 100k → item codes,
      // SKU-embedded digits.
      if (num > 5 && num < 100000) prices.push(num);
    }
    const uniq = Array.from(new Set(prices));

    let qty = null, listPrice = null, invoiceTotal = null;

    // PRIMARY: mathematical pair triangulation.
    //   total ≈ list × qty × 0.97 where qty is an integer 1..30.
    // For each ordered pair (a, b) test whether q = round(b / (a×0.97))
    // reproduces b within 0.5%. Column reorder in the PDF extract
    // doesn't matter — the math is the same.
    const validPairs = [];
    for (const a of uniq) {
      for (const b of uniq) {
        if (a === b) continue;
        const q97 = Math.round(b / (a * 0.97));
        if (q97 >= 1 && q97 <= 30) {
          const err = Math.abs(b - a * q97 * 0.97) / b;
          if (err < 0.005) validPairs.push({ list: a, total: b, qty: q97 });
        }
      }
    }
    if (validPairs.length) {
      // Prefer largest list, tie-break smallest qty. Row numbers, item
      // codes, package sizes can accidentally form a valid pair with the
      // total at a wild qty like 40/50 — the true list price is almost
      // always the largest of the valid list-side candidates.
      validPairs.sort((x, y) => y.list - x.list || x.qty - y.qty);
      const best = validPairs[0];
      qty = best.qty;
      listPrice = best.list;
      invoiceTotal = best.total;
    } else {
      // NO-DISCOUNT CASE: some rows carry a 0% discount (e.g. WAAC row
      // where list == total). Look for a value that appears twice in
      // the prices array — that's the (list, total) pair with qty=1.
      const counts = {};
      for (const p of prices) counts[p] = (counts[p] || 0) + 1;
      const doubled = Object.keys(counts).map(Number)
        .filter(p => counts[p] >= 2 && p > 10 && p < 100000)
        .sort((a, b) => b - a);
      if (doubled.length) {
        qty = 1;
        listPrice = doubled[0];
        invoiceTotal = doubled[0];
      }
    }

    // FALLBACK 1: "N.NN عدد" anchor if the price math didn't converge.
    if (qty == null) {
      const unitMatch = block.match(/(\d+(?:\.\d+)?)\s*عدد/);
      if (unitMatch) {
        const q = Math.round(parseFloat(unitMatch[1]));
        if (q > 0 && q < 100) qty = q;
      }
    }
    // FALLBACK 2: smallest "N.00" (excluding the fixed 3% discount).
    if (qty == null) {
      const nums = [...block.matchAll(/\b(\d{1,2})\.00\b/g)]
        .map(n => parseInt(n[1]))
        .filter(n => n > 0 && n < 100);
      const nonThree = nums.filter(n => n !== 3);
      if (nonThree.length) qty = Math.min(...nonThree);
      else if (nums.length) qty = 3;
    }

    if (qty != null) invoiceMap[matchedCode] = qty;
    if (listPrice != null) priceMap[matchedCode] = { list: listPrice, total: invoiceTotal, qty };
  }
  return { invoiceMap, priceMap, serial };
}

// Thin wrapper: parse the pasted purchase invoice for the selected prep-day
// batch, then render the totals + comparison card.
function scanInvoice() {
  const raw = (document.getElementById('im-invoice-text')?.value || '').trim();
  if (!raw) { showToast('Paste the invoice text first'); return; }
  const codes = (_im.aggregated || []).map(r => r.code);
  if (!codes.length) { showToast('No products on this day to match against'); return; }
  const parsed = parseElashryInvoice(raw, codes);
  _im.invoiceMap = parsed.invoiceMap;
  _im.priceMap = parsed.priceMap;
  if (parsed.serial && (!_im.invoiceSerial || !document.getElementById('im-invoice-serial')?.dataset.manual)) {
    _im.invoiceSerial = parsed.serial;
    const el = document.getElementById('im-invoice-serial'); if (el) el.value = parsed.serial;
  }

  // 5. Render right-hand totals + comparison card.
  const invoiceTotals = document.getElementById('im-invoice-totals');
  const rows = codes.map(c => {
    const v = _im.invoiceMap[c] || 0;
    if (!v) return `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line);opacity:.6">
      <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(c)}</span>
      <span style="font-size:12px;color:var(--muted)">not found</span>
      <b>—</b></div>`;
    return `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line)">
      <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(c)}</span>
      <span style="font-size:12px;color:var(--muted);flex:1;padding:0 10px">detected</span>
      <b style="font-family:var(--f-mono,monospace);color:#16a34a">× ${v}</b></div>`;
  }).join('');
  invoiceTotals.innerHTML = rows;

  renderInvoiceCompare();
  const matchedCount = codes.filter(c => _im.invoiceMap[c]).length;
  showToast(`Scanned · ${matchedCount}/${codes.length} codes matched`);
}

function onInvoiceSerialInput(e) {
  const v = String(e.target.value || '').trim();
  _im.invoiceSerial = v;
  // Flag so the next scan doesn't overwrite what the admin typed manually.
  if (v) e.target.dataset.manual = '1'; else delete e.target.dataset.manual;
}

// Edit the detected quantity for one SKU before saving — lets the admin
// correct any mis-parsed row. Also updates priceMap.qty so the invoice
// total/price-check stays consistent with the new quantity.
function editInvoiceQty(code, raw) {
  const n = parseInt(String(raw || '').replace(/\D/g, ''), 10);
  if (!Number.isFinite(n) || n < 0) return;
  _im.invoiceMap = _im.invoiceMap || {};
  _im.priceMap = _im.priceMap || {};
  if (n === 0) {
    delete _im.invoiceMap[code];
    if (_im.priceMap[code]) _im.priceMap[code].qty = 0;
  } else {
    _im.invoiceMap[code] = n;
    if (_im.priceMap[code]) {
      _im.priceMap[code].qty = n;
      if (_im.priceMap[code].list) {
        _im.priceMap[code].total = Math.round(_im.priceMap[code].list * n * 0.97 * 100) / 100;
      }
    }
  }
  renderInvoiceCompare();
}

// Edit the invoice per-unit price (what Elashry charged after the fixed
// 3% discount — i.e. list × 0.97). Stored back as list = unit / 0.97 so
// the saved record and the propagate-to-orders step both stay consistent.
function editInvoiceUnitPrice(code, raw) {
  const v = parseFloat(String(raw || '').replace(/,/g, ''));
  if (!Number.isFinite(v) || v <= 0) return;
  const list = v / 0.97;
  _im.priceMap = _im.priceMap || {};
  const qty = (_im.priceMap[code]?.qty) || _im.invoiceMap?.[code] || 1;
  _im.priceMap[code] = { list, total: Math.round(list * qty * 0.97 * 100) / 100, qty };
  renderInvoiceCompare();
}

function renderPriceCompare() {
  const card = document.getElementById('im-price-card');
  const body = document.getElementById('im-price-tbody');
  const summary = document.getElementById('im-price-summary');
  if (!card || !body) return;
  const products = cache.products || [];
  const byCode = new Map(products.map(p => [String(p.code || '').toUpperCase(), p]));
  const priceMap = _im.priceMap || {};
  const fmt = n => (Number(n) || 0).toLocaleString('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Derive per-unit price the way the admin actually pays it:
  //   invoice_per_unit = سعر القائمة × 0.97  (list minus the 3% supplier
  //                                            discount)
  //                    = الإجمالي ÷ qty       (same value, from the total
  //                                            column that already has -3%)
  // System buy_price is stored as this discounted per-unit price, so
  // Δ = invoice_per_unit − system_buy is near zero when the two agree.
  const derivePerUnit = (list, total, qty) => {
    if (list > 0) return list * 0.97;
    if (qty > 0 && total > 0) return total / qty;
    return 0;
  };

  const readonly = !!_im.viewingSaved;
  const rows = (_im.aggregated || []).map(r => {
    const sysProd = byCode.get(String(r.code || '').toUpperCase());
    const sysBuy = parseFloat(sysProd?.buy_price || 0) || 0;
    const inv = priceMap[r.code];
    const qty = r.qty || 0;
    const codeAttr = esc(r.code).replace(/'/g, "\\'");
    const unitInput = (value) => readonly
      ? `<span style="font-family:var(--f-mono,monospace);font-weight:700;color:#0891b2">${value === '' ? '—' : fmt(value)}</span>`
      : `<input type="number" min="0" step="0.01" value="${value === '' ? '' : (Math.round(value * 100) / 100)}" onchange="editInvoiceUnitPrice('${codeAttr}', this.value)" placeholder="—" style="width:100px;padding:4px 6px;border:1.5px solid var(--line);border-radius:6px;font-family:var(--f-mono,monospace);font-size:13px;text-align:center;background:var(--bg);color:#0891b2;font-weight:700">`;
    if (!inv) {
      return `<tr>
        <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</td>
        <td style="font-size:12px;color:var(--muted)">${esc(r.name || '')}</td>
        <td style="text-align:center;font-family:var(--f-mono,monospace)">${qty}</td>
        <td style="text-align:center;font-family:var(--f-mono,monospace)">${sysBuy ? fmt(sysBuy) : '—'}</td>
        <td style="text-align:center">${unitInput('')}</td>
        <td style="text-align:center;color:var(--muted)">—</td>
        <td style="text-align:center;color:var(--muted)">—</td>
        <td><span class="badge b-danger">no invoice price</span></td>
      </tr>`;
    }
    const invPerUnit = derivePerUnit(inv.list, inv.total, qty);
    const delta = invPerUnit - sysBuy;
    const pct = sysBuy > 0 ? delta / sysBuy : 0;
    const tolerant = sysBuy > 0 && (Math.abs(delta) < 1 || Math.abs(pct) < 0.005);
    const cls = tolerant ? 'b-success' : (delta > 0 ? 'b-warning' : 'b-danger');
    const label = !sysBuy ? 'no system price' : tolerant ? '✓ match' : (delta > 0 ? `+${fmt(delta)} EGP/unit` : `${fmt(delta)} EGP/unit`);
    return `<tr>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</td>
      <td style="font-size:12px;color:var(--muted)">${esc(r.name || '')}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace)">${qty}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace)">${sysBuy ? fmt(sysBuy) : '—'}</td>
      <td style="text-align:center">${unitInput(invPerUnit)}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700;color:${tolerant ? '#16a34a' : (delta > 0 ? '#F26A21' : '#dc2626')}">${sysBuy ? (delta > 0 ? '+' + fmt(delta) : fmt(delta)) : '—'}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace);color:#F26A21">${fmt(inv.total)}</td>
      <td><span class="badge ${cls}">${label}</span></td>
    </tr>`;
  }).join('');
  body.innerHTML = rows || '<tr><td colspan="8" style="padding:20px;text-align:center;color:var(--muted)">Nothing to compare</td></tr>';
  const totalInvoice = (_im.aggregated || []).reduce((s, r) => s + (priceMap[r.code]?.total || 0), 0);
  const totalSystem = (_im.aggregated || []).reduce((s, r) => {
    const sb = parseFloat(byCode.get(String(r.code || '').toUpperCase())?.buy_price || 0) || 0;
    return s + sb * r.qty;
  }, 0);
  summary.textContent = `Invoice ${fmt(totalInvoice)} EGP · System (buy × qty) ${fmt(totalSystem)} EGP · Δ ${fmt(totalInvoice - totalSystem)} EGP`;
  card.style.display = '';
}

function renderInvoiceCompare() {
  const card = document.getElementById('im-compare-card');
  const body = document.getElementById('im-compare-tbody');
  const summary = document.getElementById('im-compare-summary');
  if (!card || !body) return;
  const readonly = !!_im.viewingSaved;
  const rows = (_im.aggregated || []).map(r => {
    const inv = _im.invoiceMap[r.code] || 0;
    const delta = inv - r.qty;
    const cls = inv === 0 ? 'b-danger' : delta === 0 ? 'b-success' : 'b-warning';
    const label = inv === 0 ? 'missing' : delta === 0 ? '✓ match' : delta > 0 ? `+${delta} extra` : `${delta} short`;
    const codeAttr = esc(r.code).replace(/'/g, "\\'");
    const invCell = readonly
      ? `<span style="font-family:var(--f-mono,monospace)">${inv || '—'}</span>`
      : `<input type="number" min="0" step="1" value="${inv || ''}" onchange="editInvoiceQty('${codeAttr}', this.value)" style="width:68px;padding:4px 6px;border:1.5px solid var(--line);border-radius:6px;font-family:var(--f-mono,monospace);font-size:13px;text-align:center;background:var(--bg)">`;
    return `<tr>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</td>
      <td style="font-size:12px;color:var(--muted)">${esc(r.name || '')}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace)">${r.qty}</td>
      <td style="text-align:center">${invCell}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700;color:${delta === 0 ? '#16a34a' : delta > 0 ? '#F26A21' : '#dc2626'}">${inv === 0 ? '—' : delta > 0 ? '+' + delta : delta}</td>
      <td><span class="badge ${cls}">${label}</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" style="padding:20px;text-align:center;color:var(--muted)">Nothing to compare</td></tr>';
  body.innerHTML = rows;
  const total = (_im.aggregated || []).length;
  const matched = (_im.aggregated || []).filter(r => (_im.invoiceMap[r.code] || 0) === r.qty).length;
  const missing = (_im.aggregated || []).filter(r => !(_im.invoiceMap[r.code])).length;
  summary.textContent = `${matched}/${total} exact match · ${missing} missing`;
  card.style.display = '';
  renderPriceCompare();
}

function clearInvoiceScan() {
  document.getElementById('im-invoice-text').value = '';
  document.getElementById('im-invoice-file').value = '';
  const serialEl = document.getElementById('im-invoice-serial');
  if (serialEl) { serialEl.value = ''; delete serialEl.dataset.manual; serialEl.readOnly = false; }
  _im.invoiceMap = {};
  _im.priceMap = {};
  _im.pendingFile = null;
  _im.invoiceSerial = '';
  document.getElementById('im-invoice-totals').innerHTML = 'Hit <b>Scan</b> after pasting the invoice.';
  document.getElementById('im-compare-card').style.display = 'none';
  const pc = document.getElementById('im-price-card');
  if (pc) pc.style.display = 'none';
}

// ─── Save / retrieve past matches ────────────────────────────────────────
// Persists the full snapshot (orders + invoice text + parsed totals) to a
// Supabase table so the admin can look up any past reconciliation later.
async function saveInvoiceMatch() {
  if (_im.viewingSaved) { showToast('Already viewing a saved match'); return; }
  const list = _im.ordersByDate?.[_im.selectedDate] || [];
  if (!list.length) { showToast('No orders on this day to save'); return; }
  const text = (document.getElementById('im-invoice-text')?.value || '').trim();
  if (!text) { showToast('Paste and scan the invoice first'); return; }
  if (!_im.invoiceMap || !Object.keys(_im.invoiceMap).length) {
    if (!confirm('No matches detected yet — save anyway?')) return;
  }
  // Pull the latest serial value from the input before stashing — covers
  // the case where the admin typed/pasted it after a scan without blurring.
  const serialEl = document.getElementById('im-invoice-serial');
  if (serialEl) _im.invoiceSerial = String(serialEl.value || '').trim();
  const serialHint = _im.invoiceSerial ? ` (#${_im.invoiceSerial})` : '';
  const defaultName = `Elashry — ${_im.selectedDate}${serialHint}`;
  const name = (prompt('Save as (invoice name):', defaultName) || '').trim();
  if (!name) return;

  const record = {
    id: genId(),
    name,
    prepared_date: _im.selectedDate || null,
    orders_snapshot: list.map(o => ({
      id: o.id,
      code: o.code,
      customer_name: o.customer_name,
      ship_code: o.ship_code,
      phone: o.phone,
      city: o.city,
      products: o.products,
      picker_prepared_at: o.picker_prepared_at,
      total: o.total,
    })),
    invoice_text: text,
    invoice_map: _im.invoiceMap,
    price_map: _im.priceMap,
    aggregated: _im.aggregated,
    adjustments: _im.adjustments?.[_im.selectedDate] || [],
    original_file: _im.pendingFile || null,
    invoice_serial: _im.invoiceSerial || null,
    created_at: new Date().toISOString(),
  };

  try {
    // Retry loop — if the table is missing an optional column (e.g. a
    // new one added by a later feature), strip it and try again so the
    // rest of the record still saves. Reports what got skipped.
    let cur = { ...record };
    const missing = [];
    let saved = false;
    for (let i = 0; i < 4; i++) {
      try { await dbInsert('supplier_invoices', cur); saved = true; break; }
      catch (e) {
        const msg = String(e.message || '');
        // PostgREST: "Could not find the 'x' column of 'supplier_invoices' in
        // the schema cache"; Postgres: 'column "x" of relation … does not exist'.
        const m = /'(\w+)' column/i.exec(msg) || /column ["'](\w+)["']/i.exec(msg);
        const col = m && Object.prototype.hasOwnProperty.call(cur, m[1]) ? m[1] : null;
        if (!col) throw e;
        missing.push(col);
        delete cur[col];
      }
    }
    if (!saved) throw new Error('supplier_invoices insert failed after stripping columns');
    if (missing.length) {
      const alters = missing.map(c => `ALTER TABLE supplier_invoices ADD COLUMN ${c} jsonb;`).join(' ');
      showToast('Saved (run: ' + alters + ')');
    } else {
      showToast('Saved ✓');
    }
    (_im.saved = _im.saved || []).unshift(record);
    renderSavedInvoices();
    logAudit('invoice.save', {
      entity: 'supplier_invoices', entity_id: record.invoice_serial || record.id,
      summary: `Saved Elashry invoice "${record.name}"${record.invoice_serial ? ' · #' + record.invoice_serial : ''} (${(record.aggregated || []).length} SKUs) — buy prices applied to linked orders`,
      new_value: { name: record.name, serial: record.invoice_serial || null, prepared_date: record.prepared_date, skus: (record.aggregated || []).length },
    });

    // ── Apply this invoice's per-unit prices to every linked order ──
    // Treats the saved invoice as authoritative: for every product line
    // in every linked order whose code matches an invoice SKU, overwrite
    // buy_price to list × 0.97 (what the admin actually paid Elashry
    // after the 3% discount) and stamp supplier_invoice_id for an audit
    // trail. "Linked" = (a) orders in the day's aggregation and (b)
    // orders referenced by an adjustment's order_code.
    try {
      const priceMap = _im.priceMap || {};
      if (Object.keys(priceMap).length) {
        const naturalOrders = list;
        const adjOrderCodes = new Set(
          (_im.adjustments?.[_im.selectedDate] || [])
            .map(a => String(a.order_code || '').toUpperCase().trim())
            .filter(Boolean)
        );
        const manualOrders = (cache.orders || []).filter(o =>
          adjOrderCodes.has(String(o.code || '').toUpperCase())
        );
        const linkedOrders = [...naturalOrders];
        for (const o of manualOrders) {
          if (!linkedOrders.some(x => x.id === o.id)) linkedOrders.push(o);
        }
        let ordersUpdated = 0, linesUpdated = 0;
        for (const o of linkedOrders) {
          const items = Array.isArray(o.products) ? o.products : [];
          let changed = false;
          const patched = items.map(p => {
            const codeU = String(p.code || '').toUpperCase();
            const info = priceMap[codeU] || priceMap[p.code];
            if (!info || !info.list) return p;
            const newBuy = Math.round(info.list * 0.97 * 100) / 100;
            const oldBuy = parseFloat(p.buy_price || 0) || 0;
            if (Math.abs(newBuy - oldBuy) < 0.01 && p.supplier_invoice_id === record.id) return p;
            changed = true;
            linesUpdated++;
            return { ...p, buy_price: newBuy, supplier_invoice_id: record.id };
          });
          if (!changed) continue;
          try {
            await dbUpdate('orders', o.id, { products: patched });
            const idx = cache.orders.findIndex(x => x.id === o.id);
            if (idx >= 0) cache.orders[idx].products = patched;
            ordersUpdated++;
          } catch (e) {
            console.warn('order buy_price update failed for', o.code, e.message);
          }
        }
        if (linesUpdated) {
          showToast(`Buy prices updated: ${linesUpdated} line${linesUpdated === 1 ? '' : 's'} across ${ordersUpdated} order${ordersUpdated === 1 ? '' : 's'} ✓`);
        }
      }
    } catch (e) {
      console.warn('apply invoice prices failed:', e && e.message);
    }
  } catch (e) {
    const msg = String(e.message || '');
    if (/relation .*supplier_invoices.* does not exist|table .*supplier_invoices.* in the schema cache/i.test(msg)) {
      showToast('Create table first (see the note below the save button).');
      alert(`Run this once in Supabase SQL editor:\n\nCREATE TABLE IF NOT EXISTS supplier_invoices (\n  id text PRIMARY KEY,\n  name text NOT NULL,\n  prepared_date date,\n  orders_snapshot jsonb,\n  invoice_text text,\n  invoice_map jsonb,\n  price_map jsonb,\n  aggregated jsonb,\n  adjustments jsonb,\n  original_file jsonb,\n  invoice_serial text,\n  created_at timestamptz DEFAULT now()\n);\n-- If you already created the table earlier without one of these columns:\nALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS original_file jsonb;\nALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS price_map jsonb;\nALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS adjustments jsonb;\nALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS invoice_serial text;\n\nALTER TABLE supplier_invoices ENABLE ROW LEVEL SECURITY;\nCREATE POLICY "admin full access" ON supplier_invoices FOR ALL TO authenticated USING (true) WITH CHECK (true);`);
    } else {
      showToast('Save failed: ' + msg);
    }
  }
}

async function loadSavedInvoices() {
  const tbody = document.getElementById('im-saved-tbody');
  if (!tbody) return;
  try {
    const rows = await dbFetch('supplier_invoices', { order: 'created_at.desc' });
    _im.saved = Array.isArray(rows) ? rows : [];
  } catch (e) {
    _im.saved = [];
    // Table probably missing — show a hint row rather than a scary error.
    if (/relation|does not exist|schema cache|supplier_invoices/i.test(String(e.message || ''))) {
      tbody.innerHTML = '<tr><td colspan="7" style="padding:20px;text-align:center;color:var(--muted)">Table not created yet — hit 💾 Save once to see the SQL you need.</td></tr>';
      if (typeof renderBatchesBoard === 'function') renderBatchesBoard();
      return;
    }
  }
  renderSavedInvoices();
  if (typeof renderBatchesBoard === 'function') renderBatchesBoard();
}

function renderSavedInvoices() {
  const tbody = document.getElementById('im-saved-tbody');
  if (!tbody) return;
  const q = (document.getElementById('im-saved-search')?.value || '').trim().toLowerCase();
  const filtered = (_im.saved || []).filter(r => {
    if (!q) return true;
    return (r.name || '').toLowerCase().includes(q)
      || String(r.prepared_date || '').includes(q)
      || String(r.created_at || '').includes(q);
  });
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="padding:20px;text-align:center;color:var(--muted)">${q ? 'No matches for "' + esc(q) + '"' : 'No saved invoices yet — scan a match then hit 💾 Save.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered.map(r => {
    const skus = (r.aggregated || []).length;
    let orderedTotal = 0, invoiceTotal = 0, mismatches = 0;
    for (const row of (r.aggregated || [])) {
      orderedTotal += row.qty || 0;
      const inv = (r.invoice_map || {})[row.code] || 0;
      invoiceTotal += inv;
      if (inv !== row.qty) mismatches++;
    }
    const savedAt = String(r.created_at || '').slice(0, 16).replace('T', ' ');
    const dCls = mismatches === 0 ? 'b-success' : 'b-warning';
    const dLabel = mismatches === 0 ? '✓ all match' : `${mismatches} off`;
    return `<tr>
      <td><b>${esc(r.name)}</b></td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px;color:#92400e">${r.invoice_serial ? '#' + esc(r.invoice_serial) : '—'}</td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.prepared_date || '—')}</td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px;color:var(--muted)">${esc(savedAt)}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace)">${skus}</td>
      <td style="text-align:center"><span class="badge ${dCls}">${dLabel}</span></td>
      <td><div class="actions">
        <button class="btn btn-ghost btn-xs" onclick="openSavedInvoice('${r.id}')">Open</button>
        <button class="btn btn-danger btn-xs" onclick="deleteSavedInvoice('${r.id}')">Delete</button>
      </div></td>
    </tr>`;
  }).join('');
}

function openSavedInvoice(id) {
  const r = (_im.saved || []).find(x => x.id === id);
  if (!r) return;
  _im.viewingSaved = r;
  _im.aggregated = r.aggregated || [];
  _im.invoiceMap = r.invoice_map || {};
  _im.priceMap = r.price_map || {};
  _im.invoiceSerial = r.invoice_serial || '';
  const serialEl = document.getElementById('im-invoice-serial');
  if (serialEl) { serialEl.value = _im.invoiceSerial; serialEl.readOnly = true; }
  const serialBadge = document.getElementById('im-viewing-saved-serial');
  if (serialBadge) serialBadge.textContent = _im.invoiceSerial ? `· مسلسل ${_im.invoiceSerial}` : '';
  // Render the saved adjustments too — read-only when viewing a saved match.
  const savedAdj = Array.isArray(r.adjustments) ? r.adjustments : [];
  const adjEl = document.getElementById('im-adjustments-list');
  if (adjEl) {
    adjEl.innerHTML = savedAdj.length ? savedAdj.map(a => {
      const orderChip = a.order_code
        ? `<span class="badge b-orange" style="font-size:10px">↔ ${esc(a.order_code)}</span>`
        : '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--line);opacity:.9;flex-wrap:wrap">
        <span style="font-family:var(--f-mono,monospace);font-size:12px;min-width:110px">${esc(a.code)}</span>
        <b style="font-family:var(--f-mono,monospace);color:${a.qty >= 0 ? '#16a34a' : '#dc2626'};min-width:50px;text-align:center">${a.qty >= 0 ? '+' : ''}${a.qty}</b>
        ${orderChip}
        <span style="flex:1;font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">${esc(a.note || '')}</span>
      </div>`;
    }).join('') : '<div style="color:var(--muted);font-size:12px">No adjustments were saved with this match.</div>';
  }
  // Render the "linked orders" summary — every customer order tied to
  // this supplier invoice (either naturally, via the day's aggregation,
  // or manually, via an adjustment's order_code).
  const naturalLinks = (r.orders_snapshot || []).map(o => String(o.code || '').toUpperCase()).filter(Boolean);
  const manualLinks = savedAdj.map(a => String(a.order_code || '').toUpperCase()).filter(Boolean);
  const allLinks = Array.from(new Set([...naturalLinks, ...manualLinks]));
  const linkedEl = document.getElementById('im-linked-orders');
  if (linkedEl) {
    linkedEl.innerHTML = allLinks.length ? `<div style="display:flex;flex-wrap:wrap;gap:6px">
      ${allLinks.map(c => {
        const isManual = manualLinks.includes(c) && !naturalLinks.includes(c);
        return `<span class="badge ${isManual ? 'b-warning' : 'b-gray'}" style="font-size:11px">${esc(c)}${isManual ? ' · manual' : ''}</span>`;
      }).join('')}
    </div>` : '<div style="color:var(--muted);font-size:12px">No orders linked to this invoice.</div>';
  }
  // Repopulate the two columns from the snapshot rather than live data.
  const list = r.orders_snapshot || [];
  const rows = list.map(o => {
    const items = Array.isArray(o.products) ? o.products : [];
    const brief = items.map(p => `${p.name || p.code} ×${p.qty || 1}`).join(' · ');
    return `<tr>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(o.code || '')}</td>
      <td>${esc(o.customer_name || '—')}</td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px;color:var(--muted)">${esc(o.ship_code || '')}</td>
      <td style="font-size:12px;color:var(--muted)">${esc(brief)}</td>
    </tr>`;
  }).join('');
  document.getElementById('im-orders-body').innerHTML = `<div class="table-wrap"><table style="width:100%">
    <thead><tr><th style="width:110px">Code</th><th>Customer</th><th style="width:100px">Ship</th><th>Products</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  document.getElementById('im-orders-count').textContent = `${list.length} orders (saved)`;
  const totalUnits = (r.aggregated || []).reduce((s, x) => s + (x.qty || 0), 0);
  document.getElementById('im-day-summary').textContent = `${list.length} prepared · ${(r.aggregated || []).length} SKUs · ${totalUnits} pieces (saved)`;
  document.getElementById('im-orders-totals').innerHTML = (r.aggregated || []).map(x => `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line)">
    <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(x.code)}</span>
    <span style="flex:1;padding:0 10px;font-size:12px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.name || '')}</span>
    <b style="font-family:var(--f-mono,monospace);color:#F26A21">× ${x.qty}</b></div>`).join('');
  document.getElementById('im-invoice-text').value = r.invoice_text || '';
  const codes = (r.aggregated || []).map(x => x.code);
  document.getElementById('im-invoice-totals').innerHTML = codes.map(c => {
    const v = (r.invoice_map || {})[c] || 0;
    if (!v) return `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line);opacity:.6">
      <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(c)}</span>
      <span style="font-size:12px;color:var(--muted)">not found</span><b>—</b></div>`;
    return `<div style="display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line)">
      <span style="font-family:var(--f-mono,monospace);font-size:12px">${esc(c)}</span>
      <span style="font-size:12px;color:var(--muted);flex:1;padding:0 10px">detected</span>
      <b style="font-family:var(--f-mono,monospace);color:#16a34a">× ${v}</b></div>`;
  }).join('');
  renderInvoiceCompare();
  // Show the "viewing saved" banner. Download button only appears if the
  // record actually has the original file archived alongside.
  const banner = document.getElementById('im-viewing-saved');
  banner.style.display = 'flex';
  document.getElementById('im-viewing-saved-name').textContent = `${r.name} · ${r.prepared_date || ''}`;
  const dl = document.getElementById('im-download-original');
  const hasFile = !!(r.original_file && r.original_file.data_url);
  dl.style.display = hasFile ? '' : 'none';
  dl.textContent = hasFile ? `⬇ ${r.original_file.name || 'Download original'}` : '';
  const linkedCard = document.getElementById('im-linked-card');
  if (linkedCard) linkedCard.style.display = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function downloadSavedOriginal() {
  const r = _im.viewingSaved;
  if (!r || !r.original_file || !r.original_file.data_url) {
    showToast('No original file archived for this match');
    return;
  }
  // Rename the download using the invoice serial so returned-to-admin files
  // are self-labelled (e.g. "invoice-12345.pdf"). Falls back to the stored
  // filename when no serial is recorded.
  const origName = r.original_file.name || 'invoice';
  const ext = (origName.match(/\.[a-z0-9]+$/i) || [''])[0];
  const base = ext ? origName.slice(0, -ext.length) : origName;
  const fileName = r.invoice_serial
    ? `invoice-${String(r.invoice_serial).replace(/[^0-9A-Za-z_-]/g, '')}${ext || ''}`
    : `${base}${ext || ''}`;
  const a = document.createElement('a');
  a.href = r.original_file.data_url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function backToLiveInvoiceMatch() {
  _im.viewingSaved = null;
  _im.pendingFile = null;
  _im.invoiceSerial = '';
  document.getElementById('im-viewing-saved').style.display = 'none';
  const serialBadge = document.getElementById('im-viewing-saved-serial');
  if (serialBadge) serialBadge.textContent = '';
  const serialEl = document.getElementById('im-invoice-serial');
  if (serialEl) { serialEl.value = ''; delete serialEl.dataset.manual; serialEl.readOnly = false; }
  const linkedCard = document.getElementById('im-linked-card');
  if (linkedCard) linkedCard.style.display = 'none';
  document.getElementById('im-invoice-text').value = '';
  document.getElementById('im-invoice-file').value = '';
  _im.invoiceMap = {};
  _im.priceMap = {};
  document.getElementById('im-invoice-totals').innerHTML = 'Hit <b>Scan</b> after pasting the invoice.';
  document.getElementById('im-compare-card').style.display = 'none';
  const pc = document.getElementById('im-price-card');
  if (pc) pc.style.display = 'none';
  renderInvoiceMatch();
}

async function deleteSavedInvoice(id) {
  const r = (_im.saved || []).find(x => x.id === id);
  if (!r) return;
  if (!confirm(`Delete saved match "${r.name}"?`)) return;
  try {
    await dbDelete('supplier_invoices', id);
    _im.saved = _im.saved.filter(x => x.id !== id);
    renderSavedInvoices();
    if (_im.viewingSaved && _im.viewingSaved.id === id) backToLiveInvoiceMatch();
    showToast('Deleted');
  } catch (e) { showToast('Delete failed: ' + e.message); }
}

function openFlashOfferProductsList() {
  const flagged = (cache.products || []).filter(p => p.is_flash_offer === true);
  if (!flagged.length) { showToast('No products flagged. Open a product and tick ⚡ Flash Offer.'); return; }
  const list = flagged.map(p => `• ${p.code} — ${p.name}`).join('\n');
  alert(`${flagged.length} product(s) will appear on the flash-offers page:\n\n${list}`);
}

// ═══════════════════════════════════════════════════════════════════
//  🏆 HOME — TOP PRODUCTS BY QUANTITY SOLD (delivered orders)
//  Horizontal bar chart, sorted largest → smallest. Aggregates
//  quantity across every delivered order's product lines and ranks
//  products by pieces sold.
// ═══════════════════════════════════════════════════════════════════
let _homeTopProductsChart = null;
function renderHomeTopProductsChart() {
  const canvas = document.getElementById('home-top-products-chart');
  const note = document.getElementById('home-top-products-note');
  if (!canvas || typeof Chart === 'undefined') return;

  const delivered = (cache.orders || []).filter(o => o.status === 'Delivered');
  const counts = new Map();      // code → { name, qty }
  for (const o of delivered) {
    for (const p of (o.products || [])) {
      const code = String(p.code || '').trim();
      const key  = code || String(p.name || '').trim();
      if (!key) continue;
      const name = p.name
        || (cache.products || []).find(x => x.code === code)?.name
        || code
        || '(unnamed)';
      const cur = counts.get(key) || { name, qty: 0 };
      cur.qty += (parseInt(p.qty || 1) || 1);
      counts.set(key, cur);
    }
  }
  if (!counts.size) {
    if (_homeTopProductsChart) { _homeTopProductsChart.destroy(); _homeTopProductsChart = null; }
    if (note) note.textContent = 'No delivered orders yet';
    return;
  }

  const sorted = Array.from(counts.entries())
    .map(([code, v]) => ({ code, name: v.name, qty: v.qty }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 15); // top 15 keeps the chart legible

  const labels = sorted.map(x => {
    const s = x.name.length > 40 ? x.name.slice(0, 38) + '…' : x.name;
    return s;
  });
  const data = sorted.map(x => x.qty);
  const totalPieces = Array.from(counts.values()).reduce((a, v) => a + v.qty, 0);
  if (note) note.textContent = `${sorted.length} of ${counts.size} products · ${totalPieces} pcs total delivered`;

  if (_homeTopProductsChart) {
    _homeTopProductsChart.data.labels = labels;
    _homeTopProductsChart.data.datasets[0].data = data;
    _homeTopProductsChart.update();
    return;
  }
  _homeTopProductsChart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'Pieces sold (delivered)',
        data,
        backgroundColor: 'rgba(236,48,19,0.85)',
        borderRadius: 4,
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const row = sorted[ctx.dataIndex];
              return `${row.qty} pcs${row.code ? ` · ${row.code}` : ''}`;
            },
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: { precision: 0 },
          grid: { color: 'rgba(0,0,0,0.06)' },
        },
        y: { grid: { display: false } },
      },
    },
  });
}

// ── CATEGORY LABELS ──
const CAT_LABELS = {
  electric: 'Electric Tools', battery: 'Battery Tools', hand: 'Hand Tools',
  measuring: 'Measuring Tools', safety: 'Safety Tools', car: 'Car Tools',
  garden: 'Gardening Tools', new: 'New Arrivals',
  sets: 'Tool Sets & Combos', accessories: 'Accessories',
};


// ── IMAGE UPLOAD ──
const SB_URL_IMG = 'https://wljxplbcfoorqpoflcdz.supabase.co';
const SB_KEY_IMG = 'sb_publishable_zsHh-eOarHI7BSGtuP6WWQ_PQ4ACoHG';

// Uploads to protech-media are admin-only (storage RLS checks is_admin()), so
// they always go out with the logged-in session. If that session has expired,
// refresh it once and retry instead of failing.
async function uploadToMedia(path, file, contentType) {
  const send = () => fetch(`${SB_URL_IMG}/storage/v1/object/protech-media/${path}`, {
    method: 'POST',
    headers: { apikey: SB_KEY_IMG, Authorization: 'Bearer ' + (accessToken || SB_KEY_IMG), 'Content-Type': contentType, 'x-upsert': 'true' },
    body: file
  });
  let res = await send();
  if (!res.ok && [400, 401, 403].includes(res.status)) {
    const txt = await res.clone().text().catch(() => '');
    if (/jwt|expired|unauthori|invalid.*token/i.test(txt) && typeof refreshSession === 'function' && await refreshSession()) {
      res = await send();
    }
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(/row-level security|unauthori/i.test(txt) ? 'Upload not allowed — log in again as an admin.' : txt);
  }
  return `${SB_URL_IMG}/storage/v1/object/public/protech-media/${path}`;
}

async function uploadProductImage(file, productId) {
  const ext = file.name.split('.').pop();
  const path = `products/${productId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  return uploadToMedia(path, file, file.type);
}

function renderImagePreviews(images) {
  const container = document.getElementById('p-image-previews');
  if (!container) return;
  container.innerHTML = images.map((url, i) => `
    <div style="position:relative;width:80px;height:80px;border-radius:8px;overflow:hidden;border:2px solid ${i===0?'#F26A21':'#e0e0e0'}">
      <img src="${url}" style="width:100%;height:100%;object-fit:cover">
      ${i===0?'<div style="position:absolute;bottom:0;left:0;right:0;background:#F26A21;color:#fff;font-size:10px;font-weight:700;text-align:center;padding:2px">Main</div>':`<button onclick="setMainProductImage(${i})" style="position:absolute;bottom:2px;left:2px;background:rgba(0,0,0,.6);color:#fff;border:0;border-radius:5px;font-size:9px;font-weight:700;padding:2px 5px;cursor:pointer">Set Main</button>`}
      <button onclick="removeProductImage(${i})" style="position:absolute;top:2px;right:2px;width:20px;height:20px;background:rgba(200,0,0,.8);color:#fff;border:0;border-radius:50%;font-size:11px;cursor:pointer;display:grid;place-items:center">✕</button>
    </div>`).join('');
}

function setMainProductImage(idx) {
  if (idx <= 0 || idx >= currentProductImages.length) return;
  const [chosen] = currentProductImages.splice(idx, 1);
  currentProductImages.unshift(chosen);
  renderImagePreviews(currentProductImages);
}

let currentProductImages = [];


async function handleProductImageUpload(files) {
  if (!files || !files.length) return;
  showToast('Uploading images...');
  const id = document.getElementById('p-idx').value || ('new-' + Date.now());
  try {
    const urls = await Promise.all(Array.from(files).map(f => uploadProductImage(f, id)));
    currentProductImages = [...currentProductImages, ...urls];
    renderImagePreviews(currentProductImages);
    showToast('Images uploaded ✓');
  } catch(e) { showToast('Upload failed: ' + e.message); }
}

function removeProductImage(idx) {
  currentProductImages = currentProductImages.filter((_, i) => i !== idx);
  renderImagePreviews(currentProductImages);
}

// ── INVENTORY ──
let _invWhere = (() => { try { return localStorage.getItem('inv-where') || 'all'; } catch (_) { return 'all'; } })();
function setInvWhere(w) {
  _invWhere = w;
  try { localStorage.setItem('inv-where', w); } catch (_) {}
  renderInventory();
}
window.setInvWhere = setInvWhere;

function renderInventory() {
  const all = cache.products;
  // On-order products sit in Elashry's warehouse: their qty is Elashry's stock,
  // so they're kept out of my stock counts and inventory value.
  const own = all.filter(p => !p.on_order);
  const onOrderCount = all.length - own.length;
  const oos = own.filter(p => parseInt(p.qty || 0) === 0).length;
  const low = own.filter(p => parseInt(p.qty || 0) > 0 && parseInt(p.qty || 0) <= 5).length;
  const totalVal = own.reduce((a, p) => a + parseFloat(p.buy_price || p.price || 0) * parseInt(p.qty || 0), 0);

  document.getElementById('inv-stats').innerHTML = `
    <div class="stat-card orange"><div class="stat-val">${own.length}</div><div class="stat-label">My warehouse products${onOrderCount ? ` · +${onOrderCount} on order` : ''}</div></div>
    <div class="stat-card red"><div class="stat-val">${oos}</div><div class="stat-label">Out of Stock</div></div>
    <div class="stat-card blue"><div class="stat-val">${low}</div><div class="stat-label">Low Stock ≤5</div></div>
    <div class="stat-card green"><div class="stat-val">EGP ${fmt(totalVal)}</div><div class="stat-label">Inventory Value</div></div>`;

  // Where-stored filter (All / My warehouse / Elashry on order), then the
  // code-or-name search (case-insensitive, trimmed).
  document.querySelectorAll('#inv-where button').forEach(btn => {
    const on = btn.dataset.where === _invWhere;
    btn.style.background = on ? '#f97316' : '#fff';
    btn.style.color = on ? '#fff' : '#333';
    const n = btn.dataset.where === 'mine' ? own.length : btn.dataset.where === 'elashry' ? onOrderCount : all.length;
    btn.textContent = btn.textContent.replace(/\s*\(\d+\)$/, '') + ` (${n})`;
  });
  const scoped = _invWhere === 'mine' ? own : _invWhere === 'elashry' ? all.filter(p => p.on_order) : all;
  const q = (document.getElementById('inv-search')?.value || '').trim().toLowerCase();
  const ps = q
    ? scoped.filter(p => String(p.code || '').toLowerCase().includes(q) || String(p.name || '').toLowerCase().includes(q))
    : scoped;

  document.getElementById('inv-tbody').innerHTML = ps.length ? ps.map(p => {
    // categories can be array or string
    const cats = Array.isArray(p.categories) ? p.categories : (p.category ? [p.category] : []);
    const isOffer = p.is_offer && p.offer_price;
    return `
    <tr>
      <td><span class="badge b-orange">${esc(p.code)}</span></td>
      <td>
        <strong>${esc(p.name)}</strong>
        <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px">
          ${cats.map(c => `<span class="badge b-info" style="font-size:10px">${esc(CAT_LABELS[c] || c)}</span>`).join('')}
          ${p.brand ? `<span class="badge b-gray" style="font-size:10px">${esc(p.brand)}</span>` : ''}
          ${isOffer ? `<span class="badge b-danger" style="font-size:10px">🔥 EGP ${fmt(p.offer_price)}</span>` : ''}
          ${!p.is_published ? `<span class="badge b-gray" style="font-size:10px">Hidden</span>` : ''}
        </div>
        ${shippingSpecsLine(p)}
      </td>
      <td><span class="badge ${parseInt(p.qty || 0) === 0 ? 'b-danger' : parseInt(p.qty || 0) <= 5 ? 'b-warning' : 'b-success'}">${p.qty}</span>${p.on_order ? ' <span class="badge b-orange" title="Orderable at 0 stock">On order</span>' : ''}</td>
      <td>EGP ${fmt(p.buy_price || 0)}</td>
      <td>EGP ${fmt(p.price)}</td>
      <td><div class="actions">
        <button class="btn btn-ghost btn-xs" onclick="editProduct('${p.id}')">Edit</button>
        <button class="btn btn-danger btn-xs" onclick="delProduct('${p.id}')">Remove</button>
      </div></td>
    </tr>`;
  }).join('') : `<tr><td colspan="6"><div class="empty"><div class="empty-icon">📦</div>${q ? `لا توجد منتجات مطابقة لـ "${esc(q)}"` : 'No products yet. Add your first product.'}</div></td></tr>`;
}

// Per-unit shipping specs under the product name: weight · volume · carton.
function shippingSpecsLine(p) {
  const has = (v) => v !== null && v !== undefined && v !== '';
  const parts = [];
  if (has(p.unit_weight_kg)) parts.push(`⚖️ ${Number(p.unit_weight_kg).toLocaleString('en-US', { maximumFractionDigits: 3 })} kg`);
  if (has(p.unit_volume_cm3)) parts.push(`📦 ${Number(p.unit_volume_cm3).toLocaleString('en-US', { maximumFractionDigits: 2 })} cm³`);
  if (has(p.qty_per_carton)) parts.push(`${parseInt(p.qty_per_carton)} / carton`);
  return `<div style="font-size:11px;color:var(--muted);margin-top:4px">${parts.length ? '📐 ' + parts.join(' · ') : '📐 No shipping specs'}</div>`;
}

// ── OFFER TOGGLE ──
function toggleOfferPrice() {
  const cb = document.getElementById('p-is-offer');
  const row = document.getElementById('p-offer-row');
  if (cb && row) row.style.display = cb.checked ? 'block' : 'none';
  if (!cb.checked) {
    const prev = document.getElementById('p-offer-preview');
    if (prev) prev.textContent = '';
  }
}

function updateDiscountPreview() {
  const price = parseFloat(document.getElementById('p-price')?.value || 0);
  const offer = parseFloat(document.getElementById('p-offer-price')?.value || 0);
  const prev = document.getElementById('p-offer-preview');
  if (!prev) return;
  if (offer > 0 && price > 0 && offer < price) {
    const pct = Math.round((1 - offer / price) * 100);
    prev.textContent = `Save ${pct}% off the original price of EGP ${fmt(price)}`;
  } else if (offer >= price && price > 0) {
    prev.textContent = 'Offer price should be less than the original price';
    prev.style.color = '#e53e3e';
  } else {
    prev.textContent = '';
  }
}

// ── PRODUCT CRUD ──
function openAddProduct() {
  currentProductImages = [];
  showModal('tpl-product');
  setTimeout(() => {
    document.getElementById('p-code').value = '';
    document.getElementById('p-name').value = '';
    document.getElementById('p-qty').value = '';
    document.getElementById('p-price').value = '';
    document.getElementById('p-buy-price').value = '';
    document.getElementById('p-brand').value = '';
    document.getElementById('p-description').value = '';
    document.getElementById('p-is-offer').checked = false;
    document.getElementById('p-offer-price').value = '';
    document.getElementById('p-offer-row').style.display = 'none';
    document.getElementById('p-is-published').checked = true;
    ['p-unit-weight', 'p-unit-volume', 'p-qty-per-carton'].forEach(f => { const el = document.getElementById(f); if (el) el.value = ''; });
    document.querySelectorAll('.p-cat-cb').forEach(cb => cb.checked = false);
    renderVariantRows([]);
    renderBundleOfRows([]);
    document.getElementById('p-idx').value = '';
    document.getElementById('m-product-title').textContent = 'Add Product';
    renderImagePreviews([]);
  }, 80);
}

// ── Variants editor ──
// A variant is { name, price }. Rendered as a stack of paired inputs
// with a delete button per row. `addVariantRow()` is exposed on window
// so the "+ Add variant" button (declared in the HTML) can invoke it.
function renderVariantRows(variants) {
  const list = document.getElementById('p-variants-list');
  if (!list) return;
  list.innerHTML = '';
  (Array.isArray(variants) ? variants : []).forEach(v => addVariantRow(v?.name || '', v?.price ?? ''));
}
function addVariantRow(name = '', price = '') {
  const list = document.getElementById('p-variants-list');
  if (!list) return;
  const row = document.createElement('div');
  row.className = 'p-variant-row';
  row.style.cssText = 'display:grid;grid-template-columns:1fr 130px 34px;gap:6px;align-items:center';
  row.innerHTML = `
    <input class="p-variant-name" type="text" value="${esc(name)}" placeholder="اسم الخيار (e.g. شنطة + بطارية 4 أمبير)"
      style="padding:8px 10px;border:1px solid #bae6fd;border-radius:6px;font-family:inherit;font-size:13px">
    <input class="p-variant-price" type="number" min="0" step="0.01" value="${price === '' || price == null ? '' : Number(price)}" placeholder="EGP"
      style="padding:8px 10px;border:1px solid #bae6fd;border-radius:6px;font-family:inherit;font-size:13px">
    <button type="button" title="Remove"
      style="width:34px;height:34px;background:#fee2e2;color:#b91c1c;border:0;border-radius:6px;cursor:pointer;font-size:16px;font-weight:800">×</button>`;
  row.querySelector('button').addEventListener('click', () => row.remove());
  list.appendChild(row);
}
function collectVariants() {
  const rows = document.querySelectorAll('#p-variants-list .p-variant-row');
  const out = [];
  rows.forEach(row => {
    const name = row.querySelector('.p-variant-name').value.trim();
    const priceStr = row.querySelector('.p-variant-price').value;
    const price = parseFloat(priceStr);
    if (name && !isNaN(price) && price >= 0) out.push({ name, price });
  });
  return out;
}
window.addVariantRow = addVariantRow;

// ── Bundle-of editor (real kits) ──
// Each row: { code, qty }. The picker expands the bundle into these
// components when preparing the order; the customer's invoice still
// shows the bundle name.
// When a product is a bundle, its buy price is the sum of its components'
// buy prices and should stay in sync automatically. We still let the admin
// override it by hand — once they type into the buy-price field directly,
// _bundleBuyManual flips true and we stop auto-writing for that edit session.
let _bundleBuyManual = false;
let _bundleBuyWriting = false; // guards our own programmatic writes
function _wireBundleBuyManualGuard() {
  const bp = document.getElementById('p-buy-price');
  if (!bp || bp._bundleGuardWired) return;
  bp._bundleGuardWired = true;
  bp.addEventListener('input', () => { if (!_bundleBuyWriting) _bundleBuyManual = true; });
}
function renderBundleOfRows(items) {
  const list = document.getElementById('p-bundle-of-list');
  if (!list) return;
  list.innerHTML = '';
  // A product that already stores components was priced from them; keep it
  // auto-synced. An empty bundle leaves the manual flag untouched.
  _bundleBuyManual = false;
  _wireBundleBuyManualGuard();
  (Array.isArray(items) ? items : []).forEach(it => addBundleComponentRow(it?.code || '', it?.qty || 1));
  refreshBundleTotal();
}
function addBundleComponentRow(code = '', qty = 1) {
  const list = document.getElementById('p-bundle-of-list');
  if (!list) return;
  const row = document.createElement('div');
  row.className = 'p-bundle-row';
  row.style.cssText = 'display:grid;grid-template-columns:1fr 90px 34px;gap:6px;align-items:center';
  // Datalist gives the admin a quick autocomplete of existing product codes.
  const opts = (cache.products || []).slice().sort((a,b) => (a.code||'').localeCompare(b.code||''))
    .map(p => `<option value="${esc(p.code)}">${esc(p.name || '')}</option>`).join('');
  row.innerHTML = `
    <input class="p-bundle-code" type="text" value="${esc(code)}" placeholder="Product code (e.g. TAC1200404)" list="p-bundle-codes-dl"
      style="padding:8px 10px;border:1px solid #f0abfc;border-radius:6px;font-family:inherit;font-size:13px;text-transform:uppercase">
    <input class="p-bundle-qty" type="number" min="1" step="1" value="${qty || 1}" placeholder="qty"
      style="padding:8px 10px;border:1px solid #f0abfc;border-radius:6px;font-family:inherit;font-size:13px">
    <button type="button" title="Remove"
      style="width:34px;height:34px;background:#fee2e2;color:#b91c1c;border:0;border-radius:6px;cursor:pointer;font-size:16px;font-weight:800">×</button>`;
  // Shared <datalist> so all rows autocomplete against product codes.
  if (!document.getElementById('p-bundle-codes-dl')) {
    const dl = document.createElement('datalist'); dl.id = 'p-bundle-codes-dl'; dl.innerHTML = opts;
    document.body.appendChild(dl);
  }
  row.querySelector('button').addEventListener('click', () => { row.remove(); refreshBundleTotal(); });
  row.querySelector('.p-bundle-code').addEventListener('input', refreshBundleTotal);
  row.querySelector('.p-bundle-qty').addEventListener('input', refreshBundleTotal);
  list.appendChild(row);
}
function collectBundleOf() {
  const rows = document.querySelectorAll('#p-bundle-of-list .p-bundle-row');
  const out = [];
  rows.forEach(row => {
    const code = row.querySelector('.p-bundle-code').value.trim().toUpperCase();
    const qty  = parseInt(row.querySelector('.p-bundle-qty').value || 1) || 1;
    if (code) out.push({ code, qty });
  });
  return out;
}
// Sum the buy prices of the listed components. Returns { sum, missing }.
function _sumBundleComponents(items) {
  let sum = 0; const missing = [];
  for (const it of items) {
    const p = (cache.products || []).find(x => (x.code || '').toUpperCase() === it.code);
    if (!p) { missing.push(it.code); continue; }
    sum += (parseFloat(p.buy_price) || 0) * (it.qty || 1);
  }
  return { sum: Math.round(sum * 100) / 100, missing };
}
// Write a value into the buy-price field without tripping the manual-override
// guard (so our own auto-sync isn't mistaken for the admin typing).
function _setBuyPriceAuto(val) {
  const bp = document.getElementById('p-buy-price'); if (!bp) return;
  _bundleBuyWriting = true;
  bp.value = val;
  _bundleBuyWriting = false;
}
function refreshBundleTotal() {
  const el = document.getElementById('p-bundle-of-total'); if (!el) return;
  const items = collectBundleOf();
  if (!items.length) { el.textContent = ''; return; }
  const { sum, missing } = _sumBundleComponents(items);
  // Auto-apply the computed sum to the buy price unless the admin has
  // overridden it manually, and never apply a partial sum while codes are
  // still unresolved (that would understate the cost).
  let applied = false;
  if (!_bundleBuyManual && !missing.length) { _setBuyPriceAuto(sum); applied = true; }
  el.innerHTML = `Components buy-price total: <b>EGP ${fmt(sum)}</b>`
    + (applied ? ' <span style="color:#16a34a">· applied to buy price ✓</span>' : '')
    + (_bundleBuyManual && !missing.length ? ' <span style="color:#a16207">· buy price set manually (not overwritten)</span>' : '')
    + (missing.length ? ` — <span style="color:#dc2626">not found: ${missing.join(', ')}</span>` : '');
}
// Manual "recompute" button: force the sum into the buy price and clear the
// manual-override flag so it goes back to auto-syncing.
function recomputeBundleBuyPrice() {
  const items = collectBundleOf();
  if (!items.length) { showToast('Add components first'); return; }
  const { sum, missing } = _sumBundleComponents(items);
  if (missing.length) { showToast('Codes not found: ' + missing.join(', ')); return; }
  _bundleBuyManual = false;
  _setBuyPriceAuto(sum);
  refreshBundleTotal();
  showToast('✓ Buy price computed from components');
}
window.addBundleComponentRow = addBundleComponentRow;
window.recomputeBundleBuyPrice = recomputeBundleBuyPrice;

function editProduct(id) {
  const p = cache.products.find(x => x.id === id);
  if (!p) return;
  currentProductImages = Array.isArray(p.images) ? [...p.images] : [];
  showModal('tpl-product');
  setTimeout(() => {
    document.getElementById('p-code').value = p.code;
    { const el = document.getElementById('p-elashry-code'); if (el) el.value = p.elashry_code || ''; }
    document.getElementById('p-name').value = p.name;
    document.getElementById('p-qty').value = p.qty;
    document.getElementById('p-price').value = p.price;
    document.getElementById('p-buy-price').value = p.buy_price || '';
    document.getElementById('p-brand').value = p.brand || '';
    document.getElementById('p-description').value = p.description || '';
    document.getElementById('p-is-offer').checked = !!p.is_offer;
    document.getElementById('p-offer-price').value = p.offer_price || '';
    document.getElementById('p-offer-row').style.display = p.is_offer ? 'block' : 'none';
    document.getElementById('p-is-published').checked = p.is_published !== false;
    document.getElementById('p-free-shipping').checked = !!p.free_shipping;
    { const el = document.getElementById('p-on-order'); if (el) el.checked = !!p.on_order; }
    { const el = document.getElementById('p-unit-weight'); if (el) el.value = p.unit_weight_kg ?? ''; }
    { const el = document.getElementById('p-unit-volume'); if (el) el.value = p.unit_volume_cm3 ?? ''; }
    { const el = document.getElementById('p-qty-per-carton'); if (el) el.value = p.qty_per_carton ?? ''; }
    document.getElementById('p-is-suggested').checked = !!p.is_suggested;
    const flashEl = document.getElementById('p-is-flash-offer');
    if (flashEl) flashEl.checked = !!p.is_flash_offer;
    const bw = Array.isArray(p.bundle_with) ? p.bundle_with : (typeof p.bundle_with === 'string' ? p.bundle_with.split(/[,\s]+/) : []);
    document.getElementById('p-bundle-with').value = bw.filter(Boolean).join(', ');
    const aw = Array.isArray(p.accessories_with) ? p.accessories_with : (typeof p.accessories_with === 'string' ? p.accessories_with.split(/[,\s]+/) : []);
    const awEl = document.getElementById('p-accessories-with');
    if (awEl) awEl.value = aw.filter(Boolean).join(', ');
    const cats = Array.isArray(p.categories) ? p.categories : (p.category ? [p.category] : []);
    document.querySelectorAll('.p-cat-cb').forEach(cb => { cb.checked = cats.includes(cb.value); });
    renderVariantRows(Array.isArray(p.variants) ? p.variants : []);
    renderBundleOfRows(Array.isArray(p.bundle_of) ? p.bundle_of : []);
    document.getElementById('p-idx').value = id;
    document.getElementById('m-product-title').textContent = 'Edit Product';
    renderImagePreviews(currentProductImages);
  }, 80);
}

async function saveProduct() {
  const code = document.getElementById('p-code').value.trim();
  const elashry_code = (document.getElementById('p-elashry-code')?.value || '').trim() || null;
  const name = document.getElementById('p-name').value.trim();
  const qty = parseInt(document.getElementById('p-qty').value || 0);
  const price = parseFloat(document.getElementById('p-price').value || 0);
  const buy_price = parseFloat(document.getElementById('p-buy-price').value || 0);
  const brand = document.getElementById('p-brand').value || null;
  const description = document.getElementById('p-description').value.trim() || null;
  const is_offer = document.getElementById('p-is-offer').checked;
  const offer_price = is_offer ? (parseFloat(document.getElementById('p-offer-price').value || 0) || null) : null;
  const is_published = document.getElementById('p-is-published').checked;
  const free_shipping = document.getElementById('p-free-shipping').checked;
  const on_order = !!document.getElementById('p-on-order')?.checked;
  const is_suggested = document.getElementById('p-is-suggested').checked;
  const is_flash_offer = document.getElementById('p-is-flash-offer')?.checked || false;
  const bundleRaw = (document.getElementById('p-bundle-with').value || '').trim();
  const bundle_with = bundleRaw
    ? bundleRaw.split(/[,\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean).slice(0, 3)
    : [];
  const accessoriesRaw = (document.getElementById('p-accessories-with')?.value || '').trim();
  const accessories_with = accessoriesRaw
    ? accessoriesRaw.split(/[,\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean)
    : [];
  const categories = Array.from(document.querySelectorAll('.p-cat-cb:checked')).map(cb => cb.value);
  // Keep first category in 'category' field for backward compatibility with store
  const category = categories[0] || null;
  const variants = collectVariants();
  const bundle_of = collectBundleOf();

  if (!code || !name) { showToast('Please fill in code and name'); return; }
  if (is_offer && !offer_price) { showToast('Please enter the discounted price'); return; }
  // Shipping specs — blank means "not set yet" (NULL), not zero.
  const specNum = (elId) => {
    const raw = String(document.getElementById(elId)?.value ?? '').trim();
    return raw === '' ? null : Number(raw);
  };
  const unit_weight_kg = specNum('p-unit-weight');
  const unit_volume_cm3 = specNum('p-unit-volume');
  const qty_per_carton = specNum('p-qty-per-carton');
  if ([unit_weight_kg, unit_volume_cm3].some(v => v !== null && (!isFinite(v) || v < 0))) { showToast('Weight and volume must be 0 or more'); return; }
  if (qty_per_carton !== null && (!Number.isInteger(qty_per_carton) || qty_per_carton < 1)) { showToast('Qty per carton must be a whole number, 1 or more'); return; }

  const id = document.getElementById('p-idx').value;
const payload = { code, elashry_code, name, qty, price, buy_price, brand, description, is_offer, offer_price, is_published, free_shipping, on_order, is_suggested, is_flash_offer, bundle_with, accessories_with, bundle_of, categories, category, variants, images: currentProductImages, unit_weight_kg, unit_volume_cm3, qty_per_carton };
  // If the DB is missing a new column PostgREST replies with "Could not find
  // the 'X' column …". Retry with each unknown column stripped so pre-migration
  // installs still save the rest, with a clear toast telling the admin how
  // to add the missing column(s).
  const attempt = async (body) => {
    if (id) { await dbUpdate('products', id, body); return { updated: true }; }
    const data = { id: genId(), ...body, created_at: new Date().toISOString() };
    await dbInsert('products', data);
    return { created: data };
  };
  const stripUnknownColumns = async (body) => {
    let cur = { ...body };
    const missing = [];
    for (let i = 0; i < 4; i++) {
      try { return { result: await attempt(cur), missing }; }
      catch (e) {
        const msg = String(e.message || '');
        const m = /column ['"]?(\w+)['"]?/i.exec(msg) || /'(\w+)'/i.exec(msg);
        const col = m && Object.prototype.hasOwnProperty.call(cur, m[1]) ? m[1] : null;
        if (!col) throw e;
        missing.push(col);
        delete cur[col];
      }
    }
    throw new Error('Too many missing columns');
  };
  try {
    let result, missing;
    ({ result, missing } = await stripUnknownColumns(payload));
    if (missing.length) {
      const alters = missing.map(c => {
        const t = (c === 'is_flash_offer' || c === 'is_suggested' || c === 'is_offer' || c === 'free_shipping' || c === 'on_order' || c === 'is_published') ? 'boolean'
          : c === 'qty_per_carton' ? 'integer' : (c === 'unit_weight_kg' || c === 'unit_volume_cm3') ? 'numeric' : 'jsonb';
        return `ALTER TABLE products ADD COLUMN ${c} ${t};`;
      }).join(' ');
      showToast('Saved (run: ' + alters + ')');
    }
    if (result.updated) {
      const i = cache.products.findIndex(x => x.id === id);
      const oldBuy = i >= 0 ? (parseFloat(cache.products[i].buy_price) || 0) : null;
      if (i >= 0) cache.products[i] = { ...cache.products[i], ...payload };
      // Audit only when the buying price actually moved — that's the money fact.
      if (oldBuy != null && Math.abs(oldBuy - buy_price) >= 0.01) {
        logAudit('product.buy_price', {
          entity: 'products', entity_id: code,
          summary: `Buy price of ${code} changed ${oldBuy} → ${buy_price}`,
          old_value: { buy_price: oldBuy }, new_value: { buy_price },
        });
      }
      showToast('Product updated ✓');
    } else if (result.created) {
      cache.products.push(result.created);
      logAudit('product.create', {
        entity: 'products', entity_id: code,
        summary: `Created product ${code} (buy ${buy_price})`,
        new_value: { code, name, qty, buy_price, price },
      });
      showToast('Product added ✓');
    }
    closeModal(); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function delProduct(id) {
  if (!confirm('Remove this product permanently?')) return;
  try {
    await dbDelete('products', id);
    cache.products = cache.products.filter(x => x.id !== id);
    showToast('Product removed'); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// ── Phase 3: post-prep cancellation alert ──────────────────────────
// True when an order was cancelled AFTER it was sent to prep and the prep
// center hasn't acknowledged it yet — the window where it could be shipped
// by mistake.
function isPostPrepCancelled(o) {
  return !!(o && o.status === 'Cancelled' && o.post_prep_cancel_at && !o.post_prep_cancel_ack_at);
}

// Prep employee acknowledges a flagged cancellation. Writes the ack to the DB
// so the alarm clears on every open screen on the next refresh (cross-device).
async function ackPostPrepCancel(id) {
  try {
    const patch = { post_prep_cancel_ack_at: new Date().toISOString() };
    await dbUpdate('orders', id, patch);
    const i = cache.orders.findIndex(o => o.id === id);
    if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...patch };
    try { logAudit('order.cancel_ack', { entity: 'orders', entity_id: (i >= 0 ? cache.orders[i].code : id), summary: 'Prep center acknowledged the post-prep cancellation' }); } catch (_) {}
    showToast('✓ Acknowledged');
    renderPostPrepCancelAlert();
    renderOrders();
  } catch (e) { showToast('Error: ' + e.message); }
}
window.ackPostPrepCancel = ackPostPrepCancel;

// Sticky alarm banner listing every unacknowledged post-prep cancellation.
// Driven purely by DB state (synced on the 30s refresh), so it appears and
// clears across all devices. Re-plays the alarm on new cancellations and
// keeps nagging every ~2 minutes while anything stays unacknowledged.
let _ppcAlarmedIds = new Set();
let _ppcLastAlarm = 0;
function renderPostPrepCancelAlert() {
  const pending = (cache.orders || []).filter(isPostPrepCancelled)
    .sort((a, b) => String(a.post_prep_cancel_at).localeCompare(String(b.post_prep_cancel_at)));
  let host = document.getElementById('ppc-alert');
  if (!pending.length) { if (host) host.remove(); _ppcAlarmedIds = new Set(); return; }
  if (!host) {
    host = document.createElement('div');
    host.id = 'ppc-alert';
    host.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#dc2626;color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.35);padding:12px 14px;font-family:inherit';
    document.body.appendChild(host);
    if (!document.getElementById('ppc-style')) {
      const st = document.createElement('style'); st.id = 'ppc-style';
      st.textContent = '@keyframes ppcPulse{0%,100%{opacity:1}50%{opacity:.5}}#ppc-alert{animation:ppcPulse 1.1s infinite}';
      document.head.appendChild(st);
    }
  }
  const mins = (o) => Math.max(0, Math.round((Date.now() - new Date(o.post_prep_cancel_at).getTime()) / 60000));
  host.innerHTML = `
    <div style="max-width:960px;margin:0 auto">
      <div style="font-weight:900;font-size:16px;display:flex;align-items:center;gap:8px;margin-bottom:8px">
        🚨 DO NOT SHIP — ${pending.length} order${pending.length > 1 ? 's' : ''} cancelled after prep
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${pending.map(o => `
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;background:rgba(255,255,255,.12);border-radius:8px;padding:8px 10px">
            <span style="font-weight:800">${esc(o.code || '')}</span>
            <span>${esc(o.customer_name || '')}</span>
            ${o.ship_code ? `<span style="opacity:.9;font-size:12px">Bosta: <b>${esc(o.ship_code)}</b></span>` : ''}
            <span style="opacity:.85;font-size:12px">${mins(o)} min ago</span>
            <button class="btn btn-xs" onclick="ackPostPrepCancel('${o.id}')" style="margin-inline-start:auto;background:#fff;color:#dc2626;font-weight:800">✓ Got it — won't ship</button>
          </div>`).join('')}
      </div>
    </div>`;
  const ids = new Set(pending.map(o => o.id));
  const hasNew = [...ids].some(id => !_ppcAlarmedIds.has(id));
  const now = Date.now();
  if (hasNew || now - _ppcLastAlarm > 120000) {
    if (typeof playNotificationSound === 'function') { try { playNotificationSound(); } catch (_) {} }
    _ppcLastAlarm = now;
  }
  _ppcAlarmedIds = ids;
}
window.renderPostPrepCancelAlert = renderPostPrepCancelAlert;

// Main phone plus the optional second number; 💬 marks the one WhatsApp
// messages go to (the second number after a failed first confirmation).
function phoneCell(o) {
  const wa = o.wa_phone || o.phone;
  const line = (num, label) => `<div style="white-space:nowrap">${label}${esc(num)}${num === wa ? ' <span title="WhatsApp messages go to this number">💬</span>' : ''}</div>`;
  return line(o.phone || '', '') + (o.second_phone && o.second_phone !== o.phone
    ? line(o.second_phone, '<span style="font-size:11px;color:var(--muted)">2nd: </span>') : '');
}

// Bosta "customer success rate" (checked on Bosta's create-order page by
// Claude in Chrome or by hand via bosta-check.html), saved in bosta_ranking.
function bostaRankBadge(o) {
  const r = o && o.bosta_ranking;
  if (!r || r.error || !r.level || r.level === 'unknown') return '';
  const map = {
    high:   ['b-success', '🟢 Bosta: high'],
    medium: ['b-warning', '🟡 Bosta: medium'],
    low:    ['b-danger',  '🔴 Bosta: LOW success ⚠️'],
    new:    ['b-gray',    '⚪ Bosta: new customer'],
  };
  const m = map[r.level]; if (!m) return '';
  return ` <span class="badge ${m[0]}" title="${esc(r.text || '')}">${m[1]}</span>`;
}
// Cash Aramex collects = total − deposit the customer already paid us.
function codToCollect(o) {
  return Math.max(0, Math.round(((parseFloat(o.total) || 0) - (parseFloat(o.prepaid_amount) || 0)) * 100) / 100);
}
function depositBadge(o) {
  const p = parseFloat(o && o.prepaid_amount) || 0;
  if (p <= 0) return '';
  return ` <span class="badge b-success" title="Deposit via ${esc(o.prepaid_method || '')}">💵 Deposit ${fmt(p)} · Aramex collects ${fmt(codToCollect(o))}</span>`;
}
// Aramex created the AWB but hasn't picked the parcel up yet.
function aramexUntouched(o) {
  const cs = String(o && o.courier_status || '');
  return !!(o && o.courier === 'aramex' && o.ship_code && o.status === 'Processing' && (!cs || /record created/i.test(cs)));
}
// The AWB was made for a different amount than the customer now owes.
function aramexAmountOutdated(o) {
  return !!(o && o.courier === 'aramex' && o.ship_code && o.ship_cod != null && o.status === 'Processing'
    && Math.abs((parseFloat(o.ship_cod) || 0) - codToCollect(o)) >= 0.5);
}
// Replace the Aramex shipment with a new one for the current amount
// (Aramex can't edit an existing shipment's COD). Admin only on the server.
async function recreateAramexShipment(id, skipConfirm) {
  const o = cache.orders.find(x => x.id === id); if (!o) return;
  if (!aramexUntouched(o)) { showToast('Aramex already has this parcel — ask Aramex to change the amount to EGP ' + fmt(codToCollect(o))); return; }
  if (!skipConfirm && !confirm(`Create a NEW Aramex shipment that collects EGP ${fmt(codToCollect(o))}?\n\nThe current AWB ${o.ship_code}${o.ship_cod != null ? ' (EGP ' + fmt(o.ship_cod) + ')' : ''} must then be cancelled with Aramex.`)) return;
  showToast('Creating new Aramex shipment…');
  try {
    const r = await fetch('/api/bosta', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (accessToken || '') },
      body: JSON.stringify({ orderId: id, retry: true, recreate: true }) });
    const j = await r.json().catch(() => ({}));
    if (j.success && j.trackingNumber) {
      o.replaced_ship_codes = [...(Array.isArray(o.replaced_ship_codes) ? o.replaced_ship_codes : []), { awb: o.ship_code }];
      o.ship_code = j.trackingNumber; o.shipping_label_url = j.labelUrl || null; o.courier_status = null; o.ship_cod = codToCollect(o);
      try { logAudit('order.aramex_recreate', { entity: 'orders', entity_id: o.code || id, summary: `New Aramex AWB ${j.trackingNumber} for EGP ${codToCollect(o)}; old AWB ${j.replacedAwb} to cancel with Aramex` }); } catch (_) {}
      showToast(`✅ New Aramex shipment ${j.trackingNumber} collects EGP ${fmt(codToCollect(o))}. Cancel old AWB ${j.replacedAwb} with Aramex.`);
      closeModal(); renderAllKeepScroll();
    } else {
      showToast('⚠️ New Aramex shipment failed: ' + (j.error || j.aramexError || r.status));
    }
  } catch (e) { showToast('Error: ' + e.message); }
}
window.recreateAramexShipment = recreateAramexShipment;

async function saveDeposit(id) {
  const o = cache.orders.find(x => x.id === id); if (!o) return;
  const amt = Math.max(0, parseFloat(document.getElementById('d-prepaid')?.value) || 0);
  const method = document.getElementById('d-prepaid-method')?.value || null;
  if (amt > (parseFloat(o.total) || 0)) { showToast('Deposit can\'t be more than the order total'); return; }
  const patch = { prepaid_amount: amt, prepaid_method: amt ? method : null, prepaid_at: amt ? new Date().toISOString() : null };
  try {
    await dbUpdate('orders', id, patch);
    Object.assign(o, patch);
    try { logAudit('order.deposit', { entity: 'orders', entity_id: o.code || id, summary: `Deposit set to ${amt} EGP (${method || '-'}); Aramex collects ${codToCollect(o)} EGP` }); } catch (_) {}
    // The Aramex shipment already carries the old amount: offer to replace it.
    const cs = String(o.courier_status || '');
    if (aramexUntouched(o)) {
      if (confirm(`Saved. Aramex shipment ${o.ship_code} was made for the old amount.\n\nCreate a NEW Aramex shipment that collects EGP ${fmt(codToCollect(o))} instead?\n(The old AWB ${o.ship_code} must then be cancelled with Aramex.)`)) {
        await recreateAramexShipment(id, true);
      } else {
        showToast('Deposit saved — Aramex shipment unchanged (it still collects the old amount)');
      }
    } else if (o.ship_code && o.courier === 'aramex') {
      showToast('Deposit saved. ⚠️ Aramex already has this parcel — ask Aramex to change the amount to EGP ' + fmt(codToCollect(o)));
    } else {
      showToast('💵 Deposit saved — Aramex will collect EGP ' + fmt(codToCollect(o)));
    }
    closeModal(); renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}
window.saveDeposit = saveDeposit;

// Auto-send-to-prep rule: only customers Bosta rates Medium or High.
function bostaAutoPrepOk(o) {
  const lvl = o && o.bosta_ranking && o.bosta_ranking.level;
  return lvl === 'medium' || lvl === 'high';
}
// Confirmed, still Processing, not sent to prep, and not auto-eligible →
// waiting for the owner to send it manually.
function heldForManualPrepBadge(o) {
  if (!o || o.status !== 'Processing' || o.sent_to_picker_at || o.customer_confirmed !== true || bostaAutoPrepOk(o)) return '';
  const lvl = o.bosta_ranking && o.bosta_ranking.level;
  const why = lvl === 'low' ? 'Bosta: low' : lvl === 'new' ? 'Bosta: new customer' : lvl === 'unknown' ? 'Bosta: nothing shown' : 'Bosta not checked yet';
  return ` <span class="badge b-warning" title="Confirmed, but only Medium/High Bosta customers go to prep automatically. Review and press 📦 Send to prep.">⏸ Held — ${why} · send manually</span>`;
}
function updateBostaCheckLink() {
  const el = document.getElementById('bosta-check-count'); if (!el) return;
  const since = Date.now() - 14 * 86400000;
  const n = new Set((cache.orders || []).filter(o => o.status !== 'Cancelled' && !o.bosta_ranking_at
    && Date.parse(o.created_at || 0) >= since).map(o => String(o.phone || '').replace(/\D/g, '').slice(-10))).size;
  el.textContent = n ? ` (${n})` : '';
}

// ── ORDERS ──
function renderOrders() {
  const prevCount = parseInt(sessionStorage.getItem("protech_order_count") || "0");
  const newCount = cache.orders.length;
  if (newCount > prevCount && prevCount !== 0) {
    showToast("🛒 طلب جديد وصل!");
  }
  sessionStorage.setItem("protech_order_count", newCount);
  const smap = { 'Processing': 'b-info', 'In Transit': 'b-warning', 'Heading to Customer': 'b-orange', 'Delivered': 'b-success', 'On its way to me': 'b-purple', 'Returned': 'b-purple', 'Cancelled': 'b-danger', 'Awaiting Action': 'b-danger' };
  // Cancelled orders (from the dashboard or by the customer on WhatsApp) stay
  // in the list, greyed out with their "Cancelled" label — they are never
  // deleted, and they're still excluded from all money calcs. "Hide cancelled"
  // removes them from view, except a post-prep cancellation the prep center
  // hasn't acknowledged yet (flagged "DO NOT SHIP"), which always shows.
  updateBostaCheckLink();
  const hideCancelled = !!document.getElementById('orders-hide-cancelled')?.checked;
  let visibleOrders = cache.orders.filter(o => !hideCancelled || o.status !== 'Cancelled' || isPostPrepCancelled(o));
  // Free-text search — matches against every field the user is likely
  // to search by. Case-insensitive, matches partial words, and Arabic
  // digits get normalised to ASCII so "٠١٢٠٨" matches "01208".
  const searchEl = document.getElementById('orders-search');
  const rawQ = searchEl ? searchEl.value.trim() : '';
  if (rawQ) {
    const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
    const normDigits = (s) => String(s || '').replace(/[٠-٩]/g, d => arabicDigits.indexOf(d));
    const q = normDigits(rawQ).toLowerCase();
    visibleOrders = visibleOrders.filter(o => {
      const hay = [
        o.code, o.customer_name, o.phone, o.second_phone, o.city, o.address,
        o.ship_code, o.status, o.total, o.notes,
      ].map(v => normDigits(v).toLowerCase()).join(' ');
      return hay.includes(q);
    });
  }
  const countEl = document.getElementById('orders-search-count');
  if (countEl) countEl.textContent = rawQ
    ? `${visibleOrders.length} match${visibleOrders.length === 1 ? '' : 'es'}`
    : '';
  document.getElementById('orders-tbody').innerHTML = visibleOrders.length ? visibleOrders.map(o => `
    <tr${o.status === 'Awaiting Action' ? ' style="background:#fff4f4"' : (o.status === 'Cancelled' && !isPostPrepCancelled(o) ? ' style="background:#f6f6f6;opacity:.7"' : '')}>
      <td><span class="badge b-orange">${esc(o.code)}</span> ${o.status === 'Cancelled' && o.cancel_stage === 'before_prep' ? '<span class="badge b-gray" title="Cancelled before the prep center prepared it">❌ Failed before preparing</span> ' : ''}${o.status === 'Cancelled' && o.cancel_stage === 'after_prep' && !isPostPrepCancelled(o) ? '<span class="badge b-danger" title="Cancelled after it was prepared — prep center acknowledged">🚫 Cancelled after preparing</span> ' : ''}${isPostPrepCancelled(o) ? '<span class="badge b-danger" style="animation:ppcPulse 1s infinite" title="Cancelled after it was sent to prep — DO NOT SHIP">🚫 CANCELLED — DO NOT SHIP</span> ' : ''}${orderProgressBadge(o)}${!o.ship_code && o.ship_error && o.status === 'Processing' ? ` <span class="badge b-danger" title="${esc(o.ship_error)}">⚠️ Not sent to Aramex</span>` : ''}${o.allow_open ? ' <span class="badge b-warning" title="Wants to open the package before paying">📦</span>' : ''}${o.status === 'Returned' && !o.warehouse_confirmed ? ' <span class="badge b-danger" title="Returned — not back in the warehouse yet">↩️ Not in warehouse</span>' : ''}${o.picker_prepared_at ? ' <span class="badge b-success" title="Prepared by the picker">✅ Ready</span>' : ''}${o.revised_at ? ' <span class="badge b-success" title="Reviewed">📝 Reviewed</span>' : ''}${o.pending_elashry_at ? ' <span class="badge b-warning" title="In the Elashry returns list">📦 Elashry list</span>' : ''}${o.needs_call ? ` <span class="badge b-danger" title="${esc(o.needs_call_reason || 'Needs a call')}">📞 Needs call</span>` : ''}${bostaRankBadge(o)}${heldForManualPrepBadge(o)}${depositBadge(o)}${aramexAmountOutdated(o) ? ` <span class="badge b-danger" title="The Aramex AWB collects EGP ${fmt(o.ship_cod)} but the customer owes EGP ${fmt(codToCollect(o))}. Open the order → 🔄 New Aramex shipment.">⚠️ Aramex amount out of date</span>` : ''}${cashCycleBadge(o)}</td>
      <td><strong>${esc(o.customer_name)}</strong></td>
      <td>${phoneCell(o)}</td>
      <td>EGP ${fmt(o.total)}</td>
      <td>${o.status === 'Awaiting Action'
        ? `<span style="display:inline-block;background:#dc2626;color:#fff;font-weight:800;font-size:13px;padding:6px 12px;border-radius:8px;animation:none">⚠️ AWAITING ACTION</span>`
        : `<span class="badge ${smap[o.status] || 'b-gray'}">${esc(o.status)}</span>`}${
          o.customer_confirmed === true ? `<div style="font-size:11px;color:#16a34a;font-weight:700;margin-top:3px">✅ ${o.confirm_outcome === 'confirmed_call' ? 'Confirmed (call)' : 'Confirmed'}</div>`
          : o.customer_confirmed === false ? `<div style="font-size:11px;color:#dc2626;font-weight:700;margin-top:3px">❌ Cancelled</div>`
          : o.confirm_outcome === 'no_answer' ? `<div style="font-size:11px;color:#b45309;font-weight:700;margin-top:3px">⏳ No answer</div>`
          : ''}${o.allow_open ? `<div style="font-size:11px;color:#F26A21;font-weight:700;margin-top:3px">📦 Open package</div>` : ''}${o.courier === 'aramex' && o.ship_code ? `<div style="font-size:11px;color:var(--muted);margin-top:3px" title="${esc(o.courier_status || '')}">🚚 <a href="${courierTrackUrl(o)}" target="_blank" rel="noopener">${esc(o.ship_code)}</a>${o.courier_status ? ' · ' + esc(String(o.courier_status).slice(0, 40)) : ''}</div>` : ''}</td>
      <td><div class="actions">
        <button class="btn btn-ghost btn-xs" onclick="viewOrder('${o.id}')">View</button>
        <button class="btn btn-dark btn-xs" onclick="editOrder('${o.id}')">Edit</button>
        ${isPostPrepCancelled(o)
          ? `<button class="btn btn-ghost btn-xs" disabled title="Blocked — this order is cancelled, do not ship" style="opacity:.45;cursor:not-allowed">🚫 Shipping blocked</button>
             <button class="btn btn-danger btn-xs" onclick="ackPostPrepCancel('${o.id}')" title="Prep staff: acknowledge you have seen this and will NOT ship it">✓ Got it — won't ship</button>`
          : `<button class="btn ${o.sent_to_picker_at ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="toggleSentToPicker('${o.id}', ${!!o.sent_to_picker_at})" title="${o.sent_to_picker_at ? 'Undo send to prep' : 'Send to prep'}">${o.sent_to_picker_at ? '📤 Sent to prep' : '📦 Send to prep'}</button>
        <button class="btn ${o.revised_at ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="toggleRevised('${o.id}', ${!!o.revised_at})" title="${o.revised_at ? 'Undo review' : 'Mark as reviewed — order checked and verified'}">${o.revised_at ? '✓ Reviewed' : '📝 Review'}</button>`}
        ${o.status === 'Processing' && !o.ship_code ? `<button class="btn ${o.ship_error ? 'btn-danger' : 'btn-ghost'} btn-xs" onclick="sendToAramex('${o.id}')" title="${esc(o.ship_error || 'Create the Aramex shipment')}">🚚 Send to Aramex</button>` : ''}
        ${o.courier === 'aramex' && o.shipping_label_url ? `<a class="btn btn-ghost btn-xs" href="${esc(o.shipping_label_url)}" target="_blank" rel="noopener">🖨️ Label</a>` : ''}
        ${o.status === 'Processing' && o.customer_confirmed !== true ? `<button class="btn ${o.needs_call ? 'btn-danger' : 'btn-ghost'} btn-xs" onclick="markConfirmedByCall('${o.id}')" title="Confirm the order over a phone call">📞 Confirm by call</button>` : ''}
        ${o.status === 'Returned' ? `<button class="btn ${o.pending_elashry_at ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="toggleElashryReturn('${o.id}', ${!!o.pending_elashry_at})" title="${o.pending_elashry_at ? 'Remove from the Elashry list' : 'Add this order to the Elashry returns list'}">${o.pending_elashry_at ? '✓ In Elashry list' : '📦 Send to Elashry list'}</button>` : ''}
        <button class="btn btn-danger btn-xs" onclick="delOrder('${o.id}')">Delete</button>
      </div></td>
    </tr>`).join('') : `<tr><td colspan="6"><div class="empty"><div class="empty-icon">🛒</div>${rawQ ? 'No orders match “' + esc(rawQ) + '”' : 'No orders yet'}</div></td></tr>`;
  renderPickupBadge();
  renderElashryFab();
  renderWarehouseFab();
}

// ═══════════════════════════════════════════════════════════════════
//  TODAY'S PICKUP LIST
//  A running list of orders you've queued to pick from the warehouse.
//  Persisted in localStorage so it survives refresh. Aggregates products
//  across all queued orders by code, sums quantities, and lets you
//  download a print-friendly pickup sheet (name / code / qty).
// ═══════════════════════════════════════════════════════════════════
const PICKUP_KEY = 'protech_pickup_orders_v1';
function getPickupIds() {
  try { const raw = localStorage.getItem(PICKUP_KEY); return raw ? JSON.parse(raw) : []; }
  catch { return []; }
}
function savePickupIds(arr) {
  try { localStorage.setItem(PICKUP_KEY, JSON.stringify(arr)); } catch {}
}
function isInPickup(id) { return getPickupIds().includes(id); }
function togglePickup(id) {
  const cur = getPickupIds();
  const next = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id];
  savePickupIds(next);
  renderOrders();
  showToast(cur.includes(id) ? 'أُزيل من القائمة' : '✓ أُضيف إلى قائمة اليوم');
}
function clearPickup() {
  if (!confirm('مسح قائمة اليوم بالكامل؟')) return;
  savePickupIds([]);
  renderOrders();
  closeModal();
  showToast('List cleared');
}

// Toggle an order's visibility on the packaging staff's /picker.html.
// Sets sent_to_picker_at to now (or NULL to withdraw). The picker view
// only shows orders with sent_to_picker_at != NULL AND picker_prepared_at IS NULL.
async function toggleSentToPicker(orderId, isCurrentlySent) {
  const msg = isCurrentlySent
    ? 'إلغاء إرسال هذا الطلب للتجهيز؟\n(سيختفي من شاشة موظف التجهيز)'
    : 'إرسال هذا الطلب لموظف التجهيز؟\n(سيظهر على شاشته فوراً)';
  if (!confirm(msg)) return;
  const newValue = isCurrentlySent ? null : new Date().toISOString();
  const doPatch = () => fetch(`${SUPPLIER_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
    method: 'PATCH',
    headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ sent_to_picker_at: newValue }),
  });
  try {
    let res = await doPatch();
    // JWT expired — try refreshing once and retrying. Avoids the user
    // hitting "Error: JWT expired" and having to log out / back in.
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      if (/PGRST303|JWT expired|invalid.*jwt/i.test(txt) && typeof refreshSession === 'function' && await refreshSession()) {
        res = await doPatch();
        if (!res.ok) throw new Error(await res.text());
      } else {
        throw new Error(txt || `HTTP ${res.status}`);
      }
    }
    const i = cache.orders.findIndex(o => o.id === orderId);
    const prevValue = i >= 0 ? cache.orders[i].sent_to_picker_at : null;
    if (i >= 0) cache.orders[i].sent_to_picker_at = newValue;
    renderOrders();
    pushUndo(
      isCurrentlySent
        ? `أُلغي الإرسال للتجهيز · ${cache.orders[i]?.code || ''}`
        : `أُرسلت للتجهيز · ${cache.orders[i]?.code || ''}`,
      async () => {
        const r = await fetch(`${SUPPLIER_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ sent_to_picker_at: prevValue }),
        });
        if (!r.ok) throw new Error(await r.text());
        const i2 = cache.orders.findIndex(o => o.id === orderId);
        if (i2 >= 0) cache.orders[i2].sent_to_picker_at = prevValue;
        renderOrders();
      }
    );
    showToast(isCurrentlySent ? 'أُلغي الإرسال' : '📦 تم الإرسال للتجهيز');
  } catch (e) { showToast('Error: ' + e.message); }
}
window.toggleSentToPicker = toggleSentToPicker;

// Aggregate all products across queued orders → [{code, name, qty, orders:[codes]}]
// Expand one order product line into the physical items staff actually pull.
// A bundle (a product whose bundle_of lists components) becomes its component
// products — component qty × the line qty — because a bundle is a CUSTOMER-only
// idea: the warehouse and the supplier invoice only ever deal with the real
// products. A normal line stays itself. Falls back to the line as-is if the
// product/bundle can't be resolved.
function expandBundleLine(p) {
  const prods = cache.products || [];
  const find = (c) => prods.find(x => String(x.code || '').toUpperCase() === String(c || '').toUpperCase());
  const lineQty = parseInt(p.qty || 1) || 1;
  const prod = find(p.code);
  const comps = prod && Array.isArray(prod.bundle_of) ? prod.bundle_of.filter(c => c && c.code) : null;
  if (comps && comps.length) {
    return comps.map(c => {
      const cp = find(c.code);
      return { code: String(c.code || '').toUpperCase(), name: (cp && cp.name) || c.code, qty: (parseInt(c.qty || 1) || 1) * lineQty };
    });
  }
  return [{ code: String(p.code || '').toUpperCase().trim() || '(no code)', name: p.name || (prod && prod.name) || '', qty: lineQty }];
}

function aggregatePickup() {
  const ids = getPickupIds();
  const orders = (cache.orders || []).filter(o => ids.includes(o.id));
  const bag = new Map(); // code → { code, name, qty, orders:Set }
  for (const o of orders) {
    for (const p of (o.products || [])) {
      // Expand bundles → components so the picker pulls the real items.
      for (const it of expandBundleLine(p)) {
        const cur = bag.get(it.code) || { code: it.code, name: it.name || '', qty: 0, orders: new Set() };
        cur.qty += it.qty;
        cur.orders.add(o.code || o.id);
        if (!cur.name && it.name) cur.name = it.name;
        bag.set(it.code, cur);
      }
    }
  }
  return { orders, items: Array.from(bag.values()).sort((a, b) => a.code.localeCompare(b.code)) };
}

// Small floating badge (top-left, near the sync buttons) showing count.
// Disabled on the admin dashboard — the picker (order-preparation center)
// still uses its own version. Kept the function callable so nothing else
// throws when it references it.
function renderPickupBadge() {
  const el = document.getElementById('pickup-badge');
  if (el) el.remove();
  return;
  // eslint-disable-next-line no-unreachable
  const ids = getPickupIds();
  if (!ids.length) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('button');
    el.id = 'pickup-badge';
    el.type = 'button';
    el.style.cssText = 'position:fixed;bottom:88px;left:20px;z-index:900;background:#F26A21;color:#fff;border:0;border-radius:999px;padding:11px 18px;font-family:Cairo,sans-serif;font-weight:800;font-size:14px;box-shadow:0 6px 22px rgba(242,106,33,.4);cursor:pointer;display:flex;align-items:center;gap:8px';
    el.onclick = openPickupPanel;
    document.body.appendChild(el);
  }
  el.textContent = `📋 قائمة اليوم (${ids.length})`;
}

// Modal listing aggregated pickup items with download + clear actions.
function openPickupPanel() {
  const { orders, items } = aggregatePickup();
  const rowsHtml = items.length
    ? items.map(r => `
        <tr>
          <td style="font-family:var(--f-mono);font-size:13px">${esc(r.code)}</td>
          <td>${esc(r.name) || '—'}</td>
          <td style="text-align:center;font-weight:800;font-size:16px;color:#F26A21">${r.qty}</td>
          <td style="font-size:11px;color:#888">${Array.from(r.orders).slice(0, 4).join(', ')}${r.orders.size > 4 ? '…' : ''}</td>
        </tr>`).join('')
    : `<tr><td colspan="4" style="text-align:center;padding:24px;color:#888">The list is empty</td></tr>`;
  const totalUnits = items.reduce((a, r) => a + r.qty, 0);
  document.body.insertAdjacentHTML('beforeend', `
    <div id="pickup-modal" class="modal-wrap" style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:flex-end;justify-content:center;padding:0" onclick="if(event.target===this)closePickupPanel()">
      <div class="modal" style="background:#fff;max-width:820px;width:100%;max-height:92vh;border-radius:16px 16px 0 0;display:flex;flex-direction:column;overflow:hidden" onclick="event.stopPropagation()">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;border-bottom:1px solid #eee">
          <div>
            <div style="font-weight:900;font-size:17px;font-family:Cairo,sans-serif">📋 Today's warehouse pick list</div>
            <div style="font-size:12px;color:#666;margin-top:2px">${orders.length} orders · ${items.length} distinct products · ${totalUnits} pcs</div>
          </div>
          <button onclick="closePickupPanel()" style="border:0;background:transparent;font-size:26px;cursor:pointer;color:#666;line-height:1">×</button>
        </div>
        <div style="overflow:auto;flex:1;padding:0 20px">
          <table style="width:100%;border-collapse:collapse;font-family:Cairo,sans-serif;font-size:14px">
            <thead style="position:sticky;top:0;background:#fff;box-shadow:0 1px 0 #eee">
              <tr style="text-align:right">
                <th style="padding:12px 4px">Code</th>
                <th style="padding:12px 4px">Product name</th>
                <th style="padding:12px 4px;text-align:center">Qty</th>
                <th style="padding:12px 4px">Orders</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div style="display:flex;gap:10px;padding:14px 20px;border-top:1px solid #eee">
          <button class="btn btn-primary" onclick="generatePickupSheet()" ${items.length ? '' : 'disabled'} style="flex:1">📥 Download pick sheet PDF</button>
          <button class="btn btn-danger" onclick="clearPickup()" ${items.length ? '' : 'disabled'}>Clear list</button>
        </div>
      </div>
    </div>`);
}
function closePickupPanel() {
  const el = document.getElementById('pickup-modal');
  if (el) el.remove();
}

// Print-friendly warehouse pickup sheet — opens a new window like the invoice.
function generatePickupSheet() {
  const { orders, items } = aggregatePickup();
  if (!items.length) { showToast('The list is empty'); return; }
  const totalUnits = items.reduce((a, r) => a + r.qty, 0);
  const dateStr = new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' });
  const rowsHtml = items.map((r, i) => `
    <tr>
      <td style="text-align:center;color:#888">${i + 1}</td>
      <td style="font-family:'Courier New',monospace;font-size:13px;font-weight:700">${esc(r.code)}</td>
      <td>${esc(r.name) || '—'}</td>
      <td style="text-align:center;font-weight:800;font-size:16px;color:#F26A21">${r.qty}</td>
      <td style="text-align:center;width:70px"><div style="width:26px;height:26px;border:2px solid #333;border-radius:6px;margin:0 auto"></div></td>
    </tr>`).join('');
  const orderTags = orders.map(o => `<span style="display:inline-block;background:#fff7ee;border:1px solid #f8c493;color:#c65a10;padding:3px 10px;border-radius:99px;font-size:11px;font-weight:700;margin:2px">${esc(o.code || o.id)}</span>`).join(' ');
  const html = `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8"/>
  <title>قائمة سحب — ${dateStr}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Segoe UI', 'Cairo', Arial, sans-serif; padding: 40px; color: #222; direction: rtl; background: #fff; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 20px; border-bottom: 4px solid #F26A21; margin-bottom: 28px; }
    .brand { font-size: 28px; font-weight: 900; color: #F26A21; letter-spacing: 1px; }
    .brand small { display: block; font-size: 12px; color: #666; font-weight: 500; margin-top: 4px; letter-spacing: 0; }
    .meta { text-align: left; font-size: 13px; color: #444; line-height: 1.6; }
    .meta b { color: #F26A21; font-size: 15px; }
    h1 { font-size: 22px; font-weight: 800; margin-bottom: 14px; }
    .summary { background: #fff7ee; border: 1px solid #f8c493; border-radius: 10px; padding: 14px 18px; margin-bottom: 22px; }
    .summary b { color: #F26A21; font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 14px; }
    th { background: #F26A21; color: #fff; padding: 12px 8px; font-weight: 700; text-align: right; }
    td { padding: 12px 8px; border-bottom: 1px solid #eee; }
    tr:nth-child(even) td { background: #fafafa; }
    .orders-strip { padding: 14px 0; border-top: 1px dashed #ddd; margin-top: 30px; font-size: 12px; color: #666; }
    .orders-strip strong { color: #333; display: block; margin-bottom: 6px; font-size: 13px; }
    .print-btn { display: block; margin: 30px auto 0; background: #F26A21; color: #fff; border: 0; border-radius: 8px; padding: 12px 32px; font-size: 15px; font-weight: 800; cursor: pointer; font-family: inherit; }
    @media print { .print-btn { display: none; } body { padding: 20px; } }
    .footer { margin-top: 40px; text-align: center; font-size: 12px; color: #999; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">PROTECH<small>قائمة سحب من المخزن</small></div>
    </div>
    <div class="meta">
      <div><b>التاريخ:</b> ${dateStr}</div>
      <div><b>عدد الطلبات:</b> ${orders.length}</div>
      <div><b>إجمالي القطع:</b> ${totalUnits}</div>
    </div>
  </div>

  <h1>البنود المطلوبة</h1>
  <div class="summary">
    اسحب من المخزن كميّات إجمالية لكل منتج بالجدول أدناه، ثم علّم المربع الفارغ بعد التأكد من وجودها.
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:40px;text-align:center">#</th>
        <th style="width:130px">الكود</th>
        <th>اسم المنتج</th>
        <th style="width:80px;text-align:center">الكمية</th>
        <th style="width:70px;text-align:center">✓</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="orders-strip">
    <strong>الطلبات المشمولة (${orders.length})</strong>
    ${orderTags}
  </div>

  <div class="footer">Protech Stores — قائمة داخلية للاستخدام في المخزن فقط</div>

  <button class="print-btn" onclick="window.print()">🖨️ طباعة / حفظ PDF</button>

  <script>window.addEventListener('load', () => setTimeout(() => window.print(), 400));</script>
</body>
</html>`;
  const win = window.open('', '_blank', 'width=900,height=1000');
  if (win) { win.document.write(html); win.document.close(); }
  else alert('يرجى السماح بالنوافذ المنبثقة');
}
window.togglePickup = togglePickup;
window.openPickupPanel = openPickupPanel;
window.closePickupPanel = closePickupPanel;
window.generatePickupSheet = generatePickupSheet;
window.clearPickup = clearPickup;

// Admin flag — stamps revised_at so the orders list carries a visible
// "✓ مُراجَع" marker. Click again to un-mark. Does not change status,
// stock, or any customer-facing data; it's purely an internal "I checked
// this order" tick for the dashboard.
async function toggleRevised(orderId, isCurrentlyRevised) {
  const newValue = isCurrentlyRevised ? null : new Date().toISOString();
  const doPatch = () => fetch(`${SUPPLIER_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
    method: 'PATCH',
    headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ revised_at: newValue }),
  });
  try {
    let res = await doPatch();
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      // Table doesn't have the column yet — tell the admin exactly what to run.
      if (/column.*revised_at|revised_at.*column|schema cache/i.test(txt)) {
        showToast('Run once in Supabase SQL: ALTER TABLE orders ADD COLUMN revised_at timestamptz;');
        return;
      }
      if (/PGRST303|JWT expired|invalid.*jwt/i.test(txt) && typeof refreshSession === 'function' && await refreshSession()) {
        res = await doPatch();
        if (!res.ok) throw new Error(await res.text());
      } else {
        throw new Error(txt || `HTTP ${res.status}`);
      }
    }
    const i = cache.orders.findIndex(o => o.id === orderId);
    const prevValue = i >= 0 ? cache.orders[i].revised_at : null;
    if (i >= 0) cache.orders[i].revised_at = newValue;
    renderOrders();
    pushUndo(
      isCurrentlyRevised
        ? `أُلغيت المراجعة · ${cache.orders[i]?.code || ''}`
        : `حُدد كمُراجَع · ${cache.orders[i]?.code || ''}`,
      async () => {
        const r = await fetch(`${SUPPLIER_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ revised_at: prevValue }),
        });
        if (!r.ok) throw new Error(await r.text());
        const i2 = cache.orders.findIndex(o => o.id === orderId);
        if (i2 >= 0) cache.orders[i2].revised_at = prevValue;
        renderOrders();
      }
    );
    showToast(isCurrentlyRevised ? 'أُلغيت المراجعة' : '✓ تم تحديده كمُراجَع');
  } catch (e) { showToast('Error: ' + e.message); }
}
window.toggleRevised = toggleRevised;

// Bulk-clear revised_at on every order currently marked as revised. Admin
// uses this to reset the whole "مُراجَع" flag back to zero when starting
// a fresh review pass. Snapshot the per-order prior timestamps so Undo
// can restore the exact state (not just blanket re-mark everything).
async function resetAllRevised() {
  const marked = (cache.orders || []).filter(o => !!o.revised_at);
  if (!marked.length) { showToast('No orders are currently marked as reviewed'); return; }
  if (!confirm(`إعادة ضبط حالة المراجعة لـ ${marked.length} طلب؟\nكل الطلبات سترجع إلى "غير مُراجَع".`)) return;
  const snapshots = marked.map(o => ({ id: o.id, prev: o.revised_at }));
  const patch = async (id, value) => {
    const r = await fetch(`${SUPPLIER_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ revised_at: value }),
    });
    if (!r.ok) throw new Error(await r.text());
  };
  try {
    showToast(`جاري إعادة الضبط لـ ${marked.length} طلب…`);
    for (const o of marked) {
      await patch(o.id, null);
      const i = cache.orders.findIndex(x => x.id === o.id);
      if (i >= 0) cache.orders[i].revised_at = null;
    }
    renderOrders();
    pushUndo(`إعادة ضبط المراجعة · ${marked.length} طلب`, async () => {
      for (const { id, prev } of snapshots) {
        try {
          await patch(id, prev);
          const i = cache.orders.findIndex(x => x.id === id);
          if (i >= 0) cache.orders[i].revised_at = prev;
        } catch (e) { console.warn('restore revised_at failed for', id, e.message); }
      }
      renderOrders();
    });
    showToast(`✓ تم إعادة ضبط ${marked.length} طلب`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.resetAllRevised = resetAllRevised;

async function syncFromBosta() {
  showToast('Syncing from Bosta…');
  try {
    const res = await fetch('/api/sync-status', { method: 'POST' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'sync failed');
    await loadAll();
    showToast(`Synced ✓ ${d.updated || 0} order(s) updated`);
    if (d.unknownStates && d.unknownStates.length) {
      console.warn('Bosta states not mapped yet:', d.unknownStates);
    }
  } catch (e) { showToast('Sync error: ' + e.message); }
}

let oPRows = [];

function openCreateOrder() {
  oPRows = [{ code: '', qty: 1, sell_price: '', buy_price: '' }];
  ['o-name', 'o-phone', 'o-phone2', 'o-shipcode', 'o-shipest'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('o-idx').value = '';
  document.getElementById('m-order-title').textContent = 'New Order';
  renderPRows(); showModal('tpl-order');
}

function editOrder(id) {
  const o = cache.orders.find(x => x.id === id);
  if (!o) return;
  // Hydrate the price fields from whatever is actually on the saved line.
  // Storefront orders write the per-unit price into `price` (not
  // `sell_price`), and legacy or storefront lines may be missing
  // `buy_price` entirely — in both cases the Edit modal used to show
  // empty inputs and the admin had to retype values that were already
  // on file. Fall back to `p.price` for sell and to the product's
  // current buy_price for buy so the modal opens pre-filled with the
  // last values the admin would consider "saved".
  oPRows = (o.products || [{ code: '', qty: 1, sell_price: '' }]).map(p => {
    const sell = (p.sell_price != null && p.sell_price !== '')
      ? p.sell_price
      : (p.price != null && p.price !== '' ? p.price : '');
    const buy = (p.buy_price != null && p.buy_price !== '')
      ? p.buy_price
      : (parseFloat(cache.products.find(pp => pp.code === p.code)?.buy_price || 0) || '');
    return { ...p, sell_price: sell, buy_price: buy };
  });
  showModal('tpl-order');
  setTimeout(() => {
    document.getElementById('o-name').value = o.customer_name;
    document.getElementById('o-phone').value = o.phone;
    document.getElementById('o-phone2').value = o.second_phone || '';
    document.getElementById('o-shipcode').value = o.ship_code || '';
    document.getElementById('o-shipest').value = o.est_shipping || '';
    document.getElementById('o-idx').value = id;
    document.getElementById('m-order-title').textContent = 'Edit Order — ' + o.customer_name;
    renderPRows();
    const shipInput = document.getElementById('o-shipcode');
    if (shipInput) {
      shipInput.style.border = '2px solid #F26A21';
      shipInput.style.background = '#fff8f3';
      shipInput.focus();
      shipInput.oninput = () => updateSendShipBtn(id);
    }
    updateSendShipBtn(id);
  }, 80);
}

// ── Order product picker: type to search by name or code ──
const opNorm = (v) => String(v || '').toLowerCase()
  .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const opFind = (code) => cache.products.find(p => String(p.code || '').toLowerCase() === String(code || '').toLowerCase());
function opLabel(r) {
  if (!r || !r.code) return '';
  const p = opFind(r.code);
  return `${(p && p.name) || r.name || ''} (${r.code})`;
}
function opSearch(i, q) {
  const box = document.getElementById('op-res-' + i);
  if (!box) return;
  const words = opNorm(q).split(/\s+/).filter(Boolean);
  const hits = cache.products.filter(p => {
    const hay = opNorm(p.name) + ' ' + opNorm(p.code);
    return words.every(w => hay.includes(w));
  }).slice(0, 40);
  box.innerHTML = hits.length ? hits.map(p => `
    <div onmousedown="opPick(${i}, '${esc(String(p.code).replace(/'/g, ''))}')" style="padding:8px 10px;cursor:pointer;border-bottom:1px solid var(--line);font-size:13px"
      onmouseover="this.style.background='#fff4ec'" onmouseout="this.style.background=''">
      <div style="font-weight:700">${esc(p.name)}</div>
      <div style="font-size:11px;color:var(--muted)">${esc(p.code)} · stock ${parseInt(p.qty || 0)}${p.on_order ? ' (on order)' : ''} · EGP ${fmt(opSellPrice(p))}</div>
    </div>`).join('') : '<div style="padding:10px;color:var(--muted);font-size:13px">No products match</div>';
  box.style.display = 'block';
}
function opHide(i) { const box = document.getElementById('op-res-' + i); if (box) box.style.display = 'none'; }
function opSellPrice(p) { const offer = parseFloat(p.offer_price || 0); return offer > 0 ? offer : parseFloat(p.price || 0); }
// Picking a different product replaces the whole line (id, name, prices), so
// the old product's id/name never stick to the new one.
function opPick(i, code) {
  const p = opFind(code);
  if (!p) return;
  const cur = oPRows[i] || {};
  if (String(cur.code || '').toLowerCase() !== String(p.code).toLowerCase()) {
    oPRows[i] = { id: p.id, code: p.code, name: p.name, qty: parseInt(cur.qty || 1) || 1,
      sell_price: opSellPrice(p), buy_price: parseFloat(p.buy_price || 0) || '' };
  }
  renderPRows();
}
window.opSearch = opSearch; window.opHide = opHide; window.opPick = opPick;

function addProdRow() { oPRows.push({ code: '', qty: 1, sell_price: '', buy_price: '' }); renderPRows(); }
function removePRow(i) { oPRows.splice(i, 1); renderPRows(); }
function updatePRow(i, f, v) { oPRows[i][f] = v; calcTotal(); }

function renderPRows() {
  document.getElementById('o-products').innerHTML = oPRows.map((r, i) => `
    <div class="op-row">
      <div class="op-row-grid">
        <div class="form-group" style="margin:0;position:relative"><label>Product</label>
          <input type="search" autocomplete="off" placeholder="🔍 Search name or code…" value="${esc(opLabel(r))}"
            onfocus="this.select();opSearch(${i},'')" oninput="opSearch(${i},this.value)" onblur="setTimeout(()=>opHide(${i}),150)">
          <div class="op-results" id="op-res-${i}" style="display:none;position:absolute;z-index:50;top:100%;inset-inline:0;max-height:260px;overflow:auto;background:#fff;border:1px solid var(--line);box-shadow:0 6px 18px rgba(0,0,0,.15)"></div>
        </div>
        <div class="form-group" style="margin:0"><label>Qty</label>
          <input type="number" min="1" value="${r.qty}" inputmode="numeric" onchange="updatePRow(${i},'qty',this.value)">
        </div>
        <div class="form-group" style="margin:0"><label>Sell Price</label>
          <input type="number" min="0" value="${r.sell_price}" placeholder="0" inputmode="decimal" onchange="updatePRow(${i},'sell_price',this.value)">
        </div>
        <div class="form-group" style="margin:0"><label>Buy Price</label>
          <input type="number" min="0" value="${r.buy_price ?? ''}" placeholder="${fmt(cache.products.find(p => p.code === r.code)?.buy_price || 0)}" inputmode="decimal" onchange="updatePRow(${i},'buy_price',this.value)">
        </div>
        ${oPRows.length > 1 ? `<button class="btn btn-danger btn-xs" style="margin-bottom:2px" onclick="removePRow(${i})">✕</button>` : '<div></div>'}
      </div>
    </div>`).join('');
  calcTotal();
  const shipInput = document.getElementById('o-shipest');
  if (shipInput) shipInput.oninput = calcTotal;
}

function calcTotal() {
  const estShip = parseFloat(document.getElementById('o-shipest')?.value || 0);
  const t = oPRows.reduce((a, r) => a + parseFloat(r.sell_price || 0) * parseInt(r.qty || 1), 0);
  document.getElementById('o-total-disp').textContent = fmt(t + estShip) + ' EGP';
}

async function saveOrder() {
  const customer_name = document.getElementById('o-name').value.trim();
  const phone = document.getElementById('o-phone').value.trim();
  const ship_code = document.getElementById('o-shipcode').value.trim();
  const est_shipping = parseFloat(document.getElementById('o-shipest').value || 0);
  if (!customer_name || !phone) { showToast('Please enter customer name and phone'); return; }
  if (!phoneOk(phone)) { showToast('Invalid Egyptian phone number (e.g. 01208198008)'); return; }
  const second_phone = document.getElementById('o-phone2').value.trim() || null;
  if (second_phone && !phoneOk(second_phone)) { showToast('Invalid second phone number (e.g. 01208198008)'); return; }
  if (second_phone && second_phone === phone) { showToast('The second phone must be different from the first'); return; }

  // When editing an existing order, whatever the OLD order already reserved
  // for a product is about to be restored to stock a few lines below — so
  // it counts as "available" for this save. Otherwise editing an order that
  // uses the last unit of a product would always fail with "not enough
  // stock" (0 current + 1 needed) even though nothing actually changed.
  const editingId = document.getElementById('o-idx').value;
  const oldOrder = editingId ? cache.orders.find(x => x.id === editingId) : null;
  const oldReservedFor = (code) => {
    if (!oldOrder || !Array.isArray(oldOrder.products)) return 0;
    return oldOrder.products
      .filter(p => String(p.code || '').toLowerCase() === String(code || '').toLowerCase())
      .reduce((a, p) => a + parseInt(p.qty || 1), 0);
  };
  for (const r of oPRows) {
    if (!r.code) continue;
    const prod = opFind(r.code);
    if (!prod) { showToast('Product not found: ' + r.code); return; }
    const effectiveAvail = parseInt(prod.qty || 0) + oldReservedFor(prod.code);
    if (parseInt(r.qty || 1) > effectiveAvail) {
      showToast(`Not enough stock for "${prod.name}" — available: ${effectiveAvail}`);
      return;
    }
  }

  const total = oPRows.reduce((a, r) => a + parseFloat(r.sell_price || 0) * parseInt(r.qty || 1), 0) + est_shipping;
  // Snapshot the buy price onto each line so the Elashry-owed figure stays fixed at the
  // price paid when the order was placed, even if the product's buy price changes later.
  const lineItems = oPRows.filter(r => r.code).map(r => ({
    ...r,
    id: opFind(r.code)?.id || r.id,
    name: opFind(r.code)?.name || r.name,
    price: parseFloat(r.sell_price || 0) || 0,
    // Use the buy price typed for this line; if left blank, fall back to the product's
    // current buy price. This is a per-order snapshot — editing it here does not change
    // the product's system-wide buy price.
    buy_price: (r.buy_price !== '' && r.buy_price != null)
      ? parseFloat(r.buy_price) || 0
      : parseFloat(opFind(r.code)?.buy_price || 0),
  }));
  // Stock change per product = what the order held before − what it holds
  // now. A product removed or swapped out goes back to inventory; a new one
  // is taken out. Cancelled orders already gave their stock back.
  const stockDelta = new Map();
  const addDelta = (code, n) => {
    const prod = opFind(code);
    if (prod) stockDelta.set(prod.id, (stockDelta.get(prod.id) || 0) + n);
  };
  const oldForStock = (editingId && oldOrder && oldOrder.status !== 'Cancelled') ? (oldOrder.products || []) : [];
  for (const op of oldForStock) addDelta(op.code, parseInt(op.qty || 1));
  if (!(oldOrder && oldOrder.status === 'Cancelled')) for (const r of lineItems) addDelta(r.code, -parseInt(r.qty || 1));
  const id = document.getElementById('o-idx').value;
  try {
    if (id) {
      const upd = { customer_name, phone, second_phone, ship_code, est_shipping, products: lineItems, total };
      await dbUpdate('orders', id, upd);
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...upd };
      showToast('Order updated ✓');
    } else {
      const data = {
        id: genId(), code: genCode('ORD'), customer_name, phone, second_phone, ship_code, est_shipping,
        products: lineItems, total, status: 'Processing', date: today(),
        actual_shipping: 0, cancel_reason: '', created_at: new Date().toISOString()
      };
      await dbInsert('orders', data);
      cache.orders.unshift(data);
      showToast('Order created ✓');
    }

    const returned = [];
    for (const [pid, delta] of stockDelta) {
      if (!delta) continue;
      const pi = cache.products.findIndex(p => p.id === pid);
      if (pi < 0) continue;
      const newQty = Math.max(0, parseInt(cache.products[pi].qty || 0) + delta);
      cache.products[pi].qty = newQty;
      await dbUpdate('products', pid, { qty: newQty });
      if (delta > 0) returned.push(`${cache.products[pi].code} +${delta}`);
    }
    if (returned.length) showToast('Back to inventory: ' + returned.join(', '));
    closeModal(); renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function delOrder(id) {
  if (!confirm('Delete this order permanently?')) return;
  try {
    await dbDelete('orders', id);
    cache.orders = cache.orders.filter(x => x.id !== id);
    showToast('Order deleted'); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// Cancelling an order returns its products to inventory and marks it
// Cancelled — it is never deleted (the owner wants every cancelled order kept;
// see them with "Show cancelled"). Stock is only restored if it hasn't already
// been returned (warehouse_confirmed).
async function cancelOrder(id) {
  const order = cache.orders.find(x => x.id === id);
  if (!order) return;
  if (order.status === 'Cancelled') { showToast('Already cancelled'); return; }
  // Phase 3: an order that was already SENT TO PREP must not just vanish — if
  // it's cancelled now, the prep staff could ship it by mistake. So instead of
  // deleting it we keep it on the board, flagged "DO NOT SHIP", and raise a
  // sticky popup+alarm until a prep employee acknowledges it. Orders cancelled
  // BEFORE reaching prep carry no shipping risk; they are simply marked Cancelled.
  // Only an order the prep center already PREPARED raises the DO NOT SHIP
  // alarm. One that was sent but not prepared yet is kept as "failed before
  // preparing" (it simply drops off the prep queue).
  const prepared = !!order.picker_prepared_at;
  const sentToPrep = !!order.sent_to_picker_at;
  const msg = prepared
    ? 'Cancel this order?\nIt was already prepared, so the prep center gets a "DO NOT SHIP" popup until they acknowledge it, and its stock goes back to inventory.'
    : sentToPrep
    ? 'Cancel this order?\nIt is marked "failed before preparing" and removed from the prep queue; its stock goes back to inventory.'
    : 'Cancel this order?\nIt is marked Cancelled (kept, not deleted) and its products go back to inventory.';
  if (!confirm(msg)) return;
  try {
    if (!order.warehouse_confirmed) {
      for (const op of (order.products || [])) {
        const pi = cache.products.findIndex(p => p.code === op.code);
        if (pi >= 0) {
          const restored = parseInt(cache.products[pi].qty || 0) + parseInt(op.qty || 1);
          cache.products[pi].qty = restored;
          await dbUpdate('products', cache.products[pi].id, { qty: restored });
        }
      }
    }
    if (prepared) {
      const patch = {
        status: 'Cancelled', customer_confirmed: false, confirm_outcome: 'cancelled', cancel_stage: 'after_prep',
        post_prep_cancel_at: new Date().toISOString(), post_prep_cancel_ack_at: null,
      };
      await dbUpdate('orders', id, patch);
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...patch };
      try { logAudit('order.cancel_after_prep', { entity: 'orders', entity_id: order.code || id, summary: 'Order cancelled after being sent to prep — flagged DO NOT SHIP' }); } catch (_) {}
      showToast('⚠️ Cancelled after prep — flagged for the prep center');
    } else if (sentToPrep) {
      const patch = { status: 'Cancelled', customer_confirmed: false, confirm_outcome: 'cancelled', cancel_stage: 'before_prep' };
      await dbUpdate('orders', id, patch);
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...patch };
      try { logAudit('order.cancel_before_prep', { entity: 'orders', entity_id: order.code || id, summary: 'Order cancelled before it was prepared' }); } catch (_) {}
      showToast('Order cancelled — failed before preparing, stock restored ✓');
    } else {
      const patch = { status: 'Cancelled', customer_confirmed: false, confirm_outcome: 'cancelled', cancel_stage: 'before_prep' };
      await dbUpdate('orders', id, patch);
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...patch };
      try { logAudit('order.cancel', { entity: 'orders', entity_id: order.code || id, summary: 'Order cancelled (kept, stock restored)' }); } catch (_) {}
      showToast('Order cancelled — kept as Cancelled, stock restored ✓');
    }
    closeModal(); renderAllKeepScroll();
    if (typeof renderPostPrepCancelAlert === 'function') renderPostPrepCancelAlert();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function confirmWarehouse(id) {
  if (!confirm('Confirm you have received this order back in your warehouse?')) return;
  const order = cache.orders.find(x => x.id === id);
  if (!order) return;
  // Snapshot per-product qty before mutation so Undo subtracts the exact
  // same amount it added (not what the product's qty happens to be later).
  const prevWh = order.warehouse_confirmed;
  const stockDeltas = []; // { productId, pi, added }
  try {
    for (const op of (order.products || [])) {
      const pi = cache.products.findIndex(p => p.code === op.code);
      if (pi >= 0) {
        const added = parseInt(op.qty || 1);
        const restored = parseInt(cache.products[pi].qty || 0) + added;
        cache.products[pi].qty = restored;
        await dbUpdate('products', cache.products[pi].id, { qty: restored });
        stockDeltas.push({ productId: cache.products[pi].id, pi, added });
      }
    }
    await dbUpdate('orders', id, { warehouse_confirmed: true });
    const i = cache.orders.findIndex(x => x.id === id);
    if (i >= 0) cache.orders[i].warehouse_confirmed = true;
    showToast('Stock restored to inventory ✓');
    closeModal(); renderAllKeepScroll();
    renderWarehouseFab();
    pushUndo(`أُعيد للمخزن · ${order.code || ''}`, async () => {
      // Revert stock: subtract exactly what we added.
      for (const { productId, pi, added } of stockDeltas) {
        const cur = cache.products[pi]?.qty ?? 0;
        const next = Math.max(0, parseInt(cur) - added);
        cache.products[pi].qty = next;
        await dbUpdate('products', productId, { qty: next });
      }
      await dbUpdate('orders', id, { warehouse_confirmed: prevWh ?? false });
      const i2 = cache.orders.findIndex(x => x.id === id);
      if (i2 >= 0) cache.orders[i2].warehouse_confirmed = prevWh ?? false;
      renderAllKeepScroll();
      renderWarehouseFab();
    });
  } catch (e) { showToast('Error: ' + e.message); }
}

// Undo a warehouse confirmation: remove the stock that was added back and mark the
// order as not-yet-received (so it counts as owed again).
async function undoWarehouse(id) {
  if (!confirm('Undo "received in warehouse"? This removes the restored stock and marks it as not yet received.')) return;
  const order = cache.orders.find(x => x.id === id);
  if (!order) return;
  const prevWh = order.warehouse_confirmed;
  const stockDeltas = []; // { productId, pi, removed }
  try {
    for (const op of (order.products || [])) {
      const pi = cache.products.findIndex(p => p.code === op.code);
      if (pi >= 0) {
        const removed = parseInt(op.qty || 1);
        const newQty = Math.max(0, parseInt(cache.products[pi].qty || 0) - removed);
        cache.products[pi].qty = newQty;
        await dbUpdate('products', cache.products[pi].id, { qty: newQty });
        stockDeltas.push({ productId: cache.products[pi].id, pi, removed });
      }
    }
    await dbUpdate('orders', id, { warehouse_confirmed: false });
    const i = cache.orders.findIndex(x => x.id === id);
    if (i >= 0) cache.orders[i].warehouse_confirmed = false;
    showToast('Reverted — marked as not yet received');
    closeModal(); renderAllKeepScroll();
    renderWarehouseFab();
    pushUndo(`تراجع عن الإرجاع للمخزن · ${order.code || ''}`, async () => {
      // Revert stock: add back exactly what we subtracted.
      for (const { productId, pi, removed } of stockDeltas) {
        const cur = cache.products[pi]?.qty ?? 0;
        const next = parseInt(cur) + removed;
        cache.products[pi].qty = next;
        await dbUpdate('products', productId, { qty: next });
      }
      await dbUpdate('orders', id, { warehouse_confirmed: prevWh ?? true });
      const i2 = cache.orders.findIndex(x => x.id === id);
      if (i2 >= 0) cache.orders[i2].warehouse_confirmed = prevWh ?? true;
      renderAllKeepScroll();
      renderWarehouseFab();
    });
  } catch (e) { showToast('Error: ' + e.message); }
}

// Update the per-order buy-price snapshot only (does not touch stock, sell prices,
// totals, or the product's system-wide buy price).
// Trigger the serverless Meta ad-spend sync, then reload so the media
// buyer's 20% picks up the fresh numbers. Surfaces Meta/config errors.
async function syncMetaAds() {
  showToast('Syncing Meta ad spend…');
  try {
    // Re-read the last 120 days each time, so any day the nightly job missed
    // is filled in (Meta also revises spend for a few days after).
    const res = await fetch('/api/meta-sync?days=120', {
      method: 'POST',
      headers: (typeof accessToken !== 'undefined' && accessToken)
        ? { Authorization: `Bearer ${accessToken}` } : {},
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast('Meta sync: ' + (d.error || ('HTTP ' + res.status)));
      return;
    }
    try { cache.metaAdSpend = await dbFetch('meta_ad_spend_daily', { order: 'spend_date.desc' }) || []; } catch (_) {}
    renderAll();
    showToast(`Meta synced ✓ ${d.rows || 0} rows (${d.since}→${d.until}${d.currency ? ', ' + d.currency : ''})`);
  } catch (e) {
    showToast('Meta sync failed: ' + e.message);
  }
}
window.syncMetaAds = syncMetaAds;

// ── AUDIT LOG VIEWER ───────────────────────────────────────────────
// Reads the last 200 audit entries (admin-only table) and shows them in
// a modal: when, action, summary, old → new. Read-only.
async function openAuditLog() {
  let rows = [];
  try {
    rows = await dbFetch('audit_log', { order: 'at.desc', filter: 'limit=200' });
  } catch (e) {
    showToast('Audit log read failed: ' + (e && e.message));
    return;
  }
  const esc2 = (s) => esc(String(s == null ? '' : s));
  const fmtVal = (v) => {
    if (v == null) return '';
    try { return esc2(typeof v === 'string' ? v : JSON.stringify(v)); } catch { return ''; }
  };
  const body = (Array.isArray(rows) && rows.length)
    ? rows.map(r => `
        <tr>
          <td style="padding:6px 8px;font-family:var(--f-mono,monospace);font-size:11px;white-space:nowrap;color:var(--muted)">${esc2(String(r.at || '').slice(0, 16).replace('T', ' '))}</td>
          <td style="padding:6px 8px"><span class="badge b-orange" style="font-size:10px">${esc2(r.action)}</span></td>
          <td style="padding:6px 8px;font-size:12px">${esc2(r.summary || '')}</td>
          <td style="padding:6px 8px;font-size:11px;color:#dc2626;max-width:180px;overflow:hidden;text-overflow:ellipsis">${fmtVal(r.old_value)}</td>
          <td style="padding:6px 8px;font-size:11px;color:#16a34a;max-width:180px;overflow:hidden;text-overflow:ellipsis">${fmtVal(r.new_value)}</td>
        </tr>`).join('')
    : '<tr><td colspan="5" style="padding:20px;text-align:center;color:var(--muted)">No audit entries yet — they appear as you edit buy prices, save invoices, or sync stock.</td></tr>';
  const html = `
    <div class="modal" style="max-width:1000px">
      <span class="modal-handle"></span>
      <div class="modal-header">
        <span class="modal-title">📋 Audit log — manual money changes</span>
        <button class="close-btn" onclick="closeModal()">✕</button>
      </div>
      <div style="padding:4px 2px">
        <div style="padding:0 14px 10px;font-size:12px;color:var(--muted)">Latest ${Array.isArray(rows) ? rows.length : 0} changes. The database stamps who &amp; when from your login — it can't be forged.</div>
        <div class="table-wrap" style="margin:0 2px">
          <table style="width:100%">
            <thead><tr><th>When</th><th>Action</th><th>What</th><th>Old</th><th>New</th></tr></thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </div>
    </div>`;
  const overlay = document.getElementById('overlay');
  overlay.innerHTML = html;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}
window.openAuditLog = openAuditLog;

async function saveOrderBuyPrices(id) {
  const o = cache.orders.find(x => x.id === id);
  if (!o) return;
  const newProducts = (o.products || []).map((p, idx) => {
    const el = document.getElementById('bp-' + idx);
    const v = el ? el.value : '';
    const bp = (v !== '' && v != null) ? (parseFloat(v) || 0) : lineBuyPrice(p, cache.products);
    return { ...p, buy_price: bp };
  });
  try {
    const oldBrief = (o.products || []).map(p => ({ code: p.code, buy_price: lineBuyPrice(p, cache.products) }));
    await dbUpdate('orders', id, { products: newProducts });
    const i = cache.orders.findIndex(x => x.id === id);
    if (i >= 0) cache.orders[i].products = newProducts;
    logAudit('order.buy_price', {
      entity: 'orders', entity_id: o.code || id,
      summary: `Edited buy prices on order ${o.code || id}`,
      old_value: oldBrief,
      new_value: newProducts.map(p => ({ code: p.code, buy_price: p.buy_price })),
    });
    showToast('Buy prices updated for this order ✓');
    closeModal(); renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}

function viewOrder(id) {
  const o = cache.orders.find(x => x.id === id);
  if (!o) return;
  const statuses = ['Processing', 'In Transit', 'Heading to Customer', 'Delivered', 'On its way to me', 'Returned', 'Awaiting Action', 'Cancelled'];
  const prHtml = (o.products || []).map((p, idx) => {
    const pr = cache.products.find(pp => pp.code === p.code);
    const unitPrice = parseFloat(p.sell_price ?? p.price ?? 0);
    const line = unitPrice * parseInt(p.qty || 1);
    const bp = lineBuyPrice(p, cache.products);
    return `<tr><td>${esc(pr?.name || p.name || p.code)}</td><td style="text-align:center">${p.qty}</td><td>EGP ${fmt(unitPrice)}</td><td>EGP ${fmt(line)}</td><td style="text-align:center"><input type="number" min="0" id="bp-${idx}" value="${bp}" style="width:88px;padding:5px 6px" inputmode="decimal"></td></tr>`;
  }).join('');
  const feedbackUrl = `${window.location.origin}/feedback.html?order=${o.code}`;
  const waText = encodeURIComponent(`أهلاً ${o.customer_name} 😊\nشكراً لتسوقك من بروتيك! 🔧\n\nنرجو منك تقييم تجربتك:\n${feedbackUrl}\n\nرأيك يهمنا 🙏`);
  const waPhone = o.phone.startsWith('0') ? '2' + o.phone : o.phone;
  const waLink = `https://wa.me/${waPhone}?text=${waText}`;

  // Manual order-confirmation message (no API): opens WhatsApp with a pre-filled
  // request asking the customer to reply تأكيد / إلغاء. You then record their reply
  // with the ✅ / ❌ buttons below.
  const confirmProducts = Array.isArray(o.products)
    ? o.products.map(p => `• ${p.name || p.code} × ${p.qty || 1} — ${((p.sell_price || p.price || 0) * (p.qty || 1)).toLocaleString('ar-EG')} ج.م`).join('\n')
    : '';
  const confirmText = encodeURIComponent(
`مرحباً ${o.customer_name}

شكراً لطلبك من *بروتيك*
تم تجهيز طلبك وجاري الشحن.

*تفاصيل الطلب:*
${confirmProducts}

رسوم الشحن: ${o.est_shipping || 0} ج.م
*الإجمالي الكلي: ${o.total || 0} ج.م*

فتح الشحنة قبل الاستلام: ${o.allow_open ? 'متاح' : 'غير متاح'}

*كود الشحن: ${o.ship_code || 'سيتم إرساله قريباً'}*
تتبع شحنتك: ${courierTrackUrl(o)}

بروتيك — الشغل عليك والعدة علينا
protechstores.com

برجاء تأكيد الطلب بإرسال كلمة *تأكيد* في رسالة`
  );
  const confirmLink = `https://wa.me/${waPhone}?text=${confirmText}`;
  const cc = o.customer_confirmed;
  const ccBadge = cc === true
    ? `<span style="color:#16a34a;font-weight:800;font-size:13px;display:inline-flex;align-items:center;gap:6px">✅ Customer confirmed</span>`
    : cc === false
    ? `<span style="color:#dc2626;font-weight:800;font-size:13px;display:inline-flex;align-items:center;gap:6px">❌ Customer cancelled</span>`
    : `<span style="color:#92702a;font-weight:700;font-size:13px;display:inline-flex;align-items:center;gap:6px">⏳ Awaiting customer confirmation</span>`;

  document.getElementById('m-detail-body').innerHTML = `
    ${o.status === 'Awaiting Action' ? `<div style="background:#dc2626;color:#fff;font-weight:800;font-size:16px;text-align:center;padding:14px;border-radius:10px;margin-bottom:14px">⚠️ هذا الطلب يحتاج إجراء — AWAITING ACTION</div>` : ''}
    ${o.allow_open ? `<div style="background:#F26A21;color:#fff;font-weight:800;font-size:15px;text-align:center;padding:12px;border-radius:10px;margin-bottom:14px">📦 العميل يسمح بفتح الشحنة قبل الاستلام — OPEN PACKAGE ALLOWED</div>` : ''}
    <div id="order-tracker-${id}" style="background:#fafafa;border:1px solid #eee;border-radius:10px;padding:14px;margin-bottom:16px;display:flex;justify-content:center">
      ${orderTrackerHTML(o)}
    </div>
    <div class="detail-grid">
      <div><div class="detail-label">Order Code</div><strong>${esc(o.code)}</strong></div>
      <div><div class="detail-label">Date</div>${esc(o.date)}</div>
      <div><div class="detail-label">Customer</div><strong>${esc(o.customer_name)}</strong></div>
      <div><div class="detail-label">Phone</div>${esc(o.phone)}</div>
      <div><div class="detail-label">Second Phone</div>${esc(o.second_phone) || '—'}</div>
      <div><div class="detail-label">City</div><strong>${esc(o.city) || '—'}</strong></div>
      <div><div class="detail-label">Address</div>${esc(o.address) || '—'}</div>
      <div><div class="detail-label">Shipping Code</div>${o.ship_code ? `<a href="${courierTrackUrl(o)}" target="_blank" rel="noopener">${esc(o.ship_code)}</a>${o.courier ? ' (' + esc(o.courier) + ')' : ''}` : (o.ship_error ? `<span style="color:#dc2626">Not sent: ${esc(o.ship_error)}</span>` : '—')}</div>
      ${o.courier === 'aramex' ? `<div><div class="detail-label">Aramex status</div>${esc(o.courier_status || '—')}${o.courier_status_at ? `<div style="font-size:11px;color:var(--muted)">${esc(String(o.courier_status_at).slice(0, 16).replace('T', ' '))}</div>` : ''}</div>
      <div><div class="detail-label">Label</div>${o.shipping_label_url ? `<a href="${esc(o.shipping_label_url)}" target="_blank" rel="noopener">🖨️ Print label</a>` : '—'}</div>
      <div><div class="detail-label">Aramex charge (estimated)</div>EGP ${fmt(o.calc_shipping || 0)}</div>
      <div style="grid-column:1/-1"><div class="detail-label">Aramex collects</div>
        ${o.ship_cod != null ? `EGP ${fmt(o.ship_cod)} on AWB ${esc(o.ship_code || '')}` : 'EGP ' + fmt(codToCollect(o))}
        ${aramexAmountOutdated(o) ? ` <span class="badge b-danger">⚠️ Customer now owes EGP ${fmt(codToCollect(o))}</span>` : ''}
        ${aramexUntouched(o) ? ` <button class="btn btn-ghost btn-xs" onclick="recreateAramexShipment('${id}')">🔄 New Aramex shipment for EGP ${fmt(codToCollect(o))}</button>` : ''}
      </div>` : ''}
      <div><div class="detail-label">Est. Shipping</div>EGP ${fmt(o.est_shipping || 0)}</div>
      <div style="grid-column:1/-1"><div class="detail-label">Open Package</div>
        <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-weight:700">
          <input type="checkbox" id="d-allowopen" ${o.allow_open ? 'checked' : ''} style="width:18px;height:18px;accent-color:#F26A21">
          <span>📦 Customer wants to open the package before paying</span>
        </label></div>
      ${o.notes ? `<div style="grid-column:1/-1"><div class="detail-label">Notes</div>${esc(o.notes)}</div>` : ''}
    </div>
    <div class="table-wrap" style="margin-bottom:8px">
      <table>
        <thead><tr><th>Product</th><th style="text-align:center">Qty</th><th>Unit Price</th><th>Subtotal</th><th style="text-align:center">Buy Price</th></tr></thead>
        <tbody>${prHtml}</tbody>
      </table>
    </div>
    <div style="display:flex;justify-content:flex-end;margin-bottom:16px">
      <button class="btn btn-ghost btn-sm" onclick="saveOrderBuyPrices('${id}')">💾 Save buy prices (this order only)</button>
    </div>
    <div style="text-align:right;font-weight:800;font-size:15px;color:var(--orange);margin-bottom:${(parseFloat(o.prepaid_amount) || 0) > 0 ? '4px' : '16px'}">Order Total: EGP ${fmt(o.total)}</div>
    ${(parseFloat(o.prepaid_amount) || 0) > 0 ? `<div style="text-align:right;font-size:13px;margin-bottom:16px">💵 Deposit paid: <b>EGP ${fmt(o.prepaid_amount)}</b> · Aramex collects: <b style="color:#16a34a">EGP ${fmt(codToCollect(o))}</b></div>` : ''}
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px;margin-bottom:16px">
      <div style="font-weight:800;font-size:13px;color:#92400e;margin-bottom:8px">💵 Deposit paid before shipping (Vodafone Cash / InstaPay / transfer)</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input type="number" id="d-prepaid" value="${(parseFloat(o.prepaid_amount) || 0) > 0 ? o.prepaid_amount : ''}" placeholder="Amount EGP" inputmode="decimal" style="width:140px">
        <select id="d-prepaid-method" style="width:auto">
          ${['Vodafone Cash', 'InstaPay', 'Bank transfer', 'Other wallet', 'Cash'].map(m => `<option${o.prepaid_method === m ? ' selected' : ''}>${m}</option>`).join('')}
        </select>
        <button class="btn btn-ghost btn-sm" onclick="saveDeposit('${id}')">💾 Save deposit</button>
      </div>
      <div style="font-size:11px;color:#92400e;margin-top:6px">Aramex will collect the order total minus this deposit. If the Aramex shipment already exists, you'll be asked to replace it (Aramex can't edit amounts).${Array.isArray(o.replaced_ship_codes) && o.replaced_ship_codes.length ? `<br>⚠️ Replaced AWBs to cancel with Aramex: <b>${o.replaced_ship_codes.map(x => esc(x.awb)).join(', ')}</b>` : ''}</div>
    </div>
    <div class="form-row">
      <div class="form-group"><label>Actual Shipping Cost (EGP)</label><input type="number" id="d-ship" value="${o.actual_shipping || ''}" placeholder="0" inputmode="decimal"></div>
      <div class="form-group"><label>Cancellation Reason</label><input id="d-reason" value="${esc(o.cancel_reason)}" placeholder="If applicable"></div>
    </div>
    <div class="form-group"><label>Order Status</label>
      <select id="d-status">${statuses.map(s => `<option${o.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
    </div>
    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px;margin:6px 0 14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center">
      <span style="font-weight:800;font-size:13px;color:#166534">Confirm order via WhatsApp</span>
      ${ccBadge}
      <div style="flex-basis:100%;height:0"></div>
      <a href="${confirmLink}" target="_blank" onclick="markConfirmSent('${id}')"
        style="display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700;font-size:13px">
        📲 Send shipping confirmation
      </a>
      <button class="btn" style="background:#16a34a;color:#fff" onclick="setConfirm('${id}',true)">✅ Confirmed</button>
      <button class="btn" style="background:#dc2626;color:#fff" onclick="setConfirm('${id}',false)">❌ Cancelled</button>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
      <button class="btn btn-primary" onclick="saveDetail('${id}')">Save Changes</button>
      ${o.status === 'Delivered' ? `<a href="${waLink}" target="_blank" class="btn btn-wa" onclick="markFeedbackSent('${id}')">WhatsApp Feedback</a>` : ''}
      ${o.status === 'Delivered' ? `<button class="btn btn-ghost" onclick="openFeedback('${o.code}')">Add Manual Feedback</button>` : ''}
      ${(o.status === 'Returned' || o.status === 'On its way to me') && !o.warehouse_confirmed ? `
        <span style="color:#c2410c;font-size:13px;font-weight:700;display:flex;align-items:center;gap:6px;background:#fff7ed;border:1px solid #fed7aa;padding:6px 10px;border-radius:8px">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          ⏳ لم يتم الاستلام في المخزن بعد — Not yet received at warehouse
        </span>` : ''}
      ${(o.status === 'Returned' || o.status === 'On its way to me') && o.warehouse_confirmed ? `
        <span style="color:#16a34a;font-size:13px;font-weight:700;display:flex;align-items:center;gap:6px;background:#ecfdf5;border:1px solid #a7f3d0;padding:6px 10px;border-radius:8px">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          ✅ تم الاستلام في المخزن — Received at warehouse (stock restored)
        </span>
        <button class="btn btn-ghost btn-xs" onclick="undoWarehouse('${id}')">Undo</button>` : ''}
    </div>`;
  showModal('tpl-detail');
}

async function saveDetail(id) {
  const cancel_reason = document.getElementById('d-reason').value;
  const status = document.getElementById('d-status').value;
  const allow_open = !!document.getElementById('d-allowopen')?.checked;
  // Cancelling restores stock and deletes the order entirely.
  if (status === 'Cancelled') { await cancelOrder(id); return; }
  const actual_shipping = parseFloat(document.getElementById('d-ship').value || 0);
  try {
    await dbUpdate('orders', id, { actual_shipping, cancel_reason, status, allow_open });
    const i = cache.orders.findIndex(x => x.id === id);
    if (i >= 0) cache.orders[i] = { ...cache.orders[i], actual_shipping, cancel_reason, status, allow_open };
    showToast('Order updated ✓'); closeModal(); renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// Record the customer's reply to the manual WhatsApp confirmation request.
// confirmed=true  -> customer_confirmed=true
// confirmed=false -> customer_confirmed=false AND status -> Cancelled
async function setConfirm(id, confirmed) {
  // Customer declined → cancel the order (restore stock + delete).
  if (!confirmed) { await cancelOrder(id); return; }
  try {
    await dbUpdate('orders', id, { customer_confirmed: true });
    const i = cache.orders.findIndex(x => x.id === id);
    if (i >= 0) cache.orders[i] = { ...cache.orders[i], customer_confirmed: true };
    showToast('Order confirmed ✓');
    closeModal(); renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// Phase 12 — record a confirmation made over the PHONE (when the customer
// didn't tap the WhatsApp button). Clears the needs-call flag and stamps the
// outcome so reporting can tell button vs call confirmations apart.
async function markConfirmedByCall(id) {
  try {
    const patch = { customer_confirmed: true, confirm_outcome: 'confirmed_call', needs_call: false };
    // Rule (Dec 2026): auto-send to prep only when Bosta rates the customer
    // Medium or High; otherwise it waits for a manual "📦 Send to prep".
    const cur = cache.orders.find(o => o.id === id);
    if (cur && cur.status === 'Processing' && !cur.sent_to_picker_at && bostaAutoPrepOk(cur)) patch.sent_to_picker_at = new Date().toISOString();
    await dbUpdate('orders', id, patch);
    const i = cache.orders.findIndex(o => o.id === id);
    if (i >= 0) cache.orders[i] = { ...cache.orders[i], ...patch };
    try { logAudit('order.confirm_call', { entity: 'orders', entity_id: (i >= 0 ? cache.orders[i].code : id), summary: 'Order confirmed by phone call' }); } catch (_) {}
    showToast(patch.sent_to_picker_at ? '✅ Confirmed by phone — sent to prep'
      : (cur && cur.status === 'Processing' && !cur.sent_to_picker_at ? '✅ Confirmed — held (Bosta not Medium/High): press 📦 Send to prep yourself' : '✅ Order confirmed by phone'));
    renderAllKeepScroll();
  } catch (e) { showToast('Error: ' + e.message); }
}
window.markConfirmedByCall = markConfirmedByCall;

// ── RETURNS ──
function renderReturns() {
  // A return only counts once the order is explicitly set to "Returned".
  const rets = cache.orders.filter(o => o.status === 'Returned');
  const totalShip = rets.reduce((a, o) => a + parseFloat(o.actual_shipping || 0), 0);
  const inWarehouseLines = returnsAwaitingSupplier();
  const inWarehouseUnits = inWarehouseLines.reduce((s, l) => s + l.qty, 0);
  document.getElementById('ret-stats').innerHTML = `
    <div class="stat-card red"><div class="stat-val">${rets.length}</div><div class="stat-label">Total Returns</div></div>
    <div class="stat-card orange"><div class="stat-val">EGP ${fmt(totalShip)}</div><div class="stat-label">Total Return Shipping</div></div>
    <div class="stat-card blue"><div class="stat-val">${inWarehouseUnits}</div><div class="stat-label">pcs in the Elashry list</div></div>`;
  document.getElementById('ret-tbody').innerHTML = rets.length ? rets.map(o => `
    <tr>
      <td><strong>${esc(o.customer_name)}</strong></td>
      <td>${esc(o.phone)}</td>
      <td>${esc(o.cancel_reason) || '—'}</td>
      <td>EGP ${fmt(o.actual_shipping || 0)}</td>
      <td>${esc(o.date)}</td>
    </tr>`).join('') : '<tr><td colspan="5"><div class="empty"><div class="empty-icon">↩️</div>No returns</div></td></tr>';
}

// Collect every product line of every order in the Elashry list — i.e.
// status=Returned AND pending_elashry_at is set. The disposition
// (reused / sent_back / null) travels with each entry so the popup
// renderer can decide what to show for it; we no longer SKIP dispositioned
// lines here, because the admin complained a 2-line order was showing
// only one line in the pending list when the other line still carried
// an old supplier_return_status. Keeping every line visible with its
// current state is both the honest answer and the fix.
function returnsAwaitingSupplier() {
  const products = cache.products || [];
  const rets = (cache.orders || []).filter(o =>
    o.status === 'Returned' && !!o.pending_elashry_at
  );
  const out = [];
  for (const o of rets) {
    const items = Array.isArray(o.products) ? o.products : [];
    items.forEach((p, idx) => {
      const sysProd = products.find(pp => pp.code === p.code);
      out.push({
        orderId: o.id,
        orderCode: o.code,
        customer: o.customer_name || '',
        returnedDate: o.date || o.returned_at || '',
        lineIdx: idx,
        code: p.code || '',
        // Prefer the live inventory name — the View modal (viewOrder) does
        // the same, and when a product has been renamed since the order was
        // placed the stale snapshot on the order line is confusing (admin
        // sees one name in View and a different one here). Falls back to
        // the snapshot and then the code.
        name: sysProd?.name || p.name || p.code || '(no name)',
        qty: parseInt(p.qty || 1),
        buyPrice: lineBuyPrice(p, products),
        status: p.supplier_return_status || null,
      });
    });
  }
  return out;
}

// ── Simple session-scoped undo stack ──────────────────────────────
// Each entry: { label, revert: async () => void }. Mutators call
// pushUndo(label, revertFn) immediately after a successful write;
// the floating ↶ button on the orders screen pops the top entry and
// runs revert(). State is in-memory only, cleared on page reload —
// that's intentional: undo is for "oh, wrong row" within a session,
// not for long-term rollback.
const _undoStack = [];
const UNDO_LIMIT = 25;
function pushUndo(label, revert) {
  _undoStack.push({ label, revert });
  if (_undoStack.length > UNDO_LIMIT) _undoStack.shift();
  renderUndoFab();
}
function renderUndoFab() {
  const btn = document.getElementById('orders-undo-fab');
  const lbl = document.getElementById('orders-undo-fab-label');
  if (!btn) return;
  const top = _undoStack[_undoStack.length - 1];
  if (!top) { btn.style.display = 'none'; return; }
  btn.style.display = 'inline-flex';
  if (lbl) lbl.textContent = top.label || '';
}
async function undoLastOrdersAction() {
  const top = _undoStack.pop();
  if (!top) return;
  renderUndoFab();
  try {
    await top.revert();
    showToast('✓ Undone');
  } catch (e) {
    _undoStack.push(top);
    renderUndoFab();
    showToast('Undo failed: ' + e.message);
  }
}
window.undoLastOrdersAction = undoLastOrdersAction;

// Open the Elashry pending-returns list as a modal, triggered by the
// sticky floating button pinned to the bottom of the Orders screen. All
// the real rendering happens in renderElashryPopup(), which is also what
// the per-row Remove and the orders-row toggle call back into when the
// popup is already open — so the list stays live without closing.
function openElashryReturnsPopup() {
  showModal('tpl-elashry-returns');
  renderElashryPopup();
}
window.openElashryReturnsPopup = openElashryReturnsPopup;

// Keep the FAB badge in sync with the real pending count. Hidden entirely
// when nothing is pending so the button doesn't claim screen real estate
// in the empty state. Called from renderOrders (list redraws) and from
// the two mutators (toggle + ✕ remove) so every click updates it.
function renderElashryFab() {
  const btn = document.getElementById('elashry-fab');
  const badge = document.getElementById('elashry-fab-count');
  if (!btn || !badge) return;
  // Count only OPEN lines (not yet reused / sent_back). Dispositioned
  // lines are still visible inside the popup for context, but a badge
  // that includes them would overstate "pending" and make the admin
  // chase phantom items.
  const total = returnsAwaitingSupplier().filter(l => !l.status).reduce((s, l) => s + l.qty, 0);
  badge.textContent = String(total);
  // Always visible on the orders screen (it lives inside #screen-orders, so
  // it's naturally hidden on every other screen). Previously we hid it when
  // the count was 0 — that cost discoverability when the list was briefly
  // empty or hadn't been loaded yet, so the admin couldn't find the button
  // at all. Keep it always in view; the badge communicates the state.
  btn.style.display = 'inline-flex';
}
window.renderElashryFab = renderElashryFab;

// True when the Elashry popup is currently open — handlers use this to
// refresh its content after they mutate state so the admin sees changes
// immediately. We check for the body ID so an overlay showing something
// else doesn't accidentally pick up a re-render.
function isElashryPopupOpen() {
  return !!document.getElementById('m-elashry-body');
}

// Shim: the Elashry popup used to be split from a separate warehouse
// popup. The split is gone now (everything lives in قائمة الأشري), but
// mutators still call isWarehousePopupOpen() / renderWarehousePopup() /
// renderWarehouseFab() alongside their Elashry equivalents. Keep them
// as no-ops rather than hunting down every call site — net overhead is
// zero and the mutators stay readable.
function isWarehousePopupOpen() { return false; }
function renderWarehousePopup() { /* no-op — see shim comment above */ }
function renderWarehouseFab() { /* no-op — see shim comment above */ }

// Kept for internal reference by renderElashryPopup only (not called
// from any UI entry point now that the dedicated warehouse popup is
// gone).
function _unusedRenderWarehousePopup() {
  const body = document.getElementById('m-warehouse-body');
  if (!body) return;
  const lines = returnsInWarehouse();
  const sent = returnsSentToSupplier();

  const totalUnits = lines.reduce((s, l) => s + l.qty, 0);
  const byCode = new Map();
  for (const l of lines) {
    const row = byCode.get(l.code) || { code: l.code, name: l.name, qty: 0 };
    row.qty += l.qty;
    byCode.set(l.code, row);
  }
  const agg = Array.from(byCode.values()).sort((a, b) => b.qty - a.qty);

  const header = `
    <div style="padding:0 14px 10px;font-size:12px;color:var(--muted);line-height:1.55">
      كل القطع التي استلمتها في المخزن من مرتجعات العملاء ولم تُقرر مصيرها بعد. اختار لكل قطعة: <b>♻️ أعد الاستخدام</b> لتبقى في المخزون وتُستخدم في طلب جديد بنفس سعر الشراء، أو <b>📤 أعد لأشري</b> لتُرسَل للمورد بسعر شرائها الحالي (تظهر في السجل بالأسفل).
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:0 14px 10px">
      <span style="flex:1;font-size:12px;color:var(--muted);font-weight:600">${lines.length} سطر · ${agg.length} SKU · ${totalUnits} قطعة</span>
    </div>`;

  const main = !lines.length
    ? '<div class="empty" style="margin:20px 0"><div class="empty-icon">📥</div>لا توجد مرتجعات في المخزن حالياً<br><span style="font-size:12px;color:var(--muted);font-weight:400">المرتجعات تظهر هنا بعد الضغط على ✅ تم الاستلام في المخزن من شاشة الطلب</span></div>'
    : `<div class="table-wrap" style="margin:0 2px">
        <table>
          <thead><tr>
            <th>Code</th><th>Product</th><th style="text-align:center">Qty</th>
            <th>Buy price</th><th>Source order</th><th>Customer</th>
            <th>Returned</th><th style="text-align:center">Actions</th>
          </tr></thead>
          <tbody>${lines.map(l => `
            <tr>
              <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(l.code)}</td>
              <td>${esc(l.name)}${l.inElashryList ? ' <span class="badge b-warning" style="font-size:10px">في قائمة الأشري</span>' : ''}</td>
              <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700">× ${l.qty}</td>
              <td style="font-family:var(--f-mono,monospace)">EGP ${fmt(l.buyPrice)}</td>
              <td><span class="badge b-orange">${esc(l.orderCode || '—')}</span></td>
              <td style="font-size:12px">${esc(l.customer)}</td>
              <td style="font-family:var(--f-mono,monospace);font-size:12px;color:var(--muted)">${esc(l.returnedDate)}</td>
              <td style="text-align:center;white-space:nowrap">
                <button class="btn btn-dark btn-xs" title="أعد الاستخدام — تبقى في المخزون بنفس سعر الشراء" onclick="reuseWarehouseReturn('${l.orderId}', ${l.lineIdx})">♻️ أعد الاستخدام</button>
                <button class="btn btn-primary btn-xs" title="أعد لأشري بسعر الشراء الحالي" onclick="markReturnSentToElashry('${l.orderId}', ${l.lineIdx})">📤 أعد لأشري</button>
              </td>
            </tr>`).join('')}</tbody>
          <tfoot>
            <tr><th colspan="8" style="padding:12px 10px;background:var(--bg-2);text-align:start;font-size:13px;color:var(--ink-2)">📊 الإجمالي حسب المنتج (${agg.length} SKU · ${totalUnits} قطعة)</th></tr>
            ${agg.map(r => `
              <tr style="background:var(--bg-2)">
                <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</td>
                <td colspan="2">${esc(r.name)}</td>
                <td colspan="5" style="text-align:end;font-family:var(--f-mono,monospace);font-weight:700;color:#0891b2">× ${r.qty}</td>
              </tr>`).join('')}
          </tfoot>
        </table>
      </div>`;

  const sentUnits = sent.reduce((s, l) => s + l.qty, 0);
  const sentValue = sent.reduce((s, l) => s + l.qty * l.buyPrice, 0);
  const sentSection = sent.length ? `
    <div style="margin:18px 14px 4px;display:flex;flex-wrap:wrap;align-items:center;gap:8px">
      <span style="font-weight:800;font-size:13px">📜 تم إرسالها لأشري</span>
      <span style="font-size:12px;color:var(--muted)">${sent.length} سطر · ${sentUnits} قطعة · EGP ${fmt(sentValue)}</span>
    </div>
    <div class="table-wrap" style="margin:0 2px;opacity:.92">
      <table style="font-size:12px">
        <thead><tr>
          <th>Code</th><th>Product</th><th style="text-align:center">Qty</th>
          <th>Buy price</th><th>Source order</th><th>Sent at</th><th></th>
        </tr></thead>
        <tbody>${sent.map(l => `
          <tr>
            <td style="font-family:var(--f-mono,monospace)">${esc(l.code)}</td>
            <td>${esc(l.name)}</td>
            <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700">× ${l.qty}</td>
            <td style="font-family:var(--f-mono,monospace)">EGP ${fmt(l.buyPrice)}</td>
            <td><span class="badge b-orange">${esc(l.orderCode || '—')}</span></td>
            <td style="font-family:var(--f-mono,monospace);color:var(--muted)">${esc(String(l.sentAt).slice(0, 16).replace('T', ' '))}</td>
            <td style="text-align:center"><button class="btn btn-ghost btn-xs" title="رجّع إلى المخزن" onclick="unmarkReturnSentToElashry('${l.orderId}', ${l.lineIdx})">↶ تراجع</button></td>
          </tr>`).join('')}</tbody>
      </table>
    </div>` : '';

  body.innerHTML = header + main + sentSection;
}

// Reuse-in-another-order: mark the line as reused AND stamp a buy_price
// snapshot so later reports can see exactly what the admin considered
// the value of the reused unit at that moment. Separate from the plain
// markReturnReused (which the Elashry popup's ✕ button uses with just a
// confirm) because the user explicitly asked for "same buying price and
// same everything" to be preserved on reuse.
async function reuseWarehouseReturn(orderId, lineIdx) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const items = Array.isArray(o.products) ? o.products.slice() : [];
  if (lineIdx < 0 || lineIdx >= items.length) return;
  const line = items[lineIdx];
  if (!line) return;
  const bp = lineBuyPrice(line, cache.products || []);
  const prev = { ...line };
  if (!confirm(`♻️ "${line.name || line.code}" × ${line.qty || 1} سيتم استخدامه مرة أخرى بسعر شراء EGP ${fmt(bp)}.\nيبقى في المخزون — متابعة؟`)) return;
  items[lineIdx] = {
    ...line,
    supplier_return_status: 'reused',
    supplier_return_buy_price: bp,
    supplier_return_sent_at: new Date().toISOString(),
  };
  try {
    await dbUpdate('orders', orderId, { products: items });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = items;
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
    renderElashryFab();
    renderWarehouseFab();
    pushUndo(`أُعيد استخدامه · ${line.name || line.code}`, async () => {
      const o2 = cache.orders.find(x => x.id === orderId);
      if (!o2) return;
      const items2 = Array.isArray(o2.products) ? o2.products.slice() : [];
      items2[lineIdx] = prev;
      await dbUpdate('orders', orderId, { products: items2 });
      const i2 = cache.orders.findIndex(x => x.id === orderId);
      if (i2 >= 0) cache.orders[i2].products = items2;
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderOrders();
      renderElashryFab();
      renderWarehouseFab();
    });
    showToast(`♻️ ${line.name || line.code} · EGP ${fmt(bp)}`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.reuseWarehouseReturn = reuseWarehouseReturn;

// Returned orders physically received at the admin's warehouse that
// are not yet in the Elashry pending list. These are the "في المخزن"
// candidates — admin should push them to the Elashry list (or reuse
// them) rather than leaving them untracked. Line-level so the popup
// section can show per-product details, but add-to-list operates at
// the parent order (pending_elashry_at is per-order).
function returnsInWarehouseNotYetListed() {
  const products = cache.products || [];
  const rets = (cache.orders || []).filter(o =>
    o.status === 'Returned' && o.warehouse_confirmed === true && !o.pending_elashry_at
  );
  const out = [];
  for (const o of rets) {
    const items = Array.isArray(o.products) ? o.products : [];
    items.forEach((p, idx) => {
      // Skip anything already closed out from a previous session (shouldn't
      // happen when !pending_elashry_at, but guard anyway).
      if (p.supplier_return_status === 'reused' || p.supplier_return_status === 'sent_back') return;
      const sysProd = products.find(pp => pp.code === p.code);
      out.push({
        orderId: o.id,
        orderCode: o.code,
        customer: o.customer_name || '',
        returnedDate: o.date || '',
        lineIdx: idx,
        code: p.code,
        name: sysProd?.name || p.name || p.code,
        qty: parseInt(p.qty || 1),
        buyPrice: lineBuyPrice(p, products),
      });
    });
  }
  return out;
}

// Every physical warehouse-held return still awaiting disposition —
// whether or not it has been pushed to the Elashry list yet. This is
// what the 📥 في المخزن popup shows, because once a unit is physically
// in the admin's warehouse they want to decide its fate from one view:
// reuse it in another order, or hand it back to Elashry. Lines already
// closed out (reused/sent_back) are excluded.
//
// Treats `pending_elashry_at` as equivalent to a physical presence:
// adding an order to the Elashry list implies the admin has that unit
// in hand (that's why they're ready to ship it to the supplier), so
// those orders show up here even if the ✅ Received step was skipped.
function returnsInWarehouse() {
  const products = cache.products || [];
  const rets = (cache.orders || []).filter(o =>
    o.status === 'Returned' && (o.warehouse_confirmed === true || !!o.pending_elashry_at)
  );
  const out = [];
  for (const o of rets) {
    const items = Array.isArray(o.products) ? o.products : [];
    items.forEach((p, idx) => {
      if (p.supplier_return_status === 'reused' || p.supplier_return_status === 'sent_back') return;
      const sysProd = products.find(pp => pp.code === p.code);
      out.push({
        orderId: o.id,
        orderCode: o.code,
        customer: o.customer_name || '',
        returnedDate: o.date || '',
        lineIdx: idx,
        code: p.code,
        name: sysProd?.name || p.name || p.code,
        qty: parseInt(p.qty || 1),
        buyPrice: lineBuyPrice(p, products),
        inElashryList: !!o.pending_elashry_at,
      });
    });
  }
  return out;
}

// Lines already physically delivered to Elashry — marked sent_back with
// the buy_price snapshot the admin considered current at the moment of
// return. These populate the smaller history table under the pending
// list in the popup, newest first.
function returnsSentToSupplier() {
  const products = cache.products || [];
  const rets = (cache.orders || []).filter(o => o.status === 'Returned');
  const out = [];
  for (const o of rets) {
    const items = Array.isArray(o.products) ? o.products : [];
    items.forEach((p, idx) => {
      if (p.supplier_return_status !== 'sent_back') return;
      out.push({
        orderId: o.id,
        orderCode: o.code,
        customer: o.customer_name || '',
        returnedDate: o.date || '',
        sentAt: p.supplier_return_sent_at || '',
        lineIdx: idx,
        code: p.code,
        name: (products.find(pp => pp.code === p.code)?.name) || p.name || p.code,
        qty: parseInt(p.qty || 1),
        buyPrice: parseFloat(p.supplier_return_buy_price ?? lineBuyPrice(p, products)) || 0,
      });
    });
  }
  // Newest first by sentAt.
  out.sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));
  return out;
}

function renderElashryPopup() {
  const body = document.getElementById('m-elashry-body');
  if (!body) return;
  const lines = returnsAwaitingSupplier();
  const sent = returnsSentToSupplier();
  // "Open" = lines still awaiting a decision. Dispositioned lines (reused
  // / sent_back) stay in the table for visibility but don't inflate the
  // SKU totals footer or the header pending-piece count.
  const open = lines.filter(l => !l.status);
  const byCode = new Map();
  for (const l of open) {
    const row = byCode.get(l.code) || { code: l.code, name: l.name, qty: 0 };
    row.qty += l.qty;
    byCode.set(l.code, row);
  }
  const agg = Array.from(byCode.values()).sort((a, b) => b.qty - a.qty);
  const totalUnits = agg.reduce((s, r) => s + r.qty, 0);

  const header = `
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:0 14px 10px">
      <span style="flex:1;font-size:12px;color:var(--muted);font-weight:600">${lines.length} lines · ${agg.length} SKU · ${totalUnits} pcs</span>
      <button class="btn btn-primary btn-sm" onclick="sendReturnsToElashryWA()">📲 Send to Elashry</button>
      <button class="btn btn-ghost btn-sm" onclick="copyReturnsToElashry()">📋 Copy</button>
      ${lines.length ? '<button class="btn btn-dark btn-sm" onclick="markAllReturnsSentToElashry()" title="Mark the whole list as returned to the main warehouse">🏭 Return all to warehouse</button>' : ''}
    </div>
    <div style="padding:0 14px 10px;font-size:12px;color:var(--muted);line-height:1.55">
      Every order where you tap <b>📦 Send to Elashry list</b> on its row in the Orders screen appears here automatically. Each piece has two choices: <b>💰 Sell</b> keeps it in stock to be sold again in a new order at the same buy price, or <b>🏭 Return to main warehouse</b> moves it to the list below at its current buy price.
    </div>`;

  // Group pending lines by their source order so each order gets its own
  // header row with: the order code, customer, how many lines exist on
  // the order (DB truth), how many are still open, and a 🔄 reset button
  // that re-opens every dispositioned line of that order. The header's
  // "N lists · M open" badge is the diagnostic the admin asked for —
  // if the DB says the order has only 1 line when they expect 2, it
  // shows here instead of the UI silently hiding anything.
  const groups = new Map();
  for (const l of lines) {
    if (!groups.has(l.orderId)) {
      groups.set(l.orderId, { orderId: l.orderId, orderCode: l.orderCode, customer: l.customer, returnedDate: l.returnedDate, items: [] });
    }
    groups.get(l.orderId).items.push(l);
  }

  const renderRow = (l) => {
    const actions = l.status === 'reused'
      ? `<span class="badge b-success" style="font-size:11px">💰 Sold</span>
         <button class="btn btn-ghost btn-xs" title="Undo — back to the list" onclick="unmarkReturnSentToElashry('${l.orderId}', ${l.lineIdx})">↶</button>`
      : l.status === 'sent_back'
      ? `<span class="badge b-warning" style="font-size:11px">🏭 Back to warehouse</span>
         <button class="btn btn-ghost btn-xs" title="Undo — back to the list" onclick="unmarkReturnSentToElashry('${l.orderId}', ${l.lineIdx})">↶</button>`
      : `<button class="btn btn-dark btn-xs" title="Sell this piece — stays in stock at the same buy price" onclick="reuseWarehouseReturn('${l.orderId}', ${l.lineIdx})">💰 Sell</button>
         <button class="btn btn-primary btn-xs" title="Return to the main warehouse at the current buy price" onclick="markReturnSentToElashry('${l.orderId}', ${l.lineIdx})">🏭 Back to warehouse</button>`;
    return `<tr${l.status ? ' style="opacity:.78"' : ''}>
      <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(l.code || '—')}</td>
      <td>${esc(l.name)}</td>
      <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700">× ${l.qty}</td>
      <td>EGP ${fmt(l.buyPrice)}</td>
      <td style="font-family:var(--f-mono,monospace);font-size:12px;color:var(--muted)">${esc(l.returnedDate)}</td>
      <td style="text-align:center;white-space:nowrap">${actions}</td>
    </tr>`;
  };

  const pendingSection = !lines.length
    ? '<div class="empty" style="margin:20px 0"><div class="empty-icon">📦</div>No returns in the list right now<br><span style="font-size:12px;color:var(--muted);font-weight:400">Open the Orders screen and tap 📦 Send to Elashry list on any returned order</span></div>'
    : Array.from(groups.values()).map(g => {
        const openCount = g.items.filter(x => !x.status).length;
        const dispCount = g.items.length - openCount;
        return `<div style="margin:0 2px 14px">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;background:var(--bg-2);border-radius:8px 8px 0 0;border:1px solid var(--line);border-bottom:0">
            <span class="badge b-orange" style="font-size:12px">${esc(g.orderCode || '—')}</span>
            <span style="font-size:12px;font-weight:700">${esc(g.customer || '')}</span>
            <span style="font-size:11px;color:var(--muted)">${g.items.length} lines · ${openCount} open${dispCount ? ` · ${dispCount} closed` : ''}</span>
            ${dispCount ? `<button class="btn btn-ghost btn-xs" style="margin-inline-start:auto" title="Reopen all lines of this order" onclick="resetOrderLineDispositions('${g.orderId}')">🔄 إعادة فتح الكل</button>` : ''}
          </div>
          <div class="table-wrap" style="margin:0">
            <table style="margin:0">
              <thead><tr>
                <th>Code</th><th>Product</th><th style="text-align:center">Qty</th>
                <th>Buy price</th><th>Returned</th><th style="text-align:center">Actions</th>
              </tr></thead>
              <tbody>${g.items.map(renderRow).join('')}</tbody>
            </table>
          </div>
        </div>`;
      }).join('')
      + (agg.length ? `
      <div class="table-wrap" style="margin:0 2px">
        <table>
          <tfoot>
            <tr><th colspan="6" style="padding:12px 10px;background:var(--bg-2);text-align:start;font-size:13px;color:var(--ink-2)">📊 Totals by product (${agg.length} SKU · ${totalUnits} pcs open)</th></tr>
            ${agg.map(r => `
              <tr style="background:var(--bg-2)">
                <td style="font-family:var(--f-mono,monospace);font-size:12px">${esc(r.code)}</td>
                <td colspan="3">${esc(r.name)}</td>
                <td colspan="2" style="text-align:end;font-family:var(--f-mono,monospace);font-weight:700;color:#0891b2">× ${r.qty}</td>
              </tr>`).join('')}
          </tfoot>
        </table>
      </div>` : '');

  const sentUnits = sent.reduce((s, l) => s + l.qty, 0);
  const sentValue = sent.reduce((s, l) => s + l.qty * l.buyPrice, 0);
  const sentSection = sent.length ? `
    <div style="margin:18px 14px 4px;display:flex;flex-wrap:wrap;align-items:center;gap:8px">
      <span style="font-weight:800;font-size:13px">🏭 Returned to the main warehouse</span>
      <span style="font-size:12px;color:var(--muted)">${sent.length} lines · ${sentUnits} pcs · EGP ${fmt(sentValue)}</span>
    </div>
    <div class="table-wrap" style="margin:0 2px;opacity:.92">
      <table style="font-size:12px">
        <thead><tr>
          <th>Code</th><th>Product</th><th style="text-align:center">Qty</th>
          <th>Buy price</th><th>Source order</th><th>Returned at</th><th></th>
        </tr></thead>
        <tbody>${sent.map(l => `
          <tr>
            <td style="font-family:var(--f-mono,monospace)">${esc(l.code)}</td>
            <td>${esc(l.name)}</td>
            <td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700">× ${l.qty}</td>
            <td style="font-family:var(--f-mono,monospace)">EGP ${fmt(l.buyPrice)}</td>
            <td><span class="badge b-orange">${esc(l.orderCode || '—')}</span></td>
            <td style="font-family:var(--f-mono,monospace);color:var(--muted)">${esc(String(l.sentAt).slice(0, 16).replace('T', ' '))}</td>
            <td style="text-align:center"><button class="btn btn-ghost btn-xs" title="Move back to the waiting list" onclick="unmarkReturnSentToElashry('${l.orderId}', ${l.lineIdx})">↶ تراجع</button></td>
          </tr>`).join('')}</tbody>
      </table>
    </div>` : '';

  body.innerHTML = header + pendingSection + sentSection;
}

// Bulk-add every warehouse-received-but-unlisted return to the Elashry
// pending list. One PATCH per order; one combined undo entry.
async function addAllWarehouseReturnsToElashry() {
  const lines = returnsInWarehouseNotYetListed();
  if (!lines.length) { showToast('No returns in the warehouse'); return; }
  const orderIds = Array.from(new Set(lines.map(l => l.orderId)));
  if (!confirm(`إضافة ${orderIds.length} طلب (${lines.reduce((s,l)=>s+l.qty,0)} قطعة) إلى قائمة الأشري؟`)) return;
  const now = new Date().toISOString();
  const snapshots = []; // { id, prev }
  try {
    for (const id of orderIds) {
      const o = cache.orders.find(x => x.id === id);
      if (!o) continue;
      snapshots.push({ id, prev: o.pending_elashry_at || null });
      await dbUpdate('orders', id, { pending_elashry_at: now });
      const i = cache.orders.findIndex(x => x.id === id);
      if (i >= 0) cache.orders[i].pending_elashry_at = now;
    }
    renderOrders();
    if (typeof renderReturns === 'function') renderReturns();
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderElashryFab();
    renderWarehouseFab();
    pushUndo(`أُضيف للقائمة · ${orderIds.length} طلب`, async () => {
      for (const { id, prev } of snapshots) {
        try {
          await dbUpdate('orders', id, { pending_elashry_at: prev });
          const i2 = cache.orders.findIndex(x => x.id === id);
          if (i2 >= 0) cache.orders[i2].pending_elashry_at = prev;
        } catch (e) { console.warn('restore pending_elashry_at failed for', id, e.message); }
      }
      renderOrders();
      if (typeof renderReturns === 'function') renderReturns();
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderElashryFab();
      renderWarehouseFab();
    });
    showToast(`✓ أُضيف ${orderIds.length} طلب لقائمة الأشري`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.addAllWarehouseReturnsToElashry = addAllWarehouseReturnsToElashry;

// Build the Arabic WhatsApp text that lists every warehouse-held return
// grouped by product code, with totals. Returns {text, totalUnits}. Shared
// between the "send" and "copy" buttons so the message is identical.
function buildReturnsToElashryMessage() {
  // Only pending (undispositioned) lines — a line already marked as
  // reused/sent_back is not something to request from Elashry again.
  const lines = returnsAwaitingSupplier().filter(l => !l.status);
  const byCode = new Map();
  for (const l of lines) {
    const row = byCode.get(l.code) || { code: l.code, name: l.name, qty: 0 };
    row.qty += l.qty;
    byCode.set(l.code, row);
  }
  const agg = Array.from(byCode.values()).sort((a, b) => a.code.localeCompare(b.code));
  const totalUnits = agg.reduce((s, r) => s + r.qty, 0);
  const header = 'مرتجعات بروتيك — جاهزة للتسليم:';
  const body = agg.length
    ? agg.map(r => `• ${r.code} — ${r.name} × ${r.qty}`).join('\n')
    : 'لا توجد مرتجعات حالياً.';
  const footer = agg.length ? `\n\nالإجمالي: ${totalUnits} قطعة عبر ${agg.length} صنف` : '';
  return { text: `${header}\n\n${body}${footer}`, totalUnits };
}

function sendReturnsToElashryWA() {
  const { text, totalUnits } = buildReturnsToElashryMessage();
  if (!totalUnits) { showToast('No returns in the warehouse right now'); return; }
  // wa.me without a number opens the WhatsApp contact picker with the
  // text pre-filled, so the admin picks Elashry's chat and sends.
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
}

function copyReturnsToElashry() {
  const { text, totalUnits } = buildReturnsToElashryMessage();
  if (!totalUnits) { showToast('No returns in the warehouse right now'); return; }
  (navigator.clipboard?.writeText(text) || Promise.reject())
    .then(() => showToast('List copied to clipboard ✓'))
    .catch(() => { try { prompt('Copy the returns list:', text); } catch {} });
}

// Flip the per-line supplier_return_status flag on a Returned order's
// product line. `status` is 'reused' (shipped to another customer) or
// 'sent_back' (physically delivered to Elashry) or null to restore.
async function _setReturnLineStatus(orderId, lineIdx, status) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const items = Array.isArray(o.products) ? o.products.slice() : [];
  if (lineIdx < 0 || lineIdx >= items.length) return;
  items[lineIdx] = { ...items[lineIdx], supplier_return_status: status || undefined };
  try {
    await dbUpdate('orders', orderId, { products: items });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = items;
    const prevScroll = window.scrollY;
    renderReturns();
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderElashryFab();
    renderWarehouseFab();
    requestAnimationFrame(() => window.scrollTo(0, prevScroll));
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

// Toggle whether a Returned order is on the "pending Elashry" list that
// renders on the Returns screen. Admin clicks the 📦 button on the row
// after physically receiving the return — that signals it's ready to
// ship back to the supplier. Clicking again withdraws it (useful when
// the admin changes their mind or the goods never actually arrived).
async function toggleElashryReturn(orderId, isCurrentlyPending) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  if (!isCurrentlyPending) {
    const n = Array.isArray(o.products)
      ? o.products.reduce((s, p) => s + parseInt(p.qty || 1), 0)
      : 0;
    if (!confirm(`إضافة طلب ${o.code || ''} إلى قائمة المرتجعات للأشري؟\n(${n} قطعة · ${o.customer_name || ''})`)) return;
  }
  const newValue = isCurrentlyPending ? null : new Date().toISOString();
  // Snapshot prior line statuses so Undo can restore them even when we
  // clear them below. On ADD (not currently pending), we also wipe each
  // line's supplier_return_status so the order shows up fresh in the
  // popup — otherwise previously-dispositioned lines stay hidden and
  // the admin sees "nothing in list" even though the row is tagged.
  const prevProducts = Array.isArray(o.products) ? o.products.map(p => ({ ...p })) : null;
  const resetProducts = (!isCurrentlyPending && Array.isArray(o.products))
    ? o.products.map(p => {
        const q = { ...p };
        delete q.supplier_return_status;
        delete q.supplier_return_buy_price;
        delete q.supplier_return_sent_at;
        return q;
      })
    : null;
  try {
    const patch = { pending_elashry_at: newValue };
    if (resetProducts) patch.products = resetProducts;
    await dbUpdate('orders', orderId, patch);
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) {
      cache.orders[i].pending_elashry_at = newValue;
      if (resetProducts) cache.orders[i].products = resetProducts;
    }
    const prevScroll = window.scrollY;
    renderOrders();
    if (typeof renderReturns === 'function') renderReturns();
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderElashryFab();
    renderWarehouseFab();
    requestAnimationFrame(() => window.scrollTo(0, prevScroll));
    // Record undo. Revert flips pending_elashry_at back to the value it
    // had before this click AND restores any product-line dispositions
    // we may have wiped when adding (so a mistaken add + undo gives the
    // admin back their previous history entries intact).
    const prevValue = isCurrentlyPending ? (o.pending_elashry_at || new Date().toISOString()) : null;
    pushUndo(
      isCurrentlyPending
        ? `أُخرج من قائمة الأشري · ${o.code || ''}`
        : `أُضيف لقائمة الأشري · ${o.code || ''}`,
      async () => {
        const revertPatch = { pending_elashry_at: prevValue };
        if (resetProducts && prevProducts) revertPatch.products = prevProducts;
        await dbUpdate('orders', orderId, revertPatch);
        const i2 = cache.orders.findIndex(x => x.id === orderId);
        if (i2 >= 0) {
          cache.orders[i2].pending_elashry_at = prevValue;
          if (resetProducts && prevProducts) cache.orders[i2].products = prevProducts;
        }
        renderOrders();
        if (typeof renderReturns === 'function') renderReturns();
        if (isElashryPopupOpen()) renderElashryPopup();
        if (isWarehousePopupOpen()) renderWarehousePopup();
        renderElashryFab();
        renderWarehouseFab();
      }
    );
    showToast(isCurrentlyPending ? 'أُخرج من قائمة الأشري' : '✓ أُضيف لقائمة الأشري');
  } catch (e) {
    const msg = String(e.message || '');
    if (/column.*pending_elashry_at|pending_elashry_at.*column|schema cache/i.test(msg)) {
      showToast('Run once in Supabase SQL: ALTER TABLE orders ADD COLUMN pending_elashry_at timestamptz;');
    } else {
      showToast('Error: ' + msg);
    }
  }
}
window.toggleElashryReturn = toggleElashryReturn;

async function markReturnReused(orderId, lineIdx) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const line = (o.products || [])[lineIdx];
  if (!line) return;
  if (!confirm(`إخراج "${line.name || line.code}" × ${line.qty || 1} من قائمة المرتجعات؟\n(تم استخدامه في طلب آخر — لن يُرسل لأشري)`)) return;
  // Snapshot the full line so Undo restores every field (status, buy
  // price snapshot, sent timestamp — in case Undo is used after a chain
  // of operations touched the same line).
  const prev = { ...line };
  await _setReturnLineStatus(orderId, lineIdx, 'reused');
  pushUndo(`أُعيد استخدامه · ${line.name || line.code}`, async () => {
    const o2 = cache.orders.find(x => x.id === orderId);
    if (!o2) return;
    const items = Array.isArray(o2.products) ? o2.products.slice() : [];
    if (lineIdx < 0 || lineIdx >= items.length) return;
    items[lineIdx] = prev;
    await dbUpdate('orders', orderId, { products: items });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = items;
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
  });
  showToast('✓ Removed from the Elashry list');
}
window.markReturnReused = markReturnReused;

// Mark a line as physically delivered to Elashry. We ALSO stamp the
// current buy price onto the line (supplier_return_buy_price) and the
// moment it happened (supplier_return_sent_at), so the history table
// below can show what was accepted and when — even if the product's
// live buy_price changes later. Undo reverts the whole thing.
async function markReturnSentToElashry(orderId, lineIdx) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const items = Array.isArray(o.products) ? o.products.slice() : [];
  if (lineIdx < 0 || lineIdx >= items.length) return;
  const line = items[lineIdx];
  if (!line) return;
  const bp = lineBuyPrice(line, cache.products || []);
  const prev = { ...line };
  items[lineIdx] = {
    ...line,
    supplier_return_status: 'sent_back',
    supplier_return_buy_price: bp,
    supplier_return_sent_at: new Date().toISOString(),
  };
  try {
    await dbUpdate('orders', orderId, { products: items });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = items;
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
    renderElashryFab();
    pushUndo(`أُرسلت لأشري · ${line.name || line.code}`, async () => {
      const o2 = cache.orders.find(x => x.id === orderId);
      if (!o2) return;
      const items2 = Array.isArray(o2.products) ? o2.products.slice() : [];
      items2[lineIdx] = prev;
      await dbUpdate('orders', orderId, { products: items2 });
      const i2 = cache.orders.findIndex(x => x.id === orderId);
      if (i2 >= 0) cache.orders[i2].products = items2;
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderOrders();
      renderElashryFab();
    });
    showToast(`📤 ${line.name || line.code} · EGP ${fmt(bp)}`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.markReturnSentToElashry = markReturnSentToElashry;

// Push every currently-pending line into the "sent to Elashry" history
// at once, each with its own buy-price snapshot. Confirms with the
// total piece count. One combined undo entry rolls the whole batch back.
async function markAllReturnsSentToElashry() {
  // Only touch lines still awaiting a decision — a line already marked
  // reused/sent_back shouldn't be flipped by the bulk button.
  const pending = returnsAwaitingSupplier().filter(l => !l.status);
  if (!pending.length) { showToast('No returns in the list'); return; }
  const total = pending.reduce((s, l) => s + l.qty, 0);
  if (!confirm(`تحديد كل القائمة (${pending.length} سطر · ${total} قطعة) كمُرسَلة لأشري؟`)) return;
  // Group targets by orderId so we PATCH each order once.
  const byOrder = new Map();
  for (const l of pending) {
    if (!byOrder.has(l.orderId)) byOrder.set(l.orderId, []);
    byOrder.get(l.orderId).push(l.lineIdx);
  }
  const snapshots = []; // for undo
  const now = new Date().toISOString();
  try {
    for (const [orderId, idxs] of byOrder) {
      const o = cache.orders.find(x => x.id === orderId);
      if (!o) continue;
      const items = Array.isArray(o.products) ? o.products.slice() : [];
      const prev = idxs.map(i => ({ i, line: { ...items[i] } }));
      for (const i of idxs) {
        const line = items[i];
        if (!line) continue;
        items[i] = {
          ...line,
          supplier_return_status: 'sent_back',
          supplier_return_buy_price: lineBuyPrice(line, cache.products || []),
          supplier_return_sent_at: now,
        };
      }
      await dbUpdate('orders', orderId, { products: items });
      const ci = cache.orders.findIndex(x => x.id === orderId);
      if (ci >= 0) cache.orders[ci].products = items;
      snapshots.push({ orderId, prev });
    }
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
    renderElashryFab();
    pushUndo(`أُرسلت للكل · ${total} قطعة`, async () => {
      for (const { orderId, prev } of snapshots) {
        const o2 = cache.orders.find(x => x.id === orderId);
        if (!o2) continue;
        const items2 = Array.isArray(o2.products) ? o2.products.slice() : [];
        for (const { i, line } of prev) items2[i] = line;
        await dbUpdate('orders', orderId, { products: items2 });
        const ci = cache.orders.findIndex(x => x.id === orderId);
        if (ci >= 0) cache.orders[ci].products = items2;
      }
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderOrders();
      renderElashryFab();
    });
    showToast(`📤 أُرسلت ${total} قطعة لأشري ✓`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.markAllReturnsSentToElashry = markAllReturnsSentToElashry;

// Re-open every closed-out line on one order. Fix path for the case
// where an order was added to the Elashry list before PR #73 shipped
// (so line dispositions survived) and the admin can't figure out why
// the pending list is short. Reversible via Undo.
async function resetOrderLineDispositions(orderId) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const items = Array.isArray(o.products) ? o.products.slice() : [];
  const dispLines = items.filter(p => p && (p.supplier_return_status === 'reused' || p.supplier_return_status === 'sent_back'));
  if (!dispLines.length) { showToast('No closed lines to reopen'); return; }
  if (!confirm(`إعادة فتح ${dispLines.length} سطر على طلب ${o.code || ''}؟\n(سيُعاد كل شيء لحالته الأولى داخل القائمة)`)) return;
  const prev = items.map(p => ({ ...p }));
  const next = items.map(p => {
    if (!p) return p;
    const q = { ...p };
    delete q.supplier_return_status;
    delete q.supplier_return_buy_price;
    delete q.supplier_return_sent_at;
    return q;
  });
  try {
    await dbUpdate('orders', orderId, { products: next });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = next;
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
    renderElashryFab();
    renderWarehouseFab();
    pushUndo(`إعادة فتح · ${o.code || ''}`, async () => {
      await dbUpdate('orders', orderId, { products: prev });
      const i2 = cache.orders.findIndex(x => x.id === orderId);
      if (i2 >= 0) cache.orders[i2].products = prev;
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderOrders();
      renderElashryFab();
      renderWarehouseFab();
    });
    showToast(`🔄 أُعيد فتح ${dispLines.length} سطر`);
  } catch (e) { showToast('Error: ' + e.message); }
}
window.resetOrderLineDispositions = resetOrderLineDispositions;

// Pull a line back out of the "sent to Elashry" history and into pending.
// Used by the ↶ تراجع button on each history row (independent of the
// global undo stack — useful when the admin wants to revert a specific
// row from an older session). Clears the buy-price/sent-at snapshot too
// so re-sending stamps the current price fresh.
async function unmarkReturnSentToElashry(orderId, lineIdx) {
  const o = cache.orders.find(x => x.id === orderId);
  if (!o) return;
  const items = Array.isArray(o.products) ? o.products.slice() : [];
  if (lineIdx < 0 || lineIdx >= items.length) return;
  const line = items[lineIdx];
  if (!line) return;
  const prev = { ...line };
  const next = { ...line };
  delete next.supplier_return_status;
  delete next.supplier_return_buy_price;
  delete next.supplier_return_sent_at;
  items[lineIdx] = next;
  try {
    await dbUpdate('orders', orderId, { products: items });
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i].products = items;
    if (isElashryPopupOpen()) renderElashryPopup();
    if (isWarehousePopupOpen()) renderWarehousePopup();
    renderOrders();
    renderElashryFab();
    pushUndo(`تراجع عن الإرسال · ${line.name || line.code}`, async () => {
      const o2 = cache.orders.find(x => x.id === orderId);
      if (!o2) return;
      const items2 = Array.isArray(o2.products) ? o2.products.slice() : [];
      items2[lineIdx] = prev;
      await dbUpdate('orders', orderId, { products: items2 });
      const i2 = cache.orders.findIndex(x => x.id === orderId);
      if (i2 >= 0) cache.orders[i2].products = items2;
      if (isElashryPopupOpen()) renderElashryPopup();
      if (isWarehousePopupOpen()) renderWarehousePopup();
      renderOrders();
      renderElashryFab();
    });
    showToast('↶ Moved back to the waiting list');
  } catch (e) { showToast('Error: ' + e.message); }
}
window.unmarkReturnSentToElashry = unmarkReturnSentToElashry;

window.sendReturnsToElashryWA = sendReturnsToElashryWA;
window.copyReturnsToElashry = copyReturnsToElashry;

// ── FINANCIALS ──
// ═══════════════════════════════════════════════════════════════════
//  P&L DASHBOARD  — the top-level Financials layout: all-time net
//  profit + running-balance chart, four KPI cards, a "not counted yet"
//  strip, a monthly P&L accordion, and action cards that open the
//  detailed ledgers below. Every figure is computed from real data
//  (orders, expenses, Bosta receipts, Elashry payments); nothing is
//  hard-typed except the pre-system opening balance.
// ═══════════════════════════════════════════════════════════════════
// Money the business carried before the FIRST month that has data in the
// system. Our data currently starts at the earliest order/expense month,
// so this is 0; set it to a real figure if you ever want to seed a
// starting cash balance for months that predate the data entirely.
const FIN_OPENING_BALANCE = 0;
const FIN_GOLIVE = { y: 2026, m: 10 };     // fallback only, if there's no data yet
const FIN_MO_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
// Egyptian VAT on ad spend. Meta's reported `spend` is the amount LEFT after
// the 14% tax is taken off the original charge (tax = 14% of the gross), so
// the real money that left the ad account = reported / (1 − 0.14). We keep
// the raw Meta figure in the DB and gross it up only where we show the real
// cost / ad-account balance.
const META_VAT_RATE = 0.14;
function finRealAdSpend(rawSpend) { return (parseFloat(rawSpend) || 0) / (1 - META_VAT_RATE); }

// Shared money helpers (module scope so the dashboard reuses the same
// math the detailed ledgers use).
function finFm(n) { return fmt(Math.round(Number(n) || 0)); }
function finNeg(n) { return '− EGP ' + finFm(Math.abs(n)); }
function finSigned(n) { return (n >= 0 ? '+ EGP ' : '− EGP ') + finFm(Math.abs(n)); }
function finShipOf(o) { const a = parseFloat(o.actual_shipping || 0); return a > 0 ? a : parseFloat(o.est_shipping || 0); }
function finBuyCostOf(o) {
  const products = cache.products || [];
  return (o.products || []).reduce((b, p) => b + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0);
}
// Delivered orders bucket by actual delivery date; everything else falls
// back to created_at so historical rows still land in a month.
function finMonthOfOrder(o) { return cairoYM(o.delivered_at) || cairoYM(o.created_at) || cairoYM(o.date); }
// For the financial P&L we bucket each order by the date the ORDER WAS MADE
// (created_at) — "orders made in September" count in September regardless of
// when they were delivered. Falls back to the stored date / delivery date only
// if created_at is missing.
function finMonthOfOrderFinancial(o) { return cairoYM(o.created_at) || cairoYM(o.date) || cairoYM(o.delivered_at); }
// An expense counts in its `belongs_month` override (YYYY-MM) when set —
// e.g. an ad top-up paid Oct 31 you want counted in November — otherwise
// in the month of its actual date, falling back to created_at.
function cairoYMOfExpense(e) {
  if (e && e.belongs_month) {
    const m = String(e.belongs_month).match(/^(\d{4})-(\d{1,2})$/);
    if (m) return { y: +m[1], m: +m[2] };
  }
  return cairoYM(e && e.date) || cairoYM(e && e.created_at);
}
function finMonthOfExpense(e) { return cairoYMOfExpense(e); }
function finSameMonth(my, y, m) { return !!my && my.y === y && my.m === m; }

// A locked manual correction for a historical month, or null. When present,
// finComputeMonth uses its authoritative collected / total-bought / returns
// figures instead of the (incomplete) raw order data.
function finOverrideFor(y, m) {
  const key = `${y}-${String(m).padStart(2, '0')}`;
  const r = (cache.finOverrides || []).find(x => x.month === key);
  return (r && r.locked) ? r : null;
}

// The earliest Cairo month that has any real activity (a delivered/returned
// order or an expense). Drives the month range so no real month is hidden.
function finEarliestMonth() {
  let best = null;
  const take = (my) => { if (my && (!best || my.y < best.y || (my.y === best.y && my.m < best.m))) best = { y: my.y, m: my.m }; };
  (cache.orders || []).forEach(o => { if (o.status === 'Delivered' || o.status === 'Returned') take(finMonthOfOrder(o)); });
  (cache.expenses || []).forEach(e => take(finMonthOfExpense(e)));
  return best || { y: FIN_GOLIVE.y, m: FIN_GOLIVE.m };
}

// The sequence of months from the first month with data through the
// current Cairo month.
function finMonthSeq() {
  const now = cairoYM(new Date().toISOString()) || { y: FIN_GOLIVE.y, m: FIN_GOLIVE.m };
  const start = finEarliestMonth();
  const seq = []; let y = start.y, m = start.m;
  // Guard against a stray future date pushing start past now.
  if (y > now.y || (y === now.y && m > now.m)) return [{ y: now.y, m: now.m }];
  while (y < now.y || (y === now.y && m <= now.m)) {
    seq.push({ y, m });
    m++; if (m > 12) { m = 1; y++; }
    if (seq.length > 120) break;
  }
  return seq;
}

// ── OLD-vs-NEW MONTH BOUNDARY & SINGLE-SOURCE SALARY/ADS HELPERS ──────
// Months up to and including this one keep the owner's pinned STATIC figures
// (the collected/buying/returns/shipping pins + the confirmed Paid-Ads and
// Media-Buyer expenses). Every month AFTER it is computed 100% live — orders
// for sales/shipping/buying, the Meta Ads API for paid ads, and the salary
// formulas for the media buyer and the order-prep worker.
const FIN_LAST_STATIC_MONTH = { y: 2026, m: 9 };
function finIsStaticMonth(y, m) {
  return (y < FIN_LAST_STATIC_MONTH.y) ||
         (y === FIN_LAST_STATIC_MONTH.y && m <= FIN_LAST_STATIC_MONTH.m);
}
const PREP_SALARY_PER_ORDER = 10;  // EGP paid to the order-prep worker per shipped order

// Paid ads for a month — the ONE source:
//   static month  → the confirmed 'Paid Ads' expenses you logged
//   computed month → live Meta Ads API spend, grossed up for the 14% VAT
function finPaidAdsForMonth(y, m) {
  if (finIsStaticMonth(y, m)) {
    return (cache.expenses || [])
      .filter(e => e.category === 'Paid Ads' && finSameMonth(finMonthOfExpense(e), y, m))
      .reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  }
  const raw = (cache.metaAdSpend || [])
    .filter(r => finSameMonth(cairoYM(r.spend_date), y, m))
    .reduce((a, r) => a + (parseFloat(r.spend) || 0), 0);
  return finRealAdSpend(raw);
}

// Sum of the manual media-buyer adjustments stored for a month (Phase 9 editor).
function finMbAdjust(y, m) {
  const rec = (typeof mbMonthRecord === 'function') ? mbMonthRecord(mbKey(y, m)) : null;
  const list = Array.isArray(rec && rec.adjustments) ? rec.adjustments : [];
  return list.reduce((a, x) => a + (parseFloat(x.amount) || 0), 0);
}

// The ONE Bosta settlement figure, used by the KPI cards, the net-profit block
// and the Bosta tab so they can never disagree.
function finBostaSettlement() {
  const t = finModelTotals();
  const received = ((typeof bostaCashCache !== 'undefined' && bostaCashCache.receipts) || [])
    .reduce((a, r) => a + parseFloat(r.amount || 0), 0);
  const shouldReceive = t.collected - t.shipping;
  return { collected: t.collected, shipping: t.shipping, shouldReceive, received, stillToReceive: shouldReceive - received };
}

// The ONE "owed to Elashry" figure, used by the KPI cards, the net-profit block
// and the Elashry tab so they can never disagree.
function finElashryOwed() {
  const t = finModelTotals();
  const paid = ((typeof supplierCache !== 'undefined' && supplierCache.payments) || [])
    .reduce((a, p) => a + parseFloat(p.amount || 0), 0);
  const credits = (cache.supplierReturns || []).reduce((a, r) => a + parseFloat(r.credit_total || 0), 0);
  return { taken: t.taken, returned: t.returned, credits, paid, owed: t.taken - t.returned - credits - paid };
}

// Full P&L for one Cairo month, in the mockup's four-column shape.
// ── Media buyer pay rule ────────────────────────────────────────────────
// Orders PLACED before 24 Nov 2026 (old deal): 1% of (collected − shipping
// cost) on delivered orders + 20% of paid-ads spend (spend before 24 Nov only).
// Orders PLACED from 24 Nov 2026 (new deal): 2% of the PRODUCTS value only
// (no shipping) of each order, counted once it is Delivered; no ads share.
// Paid monthly, bucketed by the month the order was made.
const MB_NEW_RULE_FROM = '2026-11-24';
const _cairoDayCache = new Map();
function cairoDayKey(value) {
  const k = String(value == null ? '' : value);
  if (_cairoDayCache.has(k)) return _cairoDayCache.get(k);
  const r = _cairoDayKeyCompute(value);
  if (_cairoDayCache.size > 20000) _cairoDayCache.clear();
  _cairoDayCache.set(k, r);
  return r;
}
function _cairoDayKeyCompute(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (isNaN(d.getTime())) return '';
  try { return CAIRO_DAY_FMT.format(d); }
  catch { return d.toISOString().slice(0, 10); }
}
function mbIsNewRuleOrder(o) { return cairoDayKey(o.created_at || o.date) >= MB_NEW_RULE_FROM; }
function mbOrderProductsValue(o) {
  const lines = Array.isArray(o.products) ? o.products : [];
  if (!lines.length) return Math.max(0, (parseFloat(o.total) || 0) - (parseFloat(o.est_shipping) || 0));
  return lines.reduce((a, l) => a + (parseFloat(l.price) || 0) * (parseInt(l.qty, 10) || 1), 0);
}
// Ad spend that still earns the 20% (spend dated before the new rule).
function mbEligibleAdsForMonth(y, m) {
  const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
  const startY = +MB_NEW_RULE_FROM.slice(0, 4), startM = +MB_NEW_RULE_FROM.slice(5, 7);
  if (y < startY || (y === startY && m < startM)) return finPaidAdsForMonth(y, m);   // fully old deal
  if (monthStart >= MB_NEW_RULE_FROM) return 0;                                      // fully new deal
  if (finIsStaticMonth(y, m)) {
    return (cache.expenses || [])
      .filter(e => e.category === 'Paid Ads' && finSameMonth(finMonthOfExpense(e), y, m) && cairoDayKey(e.date || e.created_at) < MB_NEW_RULE_FROM)
      .reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  }
  const raw = (cache.metaAdSpend || [])
    .filter(r => finSameMonth(cairoYM(r.spend_date), y, m) && String(r.spend_date).slice(0, 10) < MB_NEW_RULE_FROM)
    .reduce((a, r) => a + (parseFloat(r.spend) || 0), 0);
  return finRealAdSpend(raw);
}
// The month's formula pay (before adjustments). `collected` / `actualShipping`
// are the month's figures from finComputeMonth so pinned historical months
// keep their exact old numbers.
function mbFormulaForMonth(y, m, delivered, collected, actualShipping) {
  const newOrders = delivered.filter(mbIsNewRuleOrder);
  let salesNet;            // old-deal base: collected − shipping cost
  if (!newOrders.length) salesNet = collected - actualShipping;
  else {
    const oldOrders = delivered.filter(o => !mbIsNewRuleOrder(o));
    salesNet = oldOrders.reduce((a, o) => a + (parseFloat(o.total || 0) - finShipOf(o)), 0);
  }
  const adsTopups = mbEligibleAdsForMonth(y, m);
  const adsShare = adsTopups * 0.20;
  const oldSalesShare = salesNet * 0.01;
  const newSalesBase = newOrders.reduce((a, o) => a + mbOrderProductsValue(o), 0);
  const newSalesShare = newSalesBase * 0.02;
  return { adsTopups, adsShare, salesNet, oldSalesShare, newSalesBase, newSalesShare,
    newOrdersCount: newOrders.length, salesShare: oldSalesShare + newSalesShare,
    base: adsShare + oldSalesShare + newSalesShare };
}

function finComputeMonth(y, m) {
  const orders = cache.orders || [];
  const expenses = cache.expenses || [];
  // Month basis = the day the ORDER WAS MADE (created_at). Per the owner: in
  // September we count orders made in September, in October orders made in
  // October, etc.
  const inM = (o) => finSameMonth(finMonthOfOrderFinancial(o), y, m);
  const delivered = orders.filter(o => o.status === 'Delivered' && inM(o));
  const returned  = orders.filter(o => o.status === 'Returned'  && inM(o));
  // Where every order MADE this month stands right now (counts only — the
  // P&L below still uses delivered + returned).
  const madeInM = orders.filter(o => o.status !== 'Cancelled' && inM(o));
  const processingCount = madeInM.filter(o => o.status === 'Processing').length;
  const withBostaCount = madeInM.length - delivered.length - returned.length - processingCount;

  let collected         = delivered.reduce((a, o) => a + parseFloat(o.total || 0), 0);
  let actualShipping    = delivered.reduce((a, o) => a + finShipOf(o), 0);
  let bostaFeesReturns  = returned.reduce((a, o) => a + finShipOf(o), 0);
  const deliveredBuy    = delivered.reduce((a, o) => a + finBuyCostOf(o), 0);
  const returnedBuy     = returned.reduce((a, o) => a + finBuyCostOf(o), 0);
  // Gross goods bought this month (delivered + returned) and the slice of it
  // credited back by Elashry on returns. COGS expensed against delivered
  // revenue = what you kept = bought − returns credit.
  let totalBought = deliveredBuy + returnedBuy;
  let returnsCost = returnedBuy;

  // Historical override: for a locked past month whose raw order data can't
  // reproduce the real figures, use the admin-entered authoritative numbers for
  // collected / total bought / returns credit / total shipping. Expenses stay
  // computed (your logged ledger is reliable).
  const ov = finOverrideFor(y, m);
  if (ov) {
    if (ov.collected != null && ov.collected !== '') collected = parseFloat(ov.collected) || 0;
    if (ov.buying_cost != null && ov.buying_cost !== '') totalBought = parseFloat(ov.buying_cost) || 0;
    if (ov.returns_cost != null && ov.returns_cost !== '') returnsCost = parseFloat(ov.returns_cost) || 0;
    // Pinned total shipping = Bosta's monthly figure (delivered + returned fees).
    // Fold it into actualShipping and zero the return-fee line so the month's
    // result uses exactly the pinned number.
    if (ov.shipping != null && ov.shipping !== '') { actualShipping = parseFloat(ov.shipping) || 0; bostaFeesReturns = 0; }
  }
  // Owner's spec: net goods cost = total bought (delivered + returned) minus the
  // returns credit Elashry gives back. (Gross buying and the credit are shown as
  // two lines in the panel so it's auditable.)
  const buyingCost    = totalBought - returnsCost;
  const shippingTotal = actualShipping + bostaFeesReturns;   // delivered + returned fees
  const profitFromOrders = collected - actualShipping - buyingCost;

  const returnedAfterDelivery = returned
    .filter(o => o.returned_after_delivery)
    .reduce((a, o) => a + (parseFloat(o.compensation || 0) || 0), 0);
  const returnsTotal = -(bostaFeesReturns + returnedAfterDelivery);

  const expInM = expenses.filter(e => finSameMonth(finMonthOfExpense(e), y, m));
  const staticMonth = finIsStaticMonth(y, m);
  // Paid ads — ONE source: confirmed expenses for static months, live Meta Ads
  // API (grossed for VAT) for computed months.
  const paidAds = finPaidAdsForMonth(y, m);
  // Media-buyer salary — ONE source (summary == statement == P&L):
  //   static month  → the confirmed 'Media Buyer' expense you logged
  //   computed month → mbFormulaForMonth (old deal 1% + 20% ads for orders placed
  //                    before 24/11; 2% of products for orders placed from 24/11)
  //                    (+ stored adjustments), or a frozen lock snapshot.
  let mediaBuyer;
  if (staticMonth) {
    mediaBuyer = expInM.filter(e => e.category === 'Media Buyer').reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  } else {
    const mbRec = (typeof mbMonthRecord === 'function') ? mbMonthRecord(mbKey(y, m)) : null;
    if (mbRec && mbRec.locked && mbRec.snapshot && mbRec.snapshot.gross != null) {
      mediaBuyer = parseFloat(mbRec.snapshot.gross) || 0;
    } else {
      mediaBuyer = mbFormulaForMonth(y, m, delivered, collected, actualShipping).base + finMbAdjust(y, m);
    }
  }
  const marketingTotal = -(paidAds + mediaBuyer);
  // Order-prep worker — 10 EGP per shipped (delivered or returned) order MADE this
  // month. Computed months only; static months keep their pinned figures and their
  // manually-logged 'Salaries' entries.
  const prepSalary = staticMonth ? 0 : (delivered.length + returned.length) * PREP_SALARY_PER_ORDER;
  const salariesTotal = -prepSalary;
  // 'Elashry' (goods that belong to the supplier account) and 'Bosta Fees'
  // (already inside actual shipping) are recorded but NEVER counted here. For a
  // computed month 'Salaries' is excluded too — the order-prep salary is
  // auto-computed above, so also counting logged Salaries would double it.
  const PNL_EXCLUDED_CATS = staticMonth
    ? ['Paid Ads', 'Media Buyer', 'Elashry', 'Bosta Fees']
    : ['Paid Ads', 'Media Buyer', 'Elashry', 'Bosta Fees', 'Salaries'];
  const otherCats = {};
  expInM.filter(e => !PNL_EXCLUDED_CATS.includes(e.category)).forEach(e => {
    const c = e.category || 'Other';
    otherCats[c] = (otherCats[c] || 0) + parseFloat(e.amount || 0);
  });
  const otherSum = Object.values(otherCats).reduce((a, v) => a + v, 0);
  const otherTotal = -otherSum;

  const result = profitFromOrders + returnsTotal + marketingTotal + otherTotal + salariesTotal;
  const denom = delivered.length + returned.length;
  return {
    y, m, delivered, returned, completedOrders: delivered.length,
    ordersMade: madeInM.length, processingCount, withBostaCount,
    collected, actualShipping, shippingTotal, buyingCost, profitFromOrders,
    totalBought, returnsCost, deliveredBuy, returnedBuy, overridden: !!ov,
    refusedReturned: returned.length, bostaFeesReturns, returnedAfterDelivery, returnsTotal,
    paidAds, mediaBuyer, prepSalary, salariesTotal, staticMonth, marketingTotal, otherCats, otherTotal, result,
    returnRate: denom ? returned.length / denom : 0,
    profitPerOrder: delivered.length ? profitFromOrders / delivered.length : 0,
    marketingPerOrder: delivered.length ? (paidAds + mediaBuyer) / delivered.length : 0,
    avgOrder: delivered.length ? collected / delivered.length : 0,
  };
}

// The whole model: every month + running balance + all-time totals.
function finComputeModel() {
  const now = cairoYM(new Date().toISOString()) || { y: FIN_GOLIVE.y, m: FIN_GOLIVE.m };
  const months = finMonthSeq().map(({ y, m }) => finComputeMonth(y, m));
  let running = FIN_OPENING_BALANCE;
  months.forEach(mo => { mo.opening = running; running += mo.result; mo.closing = running; mo.settling = (mo.y === now.y && mo.m === now.m); });
  const sinceGoLive = months.reduce((a, mo) => a + mo.result, 0);
  return { months, now, openingBalance: FIN_OPENING_BALANCE, sinceGoLive, allTimeNet: FIN_OPENING_BALANCE + sinceGoLive, current: months[months.length - 1] || null };
}

// ── HISTORICAL MONTH OVERRIDES ──────────────────────────────────────
// Editor to pin authoritative figures for past months the raw data can't
// reproduce. Upserts fin_month_overrides (admin-only) and the financial
// model (finComputeMonth) uses them automatically.
async function finSaveOverrideRow(month) {
  const g = (k) => {
    const el = document.getElementById(`ov-${k}-${month}`);
    const v = el ? el.value.trim() : '';
    return v === '' ? null : (parseFloat(v) || 0);
  };
  const fields = { collected: g('col'), buying_cost: g('buy'), returns_cost: g('ret'), shipping: g('shp'), locked: true };
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_month_overrides?on_conflict=month`, {
      method: 'POST',
      headers: sbHeaders({ 'Prefer': 'resolution=merge-duplicates,return=representation' }),
      body: JSON.stringify([{ month, ...fields }]),
    });
    if (!res.ok) throw new Error(await res.text());
    const rows = await res.json().catch(() => []);
    const row = (Array.isArray(rows) && rows[0]) ? rows[0] : { month, ...fields };
    cache.finOverrides = cache.finOverrides || [];
    const i = cache.finOverrides.findIndex(r => r.month === month);
    if (i >= 0) cache.finOverrides[i] = { ...cache.finOverrides[i], ...row }; else cache.finOverrides.unshift(row);
    showToast(`${month} locked to your numbers ✓`);
    renderFinancials();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function finClearOverride(month) {
  if (!confirm(`Remove the manual correction for ${month}? It will go back to computing from orders.`)) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/fin_month_overrides?month=eq.${encodeURIComponent(month)}`, {
      method: 'DELETE', headers: sbHeaders(),
    });
    if (!res.ok) throw new Error(await res.text());
    cache.finOverrides = (cache.finOverrides || []).filter(r => r.month !== month);
    showToast(`${month} correction removed`);
    renderFinancials();
  } catch (e) { showToast('Error: ' + e.message); }
}

function renderFinOverrides() {
  const host = document.getElementById('fin-overrides-body');
  if (!host) return;
  const now = cairoYM(new Date().toISOString()) || { y: 2026, m: 1 };
  // Past months only (current + future always compute live).
  const months = (typeof finMonthSeq === 'function' ? finMonthSeq() : [])
    .filter(p => p.y < now.y || (p.y === now.y && p.m < now.m))
    .reverse();
  if (!months.length) { host.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:8px">No closed months yet.</div>'; return; }
  const ovMap = new Map((cache.finOverrides || []).map(r => [r.month, r]));
  const rows = months.map(p => {
    const key = `${p.y}-${String(p.m).padStart(2, '0')}`;
    const ov = ovMap.get(key);
    const locked = !!(ov && ov.locked);
    // Live computed figures (shown as the placeholder / reference).
    const liveOv = (cache.finOverrides || []).filter(r => r.month !== key); // compute as if no override for this month
    const saved = cache.finOverrides; cache.finOverrides = liveOv;
    const c = finComputeMonth(p.y, p.m); cache.finOverrides = saved;
    const val = (k, fallback) => ov && ov[k] != null && ov[k] !== '' ? Math.round(ov[k]) : '';
    const ph = (n) => `≈ ${fmt(Math.round(n))}`;
    return `
      <tr style="${locked ? 'background:#f0fdf4' : ''}">
        <td style="padding:6px 4px;white-space:nowrap"><b>${MB_MO_EN[p.m - 1]} ${p.y}</b>${locked ? ' <span class="badge b-success" style="font-size:10px">locked</span>' : ''}</td>
        <td style="padding:6px 4px"><input id="ov-col-${key}" type="number" step="1" value="${val('collected')}" placeholder="${ph(c.collected)}" style="width:110px"></td>
        <td style="padding:6px 4px"><input id="ov-buy-${key}" type="number" step="1" value="${val('buying_cost')}" placeholder="${ph(c.totalBought)}" style="width:110px"></td>
        <td style="padding:6px 4px"><input id="ov-ret-${key}" type="number" step="1" value="${val('returns_cost')}" placeholder="${ph(c.returnsCost)}" style="width:110px"></td>
        <td style="padding:6px 4px"><input id="ov-shp-${key}" type="number" step="1" value="${val('shipping')}" placeholder="${ph(c.actualShipping + c.bostaFeesReturns)}" style="width:110px"></td>
        <td style="padding:6px 4px;white-space:nowrap">
          <button class="btn btn-primary btn-xs" onclick="finSaveOverrideRow('${key}')">${locked ? 'Update' : 'Lock'}</button>
          ${locked ? `<button class="btn btn-ghost btn-xs" onclick="finClearOverride('${key}')">Clear</button>` : ''}
        </td>
      </tr>`;
  }).join('');
  host.innerHTML = `
    <div class="table-wrap"><table>
      <thead><tr>
        <th>Month</th>
        <th>Collected by Bosta</th>
        <th>Total buying cost</th>
        <th>Returns cost (Elashry credit)</th>
        <th>Shipping (Bosta)</th>
        <th></th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div style="font-size:11px;color:var(--muted);margin-top:8px">The grey <b>≈</b> placeholder is what the system currently computes. Type a number to override; leave blank to keep computing that one field.</div>`;
}

// Canonical all-time financial totals, summed from the ONE monthly model
// (pinned previous months + auto-computed new months). Single source for
// collected / buying (taken) / returns / shipping used across every tab —
// so nothing re-sums raw orders and drifts from the pinned figures.
function finModelTotals() {
  let collected = 0, taken = 0, returned = 0, shipping = 0;
  try {
    const model = finComputeModel();
    for (const mo of (model.months || [])) {
      collected += (mo.collected || 0);
      taken     += (mo.totalBought || 0);
      returned  += (mo.returnsCost || 0);
      shipping  += (mo.shippingTotal || 0);
    }
  } catch (_) {}
  return { collected: Math.round(collected), taken: Math.round(taken), returned: Math.round(returned), shipping: Math.round(shipping) };
}
// Elashry supplier totals (taken / returned) — same single source.
function finElashryTotals() {
  const t = finModelTotals();
  return { taken: t.taken, returned: t.returned };
}

// ── ORDER COVERAGE CHECK ────────────────────────────────────────────
// Proves every finalised order is counted in exactly one month (by its
// order-made date) — no order double-counted or missed. Also shows, per
// month, what the actual orders add up to next to any pinned override.
function renderFinAudit() {
  const host = document.getElementById('fin-audit-body');
  if (!host) return;
  const orders = (cache.orders || []).filter(o => o.status === 'Delivered' || o.status === 'Returned');
  const seq = (typeof finMonthSeq === 'function' ? finMonthSeq() : []);
  const byMonth = new Map();
  let noDate = 0;
  for (const o of orders) {
    const my = finMonthOfOrderFinancial(o);
    if (!my) { noDate++; continue; }
    const key = `${my.y}-${String(my.m).padStart(2, '0')}`;
    (byMonth.get(key) || byMonth.set(key, []).get(key)).push(o);
  }
  const counted = Array.from(byMonth.values()).reduce((a, arr) => a + arr.length, 0);
  const ok = noDate === 0 && counted === orders.length;
  const rows = seq.map(p => {
    const key = `${p.y}-${String(p.m).padStart(2, '0')}`;
    const arr = byMonth.get(key) || [];
    const del = arr.filter(o => o.status === 'Delivered');
    const ret = arr.filter(o => o.status === 'Returned');
    const cCollected = del.reduce((a, o) => a + parseFloat(o.total || 0), 0);
    const cBuy = arr.reduce((a, o) => a + finBuyCostOf(o), 0);
    const ov = finOverrideFor(p.y, p.m);
    return `<tr>
      <td><b>${FIN_MO_EN[p.m - 1]} ${p.y}</b>${ov ? ' <span class="badge b-gray" style="font-size:10px">pinned</span>' : ''}</td>
      <td style="text-align:center">${arr.length}</td>
      <td style="text-align:center;color:var(--muted);font-size:12px">${del.length} / ${ret.length}</td>
      <td style="text-align:right">${fmt(Math.round(cCollected))}</td>
      <td style="text-align:right">${fmt(Math.round(cBuy))}</td>
    </tr>`;
  }).join('');
  host.innerHTML = `
    <div style="padding:10px 12px;border-radius:8px;margin-bottom:10px;background:${ok ? '#dcfce7' : '#fee2e2'};font-size:13px;font-weight:700;color:${ok ? '#15803d' : '#b91c1c'}">
      ${ok
        ? `✅ All ${orders.length} finalised orders are counted exactly once — each in the single month it was made. None double-counted, none missed.`
        : `⚠️ ${noDate} order(s) have no order date; they may be miscounted. ${counted}/${orders.length} placed.`}
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Month (order-made)</th><th style="text-align:center">Orders</th><th style="text-align:center">Deliv / Ret</th><th style="text-align:right">Collected (orders)</th><th style="text-align:right">Buying gross (orders)</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr style="font-weight:800;border-top:2px solid var(--line)"><td>Total</td><td style="text-align:center">${counted}</td><td></td><td></td><td></td></tr></tfoot>
    </table></div>
    <div style="font-size:11px;color:var(--muted);margin-top:8px">"Collected/Buying (orders)" is what the actual orders made that month add up to. For <b>pinned</b> months your locked totals are what the dashboard uses; old order data is incomplete, so these computed figures won't match — that's expected and why those months are pinned.</div>`;
}

// The four KPI cards' numbers, computed the same way the detailed
// Bosta / Elashry ledgers below compute them.
function finComputeKpis() {
  const orders = cache.orders || [];
  const delivered = orders.filter(o => o.status === 'Delivered');
  const returned  = orders.filter(o => o.status === 'Returned');
  const cc = (o) => o.cash_cycle_closed === true;

  const _bs = finBostaSettlement();                 // ONE source
  const shouldReceive = _bs.shouldReceive;
  const received = _bs.received;
  const bostaOwes = _bs.stillToReceive;

  const paidBy = new Set();
  ((typeof bostaCashCache !== 'undefined' && bostaCashCache.receipts) || []).forEach(r =>
    (typeof _receiptOrderCodes === 'function' ? _receiptOrderCodes(r) : []).forEach(c => paidBy.add(String(c).toUpperCase())));
  const nextWed = delivered
    .filter(o => cc(o) && !paidBy.has(String(o.code || '').toUpperCase()))
    .reduce((a, o) => a + (parseFloat(o.total || 0) - parseFloat(o.actual_shipping || 0)), 0);

  const _eo = finElashryOwed();                     // ONE source
  const elashryPaid = _eo.paid;
  const elashryOwed = _eo.owed;

  // Goods back in my warehouse but not yet credited on an Elashry return invoice.
  const creditsReturns = returned.filter(o => o.warehouse_confirmed && !o.supplier_return_invoice_id);
  const creditsVal = creditsReturns.reduce((a, o) => a + finBuyCostOf(o), 0);

  const topUps = (cache.expenses || []).filter(e => e.category === 'Paid Ads').reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  const metaSpendRaw = (cache.metaAdSpend || []).reduce((a, r) => a + (parseFloat(r.spend) || 0), 0);
  const metaSpend = finRealAdSpend(metaSpendRaw); // grossed up for the 14% VAT
  const metaReady = (cache.metaAdSpend || []).length > 0;

  return {
    bostaOwes, nextWed, shouldReceive, received,
    elashryOwed, elashryPaid,
    creditsCount: creditsReturns.length, creditsVal,
    topUps, metaSpend, adBalance: topUps - metaSpend, metaReady,
    deliveredCount: delivered.length, deliveredClosed: delivered.filter(cc).length,
  };
}

// Orders whose money isn't in the P&L yet.
function finNotCounted() {
  const orders = cache.orders || [];
  const delivered = orders.filter(o => o.status === 'Delivered');
  const waiting = delivered.filter(o => o.cash_cycle_closed !== true);
  const EXCL = new Set(['Delivered', 'Returned', 'Processing', 'Cancelled']);
  const inflight = orders.filter(o => !EXCL.has(o.status));
  const processing = orders.filter(o => o.status === 'Processing');
  return {
    waiting: waiting.length,
    waitingVal: waiting.reduce((a, o) => a + (parseFloat(o.total || 0) - finShipOf(o)), 0),
    processing: processing.length,
    inflight: inflight.length,
    inflightVal: inflight.reduce((a, o) => a + (parseFloat(o.total || 0) - finShipOf(o)), 0),
  };
}

// ── Renderers ──────────────────────────────────────────────────────
let _finBalanceChart = null;
function finRenderHero(model, kpis) {
  const host = document.getElementById('fin-hero'); if (!host) return;
  const net = model.allTimeNet;
  const cur = model.current ? model.current.result : 0;
  const confirmedPct = kpis.deliveredCount ? Math.round(kpis.deliveredClosed / kpis.deliveredCount * 100) : 100;
  const first = model.months[0], last = model.months[model.months.length - 1];
  const firstLabel = first ? `${FIN_MO_EN[first.m - 1]} ${first.y}` : '—';
  const lastLabel = last ? `${FIN_MO_EN[last.m - 1]} ${last.y}` : '—';
  host.innerHTML = `
    <div class="card" style="padding:0;overflow:hidden">
      <div style="display:flex;flex-wrap:wrap">
        <div style="flex:1 1 260px;padding:24px 26px;border-inline-end:1px solid var(--line)">
          <div style="font-size:12px;letter-spacing:.08em;color:var(--muted);font-weight:700">NET PROFIT · ALL TIME</div>
          <div style="font-size:40px;font-weight:800;line-height:1.1;margin:8px 0;color:${net >= 0 ? '#16a34a' : '#dc2626'}">${net >= 0 ? '+' : '−'}${finFm(Math.abs(net))} EGP</div>
          <div style="display:inline-block;background:${cur >= 0 ? '#dcfce7' : '#fee2e2'};color:${cur >= 0 ? '#15803d' : '#b91c1c'};font-weight:700;font-size:13px;padding:3px 10px;border-radius:999px">${cur >= 0 ? '▲' : '▼'} ${finSigned(cur).replace('EGP ', '')} this month${model.current && model.current.settling ? ' (settling)' : ''}</div>
          <div style="margin-top:16px;font-size:13px;color:#444;line-height:1.9">
            Across tracked months (${firstLabel} – ${lastLabel}): <b>${finSigned(model.sinceGoLive).replace('EGP ', '')}</b><br>
            ${model.openingBalance ? `Opening balance (before ${firstLabel}): <b>${finFm(model.openingBalance)}</b><br>` : ''}
            <span style="color:var(--muted)">Confirmed: <b>${confirmedPct}%</b> · estimated: <b>${100 - confirmedPct}%</b> (${kpis.deliveredCount - kpis.deliveredClosed} delivered orders not cash-cycle-closed)</span>
          </div>
        </div>
        <div style="flex:1 1 340px;padding:18px 20px;min-width:0"><div style="position:relative;height:230px"><canvas id="fin-balance-chart"></canvas></div></div>
      </div>
    </div>`;
  finRenderChart(model);
}

function finRenderChart(model) {
  const canvas = document.getElementById('fin-balance-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  if (_finBalanceChart) { try { _finBalanceChart.destroy(); } catch (e) {} _finBalanceChart = null; }
  const labels = ['Opening', ...model.months.map(mo => FIN_MO_EN[mo.m - 1])];
  const bars = [null, ...model.months.map(mo => mo.result)];
  const line = [model.openingBalance, ...model.months.map(mo => mo.closing)];
  const lastIdx = line.length - 1;
  const barColors = bars.map((v, i) => v == null ? 'transparent'
    : (v >= 0 ? (i === lastIdx ? '#86efac' : '#22c55e') : (i === lastIdx ? '#fca5a5' : '#ef4444')));
  _finBalanceChart = new Chart(canvas.getContext('2d'), {
    data: {
      labels,
      datasets: [
        { type: 'bar', label: 'Month profit / loss', data: bars, backgroundColor: barColors, borderRadius: 4, order: 2, maxBarThickness: 36 },
        { type: 'line', label: 'Running balance', data: line, borderColor: '#f97316', backgroundColor: '#f97316', borderWidth: 2, tension: 0, pointRadius: 3, pointBackgroundColor: '#f97316', order: 1,
          segment: { borderDash: (ctx) => ctx.p1DataIndex === lastIdx ? [6, 4] : undefined } },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y == null ? '—' : finFm(c.parsed.y)} EGP` } } },
      scales: { y: { ticks: { callback: (v) => finFm(v), font: { size: 10 } }, grid: { color: '#f1f1f1' } }, x: { grid: { display: false }, ticks: { font: { size: 10 } } } },
    },
  });
}

function finRenderKpis(kpis) {
  const host = document.getElementById('fin-kpis'); if (!host) return;
  const card = (label, value, color, sub, action) => `
    <div class="card" style="padding:18px 20px;position:relative">
      ${action || ''}
      <div style="font-size:11px;letter-spacing:.06em;color:var(--muted);font-weight:700;text-transform:uppercase">${label}</div>
      <div style="font-size:26px;font-weight:800;margin:6px 0;color:${color}">${value}</div>
      <div style="font-size:11px;color:var(--muted);line-height:1.5">${sub}</div>
    </div>`;
  const syncBtn = `<button class="btn btn-ghost btn-xs" onclick="syncMetaAds()" title="Pull the latest ad spend from Meta" style="position:absolute;top:12px;inset-inline-end:12px">🔄 Sync</button>`;
  host.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:14px 0';
  host.innerHTML =
    card('Bosta owes you', finFm(kpis.bostaOwes), '#0f172a', `Collected − all shipping − transfers received<br>Next Wednesday: <b>~${finFm(kpis.nextWed)}</b>`) +
    card('You owe Elashry', finFm(kpis.elashryOwed), '#0f172a', 'Confirmed total − payments − confirmed returns') +
    card('Credits pending from Elashry', finFm(kpis.creditsVal), '#b45309', `${kpis.creditsCount} returns received, not on a return invoice yet`) +
    card('Ad account balance', kpis.metaReady ? finFm(kpis.adBalance) : finFm(kpis.topUps), '#0f172a',
      kpis.metaReady ? `Top-ups ${finFm(kpis.topUps)} − Meta spend ${finFm(kpis.metaSpend)} (incl. 14% VAT)` : `Top-ups <b>${finFm(kpis.topUps)}</b> · tap 🔄 Sync to subtract Meta spend`,
      syncBtn);
}

function finRenderNotCounted(nc) {
  const host = document.getElementById('fin-notcounted'); if (!host) return;
  const col = (title, big, small) => `
    <div style="flex:1;min-width:170px">
      <div style="font-size:12px;color:#444;margin-bottom:2px">${title}</div>
      <div style="font-weight:800;font-size:15px">${big}</div>
      ${small ? `<div style="font-size:11px;color:var(--muted)">${small}</div>` : ''}
    </div>`;
  host.innerHTML = `
    <div class="card" style="display:flex;flex-wrap:wrap;gap:18px;align-items:center;padding:16px 20px">
      <div style="font-size:11px;letter-spacing:.06em;color:var(--muted);font-weight:700;text-transform:uppercase;min-width:120px">Not counted yet</div>
      ${col('Waiting for Bosta to close', `${nc.waiting} orders`, `~${finFm(nc.waitingVal)}`)}
      ${col('Processing (not shipped)', `${nc.processing} orders`, '')}
      ${col('With Bosta / on the way', `${nc.inflight} orders`, `~${finFm(nc.inflightVal)}`)}
    </div>`;
}

function finRenderMonths(model) {
  const host = document.getElementById('fin-months'); if (!host) return;
  const statusBadge = (mo, isLast) => mo.settling
    ? '<span style="background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px">⏳ Still settling</span>'
    : '<span style="background:#dcfce7;color:#15803d;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px">✅ Closed</span>';
  const colList = (rows, total, totalLabel) => `
    ${rows.map(r => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;padding:2px 0"><span style="color:#444">${r[0]}</span><span style="font-weight:600;${r[2] || ''}">${r[1]}</span></div>`).join('')}
    <div style="display:flex;justify-content:space-between;gap:8px;font-size:12.5px;padding:6px 0 0;margin-top:4px;border-top:1px solid var(--line);font-weight:800"><span>${totalLabel}</span><span>${total}</span></div>`;
  const panel = (mo) => {
    const other = Object.keys(mo.otherCats).length
      ? Object.entries(mo.otherCats).map(([c, v]) => [c, finNeg(v), 'color:#dc2626'])
      : [];
    // One clean P&L, in the exact order/definition the owner specified.
    const pnl = [
      ['Completed orders (delivered)', String(mo.completedOrders), 'color:#111'],
      ['Returned orders', String(mo.refusedReturned), 'color:#111'],
      ['Total collected', finFm(mo.collected), 'color:#15803d'],
      ['Actual shipping (delivered + returned)', finNeg(mo.shippingTotal), 'color:#dc2626'],
      ['Buying cost (delivered + returned)', finNeg(mo.totalBought), 'color:#dc2626'],
      ['Returns credit (Elashry refund)', '+ EGP ' + finFm(mo.returnsCost), 'color:#15803d'],
      [mo.staticMonth ? 'Paid ads (confirmed)' : 'Paid ads (Meta API)', finNeg(mo.paidAds), 'color:#dc2626'],
      ['Media buyer salary', finNeg(mo.mediaBuyer), 'color:#dc2626'],
      ...(mo.prepSalary ? [['Order-prep salary (10 × shipped)', finNeg(mo.prepSalary), 'color:#dc2626']] : []),
      ...other,
    ];
    const pill = (label, n, bg, fg) => `<div style="flex:1;min-width:110px;background:${bg};border-radius:8px;padding:8px 10px"><div style="font-size:11px;color:${fg};font-weight:700">${label}</div><div style="font-size:18px;font-weight:900;color:${fg}">${n}</div></div>`;
    return `
      <div style="padding:12px 4px 0;max-width:560px">
        <div style="font-size:11px;letter-spacing:.05em;color:var(--muted);font-weight:700;text-transform:uppercase;margin-bottom:6px">Orders made this month — ${mo.ordersMade}</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          ${pill('✅ Delivered', mo.completedOrders, '#dcfce7', '#15803d')}
          ${pill('↩️ Returned', mo.refusedReturned, '#fee2e2', '#b91c1c')}
          ${pill('⏳ Still processing', mo.processingCount, '#fef3c7', '#92400e')}
          ${pill('🚚 With Bosta', mo.withBostaCount, '#e0f2fe', '#0369a1')}
        </div>
      </div>
      <div style="padding:14px 4px 4px;max-width:560px">
        ${colList(pnl, finSigned(mo.result).replace('EGP ', '') + ' EGP', 'Profit')}
        <div style="margin-top:8px;font-size:11.5px;color:var(--muted);line-height:1.6">
          ℹ️ Fees on returns (already inside shipping above): <b>${finFm(mo.bostaFeesReturns)}</b><br>
          ℹ️ Net goods cost (buying − returns credit): <b>${finFm(mo.buyingCost)}</b> · Elashry / Bosta-fee expenses are recorded but excluded here (already counted).
          ${mo.overridden ? '<br><span style="color:var(--orange);font-weight:700">● This month is pinned to your provided numbers</span>' : ''}
        </div>
      </div>
      <div style="background:${mo.result >= 0 ? '#dcfce7' : '#fee2e2'};border-radius:8px;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;margin:10px 0 6px;font-weight:800">
        <span>Month result (profit)</span><span style="color:${mo.result >= 0 ? '#15803d' : '#b91c1c'}">${finSigned(mo.result).replace('EGP ', '')} EGP</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:18px;font-size:12px;color:var(--muted)">
        <span>Return rate <b style="color:#111">${Math.round(mo.returnRate * 100)}%</b></span>
        <span>Avg order <b style="color:#111">${finFm(mo.avgOrder)}</b></span>
      </div>`;
  };
  const rev = model.months.slice().reverse();
  const rowsHtml = rev.map((mo, i) => `
    <details id="fin-month-${mo.y}-${String(mo.m).padStart(2, '0')}" ${i === 0 ? 'open' : ''} style="border-bottom:1px solid var(--line)">
      <summary style="cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:14px 4px">
        <span style="font-weight:800;min-width:150px">${FIN_MO_EN[mo.m - 1]} ${mo.y}</span>
        <span style="font-weight:800;color:${mo.result >= 0 ? '#16a34a' : '#dc2626'};min-width:90px">${finSigned(mo.result).replace('EGP ', '')}</span>
        <span style="color:var(--muted);font-size:12.5px;flex:1;min-width:200px">Opening ${finFm(mo.opening)} → Closing <b style="color:#111">${finFm(mo.closing)}</b>
          <span style="display:block;margin-top:2px">✅ ${mo.completedOrders} delivered · ↩️ ${mo.refusedReturned} returned · ⏳ ${mo.processingCount} processing${mo.withBostaCount ? ` · 🚚 ${mo.withBostaCount} with Bosta` : ''}</span></span>
        ${statusBadge(mo)}
      </summary>
      ${panel(mo)}
    </details>`).join('');
  host.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <h3 style="margin:0;font-size:16px">Months</h3>
        <button class="btn btn-ghost btn-sm" onclick="downloadAllFinancesExcel()">⬇ Download Excel</button>
      </div>
      ${rowsHtml}
      ${model.openingBalance ? `
      <details style="border-top:1px solid var(--line)">
        <summary style="cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:14px 4px">
          <span style="font-weight:800;min-width:150px">Opening balance</span>
          <span style="font-weight:800;color:${model.openingBalance >= 0 ? '#16a34a' : '#dc2626'};min-width:90px">${finFm(model.openingBalance)}</span>
          <span style="color:var(--muted);font-size:12.5px;flex:1;min-width:200px">Starting balance before the first tracked month</span>
          <span style="background:#e0e7ff;color:#3730a3;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px">Seeded</span>
        </summary>
        <div style="padding:10px 4px;font-size:12.5px;color:var(--muted)">A one-time starting balance for the period before the data begins. Set it in the code (<code>FIN_OPENING_BALANCE</code>).</div>
      </details>` : ''}
    </div>`;
}

// Media buyer: how much of this month's salary is still unpaid. Single source.
function finCurMediaBuyerOwed(model) {
  const mo = model.current;
  if (!mo) return 0;
  const S = (typeof computeMediaBuyerMonth === 'function') ? computeMediaBuyerMonth(mo.y, mo.m) : null;
  return S ? S.owed : 0;
}

// What actually needs the owner's attention. Returns are NOT listed: every
// return's buy cost is already credited in the P&L and in "You owe Elashry",
// so a return without a return invoice is not an open item.
function finOpenItems(model) {
  const waitingOrders = (cache.orders || [])
    .filter(o => o.status === 'Delivered' && o.cash_cycle_closed !== true)
    .sort((a, b) => String(a.delivered_at || a.created_at || '').localeCompare(String(b.delivered_at || b.created_at || '')));
  const mbOwed = finCurMediaBuyerOwed(model);
  return { waitingOrders, mbOwed, count: waitingOrders.length + (mbOwed > 1 ? 1 : 0) };
}

function finRenderOpenItems(model) {
  const host = document.getElementById('fin-open-items'); if (!host) return;
  const oi = finOpenItems(model);
  if (!oi.count) {
    host.innerHTML = '<div style="padding:10px 4px;font-size:13px;color:#15803d;font-weight:700">✅ Nothing needs your attention right now.</div>';
    return;
  }
  const DAY = 86400000;
  const rows = oi.waitingOrders.map(o => {
    const d = o.delivered_at || o.created_at || o.date;
    const days = d ? Math.floor((Date.now() - new Date(d).getTime()) / DAY) : null;
    const late = days != null && days > 10;
    return `<tr>
      <td style="padding:4px"><span class="badge b-orange">${esc(o.code || '')}</span></td>
      <td style="padding:4px">${esc(o.customer_name || '')}</td>
      <td style="padding:4px;opacity:.75">${esc(String(d || '').slice(0, 10))}</td>
      <td style="padding:4px;${late ? 'color:#dc2626;font-weight:700' : ''}">${days == null ? '—' : days + ' days'}</td>
      <td style="padding:4px;text-align:right"><b>EGP ${fmt(parseFloat(o.total || 0) - finShipOf(o))}</b></td>
    </tr>`;
  }).join('');
  host.innerHTML = `
    ${oi.mbOwed > 1 ? `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 4px;border-bottom:1px solid var(--line)">
      <div><b>🧮 Media buyer salary unpaid</b><div style="font-size:12px;color:var(--muted)">This month's salary still owed: EGP ${fmt(oi.mbOwed)}</div></div>
      <button class="btn btn-ghost btn-sm" onclick="finOpenDetail('det-mediabuyer')">Open statement</button>
    </div>` : ''}
    ${oi.waitingOrders.length ? `
    <div style="padding:10px 4px 4px"><b>🏦 Delivered, waiting for Bosta to close the cash cycle (${oi.waitingOrders.length})</b>
      <div style="font-size:12px;color:var(--muted)">Bosta usually closes these within a week. Ones older than 10 days are in red — check them with Bosta.</div></div>
    <div style="max-height:340px;overflow:auto">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr style="text-align:left;border-bottom:1px solid var(--line)">
          <th style="padding:6px 4px">Order</th><th style="padding:6px 4px">Customer</th><th style="padding:6px 4px">Delivered</th><th style="padding:6px 4px">Waiting</th><th style="padding:6px 4px;text-align:right">Amount</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>` : ''}`;
}

function finRenderActionCards(kpis, nc, model) {
  const host = document.getElementById('fin-action-cards'); if (!host) return;
  const curOwed = finCurMediaBuyerOwed(model);
  const openItems = finOpenItems(model).count;
  const bostaSettled = kpis.bostaOwes <= 1;
  const card = (onclick, icon, title, sub, badge) => `
    <button onclick="${onclick}" style="text-align:start;background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px;cursor:pointer;display:flex;flex-direction:column;gap:2px;position:relative;font-family:inherit">
      ${badge ? `<span style="position:absolute;top:10px;inset-inline-end:12px;background:${badge.c};color:#fff;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px">${badge.t}</span>` : ''}
      <div style="font-weight:800;font-size:14px">${icon} ${title}</div>
      <div style="font-size:11.5px;color:var(--muted)">${sub}</div>
    </button>`;
  host.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:14px 0';
  host.innerHTML =
    card("finOpenDetail('det-expenses')", '🧾', 'Expenses', 'Add · list · ad top-ups') +
    card("finOpenDetail('det-mediabuyer')", '🧮', 'Media buyer', 'Monthly statements', curOwed > 1 ? { t: '1 unpaid', c: '#f59e0b' } : null) +
    card("finOpenDetail('det-bosta')", '🏦', 'Bosta transfers', 'Wednesday payouts', bostaSettled ? { t: '✓', c: '#16a34a' } : null) +
    card("finOpenDetail('det-elashry')", '🏭', 'Elashry account', 'Invoices · returns · payments') +
    card("finOpenDetail('det-open')", '⚠️', 'Open items', 'Needs your attention', openItems > 0 ? { t: String(openItems), c: '#dc2626' } : { t: '✓', c: '#16a34a' });
}

function finOpenDetail(id) {
  const d = document.getElementById(id);
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.finOpenDetail = finOpenDetail;

// Jump to a specific month in the accordion (from a Trends chart point).
function finOpenMonth(y, m) {
  const d = document.getElementById(`fin-month-${y}-${String(m).padStart(2, '0')}`);
  if (!d) return;
  d.open = true;
  d.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
window.finOpenMonth = finOpenMonth;

// ═══════════════════════════════════════════════════════════════════
//  TRENDS (Phase 11) — a grid of month-over-month charts built from the
//  same finComputeModel() the dashboard uses. Bars for totals, lines for
//  rates; the current (still-settling) month is faded. Range 6/12/all;
//  cost charts toggle EGP ↔ % of collected. Tapping a bar opens that month.
// ═══════════════════════════════════════════════════════════════════
let _finTrendRange = 12;         // 6 | 12 | 0(all)
let _finTrendCostPct = false;    // false = EGP, true = % of collected
let _finTrendCharts = [];
function _finDestroyTrendCharts() {
  _finTrendCharts.forEach(c => { try { c.destroy(); } catch (_) {} });
  _finTrendCharts = [];
}
function finSetTrendRange(n) { _finTrendRange = n; renderFinTrends(); }
function finSetTrendCostMode(pct) { _finTrendCostPct = !!pct; renderFinTrends(); }
window.finSetTrendRange = finSetTrendRange;
window.finSetTrendCostMode = finSetTrendCostMode;

// Build one chart: bars (totals) + an optional line on a 2nd axis (rates).
function _finTrendChart(canvasId, opts) {
  const el = document.getElementById(canvasId);
  if (!el || typeof Chart === 'undefined') return;
  const lastIdx = opts.labels.length - 1;
  const barColors = opts.bars.map((v, i) => {
    const base = v >= 0 ? (opts.barColor || '#22c55e') : '#ef4444';
    return i === lastIdx ? base + '66' : base; // fade the current month
  });
  const datasets = [{
    type: 'bar', label: opts.barLabel, data: opts.bars, backgroundColor: barColors,
    borderRadius: 3, maxBarThickness: 30, yAxisID: 'y', order: 2,
  }];
  if (opts.line) {
    datasets.push({
      type: 'line', label: opts.lineLabel, data: opts.line, borderColor: '#f97316',
      backgroundColor: '#f97316', borderWidth: 2, tension: 0, pointRadius: 2,
      yAxisID: opts.line2 ? 'y1' : 'y', order: 1,
    });
  }
  const scales = {
    x: { grid: { display: false }, ticks: { font: { size: 9 } } },
    y: { ticks: { callback: v => finFm(v), font: { size: 9 } }, grid: { color: '#f3f3f3' } },
  };
  if (opts.line2) scales.y1 = { position: 'right', grid: { display: false }, ticks: { callback: v => (opts.lineFmt ? opts.lineFmt(v) : finFm(v)), font: { size: 9 } } };
  const chart = new Chart(el.getContext('2d'), {
    data: { labels: opts.labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: !!opts.line, labels: { boxWidth: 10, font: { size: 10 } } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.dataset.type === 'line' && opts.lineFmt ? opts.lineFmt(c.parsed.y) : finFm(c.parsed.y)}` } },
      },
      scales,
      onClick: (e, els) => { if (els && els.length) { const mo = opts.months[els[0].index]; if (mo) finOpenMonth(mo.y, mo.m); } },
    },
  });
  _finTrendCharts.push(chart);
}

function renderFinTrends() {
  const host = document.getElementById('fin-trends'); if (!host) return;
  _finDestroyTrendCharts();
  const model = finComputeModel();
  let months = model.months;
  if (_finTrendRange && months.length > _finTrendRange) months = months.slice(-_finTrendRange);
  const labels = months.map(m => `${FIN_MO_EN[m.m - 1]} ${String(m.y).slice(2)}`);
  const col = (f) => months.map(f);
  const costVal = (f) => months.map(m => _finTrendCostPct ? (m.collected ? f(m) / m.collected * 100 : 0) : f(m));
  const pctFmt = (v) => `${Math.round(v)}%`;
  const costUnit = _finTrendCostPct ? ' (% of sales)' : '';
  const rangeBtn = (n, lbl) => `<button class="btn ${_finTrendRange === n ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="finSetTrendRange(${n})">${lbl}</button>`;
  const costBtn = (pct, lbl) => `<button class="btn ${_finTrendCostPct === pct ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="finSetTrendCostMode(${pct})">${lbl}</button>`;
  const card = (title, id) => `<div style="background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px"><div style="font-size:12px;font-weight:700;color:#444;margin-bottom:6px">${title}</div><div style="position:relative;height:160px"><canvas id="${id}"></canvas></div></div>`;
  const grid = (cards) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:8px">${cards}</div>`;
  const section = (t) => `<div style="font-size:13px;font-weight:800;color:var(--orange);margin:14px 2px 6px">${t}</div>`;

  host.innerHTML = `
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px">
      <span style="font-size:12px;color:var(--muted);font-weight:700">Range:</span>
      ${rangeBtn(6, '6 mo')} ${rangeBtn(12, '12 mo')} ${rangeBtn(0, 'All')}
      <span style="font-size:12px;color:var(--muted);font-weight:700;margin-inline-start:12px">Costs:</span>
      ${costBtn(false, 'EGP')} ${costBtn(true, '% of sales')}
    </div>
    ${section('Profit')}
    ${grid(card('Net profit / month', 'tr-profit') + card('Profit per order · margin %', 'tr-ppo') + card('Running balance', 'tr-bal'))}
    ${section('Sales')}
    ${grid(card('Collected · delivered orders', 'tr-sales') + card('Average order value', 'tr-aov'))}
    ${section('Costs' + costUnit)}
    ${grid(card('Buying cost', 'tr-buy') + card('Bosta shipping · per order', 'tr-ship') + card('Ad spend', 'tr-ads') + card('Media buyer', 'tr-mb') + card('Other expenses', 'tr-other'))}
    ${section('Efficiency')}
    ${grid(card('Returns · return rate %', 'tr-ret') + card('ROAS (EGP collected per ad EGP)', 'tr-roas') + card('Ad cost per order', 'tr-acpo'))}
    <div style="font-size:11px;color:var(--muted);margin-top:8px">Current month is faded (still settling). Tap a bar to open that month.</div>
  `;

  // Profit
  _finTrendChart('tr-profit', { labels, months, bars: col(m => m.result), barLabel: 'Net profit', barColor: '#16a34a' });
  _finTrendChart('tr-ppo', { labels, months, bars: col(m => m.profitPerOrder), barLabel: 'Profit/order', barColor: '#16a34a',
    line: col(m => m.collected ? m.result / m.collected * 100 : 0), lineLabel: 'Margin %', line2: true, lineFmt: pctFmt });
  _finTrendChart('tr-bal', { labels, months, bars: col(m => m.closing), barLabel: 'Running balance', barColor: '#6366f1' });
  // Sales
  _finTrendChart('tr-sales', { labels, months, bars: col(m => m.collected), barLabel: 'Collected', barColor: '#0ea5e9',
    line: col(m => m.completedOrders), lineLabel: 'Delivered orders', line2: true, lineFmt: v => String(Math.round(v)) });
  _finTrendChart('tr-aov', { labels, months, bars: col(m => m.avgOrder), barLabel: 'Avg order', barColor: '#0ea5e9' });
  // Costs (EGP or % of sales)
  _finTrendChart('tr-buy', { labels, months, bars: costVal(m => m.buyingCost), barLabel: 'Buying cost', barColor: '#f59e0b' });
  _finTrendChart('tr-ship', { labels, months, bars: costVal(m => m.actualShipping), barLabel: 'Bosta shipping', barColor: '#f59e0b',
    line: col(m => m.completedOrders ? m.actualShipping / m.completedOrders : 0), lineLabel: 'Per order', line2: true });
  _finTrendChart('tr-ads', { labels, months, bars: costVal(m => m.paidAds), barLabel: 'Ad spend', barColor: '#f59e0b' });
  _finTrendChart('tr-mb', { labels, months, bars: costVal(m => m.mediaBuyer), barLabel: 'Media buyer', barColor: '#f59e0b' });
  _finTrendChart('tr-other', { labels, months, bars: costVal(m => -m.otherTotal), barLabel: 'Other', barColor: '#f59e0b' });
  // Efficiency
  _finTrendChart('tr-ret', { labels, months, bars: col(m => m.refusedReturned), barLabel: 'Returns', barColor: '#ef4444',
    line: col(m => m.returnRate * 100), lineLabel: 'Return rate %', line2: true, lineFmt: pctFmt });
  _finTrendChart('tr-roas', { labels, months, bars: col(m => m.paidAds ? m.collected / m.paidAds : 0), barLabel: 'ROAS', barColor: '#8b5cf6', lineFmt: v => v.toFixed(1) });
  _finTrendChart('tr-acpo', { labels, months, bars: col(m => m.completedOrders ? m.paidAds / m.completedOrders : 0), barLabel: 'Ad cost/order', barColor: '#8b5cf6' });
}
window.renderFinTrends = renderFinTrends;

// ── Phase 6: Wednesday (Bosta payout day) reminder ─────────────────
// Bosta settles collected cash weekly, on Wednesdays. On a Wednesday
// (Cairo time) show a prominent reminder of how much is ready to be paid
// out (delivered, cash-cycle-closed, not yet received) with a one-tap
// "record the transfer" action. Dismissable for the day, per device.
function cairoDateStr(d = new Date()) {
  return CAIRO_DAY_FMT.format(d);
}
function cairoWeekdayShort(d = new Date()) {
  return CAIRO_WD_FMT.format(d);
}
function dismissWedReminder() {
  try { sessionStorage.setItem('pt_wed_dismiss', cairoDateStr()); } catch (_) {}
  renderBostaWednesdayReminder();
}
window.dismissWedReminder = dismissWedReminder;
function renderBostaWednesdayReminder() {
  const host = document.getElementById('fin-wednesday'); if (!host) return;
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('pt_wed_dismiss') === cairoDateStr(); } catch (_) {}
  if (cairoWeekdayShort() !== 'Wed' || dismissed) { host.innerHTML = ''; return; }
  let amt = 0; try { amt = finComputeKpis().nextWed || 0; } catch (_) {}
  host.innerHTML = `
    <div class="card" style="border-inline-start:5px solid #0ea5e9;background:#f0f9ff;display:flex;flex-wrap:wrap;align-items:center;gap:12px;padding:14px 18px;margin-bottom:14px">
      <div style="font-size:22px">📅</div>
      <div style="flex:1;min-width:220px">
        <div style="font-weight:800;font-size:15px">It's Wednesday — Bosta payout day</div>
        <div style="font-size:12.5px;color:#444;margin-top:2px">${amt > 0
          ? `About <b>EGP ${finFm(amt)}</b> is ready to be transferred (delivered, cash-cycle closed, not yet received). Record it when it lands in your account.`
          : 'No cash-cycle-closed amount is pending right now — check Bosta and record any transfer that arrives.'}</div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-primary btn-sm" onclick="finOpenDetail('det-bosta'); setTimeout(function(){ if(typeof openBostaReceipt==='function') openBostaReceipt(); }, 150)">+ Record transfer</button>
        <button class="btn btn-ghost btn-sm" onclick="dismissWedReminder()">Dismiss</button>
      </div>
    </div>`;
}
window.renderBostaWednesdayReminder = renderBostaWednesdayReminder;

function renderFinancials() {
  // Expenses table (kept inside the Expenses action-card drawer).
  const generalExpenses = (cache.expenses || []).filter(e => e.category !== 'Elashry');
  const tbody = document.getElementById('exp-tbody');
  if (tbody) tbody.innerHTML = generalExpenses.length ? generalExpenses.map(e => {
    const bm = e.belongs_month ? cairoYMOfExpense(e) : null;
    const belongsNote = bm ? `<div style="font-size:11px;color:var(--accent,#F26A21);font-weight:600">→ ${FIN_MO_EN[bm.m - 1]} ${bm.y}</div>` : '';
    const ref = e.txn_ref ? `<div style="font-size:12px"><span style="color:var(--muted)">#</span> ${esc(e.txn_ref)}</div>` : '';
    const receipt = e.receipt_url ? `<a href="${esc(e.receipt_url)}" target="_blank" rel="noopener" title="View receipt"><img src="${esc(e.receipt_url)}" style="width:34px;height:34px;object-fit:cover;border-radius:6px;border:1px solid var(--line);vertical-align:middle"></a>` : '';
    const refCell = (ref || receipt) ? `${ref}${receipt}` : '<span style="color:var(--muted)">—</span>';
    return `
    <tr>
      <td><span class="badge b-orange">${esc(e.category)}</span></td>
      <td>${esc(e.description) || '—'}</td>
      <td>EGP ${fmt(e.amount)}</td>
      <td>${esc(e.date)}${belongsNote}</td>
      <td>${refCell}</td>
      <td><div class="actions">
        <button class="btn btn-ghost btn-xs" onclick="editExpense('${e.id}')">Edit</button>
        <button class="btn btn-danger btn-xs" onclick="delExpense('${e.id}')">✕</button>
      </div></td>
    </tr>`; }).join('') : '<tr><td colspan="6"><div class="empty">No expenses recorded</div></td></tr>';

  // New P&L dashboard (top of the screen).
  try {
    const model = finComputeModel();
    const kpis = finComputeKpis();
    const nc = finNotCounted();
    finRenderHero(model, kpis);
    finRenderKpis(kpis);
    finRenderNotCounted(nc);
    finRenderMonths(model);
    finRenderActionCards(kpis, nc, model);
    finRenderOpenItems(model);
    renderBostaWednesdayReminder();
  } catch (e) { console.error('fin dashboard', e); }

  // Detailed ledgers (inside the collapsible drawers below).
  if (typeof renderInflightBuyCost === 'function') renderInflightBuyCost();
  if (typeof renderFinalisedBuyCost === 'function') renderFinalisedBuyCost();
  if (typeof renderBostaCash === 'function') renderBostaCash();
  if (typeof renderSupplierAccount === 'function') renderSupplierAccount();
  if (typeof renderMediaBuyer === 'function') renderMediaBuyer();
  if (typeof renderFinOverrides === 'function' && document.getElementById('det-fin-overrides')?.open) renderFinOverrides();
  if (typeof renderWeeklySalesChart === 'function') renderWeeklySalesChart();
  if (typeof renderNetProfitBlock === 'function') renderNetProfitBlock();
}

// ═══════════════════════════════════════════════════════════════════
//  IN-FLIGHT BUY COST — money tied up in goods currently out with
//  Bosta. Filter: status is anything OTHER than
//    'Delivered' | 'Returned' | 'Processing' | 'Cancelled'.
//  So this covers In Transit / Heading to Customer / On its way to me
//  / Awaiting Action / any other in-motion Bosta state we track.
//  The number = Σ (buy_price × qty) across those orders' product lines,
//  same formula the Elashry block uses. Shows a top-line tile plus a
//  drawer with per-status breakdown and a per-order list.
// ═══════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
//  FINALISED BUY COST — buy cost of every order in a final state,
//  i.e. status IS Delivered OR Returned. Companion to the in-flight
//  card above; together the two cards cover every order that has
//  ever left Processing (in-flight + finalised = all shipped).
// ═══════════════════════════════════════════════════════════════════
function renderFinalisedBuyCost() {
  const el = document.getElementById('fin-finalised-buy');
  if (!el) return;
  const orders = cache.orders || [];
  const products = cache.products || [];
  const FINAL_STATUSES = new Set(['Delivered', 'Returned']);
  const finalised = orders.filter(o => FINAL_STATUSES.has(o.status));
  const buyCostOf = finBuyCostOf;  // single source of truth

  const delivered = finalised.filter(o => o.status === 'Delivered');
  const returned  = finalised.filter(o => o.status === 'Returned');
  const deliveredBuy = delivered.reduce((a, o) => a + buyCostOf(o), 0);
  const returnedBuy  = returned .reduce((a, o) => a + buyCostOf(o), 0);
  const totalBuy = deliveredBuy + returnedBuy;

  const rowsHtml = finalised.length
    ? finalised.slice()
        .sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')))
        .map(o => `
          <tr>
            <td style="padding:4px"><span class="badge b-orange">${esc(o.code || '')}</span></td>
            <td style="padding:4px;opacity:.75">${esc(String(o.created_at || o.date || '').slice(0, 10))}</td>
            <td style="padding:4px">${esc(o.customer_name || '')}</td>
            <td style="padding:4px">${esc(o.status || '')}</td>
            <td style="padding:4px;text-align:right"><b>EGP ${fmt(buyCostOf(o))}</b></td>
          </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;padding:12px;opacity:.6">No finalised orders yet</td></tr>';

  el.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:8px">
      <div class="stat-card orange">
        <div class="stat-val">EGP ${fmt(totalBuy)}</div>
        <div class="stat-label">Total buy cost — finalised<br><span style="opacity:.7;font-size:11px">${finalised.length} orders · Delivered + Returned</span></div>
      </div>
      <div class="stat-card green">
        <div class="stat-val">EGP ${fmt(deliveredBuy)}</div>
        <div class="stat-label">✅ Delivered<br><span style="opacity:.7;font-size:11px">${delivered.length} orders</span></div>
      </div>
      <div class="stat-card blue">
        <div class="stat-val">EGP ${fmt(returnedBuy)}</div>
        <div class="stat-label">↩️ Returned<br><span style="opacity:.7;font-size:11px">${returned.length} orders</span></div>
      </div>
    </div>
    <details style="margin-top:12px;border:1px solid var(--line);padding:8px 12px">
      <summary style="cursor:pointer;font-weight:600;font-size:13px">🔍 Per-order list (${finalised.length})</summary>
      <div style="max-height:340px;overflow:auto;margin-top:8px">
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid var(--line)">
              <th style="padding:6px 4px">Order</th>
              <th style="padding:6px 4px">Date</th>
              <th style="padding:6px 4px">Customer</th>
              <th style="padding:6px 4px">Status</th>
              <th style="padding:6px 4px;text-align:right">Buy cost</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </details>`;
}

function renderInflightBuyCost() {
  const el = document.getElementById('fin-inflight-buy');
  if (!el) return;
  const orders = cache.orders || [];
  const products = cache.products || [];
  const EXCLUDED = new Set(['Delivered', 'Returned', 'Processing', 'Cancelled']);
  const inflight = orders.filter(o => !EXCLUDED.has(o.status));
  const buyCostOf = finBuyCostOf;  // single source of truth
  const totalBuy = inflight.reduce((a, o) => a + buyCostOf(o), 0);

  // Group by status for a compact breakdown row.
  const byStatus = new Map();
  for (const o of inflight) {
    const s = o.status || '(unknown)';
    const cur = byStatus.get(s) || { count: 0, buy: 0 };
    cur.count += 1;
    cur.buy += buyCostOf(o);
    byStatus.set(s, cur);
  }
  const statusRows = Array.from(byStatus.entries())
    .sort((a, b) => b[1].buy - a[1].buy)
    .map(([s, v]) => `
      <div class="fin-row" style="font-size:12px">
        <span>${esc(s)} · ${v.count} orders</span>
        <span class="fin-val">EGP ${fmt(v.buy)}</span>
      </div>`).join('');

  const rowsHtml = inflight.length
    ? inflight.slice()
        .sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')))
        .map(o => `
          <tr>
            <td style="padding:4px"><span class="badge b-orange">${esc(o.code || '')}</span></td>
            <td style="padding:4px;opacity:.75">${esc(String(o.created_at || o.date || '').slice(0, 10))}</td>
            <td style="padding:4px">${esc(o.customer_name || '')}</td>
            <td style="padding:4px">${esc(o.status || '')}</td>
            <td style="padding:4px;text-align:right"><b>EGP ${fmt(buyCostOf(o))}</b></td>
          </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;padding:12px;opacity:.6">No in-flight orders</td></tr>';

  el.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:8px">
      <div class="stat-card orange">
        <div class="stat-val">EGP ${fmt(totalBuy)}</div>
        <div class="stat-label">Total buy cost — in flight<br><span style="opacity:.7;font-size:11px">${inflight.length} orders · not delivered / returned / processing / cancelled</span></div>
      </div>
    </div>
    ${statusRows ? `<div style="margin:14px 0 4px;font-size:12px;color:var(--muted)">Breakdown by status:</div>${statusRows}` : ''}
    <details style="margin-top:12px;border:1px solid var(--line);padding:8px 12px">
      <summary style="cursor:pointer;font-weight:600;font-size:13px">🔍 Per-order list (${inflight.length})</summary>
      <div style="max-height:340px;overflow:auto;margin-top:8px">
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid var(--line)">
              <th style="padding:6px 4px">Order</th>
              <th style="padding:6px 4px">Date</th>
              <th style="padding:6px 4px">Customer</th>
              <th style="padding:6px 4px">Status</th>
              <th style="padding:6px 4px;text-align:right">Buy cost</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </details>`;
}

// ═══════════════════════════════════════════════════════════════════
//  NET PROFIT — the same all-time figure as the hero card at the top:
//  opening balance + every tracked month's result (finComputeModel, the
//  ONE source). Listed month by month so the total can be checked.
// ═══════════════════════════════════════════════════════════════════
function renderNetProfitBlock() {
  const el = document.getElementById('fin-net');
  if (!el) return;
  const model = finComputeModel();
  const net = model.allTimeNet;
  const winning = net >= 0;
  const row = (label, v, note) => `<div class="fin-row"><span>${label}${note ? ` <span style="font-size:11px;color:var(--muted)">${note}</span>` : ''}</span><span class="fin-val${v < 0 ? ' deduct' : ''}">${v < 0 ? '−' : '+'} EGP ${fmt(Math.abs(v))}</span></div>`;
  el.innerHTML = `
    ${model.openingBalance ? row('Opening balance', model.openingBalance) : ''}
    ${model.months.map(mo => row(`${FIN_MO_EN[mo.m - 1]} ${mo.y}`, mo.result, mo.settling ? '(still settling)' : '')).join('')}
    <div class="fin-row ${winning ? 'profit' : 'loss'}" style="border-top:2px solid var(--line);padding-top:14px;margin-top:8px;font-size:1.2rem">
      <span>${winning ? '🟢 Net Profit' : '🔴 Net Loss'} · all time</span>
      <span>${winning ? '+' : '−'} EGP ${fmt(Math.abs(net))}</span>
    </div>
    <div style="font-size:12px;color:var(--muted);margin-top:12px;line-height:1.6">
      Same number as "Net profit · all time" at the top. Each month's result is its
      P&amp;L in the Months list (tap a month there for the full breakdown).
    </div>`;
}

// ═══════════════════════════════════════════════════════════════════
//  RETURNS COST  — every order whose status is 'Returned', with the
//  actual shipping Bosta charged for the return leg. Sum is the total
//  money Bosta subtracted from the wallet for returns; the table
//  below the tile is the per-order breakdown.
//  Missing actual_shipping falls back to est_shipping so a row that
//  just flipped to Returned but hasn't had its cash cycle closed yet
//  still shows a plausible figure.
// ═══════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
//  WEEKLY SALES CHART  — delivered orders, net of actual shipping.
//  X axis: week (Mon → Sun) that the order was DELIVERED in.
//  Y axis: Σ (order.total − actual_shipping) for that week.
//  A dotted line overlays the cumulative running total for context.
//  Falls back to est_shipping / created_at when the "real" fields
//  aren't populated yet so historical rows still render.
// ═══════════════════════════════════════════════════════════════════
let _weeklySalesChart = null;
function renderWeeklySalesChart() {
  const canvas = document.getElementById('weekly-sales-chart');
  const note = document.getElementById('weekly-sales-note');
  if (!canvas) return;
  if (typeof Chart === 'undefined') {
    if (note) note.textContent = 'Chart library not loaded yet — will render on next refresh.';
    return;
  }
  const orders = (cache.orders || []).filter(o => o.status === 'Delivered');
  if (!orders.length) {
    if (_weeklySalesChart) { _weeklySalesChart.destroy(); _weeklySalesChart = null; }
    if (note) note.textContent = 'No delivered orders yet.';
    return;
  }

  // Monday-of-the-week (00:00 local) for a given Date.
  const mondayOf = (d) => {
    const x = new Date(d);
    const dow = x.getDay();                     // 0 Sun … 6 Sat
    const shift = (dow === 0) ? -6 : (1 - dow); // Sun → back 6; else → back to Mon
    x.setDate(x.getDate() + shift);
    x.setHours(0, 0, 0, 0);
    return x;
  };
  const shipOf = (o) => {
    const a = parseFloat(o.actual_shipping || 0);
    return a > 0 ? a : parseFloat(o.est_shipping || 0);
  };

  // Bucket orders by the week (Mon start) of their delivered_at,
  // falling back to created_at for historical rows.
  const buckets = new Map(); // epochMs → { net, count }
  let earliest = null, latest = null;
  for (const o of orders) {
    const raw = o.delivered_at || o.created_at || o.date;
    if (!raw) continue;
    // Support DD/MM/YYYY as well as ISO — same tolerant parser we use elsewhere.
    let d;
    let m = String(raw).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) d = new Date(+m[3], +m[2] - 1, +m[1]);
    else   d = new Date(raw);
    if (isNaN(d.getTime())) continue;
    const wk = mondayOf(d).getTime();
    const cur = buckets.get(wk) || { net: 0, count: 0 };
    cur.net += (parseFloat(o.total || 0) - shipOf(o));
    cur.count += 1;
    buckets.set(wk, cur);
    if (earliest === null || wk < earliest) earliest = wk;
    if (latest === null || wk > latest) latest = wk;
  }

  // Fill missing weeks with zero so the bars are contiguous.
  if (earliest === null) {
    if (_weeklySalesChart) { _weeklySalesChart.destroy(); _weeklySalesChart = null; }
    if (note) note.textContent = 'No delivered orders with a parseable date.';
    return;
  }
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const thisWeek = mondayOf(new Date()).getTime();
  const endWk = Math.max(latest, thisWeek);
  const keys = [];
  for (let w = earliest; w <= endWk; w += weekMs) keys.push(w);

  const MO = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const labelFor = (ms) => {
    const d = new Date(ms);
    return `${String(d.getDate()).padStart(2, '0')} ${MO[d.getMonth()]}`;
  };
  const labels = keys.map(labelFor);
  const weekly = keys.map(k => Math.round((buckets.get(k)?.net || 0)));
  const counts = keys.map(k => (buckets.get(k)?.count || 0));
  const cumulative = [];
  let running = 0;
  for (const v of weekly) { running += v; cumulative.push(Math.round(running)); }
  const barColors = weekly.map(v => v >= 0 ? 'rgba(34,197,94,0.75)' : 'rgba(220,38,38,0.75)');

  if (_weeklySalesChart) {
    _weeklySalesChart.data.labels = labels;
    _weeklySalesChart.data.datasets[0].data = weekly;
    _weeklySalesChart.data.datasets[0].backgroundColor = barColors;
    _weeklySalesChart.data.datasets[1].data = cumulative;
    _weeklySalesChart.update();
  } else {
    _weeklySalesChart = new Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { type: 'bar', label: 'Weekly sales (EGP)', data: weekly,
            backgroundColor: barColors, borderRadius: 4, order: 2 },
          { type: 'line', label: 'Cumulative (EGP)', data: cumulative,
            borderColor: '#ec3013', backgroundColor: 'rgba(236,48,19,0.10)',
            borderWidth: 2, tension: 0.28, pointRadius: 3,
            pointBackgroundColor: '#ec3013', fill: true, order: 1 },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'bottom' },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const v = Number(ctx.parsed.y || 0).toLocaleString('en-US');
                if (ctx.dataset.label && ctx.dataset.label.startsWith('Weekly')) {
                  const c = counts[ctx.dataIndex] || 0;
                  return `${ctx.dataset.label}: EGP ${v}  (${c} order${c === 1 ? '' : 's'})`;
                }
                return `${ctx.dataset.label}: EGP ${v}`;
              },
            },
          },
        },
        scales: {
          y: { grid: { color: 'rgba(0,0,0,0.06)' },
               ticks: { callback: (v) => v.toLocaleString('en-US') + ' EGP' } },
          x: { grid: { display: false } },
        },
      },
    });
  }

  if (note) {
    const totalOrders = counts.reduce((a, n) => a + n, 0);
    const total = cumulative[cumulative.length - 1] || 0;
    note.innerHTML =
      `<b>${keys.length}</b> weeks · <b>${totalOrders}</b> delivered orders · Cumulative net <b style="color:${total >= 0 ? '#16a34a' : '#dc2626'}">EGP ${Number(total).toLocaleString('en-US')}</b>` +
      `<br>Each bar = Σ (order.total − actual_shipping) for orders <b>delivered</b> that Mon-Sun week (falls back to est_shipping / created_at when the real value isn't stored yet).`;
  }
}

// ═══════════════════════════════════════════════════════════════════
//  MEDIA BUYER SALARY — rolling since last payment
//  Formula (unchanged from earlier version):
//    Owed = 20% × paid-ads spend since last Media-Buyer payment
//         +  1% × delivered product sales (excl. shipping) since last
//                 Media-Buyer payment
//  "Since last payment" = strictly greater than the most recent expense
//  in the "Media Buyer" category. First payment ever → whole history.
// ═══════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
//  MEDIA BUYER (Phase 9) — per-month statement, ads-vs-sales split,
//  manual adjustments, month lock, and a multi-month salary graph.
//
//  Salary formula (per month):
//     20% × ad top-ups (Paid Ads expenses)
//   +  1% × delivered sales (total − actual shipping)
//   +  manual adjustments (bonuses / deductions)
//   −  payments already recorded for that month
//
//  The ads-vs-sales SPLIT is shown so his pay can be judged on whether
//  it's driven by real sales (good) or just by spending more on ads.
//
//  A LOCKED month freezes its numbers in a snapshot so a late delivery or
//  an ad-spend correction can't retroactively move a figure already
//  settled. Lock/adjustment state lives in the admin-only
//  media_buyer_months table (cache.mbMonths).
// ═══════════════════════════════════════════════════════════════════
const MB_MO_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MB_MO_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const MB_MONTHS_EN = { jan:1,january:1,feb:2,february:2,mar:3,march:3,apr:4,april:4,may:5,jun:6,june:6,
  jul:7,july:7,aug:8,august:8,sep:9,sept:9,september:9,oct:10,october:10,nov:11,november:11,dec:12,december:12 };
const MB_MONTHS_AR = { 'يناير':1,'فبراير':2,'مارس':3,'أبريل':4,'ابريل':4,'مايو':5,'يونيو':6,'يوليو':7,
  'أغسطس':8,'اغسطس':8,'سبتمبر':9,'أكتوبر':10,'اكتوبر':10,'نوفمبر':11,'ديسمبر':12 };

let _mbSel = null;    // {y,m} month currently being viewed
let _mbChart = null;  // Chart.js instance for the salary-trend graph

function mbKey(y, m) { return `${y}-${String(m).padStart(2, '0')}`; }
function mbMonthRecord(key) { return (cache.mbMonths || []).find(r => r.month === key) || null; }
function mbShipOf(o) { const a = parseFloat(o.actual_shipping || 0); return a > 0 ? a : parseFloat(o.est_shipping || 0); }

// Which media-buyer month a payment counts against: a "for <month>" tag in
// the description wins, else the payment's own month.
function mbPaymentMonthKey(e) {
  const desc = String(e.description || '').toLowerCase();
  const fallback = cairoYMOfExpense(e);
  const fallbackYear = fallback ? fallback.y : new Date().getFullYear();
  const enRe = new RegExp('(?:\\bfor\\s+)?\\b(' + Object.keys(MB_MONTHS_EN).join('|') + ')\\b(?:\\s+(\\d{4}))?', 'i');
  const enM = desc.match(enRe);
  if (enM) { const mm = MB_MONTHS_EN[enM[1].toLowerCase()]; const yy = enM[2] ? parseInt(enM[2]) : fallbackYear; return mbKey(yy, mm); }
  const raw = String(e.description || '');
  for (const [name, mm] of Object.entries(MB_MONTHS_AR)) {
    if (raw.includes(name)) { const yr = raw.match(/(\d{4})/); const yy = yr ? parseInt(yr[1]) : fallbackYear; return mbKey(yy, mm); }
  }
  return fallback ? mbKey(fallback.y, fallback.m) : null;
}

// Full statement for one month. Uses the frozen snapshot when the month is
// locked; otherwise computes live from expenses + delivered orders.
function computeMediaBuyerMonth(y, m) {
  const key = mbKey(y, m);
  const rec = mbMonthRecord(key);
  const expenses = cache.expenses || [];
  const delivered = (cache.orders || []).filter(o => o.status === 'Delivered');
  const inM = (my) => !!my && my.y === y && my.m === m;
  // Bucket delivered sales by the ORDER-MADE date (same basis as the
  // financials) — a month's 1% is on the orders MADE that month, not orders
  // that merely delivered that month. So a month with no new orders earns no
  // sales commission even if earlier orders delivered in it.
  const monthDelivered = delivered.filter(o => inM(finMonthOfOrderFinancial(o)));
  // The salary itself is the SINGLE SOURCE from finComputeMonth, so the statement
  // headline always equals the month summary and the P&L. For static months that
  // is your confirmed figure; for computed months it is the live 1%+20% formula.
  const fc = finComputeMonth(y, m);
  const gross = fc.mediaBuyer;
  // Informational ads-vs-sales breakdown (same sources finComputeMonth uses).
  let adsTopups, salesNet, adsShare, salesShare, oldSalesShare, newSalesBase = 0, newSalesShare = 0, newOrdersCount = 0;
  if (rec && rec.locked && rec.snapshot) {
    adsTopups  = parseFloat(rec.snapshot.ads_topups) || 0;
    salesNet   = parseFloat(rec.snapshot.sales_net) || 0;
    adsShare   = parseFloat(rec.snapshot.ads_share) || 0;
    salesShare = parseFloat(rec.snapshot.sales_share) || 0;
    newSalesBase  = parseFloat(rec.snapshot.new_sales_base) || 0;
    newSalesShare = parseFloat(rec.snapshot.new_sales_share) || 0;
    oldSalesShare = rec.snapshot.old_sales_share != null ? (parseFloat(rec.snapshot.old_sales_share) || 0) : salesShare - newSalesShare;
  } else {
    const F = mbFormulaForMonth(y, m, fc.delivered, fc.collected, fc.actualShipping);
    ({ adsTopups, salesNet, adsShare, salesShare, oldSalesShare, newSalesBase, newSalesShare, newOrdersCount } = F);
  }
  const adjustments = Array.isArray(rec && rec.adjustments) ? rec.adjustments : [];
  const adjTotal = adjustments.reduce((a, x) => a + (parseFloat(x.amount) || 0), 0);
  const base = adsShare + salesShare;              // formula pay, ex-adjustments
  const adsPct = base > 0 ? adsShare / base * 100 : 0;
  const salesPct = base > 0 ? salesShare / base * 100 : 0;
  const paid = expenses.filter(e => e.category === 'Media Buyer' && mbPaymentMonthKey(e) === key)
    .reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  const owed = Math.round(Math.max(0, gross - paid) * 100) / 100;
  const metaSpend = finRealAdSpend((cache.metaAdSpend || [])
    .filter(r => inM(cairoYM(r.spend_date)))
    .reduce((a, r) => a + (parseFloat(r.spend) || 0), 0));
  return { key, y, m, rec, locked: !!(rec && rec.locked), lockedAt: rec ? rec.locked_at : null,
    adsTopups, salesNet, adsShare, salesShare, oldSalesShare, newSalesBase, newSalesShare, newOrdersCount,
    adjustments, adjTotal, base, gross,
    adsPct, salesPct, paid, owed, metaSpend, monthDelivered, staticMonth: fc.staticMonth };
}

// Upsert a media_buyer_months row by its `month` key (PK), merging fields.
async function mbSaveMonth(key, fields) {
  const body = [{ month: key, ...fields }];
  const res = await fetch(`${SUPABASE_URL}/rest/v1/media_buyer_months?on_conflict=month`, {
    method: 'POST',
    headers: sbHeaders({ 'Prefer': 'resolution=merge-duplicates,return=representation' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  const rows = await res.json().catch(() => []);
  const row = (Array.isArray(rows) && rows[0]) ? rows[0] : { month: key, ...fields };
  cache.mbMonths = cache.mbMonths || [];
  const i = cache.mbMonths.findIndex(r => r.month === key);
  if (i >= 0) cache.mbMonths[i] = { ...cache.mbMonths[i], ...row };
  else cache.mbMonths.unshift(row);
  return row;
}

function mbSelectMonth(key) {
  const [y, m] = String(key).split('-').map(Number);
  if (y && m) _mbSel = { y, m };
  _mbRerender();
}
// Re-render the financial screen (so KPIs that include the media buyer also
// refresh); falls back to just the media-buyer card.
function _mbRerender() {
  if (typeof renderFinancials === 'function') renderFinancials();
  else renderMediaBuyer();
}

async function mbAddAdjustment() {
  const S = computeMediaBuyerMonth(_mbSel.y, _mbSel.m);
  if (S.locked) { showToast('Month is locked — unlock to edit'); return; }
  const label = (document.getElementById('mb-adj-label').value || '').trim();
  const amt = parseFloat(document.getElementById('mb-adj-amt').value || 0);
  if (!amt) { showToast('Enter an amount (use a minus sign for a deduction)'); return; }
  const list = S.adjustments.slice();
  list.push({ label: label || 'Adjustment', amount: Math.round(amt * 100) / 100 });
  try { await mbSaveMonth(S.key, { adjustments: list }); _mbRerender(); }
  catch (e) { showToast('Error: ' + e.message); }
}

async function mbRemoveAdjustment(idx) {
  const S = computeMediaBuyerMonth(_mbSel.y, _mbSel.m);
  if (S.locked) { showToast('Month is locked — unlock to edit'); return; }
  const list = S.adjustments.slice();
  if (idx < 0 || idx >= list.length) return;
  list.splice(idx, 1);
  try { await mbSaveMonth(S.key, { adjustments: list }); _mbRerender(); }
  catch (e) { showToast('Error: ' + e.message); }
}

async function mbToggleLock() {
  const S = computeMediaBuyerMonth(_mbSel.y, _mbSel.m);
  if (S.locked) {
    if (!confirm('Unlock this month? Its salary will recompute from live data again.')) return;
    try { await mbSaveMonth(S.key, { locked: false }); showToast('Month unlocked 🔓'); _mbRerender(); }
    catch (e) { showToast('Error: ' + e.message); }
    return;
  }
  if (!confirm(`Lock ${MB_MO_EN[S.m - 1]} ${S.y}? The salary (EGP ${fmt(S.gross)}) will be frozen so later deliveries or ad-spend corrections can't change it. You can unlock later.`)) return;
  const snapshot = { ads_topups: S.adsTopups, ads_share: S.adsShare, sales_net: S.salesNet, sales_share: S.salesShare,
    old_sales_share: S.oldSalesShare, new_sales_base: S.newSalesBase, new_sales_share: S.newSalesShare, adj_total: S.adjTotal, gross: S.gross };
  try { await mbSaveMonth(S.key, { locked: true, locked_at: new Date().toISOString(), snapshot }); showToast('Month locked 🔒'); _mbRerender(); }
  catch (e) { showToast('Error: ' + e.message); }
}

// Record the payout for the currently-viewed month, tagging the description
// with the month so it's attributed correctly regardless of the pay date.
async function payMediaBuyerForMonth() {
  const S = computeMediaBuyerMonth(_mbSel.y, _mbSel.m);
  const amt = S.owed;
  if (amt <= 0) { showToast('Nothing due for this month'); return; }
  if (!confirm(`Record a media buyer payment of EGP ${fmt(amt)} for ${MB_MO_EN[S.m - 1]} ${S.y}?`)) return;
  try {
    // belongs_month = the month the salary was EARNED (the viewed month), so the
    // financials count it in the work month even when it's paid the next month.
    const data = { id: genId(), category: 'Media Buyer', description: `Media buyer payment for ${MB_MO_EN[S.m - 1]} ${S.y}`, amount: amt, date: today(), belongs_month: S.key, created_at: new Date().toISOString() };
    await dbInsert('expenses', data);
    cache.expenses.unshift(data);
    showToast('Media buyer paid ✓'); _mbRerender();
  } catch (e) { showToast('Error: ' + e.message); }
}

function renderMediaBuyer() {
  const el = document.getElementById('fin-mediabuyer');
  if (!el) return;
  const now = cairoYM(new Date().toISOString()) || { y: 2026, m: 1 };
  if (!_mbSel) _mbSel = { y: now.y, m: now.m };
  const seq = (typeof finMonthSeq === 'function' ? finMonthSeq() : [{ y: now.y, m: now.m }]);
  const sel = _mbSel;
  const S = computeMediaBuyerMonth(sel.y, sel.m);
  const label = `${MB_MO_AR[sel.m - 1]} ${sel.y} · ${MB_MO_EN[sel.m - 1]} ${sel.y}`;
  const adsPctR = Math.round(S.adsPct);
  const salesPctR = Math.round(S.salesPct);

  // Month dropdown (newest first); guarantee the current month is present.
  const seqKeys = seq.map(p => mbKey(p.y, p.m));
  const months = seqKeys.includes(mbKey(sel.y, sel.m)) ? seq.slice() : seq.concat([{ y: sel.y, m: sel.m }]);
  const opts = months.slice().reverse().map(p =>
    `<option value="${mbKey(p.y, p.m)}" ${p.y === sel.y && p.m === sel.m ? 'selected' : ''}>${MB_MO_EN[p.m - 1]} ${p.y}${p.y === now.y && p.m === now.m ? ' · current' : ''}</option>`
  ).join('');

  // ── Ads-vs-sales split bar + incentive hint ──
  const splitBar = S.base > 0 ? `
    <div style="display:flex;height:18px;border-radius:9px;overflow:hidden;border:1px solid var(--line);margin:6px 0">
      <div style="width:${S.adsPct}%;background:#F26A21" title="From ad top-ups"></div>
      <div style="width:${S.salesPct}%;background:#10b981" title="From delivered sales"></div>
    </div>
    <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:600">
      <span style="color:#F26A21">🟧 Ads 20%: EGP ${fmt(S.adsShare)} · ${adsPctR}%</span>
      <span style="color:#10b981">🟩 Sales: EGP ${fmt(S.salesShare)} · ${salesPctR}%</span>
    </div>`
    : '<div style="font-size:12px;color:var(--muted);margin:6px 0">No ads or sales recorded for this month yet.</div>';
  const incentiveHint = S.base > 0 && adsPctR >= 70
    ? `<div style="margin-top:8px;padding:8px 10px;background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;font-size:12px;color:#92400e">⚠️ ${adsPctR}% of his pay this month comes from ad spend, only ${salesPctR}% from sales. His incentive is tilted toward spending, not selling.</div>`
    : (S.base > 0 && salesPctR >= 50
      ? `<div style="margin-top:8px;padding:8px 10px;background:#dcfce7;border:1px solid #86efac;border-radius:8px;font-size:12px;color:#166534">✅ ${salesPctR}% of his pay is driven by real sales this month — the incentive is working.</div>`
      : '');

  // ── Adjustments editor ──
  const adjRows = S.adjustments.length
    ? S.adjustments.map((a, i) => `
      <div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px">
        <span style="flex:1">${esc(a.label || 'Adjustment')}</span>
        <span style="font-weight:700;color:${(parseFloat(a.amount) || 0) >= 0 ? '#10b981' : '#dc2626'}">${(parseFloat(a.amount) || 0) >= 0 ? '+' : '−'} EGP ${fmt(Math.abs(parseFloat(a.amount) || 0))}</span>
        ${S.locked ? '' : `<button class="btn btn-danger btn-xs" onclick="mbRemoveAdjustment(${i})">✕</button>`}
      </div>`).join('')
    : '<div style="font-size:12px;color:var(--muted)">No adjustments for this month.</div>';
  const adjAdd = S.locked ? '' : `
    <div style="display:flex;gap:6px;margin-top:8px">
      <input id="mb-adj-label" placeholder="Reason (e.g. bonus)" style="flex:1;min-width:0">
      <input id="mb-adj-amt" type="number" step="0.01" placeholder="± EGP" style="width:110px" inputmode="decimal">
      <button class="btn btn-ghost btn-sm" onclick="mbAddAdjustment()">Add</button>
    </div>`;

  const lockBtn = S.locked
    ? `<button class="btn btn-ghost btn-sm" onclick="mbToggleLock()">🔓 Unlock month</button>
       <span style="font-size:11px;color:var(--muted)">🔒 Locked${S.lockedAt ? ' · ' + new Date(S.lockedAt).toLocaleDateString() : ''}</span>`
    : `<button class="btn btn-ghost btn-sm" onclick="mbToggleLock()">🔒 Lock month</button>`;

  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <select onchange="mbSelectMonth(this.value)" style="font-weight:700;padding:6px 10px;border:1px solid var(--line);border-radius:8px">${opts}</select>
      <span style="font-size:12px;color:var(--muted)">${S.monthDelivered.length} delivered</span>
      <span style="margin-inline-start:auto;display:flex;align-items:center;gap:8px">${lockBtn}</span>
    </div>

    <div style="margin:4px 0 8px;padding:8px 10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;font-size:12px;color:#1e40af">📌 From 24 Nov 2026: <b>2% of the products value</b> of each order placed from that day, counted once it's Delivered. The 20% of ads and the 1% stop for orders placed from 24 Nov.</div>
    <div class="fin-row"><span>Ad top-ups (this month${S.y > 2026 || (S.y === 2026 && S.m >= 11) ? ', before 24 Nov' : ''})</span><span class="fin-val">EGP ${fmt(S.adsTopups)}</span></div>
    <div class="fin-row"><span>20% of top-ups</span><span class="fin-val">EGP ${fmt(S.adsShare)}</span></div>
    <div class="fin-row" style="opacity:.75;font-size:11px"><span>Meta actual spend <span style="font-size:10px;color:var(--muted)">· incl. 14% VAT · ROAS only</span> <button class="btn btn-ghost btn-xs" onclick="syncMetaAds()">🔄 Sync Meta</button></span><span class="fin-val">EGP ${fmt(S.metaSpend)}</span></div>
    <div class="fin-row"><span>Delivered sales (net of shipping)${S.newSalesBase ? ' · orders before 24 Nov' : ''}</span><span class="fin-val">EGP ${fmt(S.salesNet)}</span></div>
    <div class="fin-row"><span>1% of delivered sales</span><span class="fin-val">EGP ${fmt(S.oldSalesShare != null ? S.oldSalesShare : S.salesShare)}</span></div>
    ${(S.y > 2026 || (S.y === 2026 && S.m >= 11)) ? `
    <div class="fin-row"><span>Delivered products value · orders from 24 Nov (${S.newOrdersCount || 0})</span><span class="fin-val">EGP ${fmt(S.newSalesBase || 0)}</span></div>
    <div class="fin-row"><span>2% of products value</span><span class="fin-val">EGP ${fmt(S.newSalesShare || 0)}</span></div>` : ''}

    <div style="margin:12px 0 4px;font-size:12px;color:var(--muted);font-weight:700">How his pay is split — ads vs sales</div>
    ${splitBar}
    ${incentiveHint}

    <div style="margin:16px 0 4px;font-size:12px;color:var(--muted);font-weight:700">Adjustments (bonuses / deductions)</div>
    ${adjRows}
    ${adjAdd}
    ${S.adjTotal ? `<div class="fin-row" style="margin-top:6px"><span>Adjustments total</span><span class="fin-val" style="color:${S.adjTotal >= 0 ? '#10b981' : '#dc2626'}">${S.adjTotal >= 0 ? '+' : '−'} EGP ${fmt(Math.abs(S.adjTotal))}</span></div>` : ''}

    <div class="fin-row subtotal" style="margin-top:10px"><span>Gross salary (${MB_MO_EN[sel.m - 1]} ${sel.y})</span><span class="fin-val">EGP ${fmt(S.gross)}</span></div>
    ${S.staticMonth ? `<div style="font-size:11px;color:var(--muted);margin:2px 0 0">● Pinned month — this is your confirmed salary figure; the 20%/1% split above is shown for reference only.</div>` : ''}
    ${S.paid > 0 ? `<div class="fin-row"><span>Already paid for this month</span><span class="fin-val deduct">− EGP ${fmt(S.paid)}</span></div>` : ''}
    <div class="fin-row subtotal"><span>Owed now</span><span class="fin-val" style="color:var(--orange)">EGP ${fmt(S.owed)}</span></div>

    <div style="margin-top:12px">
      <button class="btn btn-primary btn-sm" ${S.owed > 0 ? '' : 'disabled'} onclick="payMediaBuyerForMonth()">✅ Mark as paid (EGP ${fmt(S.owed)})</button>
    </div>

    <div style="margin:22px 0 4px;font-size:12px;color:var(--muted);font-weight:700">📈 Salary taken over months — actual money paid (from expenses) + sales-driven %</div>
    <div style="height:210px"><canvas id="mb-trend-chart"></canvas></div>

    <details style="margin-top:12px;border:1px solid var(--line);padding:8px 12px">
      <summary style="cursor:pointer;font-weight:600">📋 Delivered orders — ${MB_MO_EN[sel.m - 1]} ${sel.y} (${S.monthDelivered.length})</summary>
      <div style="max-height:280px;overflow:auto;margin-top:8px">
        <table style="width:100%;border-collapse:collapse;font-size:13px">
          <thead><tr style="text-align:left;border-bottom:1px solid var(--line)">
            <th style="padding:6px 4px">Code</th><th style="padding:6px 4px">Date</th><th style="padding:6px 4px">Customer</th><th style="padding:6px 4px;text-align:right">Product sales</th>
          </tr></thead>
          <tbody>${S.monthDelivered.length ? S.monthDelivered.map(o => `
            <tr>
              <td style="padding:4px">${esc(o.code || '')}</td>
              <td style="padding:4px;opacity:.75">${esc(String(o.delivered_at || o.created_at || o.date || '').slice(0, 10))}</td>
              <td style="padding:4px">${esc(o.customer_name || '')}</td>
              <td style="padding:4px;text-align:right">EGP ${fmt(parseFloat(o.total || 0) - mbShipOf(o))}</td>
            </tr>`).join('') : '<tr><td colspan="4" style="text-align:center;opacity:.6;padding:12px">No delivered orders this month</td></tr>'}</tbody>
        </table>
      </div>
    </details>`;

  renderMbTrendChart(seq);
}

// Multi-month salary graph: the ACTUAL money the media buyer took each month,
// read straight from the expenses sheet (Σ 'Media Buyer' expenses that belong
// to the month), plus a sales-% line so the owner can still see whether his
// pay is tilting toward sales. The bar height is the real paid figure, not the
// 20%/1% formula — so it matches the expenses and the P&L exactly.
function renderMbTrendChart(seq) {
  const cv = document.getElementById('mb-trend-chart');
  if (!cv || typeof Chart === 'undefined') return;
  const last = seq.slice(-12);
  const labels = last.map(p => `${MB_MO_EN[p.m - 1]} ${String(p.y).slice(2)}`);
  const paid = [], salesPct = [];
  for (const p of last) {
    const c = computeMediaBuyerMonth(p.y, p.m);
    paid.push(Math.round(c.paid));          // real money taken, from the expenses sheet
    salesPct.push(Math.round(c.salesPct));  // of his formula pay, the sales-driven share
  }
  if (_mbChart) { try { _mbChart.destroy(); } catch (_) {} _mbChart = null; }
  _mbChart = new Chart(cv.getContext('2d'), {
    data: {
      labels,
      datasets: [
        { type: 'bar', label: 'Salary taken (from expenses)', data: paid, backgroundColor: '#F26A21', order: 2 },
        { type: 'line', label: 'Sales-driven %', data: salesPct, yAxisID: 'y1', borderColor: '#2563eb', backgroundColor: '#2563eb', tension: 0.3, pointRadius: 3, order: 1 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } },
      scales: {
        x: {},
        y: { beginAtZero: true, title: { display: true, text: 'EGP' } },
        y1: { position: 'right', min: 0, max: 100, grid: { drawOnChartArea: false }, title: { display: true, text: 'Sales %' } },
      },
    },
  });
}

// ═══════════════════════════════════════════════════════════════════
//  Am I WINNING or LOSING?  — delivered-order gross margin
//  Independent of what Bosta has actually paid out. Pure "for the
//  orders that shipped and delivered, did the sell price cover the
//  shipping and the buy cost?"
//
//   Revenue = Σ (order.total − actual_shipping) for DELIVERED orders
//   COGS    = Σ (buy_price × qty)               for DELIVERED orders
//   Margin  = Revenue − COGS      ← the number that tells you if
//                                    you're winning or losing money.
// ═══════════════════════════════════════════════════════════════════
function renderDeliveredMargin() {
  const host = document.getElementById('fin-margin');
  if (!host) return;
  const orders = cache.orders || [];
  const products = cache.products || [];
  const delivered = orders.filter(o => o.status === 'Delivered');

  const rows = delivered.map(o => {
    const total  = parseFloat(o.total || 0);
    const ship   = parseFloat(o.actual_shipping || 0);
    const buy    = (o.products || []).reduce((b, p) =>
      b + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0);
    const rev    = total - ship;             // money Bosta owes me
    const margin = rev - buy;                // winning (+) / losing (−)
    return { o, total, ship, buy, rev, margin };
  });

  const revenue = rows.reduce((a, r) => a + r.rev, 0);
  const cogs    = rows.reduce((a, r) => a + r.buy, 0);
  const margin  = revenue - cogs;
  const winning = margin >= 0;

  // Losing-order surface — the ones that dragged us below zero.
  const losers = rows.filter(r => r.margin < 0).sort((a, b) => a.margin - b.margin);
  const loserSum = losers.reduce((a, r) => a + r.margin, 0);
  const marginPct = revenue > 0 ? (margin / revenue) * 100 : 0;

  const loserRows = losers.length
    ? losers.slice(0, 20).map(r => `
        <tr>
          <td style="padding:4px">${esc(r.o.code || '')}</td>
          <td style="padding:4px;opacity:.75">${esc(String(r.o.created_at || r.o.date || '').slice(0, 10))}</td>
          <td style="padding:4px">${esc(r.o.customer_name || '')}</td>
          <td style="padding:4px;text-align:right">EGP ${fmt(r.total)}</td>
          <td style="padding:4px;text-align:right">EGP ${fmt(r.ship)}</td>
          <td style="padding:4px;text-align:right">EGP ${fmt(r.buy)}</td>
          <td style="padding:4px;text-align:right;color:#dc2626"><b>EGP ${fmt(r.margin)}</b></td>
        </tr>`).join('')
    : '<tr><td colspan="7"><div class="empty">🎉 No losing orders</div></td></tr>';

  host.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <h3 style="margin:0;font-size:16px;display:flex;align-items:center;gap:8px">
          ${winning ? '🟢' : '🔴'} Am I winning or losing? &nbsp;<span style="opacity:.6;font-weight:500;font-size:12px">(delivered orders only)</span>
        </h3>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:8px">
        <div class="stat-card green">
          <div class="stat-val">EGP ${fmt(revenue)}</div>
          <div class="stat-label">Revenue<br><span style="opacity:.7;font-size:11px">${delivered.length} delivered · total − actual shipping</span></div>
        </div>
        <div class="stat-card orange">
          <div class="stat-val">EGP ${fmt(cogs)}</div>
          <div class="stat-label">Cost of goods (Elashry)<br><span style="opacity:.7;font-size:11px">Σ buy price × qty</span></div>
        </div>
        <div class="stat-card ${winning ? 'green' : 'red'}">
          <div class="stat-val">${winning ? '+' : '−'} EGP ${fmt(Math.abs(margin))}</div>
          <div class="stat-label">${winning ? '🟢 Winning' : '🔴 Losing'} &nbsp;<span style="opacity:.7;font-size:11px">${marginPct.toFixed(1)}% margin</span></div>
        </div>
      </div>

      <div style="font-size:12px;color:var(--muted);margin:14px 0 6px">
        This is your gross margin on delivered orders — independent of whether
        Bosta has actually paid the money into your bank yet. If it's positive,
        every delivered order taken together earned money; if negative, product
        pricing isn't covering shipping + buy cost.
      </div>

      <details style="margin:10px 0 6px;border:1px solid var(--line);padding:8px 12px">
        <summary style="cursor:pointer;font-weight:600;font-size:13px">
          ⚠️ Losing-margin delivered orders (${losers.length}${losers.length ? ` · EGP ${fmt(loserSum)} lost` : ''})
        </summary>
        <div style="max-height:340px;overflow:auto;margin-top:8px">
          <table style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr style="text-align:left;border-bottom:1px solid var(--line)">
                <th style="padding:6px 4px">Order</th>
                <th style="padding:6px 4px">Date</th>
                <th style="padding:6px 4px">Customer</th>
                <th style="padding:6px 4px;text-align:right">Total</th>
                <th style="padding:6px 4px;text-align:right">Actual ship</th>
                <th style="padding:6px 4px;text-align:right">Buy cost</th>
                <th style="padding:6px 4px;text-align:right">Margin</th>
              </tr>
            </thead>
            <tbody>${loserRows}</tbody>
          </table>
        </div>
      </details>
    </div>`;
}

// ── EXPENSES ──
// State for the expense modal: the id being edited (null = adding) and the
// receipt the user picked this session (a File to upload, or kept URL).
let _expenseEdit = null;
let _expenseReceiptFile = null;
let _expenseReceiptUrl = '';

const _isoToday = () => new Date().toISOString().slice(0, 10);
// Normalise any stored date (YYYY-MM-DD or DD/MM/YYYY) to the YYYY-MM-DD a
// <input type=date> expects; blank for anything unparseable.
function _toDateInput(v) {
  const ym = cairoYM(v);
  if (!ym) return '';
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${String(+m[2]).padStart(2,'0')}-${String(+m[3]).padStart(2,'0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${String(+m[2]).padStart(2,'0')}-${String(+m[1]).padStart(2,'0')}`;
  return '';
}

// open for a NEW expense (optional preset category), or to EDIT an existing one.
function openExpense(presetCategory, existing) {
  showModal('tpl-expense');
  _expenseEdit = existing && existing.id ? existing.id : null;
  _expenseReceiptFile = null;
  _expenseReceiptUrl = (existing && existing.receipt_url) || '';
  const $ = (id) => document.getElementById(id);
  $('e-cat').value = (existing && existing.category) || presetCategory || 'Other';
  $('e-desc').value = (existing && existing.description) || '';
  $('e-amt').value = existing ? (existing.amount ?? '') : '';
  $('e-date').value = existing ? _toDateInput(existing.date) : _isoToday();
  $('e-belongs').value = (existing && existing.belongs_month) || '';
  $('e-txn').value = (existing && existing.txn_ref) || '';
  const fileEl = $('e-receipt-file'); if (fileEl) fileEl.value = '';
  renderExpenseReceiptPreview();
  const title = document.querySelector('#tpl-expense .modal-title');
  if (title) title.textContent = _expenseEdit ? 'Edit Expense' : 'Add Expense';
  const btn = $('e-save-btn'); if (btn) btn.textContent = _expenseEdit ? 'Save Changes' : 'Save Expense';
}

function editExpense(id) {
  const e = (cache.expenses || []).find(x => x.id === id);
  if (!e) { showToast('Expense not found'); return; }
  openExpense(null, e);
}

function onExpenseReceiptChosen(ev) {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  _expenseReceiptFile = f;
  renderExpenseReceiptPreview(URL.createObjectURL(f));
}

function renderExpenseReceiptPreview(localUrl) {
  const host = document.getElementById('e-receipt-preview');
  if (!host) return;
  const url = localUrl || _expenseReceiptUrl;
  if (!url) { host.innerHTML = ''; return; }
  host.innerHTML = `<div style="position:relative;display:inline-block">
      <a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" style="max-width:140px;max-height:140px;border-radius:8px;border:1px solid var(--line);object-fit:cover"></a>
      <button type="button" onclick="clearExpenseReceipt()" style="position:absolute;top:2px;right:2px;width:22px;height:22px;background:rgba(200,0,0,.85);color:#fff;border:0;border-radius:50%;font-size:12px;cursor:pointer">✕</button>
    </div>`;
}

function clearExpenseReceipt() {
  _expenseReceiptFile = null;
  _expenseReceiptUrl = '';
  const fileEl = document.getElementById('e-receipt-file'); if (fileEl) fileEl.value = '';
  renderExpenseReceiptPreview();
}

// Upload a receipt to the shared protech-media bucket under receipts/<id>/.
// The returned URL is stored only on the admin-only expenses row, and the
// path is unguessable (timestamp + random).
async function uploadReceiptImage(file, expenseId) {
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const path = `receipts/${expenseId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  return uploadToMedia(path, file, file.type || 'image/jpeg');
}

async function saveExpense() {
  const category = document.getElementById('e-cat').value;
  const description = document.getElementById('e-desc').value.trim();
  const amount = parseFloat(document.getElementById('e-amt').value || 0);
  const dateVal = document.getElementById('e-date').value || _isoToday();
  const belongs = (document.getElementById('e-belongs').value || '').trim() || null;
  const txn = (document.getElementById('e-txn').value || '').trim() || null;
  if (!amount) { showToast('Please enter an amount'); return; }
  const btn = document.getElementById('e-save-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    const id = _expenseEdit || genId();
    // Upload a freshly-picked receipt; otherwise keep whatever URL is set.
    let receipt_url = _expenseReceiptUrl || null;
    if (_expenseReceiptFile) receipt_url = await uploadReceiptImage(_expenseReceiptFile, id);
    const fields = { category, description, amount, date: dateVal, belongs_month: belongs, txn_ref: txn, receipt_url };
    if (_expenseEdit) {
      await dbUpdate('expenses', id, fields);
      const i = cache.expenses.findIndex(x => x.id === id);
      if (i >= 0) cache.expenses[i] = { ...cache.expenses[i], ...fields };
      showToast('Expense updated ✓');
    } else {
      const data = { id, created_at: new Date().toISOString(), ...fields };
      await dbInsert('expenses', data);
      cache.expenses.unshift(data);
      showToast('Expense saved ✓');
    }
    _expenseEdit = null; _expenseReceiptFile = null; _expenseReceiptUrl = '';
    closeModal(); renderAll();
  } catch (e) {
    showToast('Error: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = _expenseEdit ? 'Save Changes' : 'Save Expense'; }
  }
}

// Record a media-buyer payment as an expense; this resets "Owed now" back to ~0
// (owed = total fee to date − sum of these Media Buyer expenses).
async function payMediaBuyer(amount) {
  const amt = Math.round((parseFloat(amount) || 0) * 100) / 100;
  if (amt <= 0) { showToast('Nothing due to the media buyer'); return; }
  if (!confirm(`Record a media buyer payment of EGP ${fmt(amt)}?\nThis adds it to expenses and resets the amount owed.`)) return;
  try {
    const data = { id: genId(), category: 'Media Buyer', description: 'Media buyer payment', amount: amt, date: today(), created_at: new Date().toISOString() };
    await dbInsert('expenses', data);
    cache.expenses.unshift(data);
    showToast('Media buyer paid ✓'); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function delExpense(id) {
  if (!confirm('Delete this expense?')) return;
  try {
    await dbDelete('expenses', id);
    cache.expenses = cache.expenses.filter(x => x.id !== id);
    showToast('Expense deleted'); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// ── INVOICES ──
function renderInvoices() {
  const invOrders = cache.orders.filter(o => o.status !== 'Cancelled');
  document.getElementById('inv-orders-tbody').innerHTML = invOrders.length ? invOrders.map(o => `
    <tr>
      <td><span class="badge b-orange">${esc(o.code)}</span></td>
      <td>${esc(o.customer_name)}</td>
      <td>EGP ${fmt(o.total)}</td>
      <td><span class="badge b-info">${esc(o.status)}</span></td>
      <td><button class="btn btn-primary btn-sm" onclick="printInvoice('${o.id}')">Print PDF</button></td>
    </tr>`).join('') : '<tr><td colspan="5"><div class="empty"><div class="empty-icon">🧾</div>No orders to print</div></td></tr>';
}

// ── FEEDBACK ──
function openFeedback(code) {
  closeModal();
  setTimeout(() => {
    document.getElementById('fb-code').value = code;
    showModal('tpl-feedback');
  }, 200);
}

async function saveFeedback() {
  const data = {
    id: genId(),
    order_code: document.getElementById('fb-code').value,
    service: document.getElementById('fb-service').value,
    general: document.getElementById('fb-general').value,
    recommend: document.getElementById('fb-rec').value,
    quality: document.getElementById('fb-quality').value,
    delivery: document.getElementById('fb-delivery').value,
    packing: document.getElementById('fb-packing').value,
    comment: document.getElementById('fb-comment').value.trim(),
    created_at: new Date().toISOString()
  };
  try {
    await dbInsert('feedbacks', data);
    cache.feedbacks.unshift(data);
    showToast('Feedback saved ✓'); closeModal(); renderAll();
  } catch (e) { showToast('Error: ' + e.message); }
}

// ── MODAL SYSTEM ──
function showModal(tplId) {
  const tpl = document.getElementById(tplId);
  if (!tpl) return;
  const overlay = document.getElementById('overlay');
  overlay.innerHTML = tpl.innerHTML;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  document.getElementById('overlay').style.display = 'none';
  document.getElementById('overlay').innerHTML = '';
  document.body.style.overflow = '';
}

function overlayClick(e) {
  if (e.target === document.getElementById('overlay')) closeModal();
}

function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
// ── EXCEL DOWNLOADS (SheetJS) ──────────────────────────────────────────

function downloadInventoryExcel() {
  const rows = cache.products.map(p => {
    const cats = Array.isArray(p.categories) ? p.categories.map(c => CAT_LABELS[c] || c).join(', ') : (CAT_LABELS[p.category] || p.category || '');
    return {
      'Product Code': p.code || '',
      'Product Name': p.name || '',
      'Brand': p.brand || '',
      'Categories': cats,
      'Quantity': parseInt(p.qty || 0),
      'Buy Price (EGP)': parseFloat(p.buy_price || 0),
      'Sell Price (EGP)': parseFloat(p.price || 0),
      'Offer Price (EGP)': p.is_offer ? parseFloat(p.offer_price || 0) : '',
      'Published': p.is_published !== false ? 'Yes' : 'No',
      'Stored at': p.on_order ? 'Elashry (on order)' : 'My warehouse',
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 12 }, { wch: 30 }, { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 18 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
  XLSX.writeFile(wb, `Protech_Inventory_${new Date().toISOString().slice(0,10)}.xlsx`);
  showToast('Inventory Excel downloaded ✓');
}

// ═══════════════════════════════════════════════════════════════════
//  📊 ORDERS — FULL REPORT (Excel)
//  Two-sheet workbook:
//    1) Orders — one row per order with every summary field.
//    2) Line Items — one row per product line, linkable back via the
//       Order Code column.
//  Respects the Orders-screen search box + status filter so a filtered
//  view produces a filtered report.
// ═══════════════════════════════════════════════════════════════════
function downloadOrdersFullReportExcel() {
  const products = cache.products || [];
  const q = (document.getElementById('orders-search')?.value || '').trim().toLowerCase();
  const statusFilterEl = document.querySelector('#screen-orders .status-filter, #orders-status-filter');
  const statusFilter = statusFilterEl?.value || '';
  const matchQuery = (o) => {
    if (!q) return true;
    return [o.code, o.customer_name, o.phone, o.city, o.ship_code]
      .some(v => String(v || '').toLowerCase().includes(q));
  };
  const rows = (cache.orders || [])
    .filter(o => statusFilter ? o.status === statusFilter : true)
    .filter(matchQuery)
    .slice()
    .sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')));
  if (!rows.length) { showToast('No orders match the current filter'); return; }

  const shipOf = (o) => {
    const a = parseFloat(o.actual_shipping || 0);
    return a > 0 ? a : parseFloat(o.est_shipping || 0);
  };
  const cashCycleLabel = (o) => {
    if (o.status !== 'Delivered' && o.status !== 'Returned') return 'N/A';
    return o.cash_cycle_closed === true ? 'Closed (final)' : 'Open (estimated)';
  };
  const round2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;

  // Sheet 1 — one row per order.
  const orderRows = rows.map(o => {
    const items = Array.isArray(o.products) ? o.products : [];
    const buyCost = items.reduce((a, p) => a + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0);
    const total = parseFloat(o.total || 0);
    const ship = shipOf(o);
    const collected = o.status === 'Delivered' ? total : 0;
    const netMargin = o.status === 'Delivered' ? (total - ship - buyCost)
                    : o.status === 'Returned' ? -ship
                    : 0;
    return {
      'Order Code': o.code || '',
      'Created': String(o.created_at || o.date || '').slice(0, 16).replace('T', ' '),
      'Delivered At': o.delivered_at ? String(o.delivered_at).slice(0, 16).replace('T', ' ') : '',
      'Status': o.status || '',
      'Cash Cycle': cashCycleLabel(o),
      'Warehouse Confirmed': o.warehouse_confirmed ? 'Yes' : (o.status === 'Returned' ? 'No' : ''),
      'Customer Name': o.customer_name || '',
      'Phone': o.phone || '',
      'Second Phone': o.second_phone || '',
      'City': o.city || '',
      'Address': o.address || '',
      'Notes': o.notes || '',
      'Allow Open': o.allow_open ? 'Yes' : 'No',
      'Ship Code': o.ship_code || '',
      'Bosta ID': o.bosta_id || '',
      'Items Count': items.reduce((a, p) => a + (parseInt(p.qty || 1) || 1), 0),
      'Products Summary': items.map(p =>
        `${p.name || p.code} ×${p.qty || 1} @${p.sell_price || p.price || 0}`
      ).join(' | '),
      'Order Total (EGP)': round2(total),
      'Total Collected (EGP)': round2(collected),
      'Est. Shipping (EGP)': round2(o.est_shipping),
      'Actual Shipping (EGP)': round2(o.actual_shipping),
      'Shipping Used (EGP)': round2(ship),
      'Buy Cost (EGP)': round2(buyCost),
      'Net Margin (EGP)': round2(netMargin),
    };
  });

  // Sheet 2 — one row per line item.
  const itemRows = [];
  for (const o of rows) {
    const items = Array.isArray(o.products) ? o.products : [];
    for (const p of items) {
      const qty = parseInt(p.qty || 1) || 1;
      const sell = parseFloat(p.sell_price || p.price || 0);
      const buy = lineBuyPrice(p, products);
      const productName = p.name || (products.find(x => x.code === p.code)?.name) || '';
      itemRows.push({
        'Order Code': o.code || '',
        'Order Date': String(o.created_at || o.date || '').slice(0, 10),
        'Status': o.status || '',
        'Customer': o.customer_name || '',
        'Product Code': p.code || '',
        'Product Name': productName,
        'Qty': qty,
        'Sell Price (EGP)': round2(sell),
        'Buy Price (EGP)': round2(buy),
        'Line Sell Total (EGP)': round2(sell * qty),
        'Line Buy Total (EGP)': round2(buy * qty),
        'Line Margin (EGP)': round2((sell - buy) * qty),
      });
    }
  }

  const wb = XLSX.utils.book_new();
  const wsOrders = XLSX.utils.json_to_sheet(orderRows);
  wsOrders['!cols'] = [
    { wch: 14 }, { wch: 18 }, { wch: 18 }, { wch: 14 }, { wch: 18 }, { wch: 18 },
    { wch: 24 }, { wch: 14 }, { wch: 14 }, { wch: 40 }, { wch: 40 }, { wch: 12 },
    { wch: 14 }, { wch: 24 }, { wch: 10 }, { wch: 60 },
    { wch: 16 }, { wch: 20 }, { wch: 18 }, { wch: 20 }, { wch: 18 }, { wch: 14 }, { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, wsOrders, 'Orders');

  const wsItems = XLSX.utils.json_to_sheet(itemRows);
  wsItems['!cols'] = [
    { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 14 }, { wch: 40 },
    { wch: 8 }, { wch: 16 }, { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsItems, 'Line Items');

  XLSX.writeFile(wb, `Protech_Orders_FullReport_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Excel: ${orderRows.length} orders · ${itemRows.length} lines ✓`);
}

// ═══════════════════════════════════════════════════════════════════
//  ↩️ RETURNS — FULL REPORT (Excel)
//  One sheet, grouped per Returned order:
//    • Order-detail row (code, date, customer, phone, city, address,
//      ship code, order total, actual shipping)
//    • One row per product line — individual buy price shown
//    • A "TOTAL BUY COST" subtotal row for that order
//    • Blank separator before the next order
//  Ends with a grand-total row across every returned order.
// ═══════════════════════════════════════════════════════════════════
function downloadReturnsFullReportExcel() {
  const products = cache.products || [];
  const rows = (cache.orders || [])
    .filter(o => o.status === 'Returned')
    .slice()
    .sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')));
  if (!rows.length) { showToast('No returned orders to export'); return; }

  const round2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;

  // Single wide sheet with grouped sections.
  const aoa = [[
    'Order Code', 'Created', 'Customer Name', 'Phone', 'City', 'Address',
    'Ship Code', 'Bosta ID', 'Cash Cycle', 'Warehouse Confirmed',
    'Order Total (EGP)', 'Actual Shipping (EGP)',
    'Product Code', 'Product Name', 'Qty', 'Buy Price (EGP)', 'Line Buy Total (EGP)',
  ]];

  let grandTotalBuy = 0;
  let grandLineCount = 0;

  for (const o of rows) {
    const items = Array.isArray(o.products) ? o.products : [];
    const orderBuyCost = items.reduce(
      (a, p) => a + lineBuyPrice(p, products) * (parseInt(p.qty || 1) || 1), 0);
    grandTotalBuy += orderBuyCost;
    grandLineCount += items.length;

    const cashCycle = o.cash_cycle_closed === true ? 'Closed (final)' : 'Open (estimated)';
    const created = String(o.created_at || o.date || '').slice(0, 16).replace('T', ' ');

    // One row per line item — order detail columns repeated on every line
    // so filtering/sorting in Excel still works cleanly.
    items.forEach((p, idx) => {
      const qty = parseInt(p.qty || 1) || 1;
      const buy = lineBuyPrice(p, products);
      const name = p.name || (products.find(x => x.code === p.code)?.name) || '';
      aoa.push([
        o.code || '',
        created,
        o.customer_name || '',
        o.phone || '',
        o.city || '',
        o.address || '',
        o.ship_code || '',
        o.bosta_id || '',
        cashCycle,
        o.warehouse_confirmed ? 'Yes' : 'No',
        idx === 0 ? round2(o.total) : '',
        idx === 0 ? round2(o.actual_shipping) : '',
        p.code || '',
        name,
        qty,
        round2(buy),
        round2(buy * qty),
      ]);
    });

    // Subtotal row — highlights the total buying cost of this returned order.
    aoa.push([
      '', '', '', '', '', '', '', '', '', '', '', '',
      '', 'TOTAL BUY COST →', '', '', round2(orderBuyCost),
    ]);
    // Blank separator between orders.
    aoa.push([]);
  }

  // Grand-total row at the bottom.
  aoa.push([
    '', '', '', '', '', '', '', '', '', '', '', '',
    '', `GRAND TOTAL — ${rows.length} returned orders · ${grandLineCount} lines`,
    '', '', round2(grandTotalBuy),
  ]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 14 }, { wch: 18 }, { wch: 24 }, { wch: 14 }, { wch: 14 }, { wch: 40 },
    { wch: 14 }, { wch: 24 }, { wch: 18 }, { wch: 20 },
    { wch: 18 }, { wch: 20 },
    { wch: 22 }, { wch: 40 }, { wch: 6 }, { wch: 16 }, { wch: 20 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Returns');
  XLSX.writeFile(wb, `Protech_Returns_FullReport_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Returns report: ${rows.length} orders · ${grandLineCount} lines · ${round2(grandTotalBuy)} EGP buy cost ✓`);
}

function downloadOrdersExcel() {
  const now = new Date();
  const monthName = now.toLocaleString('en', { month: 'long', year: 'numeric' });
  const products = cache.products || [];
  const rows = cache.orders.map(o => {
    const items = Array.isArray(o.products) ? o.products : [];
    const productsStr = items
      .map(p => `${p.name || p.code} ×${p.qty || 1} @${p.sell_price || p.price || 0}`)
      .join(' | ');
    const buyCost = items.reduce((a, p) =>
      a + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0);
    // Only Delivered orders bring in cash (customers pay COD). Returned /
    // Cancelled orders collect nothing, so "collected" is 0 for them.
    const collected = o.status === 'Delivered' ? parseFloat(o.total || 0) : 0;
    const cashCycleStatus = (o.status === 'Delivered' || o.status === 'Returned')
      ? (o.cash_cycle_closed === true ? 'Closed (final invoice)' : 'Open (estimated)')
      : 'N/A';
    return {
      'Order Code': o.code || '',
      'Date': o.date || '',
      'Shipping Code': o.ship_code || '',
      'Customer Name': o.customer_name || '',
      'Phone': o.phone || '',
      'City': o.city || '',
      'Status': o.status || '',
      'Cash Cycle': cashCycleStatus,
      'Products': productsStr,
      'Total Buying Cost (EGP)': Math.round(buyCost * 100) / 100,
      'Total Collected (EGP)': Math.round(collected * 100) / 100,
      'Actual Shipping Cost (EGP)': parseFloat(o.actual_shipping || 0),
      'Order Total (EGP)': parseFloat(o.total || 0),
      'Est. Shipping charged to customer (EGP)': parseFloat(o.est_shipping || 0),
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 14 }, // Order Code
    { wch: 12 }, // Date
    { wch: 14 }, // Shipping Code
    { wch: 24 }, // Customer Name
    { wch: 14 }, // Phone
    { wch: 14 }, // City
    { wch: 14 }, // Status
    { wch: 22 }, // Cash Cycle
    { wch: 55 }, // Products
    { wch: 18 }, // Buying Cost
    { wch: 18 }, // Collected
    { wch: 18 }, // Actual Shipping
    { wch: 16 }, // Order Total
    { wch: 22 }, // Est Shipping
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Orders');
  XLSX.writeFile(wb, `Protech_Orders_${monthName.replace(' ', '_')}.xlsx`);
  showToast('Orders Excel downloaded ✓');
}

// Delivered orders only: COD Bosta collected, buying cost per order, actual shipping, ship code.
function downloadDeliveredOrdersExcel() {
  const products = cache.products || [];
  const delivered = (cache.orders || []).filter(o => o.status === 'Delivered');
  if (!delivered.length) { showToast('No delivered orders to export'); return; }

  // Split by whether Bosta has closed the cash cycle. Closed group first
  // (definitive figures) then Open group (estimates), each with its own
  // subtotal row and one grand-total row at the bottom.
  const toRow = (o) => {
    const buyCost = (Array.isArray(o.products) ? o.products : [])
      .reduce((a, p) => a + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0);
    const collected = parseFloat(o.total || 0);
    const shipping = parseFloat(o.actual_shipping || 0);
    const cashCycle = o.cash_cycle_closed === true ? 'Closed (final)' : 'Open (estimated)';
    return {
      'Order Code': o.code || '',
      'Date': String(o.created_at || o.date || '').slice(0, 10),
      'Customer': o.customer_name || '',
      'Phone': o.phone || '',
      'City': o.city || '',
      'Shipping Code': o.ship_code || '',
      'Status': o.status || '',
      'Cash Cycle': cashCycle,
      'Shipping Finalised': o.cash_cycle_closed === true ? 'Yes' : 'No',
      'Total Collected (EGP)': collected,
      'Actual Shipping (EGP)': shipping,
      'Buying Cost (EGP)': Math.round(buyCost * 100) / 100,
      'Net (Collected − Shipping − Buy) (EGP)': Math.round((collected - shipping - buyCost) * 100) / 100,
    };
  };
  // Chronological within each group, oldest → newest.
  const byDate = (a, b) => String(a.created_at || a.date || '').localeCompare(String(b.created_at || b.date || ''));
  const closed = delivered.filter(o => o.cash_cycle_closed === true).sort(byDate).map(toRow);
  const open = delivered.filter(o => o.cash_cycle_closed !== true).sort(byDate).map(toRow);
  const subtotal = (label, rows) => ({
    'Order Code': label,
    'Date': '', 'Customer': '', 'Phone': '', 'City': '', 'Shipping Code': '',
    'Status': '', 'Cash Cycle': `${rows.length} orders`, 'Shipping Finalised': '',
    'Total Collected (EGP)': rows.reduce((a, r) => a + r['Total Collected (EGP)'], 0),
    'Actual Shipping (EGP)': rows.reduce((a, r) => a + r['Actual Shipping (EGP)'], 0),
    'Buying Cost (EGP)': Math.round(rows.reduce((a, r) => a + r['Buying Cost (EGP)'], 0) * 100) / 100,
    'Net (Collected − Shipping − Buy) (EGP)': Math.round(rows.reduce((a, r) => a + r['Net (Collected − Shipping − Buy) (EGP)'], 0) * 100) / 100,
  });
  const blank = { 'Order Code': '' };

  const rows = [];
  if (closed.length) {
    rows.push({ 'Order Code': '── SHIPPING FINALISED (Cash cycle closed) ──' });
    rows.push(...closed);
    rows.push(subtotal('Subtotal — Finalised', closed));
    rows.push(blank);
  }
  if (open.length) {
    rows.push({ 'Order Code': '── SHIPPING STILL ESTIMATED (Cash cycle open) ──' });
    rows.push(...open);
    rows.push(subtotal('Subtotal — Estimated', open));
    rows.push(blank);
  }
  rows.push(subtotal('GRAND TOTAL — All Delivered', [...closed, ...open]));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 14 }, { wch: 12 }, { wch: 22 }, { wch: 14 }, { wch: 14 }, { wch: 14 },
    { wch: 12 }, { wch: 18 }, { wch: 14 },
    { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 30 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Delivered Orders');
  XLSX.writeFile(wb, `Protech_Delivered_Orders_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Delivered Excel: ${closed.length} finalised · ${open.length} estimated ✓`);
}

// Media-buyer payout workbook. One sheet per calendar month of Delivered
// orders, newest → oldest, plus a Summary sheet at the front. Each
// monthly sheet is laid out so the admin can compute the payout from
// either side of the deal:
//
//   Row 1 : [Paid Ads this month]      [admin input]  …  [20% of Ads]  [formula =B1*0.2]
//   Row 2 : [Total Sales after ship]   [sum formula]  …  [1% of Sales] [formula =B2*0.01]
//   Row 3 : blank
//   Row 4 : blank
//   Row 5 : header  Customer | Total Paid | Actual Shipping | Net
//   Row 6+: data rows (no phone — media-buyer sheet, not CRM)
//   Row N : TOTAL   (sum formulas across the data rows)
//
// Every number cell is a live Excel formula referring to the orders
// block, so if the admin edits the ads input (or any row) all four
// top-strip cells recompute without needing to re-export.
function downloadDeliveredByMonthExcel() {
  const delivered = (cache.orders || []).filter(o => o.status === 'Delivered');
  if (!delivered.length) { showToast('No delivered orders to export'); return; }

  // Bucket by Africa/Cairo month (not UTC) so a late-night order near a
  // month boundary lands in the right month's sheet.
  const monthKey = (o) => cairoMonthKey(o.created_at || o.date || '');
  const byDate = (a, b) => String(a.created_at || a.date || '').localeCompare(String(b.created_at || b.date || ''));

  const buckets = new Map();
  for (const o of delivered) {
    const key = monthKey(o);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(o);
  }
  const months = Array.from(buckets.keys()).sort().reverse();

  const wb = XLSX.utils.book_new();

  // ── Summary sheet ───────────────────────────────────────────────
  const summaryRows = months.map(m => {
    const list = buckets.get(m);
    const collected = list.reduce((a, o) => a + (parseFloat(o.total) || 0), 0);
    const shipping = list.reduce((a, o) => a + (parseFloat(o.actual_shipping) || 0), 0);
    const net = collected - shipping;
    // Commission per order: placed before 24 Nov 2026 → 1% of net (after
    // shipping); placed from 24 Nov 2026 → 2% of the products value.
    const commission = list.reduce((a, o) => a + (mbIsNewRuleOrder(o)
      ? mbOrderProductsValue(o) * 0.02
      : ((parseFloat(o.total) || 0) - (parseFloat(o.actual_shipping) || 0)) * 0.01), 0);
    return {
      'Month': m,
      'Orders': list.length,
      'Total Paid (EGP)': Math.round(collected * 100) / 100,
      'Actual Shipping (EGP)': Math.round(shipping * 100) / 100,
      'Net (after shipping) (EGP)': Math.round(net * 100) / 100,
      'Sales commission (EGP)': Math.round(commission * 100) / 100,
    };
  });
  const grand = summaryRows.reduce((a, r) => ({
    'Month': 'GRAND TOTAL',
    'Orders': a['Orders'] + r['Orders'],
    'Total Paid (EGP)': Math.round((a['Total Paid (EGP)'] + r['Total Paid (EGP)']) * 100) / 100,
    'Actual Shipping (EGP)': Math.round((a['Actual Shipping (EGP)'] + r['Actual Shipping (EGP)']) * 100) / 100,
    'Net (after shipping) (EGP)': Math.round((a['Net (after shipping) (EGP)'] + r['Net (after shipping) (EGP)']) * 100) / 100,
    'Sales commission (EGP)': Math.round((a['Sales commission (EGP)'] + r['Sales commission (EGP)']) * 100) / 100,
  }), { 'Month': '', 'Orders': 0, 'Total Paid (EGP)': 0, 'Actual Shipping (EGP)': 0, 'Net (after shipping) (EGP)': 0, 'Sales commission (EGP)': 0 });
  const wsSummary = XLSX.utils.json_to_sheet([...summaryRows, {}, grand]);
  wsSummary['!cols'] = [{ wch: 14 }, { wch: 10 }, { wch: 20 }, { wch: 22 }, { wch: 26 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  // ── One sheet per month ─────────────────────────────────────────
  for (const m of months) {
    const list = buckets.get(m).sort(byDate);
    const dataRows = list.map(o => {
      const collected = parseFloat(o.total) || 0;
      const shipping = parseFloat(o.actual_shipping) || 0;
      const isNew = mbIsNewRuleOrder(o);
      const prodVal = mbOrderProductsValue(o);
      return [
        o.customer_name || '',
        Math.round(collected * 100) / 100,
        Math.round(shipping * 100) / 100,
        Math.round((collected - shipping) * 100) / 100,
        Math.round(prodVal * 100) / 100,
        isNew ? '2% of products (from 24 Nov)' : '1% of net',
        Math.round((isNew ? prodVal * 0.02 : (collected - shipping) * 0.01) * 100) / 100,
      ];
    });
    // Excel is 1-indexed. Rows 1–2 are the input/summary strip, 3–4
    // are spacer rows, 5 is the header, data starts at 6.
    const HEADER = 5;
    const DATA_START = HEADER + 1;
    const DATA_END = DATA_START + dataRows.length - 1;
    const sumB = `SUM(B${DATA_START}:B${DATA_END})`;
    const sumC = `SUM(C${DATA_START}:C${DATA_END})`;
    const sumD = `SUM(D${DATA_START}:D${DATA_END})`;
    const sumG = `SUM(G${DATA_START}:G${DATA_END})`;

    const aoa = [
      // Row 1
      ['Paid Ads This Month (EGP, spend before 24 Nov 2026 only) — إجمالي الإعلانات', '', '', '', '20% of Ads — 20٪ من الإعلانات', { t: 'n', f: 'B1*0.2' }],
      // Row 2
      ['Total Sales (after shipping) — المبيعات بعد الشحن', { t: 'n', f: dataRows.length ? sumD : '0' }, '', '', 'Sales commission — عمولة المبيعات', { t: 'n', f: dataRows.length ? sumG : '0' }],
      // Row 3 — blank
      [],
      // Row 4 — blank
      [],
      // Row 5 — header
      ['Customer', 'Total Paid (EGP)', 'Actual Shipping (EGP)', 'Net (EGP)', 'Products value (EGP)', 'Rule', 'Commission (EGP)'],
      // Rows 6+ — data
      ...dataRows,
      // Row N — TOTAL (uses formulas so editing a row flows into the strip)
      [
        'TOTAL',
        { t: 'n', f: dataRows.length ? sumB : '0' },
        { t: 'n', f: dataRows.length ? sumC : '0' },
        { t: 'n', f: dataRows.length ? sumD : '0' },
        '', '',
        { t: 'n', f: dataRows.length ? sumG : '0' },
      ],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 44 }, { wch: 18 }, { wch: 22 }, { wch: 16 }, { wch: 34 }, { wch: 26 }, { wch: 16 }];
    const safeName = String(m).replace(/[\\/\?\*\[\]]/g, '-').slice(0, 31);
    XLSX.utils.book_append_sheet(wb, ws, safeName);
  }

  XLSX.writeFile(wb, `Protech_MediaBuyer_By_Month_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Media buyer sheet: ${months.length} month${months.length === 1 ? '' : 's'} ✓`);
}

function downloadReturnsExcel() {
  const rets = cache.orders.filter(o => o.status === 'Returned');
  const rows = rets.map(o => {
    const products = Array.isArray(o.products)
      ? o.products.map(p => `${p.name || p.code} ×${p.qty || 1} @${p.sell_price || p.price || 0}`).join(' | ')
      : '';
    return {
      'Order Code': o.code || '',
      'Date': o.date || '',
      'Shipping Code': o.ship_code || '',
      'Customer Name': o.customer_name || '',
      'Phone': o.phone || '',
      'City': o.city || '',
      'Cancel Reason': o.cancel_reason || '',
      'Products': products,
      'Order Total (EGP)': parseFloat(o.total || 0),
      'Est. Shipping (EGP)': parseFloat(o.est_shipping || 0),
      'Actual Shipping (EGP)': parseFloat(o.actual_shipping || 0),
      'Warehouse Confirmed': o.warehouse_confirmed ? 'Yes' : 'No',
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 22 }, { wch: 14 }, { wch: 14 }, { wch: 30 }, { wch: 50 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 16 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Returns');
  XLSX.writeFile(wb, `Protech_Returns_${new Date().toISOString().slice(0,10)}.xlsx`);
  showToast('Returns Excel downloaded ✓');
}

// ── FINANCES EXCEL EXPORTS ──────────────────────────────────────────
// Compute every figure used by the Financials screen, once.
function financeData() {
  const orders = cache.orders || [];
  const products = cache.products || [];
  const expenses = cache.expenses || [];
  const delivered = orders.filter(o => o.status === 'Delivered');
  const returned = orders.filter(o => o.status === 'Returned');

  // Bosta receivable
  const collected = delivered.reduce((a, o) => a + parseFloat(o.total || 0), 0);
  const delShip = delivered.reduce((a, o) => a + parseFloat(o.actual_shipping || 0), 0);
  const retShip = returned.reduce((a, o) => a + parseFloat(o.actual_shipping || 0), 0);
  const shouldReceive = collected - delShip - retShip;
  // Delivered-only figures (used by the "Delivered orders profit before other costs" block).
  const deliveredNet = collected - delShip;
  const deliveredElashryOwed = delivered.reduce((a, o) =>
    a + (o.products || []).reduce((b, p) =>
      b + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0), 0);
  const deliveredGrossProfit = deliveredNet - deliveredElashryOwed;
  const receipts = (typeof bostaCashCache !== 'undefined' && bostaCashCache.receipts) ? bostaCashCache.receipts : [];
  const received = receipts.reduce((a, r) => a + parseFloat(r.amount || 0), 0);
  const bostaRemaining = shouldReceive - received;

  // Elashry
  const goodsOwed = computeSupplierOwed();
  const purchases = expenses.filter(e => e.category === 'Elashry');
  const purchasesTotal = purchases.reduce((a, c) => a + parseFloat(c.amount || 0), 0);
  const owed = goodsOwed + purchasesTotal;
  const payments = (typeof supplierCache !== 'undefined' && supplierCache.payments) ? supplierCache.payments : [];
  const paid = payments.reduce((a, p) => a + parseFloat(p.amount || 0), 0);
  const elashryRemaining = owed - paid;
  const notReturnedCost = returned.filter(o => !o.warehouse_confirmed)
    .reduce((a, o) => a + (o.products || []).reduce((b, p) => b + lineBuyPrice(p, products) * parseInt(p.qty || 1), 0), 0);

  // Media buyer — MUST mirror the cycle logic used in renderFinancials.
  // Cycle = time since the last Media Buyer payment (rolling window).
  const productSalesDelivered = delivered.reduce((a, o) => a + (parseFloat(o.total || 0) - parseFloat(o.est_shipping || 0)), 0);
  const paidAdsAll = expenses.filter(e => e.category === 'Paid Ads').reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  const mbPayments = expenses.filter(e => e.category === 'Media Buyer');
  const lastPaymentAt = mbPayments.reduce((max, e) => {
    const t = String(e.created_at || e.date || '');
    return t > max ? t : max;
  }, '');
  const cycleStartISO = lastPaymentAt || '1970-01-01T00:00:00';
  const inCycle = (t) => {
    const s = String(t || '');
    return !!s && s > cycleStartISO;
  };
  const cycleDelivered = delivered
    .filter(o => inCycle(o.created_at || o.date))
    .slice()
    .sort((a, b) => String(a.created_at || a.date || '').localeCompare(String(b.created_at || b.date || '')));
  // Same deal as mbFormulaForMonth: orders placed before 24 Nov 2026 → 1% of
  // sales excl. shipping + 20% of ads spent before 24 Nov; orders placed from
  // 24 Nov → 2% of products value.
  const cycleSales = cycleDelivered.filter(o => !mbIsNewRuleOrder(o)).reduce((a, o) => a + (parseFloat(o.total || 0) - parseFloat(o.est_shipping || 0)), 0);
  const cycleNewSales = cycleDelivered.filter(mbIsNewRuleOrder).reduce((a, o) => a + mbOrderProductsValue(o), 0);
  const paidAdsCycle = expenses
    .filter(e => e.category === 'Paid Ads' && inCycle(e.created_at || e.date) && cairoDayKey(e.date || e.created_at) < MB_NEW_RULE_FROM)
    .reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  const adsShare = paidAdsCycle * 0.20;
  const newSalesShare = cycleNewSales * 0.02;
  const salesShare = cycleSales * 0.01 + newSalesShare;
  const mbFee = adsShare + salesShare;
  const mbPaid = mbPayments.reduce((a, e) => a + parseFloat(e.amount || 0), 0);
  const mbOwed = Math.max(0, mbFee);
  const cycleFrom = lastPaymentAt ? lastPaymentAt.slice(0, 10) : '—';
  const cycleTo   = new Date().toISOString().slice(0, 10);

  const generalExpenses = expenses.filter(e => e.category !== 'Elashry');
  return { collected, delShip, retShip, shouldReceive, receipts, received, bostaRemaining,
    deliveredNet, deliveredElashryOwed, deliveredGrossProfit, deliveredCount: delivered.length,
    goodsOwed, purchases, purchasesTotal, owed, payments, paid, elashryRemaining, notReturnedCost,
    productSalesDelivered, paidAds: paidAdsAll, paidAdsCycle, adsShare, salesShare, cycleNewSales, newSalesShare, mbFee, mbPaid, mbOwed,
    cycleDelivered, cycleSales, cycleFrom, cycleTo, generalExpenses };
}

const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
function _finAoa(section, d) {
  if (section === 'bosta') return [
    ['Bosta — Money to receive'], [],
    ['Bosta collected from customers (delivered)', r2(d.collected)],
    ['− Delivered shipping cost', -r2(d.delShip)],
    ['− Returned shipping cost', -r2(d.retShip)],
    ['= Total I should receive from Bosta', r2(d.shouldReceive)],
    ['Received so far', r2(d.received)],
    ['Still to collect', r2(d.bostaRemaining)], [],
    [`Delivered orders only — profit before any other costs (${d.deliveredCount} orders)`], [],
    ['Received from Bosta (delivered, net of shipping)', r2(d.deliveredNet)],
    ['Owed to Elashry (buy cost of delivered goods)', -r2(d.deliveredElashryOwed)],
    ['Gross profit on delivered orders', r2(d.deliveredGrossProfit)], [],
    ['Payments received from Bosta'], ['Date', 'Amount (EGP)', 'Note'],
    ...d.receipts.map(x => [x.date || '', r2(x.amount), x.note || '']),
  ];
  if (section === 'elashry') return [
    ['Elashry — Supplier'], [],
    ['Goods owed (delivered + returned-not-restocked)', r2(d.goodsOwed)],
    ['+ Purchases from Elashry', r2(d.purchasesTotal)],
    ['= Total owed to Elashry', r2(d.owed)],
    ['Total paid to Elashry', r2(d.paid)],
    ['Remaining to pay', r2(d.elashryRemaining)],
    ['Goods not returned to warehouse yet (buy cost)', r2(d.notReturnedCost)], [],
    ['Purchases from Elashry'], ['Date', 'Amount (EGP)', 'What'],
    ...d.purchases.map(x => [x.date || '', r2(x.amount), x.description || '']), [],
    ['Payments to Elashry'], ['Date', 'Amount (EGP)', 'Note'],
    ...d.payments.map(x => [x.date || '', r2(x.amount), x.note || '']),
  ];
  if (section === 'mediabuyer') return [
    ['Media Buyer Payment — before 24 Nov 2026: 20% ads + 1% delivered sales; from 24 Nov 2026: 2% of delivered products value'], [],
    [`Cycle window: ${d.cycleFrom} → ${d.cycleTo}`], [],
    ['Paid ads spend (this cycle)', r2(d.paidAdsCycle)],
    ['20% of paid ads', r2(d.adsShare)],
    ['Delivered product sales (this cycle, excl. shipping)', r2(d.cycleSales)],
    ['1% of delivered sales (orders before 24 Nov)', r2(d.salesShare - d.newSalesShare)],
    ['Delivered products value (orders from 24 Nov)', r2(d.cycleNewSales)],
    ['2% of products value', r2(d.newSalesShare)],
    ['Total owed now', r2(d.mbOwed)], [],
    [`Delivered orders in this cycle (${d.cycleDelivered.length})`], [],
    ['Order code', 'Date', 'Customer', 'Phone', 'City', 'Total (EGP)', 'Shipping (EGP)', 'Product sales (EGP)'],
    ...d.cycleDelivered.map(o => [
      o.code || '',
      String(o.created_at || o.date || '').slice(0, 10),
      o.customer_name || '',
      o.phone || '',
      o.city || '',
      r2(o.total),
      r2(o.est_shipping),
      r2(parseFloat(o.total || 0) - parseFloat(o.est_shipping || 0)),
    ]),
  ];
  if (section === 'expenses') return [
    ['Expenses'], [],
    ['Category', 'Description', 'Amount (EGP)', 'Date', 'Counts in', 'Transaction #', 'Receipt'],
    ...d.generalExpenses.map(e => {
      const bm = e.belongs_month ? cairoYMOfExpense(e) : null;
      return [e.category || '', e.description || '', r2(e.amount), e.date || '',
        bm ? `${FIN_MO_EN[bm.m - 1]} ${bm.y}` : '', e.txn_ref || '', e.receipt_url || ''];
    }),
  ];
  return [];
}

function _dlWb(wb, filename) {
  XLSX.writeFile(wb, filename);
  showToast('Excel downloaded ✓');
}
function _sheet(aoa) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 22 }, { wch: 14 }, { wch: 26 }, { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 14 }, { wch: 16 }];
  return ws;
}
const _today = () => new Date().toISOString().slice(0, 10);

// Per-tab buttons now produce the full single-source report so their numbers
// can never disagree with the dashboard (old _finAoa/financeData kept unused).
function downloadBostaExcel() { return downloadFinanceReportXlsx(); }
function downloadElashryExcel() { return downloadFinanceReportXlsx(); }
function downloadMediaBuyerExcel() { return downloadFinanceReportXlsx(); }
function downloadExpensesExcel() { return downloadFinanceReportXlsx(); }

// One workbook with every section on its own sheet — now the single-source
// report (tables + embedded charts). Old per-section helpers above are kept
// but every finance button points here so no export can drift.
function downloadAllFinancesExcel() { return downloadFinanceReportXlsx(); }
// Keep the old name (page-header button) pointing at the full export.
function downloadFinancialsExcel() { downloadFinanceReportXlsx(); }

// ═══════════════════════════════════════════════════════════════════
//  📊 SINGLE-SOURCE FINANCIAL REPORT  (tables + graphs)
//  Everything below is built from the SAME model functions the
//  dashboard uses (finComputeModel / finBostaSettlement /
//  finElashryOwed / computeMediaBuyerMonth), so the exported numbers
//  are always identical to what's on screen. Excel embeds the live
//  charts as images; the PDF button prints the screen (charts + all).
// ═══════════════════════════════════════════════════════════════════
function finReportRows() {
  const model = (typeof finComputeModel === 'function') ? finComputeModel() : { months: [] };
  const bs = finBostaSettlement();
  const eo = finElashryOwed();
  const months = model.months || [];
  const r2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
  const moName = (mo) => `${FIN_MO_EN[mo.m - 1]} ${mo.y}`;

  // Totals across all months (one source).
  const T = months.reduce((a, mo) => ({
    collected: a.collected + mo.collected,
    shipping:  a.shipping  + mo.shippingTotal,
    buying:    a.buying    + mo.totalBought,
    returnsCr: a.returnsCr + mo.returnsCost,
    paidAds:   a.paidAds   + mo.paidAds,
    mediaBuyer:a.mediaBuyer+ mo.mediaBuyer,
    prep:      a.prep      + (mo.prepSalary || 0),
    other:     a.other     + (-mo.otherTotal),
    result:    a.result    + mo.result,
  }), { collected:0, shipping:0, buying:0, returnsCr:0, paidAds:0, mediaBuyer:0, prep:0, other:0, result:0 });

  const sheets = [];

  // ── Summary ──
  sheets.push({ name: 'Summary', aoa: [
    ['Protech — Financial Summary', _today()], [],
    ['Bosta — total collected (delivered)', r2(bs.collected)],
    ['Bosta — total shipping (del + ret)', r2(bs.shipping)],
    ['Bosta — should receive', r2(bs.shouldReceive)],
    ['Bosta — received so far', r2(bs.received)],
    ['Bosta — still to receive', r2(bs.stillToReceive)], [],
    ['Elashry — total taken', r2(eo.taken)],
    ['Elashry — returned credit', r2(eo.returned)],
    ['Elashry — invoice credits', r2(eo.credits)],
    ['Elashry — paid', r2(eo.paid)],
    ['Elashry — still owed', r2(eo.owed)], [],
    ['All-time collected', r2(T.collected)],
    ['All-time shipping', r2(T.shipping)],
    ['All-time buying (gross)', r2(T.buying)],
    ['All-time returns credit', r2(T.returnsCr)],
    ['All-time paid ads', r2(T.paidAds)],
    ['All-time media buyer', r2(T.mediaBuyer)],
    ['All-time order-prep salary', r2(T.prep)],
    ['All-time other expenses', r2(T.other)],
    ['All-time profit (Σ months)', r2(T.result)],
  ]});

  // ── Months P&L ──
  const moHead = ['Month', 'Orders made', 'Completed', 'Returns', 'Still processing', 'With Bosta', 'Collected', 'Shipping (del+ret)', 'Buying (gross)',
    'Returns credit', 'Paid ads', 'Media buyer', 'Order-prep salary', 'Other exp', 'Profit'];
  sheets.push({ name: 'Months', aoa: [
    ['Monthly P&L — delivered + returned orders bucketed by the date the order was MADE'], [],
    moHead,
    ...months.map(mo => [moName(mo), mo.ordersMade, mo.completedOrders, mo.refusedReturned, mo.processingCount, mo.withBostaCount,
      r2(mo.collected), r2(mo.shippingTotal), r2(mo.totalBought), r2(mo.returnsCost),
      r2(mo.paidAds), r2(mo.mediaBuyer), r2(mo.prepSalary || 0), r2(-mo.otherTotal), r2(mo.result)]),
    ['TOTAL', '', '', '', '', '', r2(T.collected), r2(T.shipping), r2(T.buying), r2(T.returnsCr),
      r2(T.paidAds), r2(T.mediaBuyer), r2(T.prep), r2(T.other), r2(T.result)],
  ]});

  // ── Bosta ──
  const receipts = (typeof bostaCashCache !== 'undefined' && bostaCashCache.receipts) ? bostaCashCache.receipts : [];
  sheets.push({ name: 'Bosta', aoa: [
    ['Bosta — money to receive'], [],
    ['Total collected (delivered)', r2(bs.collected)],
    ['− Total shipping (del + ret)', -r2(bs.shipping)],
    ['= Should receive from Bosta', r2(bs.shouldReceive)],
    ['Received so far', r2(bs.received)],
    ['Still to receive', r2(bs.stillToReceive)], [],
    ['Bank transfers received'], ['Date', 'Amount (EGP)', 'Note'],
    ...receipts.map(x => [x.date || '', r2(x.amount), x.note || '']),
  ]});

  // ── Elashry ──
  const payments = (typeof supplierCache !== 'undefined' && supplierCache.payments) ? supplierCache.payments : [];
  sheets.push({ name: 'Elashry', aoa: [
    ['Elashry — supplier account'], [],
    ['Total taken (Σ monthly buying)', r2(eo.taken)],
    ['− Returned credit (Σ monthly returns)', -r2(eo.returned)],
    ...(eo.credits ? [['− Return invoices credited', -r2(eo.credits)]] : []),
    ['− Paid to Elashry', -r2(eo.paid)],
    ['= Still owed', r2(eo.owed)], [],
    ['Payments to Elashry'], ['Date', 'Amount (EGP)', 'Note'],
    ...payments.map(x => [x.date || '', r2(x.amount), x.note || '']),
  ]});

  // ── Media buyer (per month, single source) ──
  const mbRows = months.map(mo => {
    const S = (typeof computeMediaBuyerMonth === 'function') ? computeMediaBuyerMonth(mo.y, mo.m) : null;
    return S ? [moName(mo), r2(S.adsTopups), r2(S.adsShare), r2(S.salesNet), r2(S.oldSalesShare != null ? S.oldSalesShare : S.salesShare),
      r2(S.newSalesBase || 0), r2(S.newSalesShare || 0),
      r2(S.gross), r2(S.paid), r2(S.owed), S.staticMonth ? 'pinned' : 'computed'] : [moName(mo)];
  });
  sheets.push({ name: 'Media Buyer', aoa: [
    ['Media-buyer salary — orders before 24 Nov 2026: 20% of ad spend + 1% of (collected − shipping); orders from 24 Nov 2026: 2% of products value (delivered)'], [],
    ['Month', 'Ad spend (20% eligible)', '20% ads', 'Net sales (old deal)', '1% sales', 'Products value (from 24 Nov)', '2% products', 'Gross salary', 'Paid', 'Owed', 'Basis'],
    ...mbRows,
  ]});

  // ── Expenses ──
  sheets.push({ name: 'Expenses', aoa: [
    ['Expenses — every logged entry'], [],
    ['Category', 'Description', 'Amount (EGP)', 'Date', 'Counts in', 'Transaction #', 'Receipt'],
    ...(cache.expenses || []).map(e => {
      const bm = e.belongs_month ? cairoYMOfExpense(e) : null;
      return [e.category || '', e.description || '', r2(e.amount), e.date || '',
        bm ? `${FIN_MO_EN[bm.m - 1]} ${bm.y}` : '', e.txn_ref || '', e.receipt_url || ''];
    }),
  ]});

  return sheets;
}

// Snapshot a live Chart.js canvas onto a white background → PNG data URL.
function _finCanvasShot(id) {
  const c = document.getElementById(id);
  if (!c || !c.width || !c.height) return null;
  try {
    const tmp = document.createElement('canvas');
    tmp.width = c.width; tmp.height = c.height;
    const ctx = tmp.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tmp.width, tmp.height);
    ctx.drawImage(c, 0, 0);
    return { dataURL: tmp.toDataURL('image/png'), w: c.width, h: c.height };
  } catch (_) { return null; }
}
function _finChartShots() {
  const defs = [
    ['fin-balance-chart', 'Monthly profit / running balance'],
    ['tr-buy', 'Buying cost trend'],
    ['tr-ship', 'Bosta shipping trend'],
    ['tr-ads', 'Ad spend trend'],
    ['tr-mb', 'Media buyer trend'],
    ['tr-other', 'Other expenses trend'],
    ['mb-trend-chart', 'Media-buyer salary taken'],
    ['weekly-sales-chart', 'Weekly sales'],
  ];
  const shots = [];
  for (const [id, title] of defs) {
    const s = _finCanvasShot(id);
    if (s) shots.push({ title, ...s });
  }
  return shots;
}

// Full Excel report: one sheet per table (single-source numbers) + a Charts
// sheet with the live graphs embedded as images (needs ExcelJS).
async function downloadFinanceReportXlsx() {
  // Make sure the on-screen charts are rendered so we can snapshot them.
  if (typeof renderFinancials === 'function') { try { renderFinancials(); } catch (_) {} }
  await new Promise(r => setTimeout(r, 350));

  if (typeof ExcelJS === 'undefined') {
    // Fallback: SheetJS workbook with the tables only (no embedded images).
    const wb = XLSX.utils.book_new();
    for (const s of finReportRows()) {
      const ws = XLSX.utils.aoa_to_sheet(s.aoa);
      ws['!cols'] = new Array(12).fill({ wch: 16 });
      XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
    }
    _dlWb(wb, `Protech_Financial_Report_${_today()}.xlsx`);
    return;
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Protech';
  for (const s of finReportRows()) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    s.aoa.forEach(row => ws.addRow(row));
    ws.columns.forEach(col => { col.width = 18; });
    if (ws.getRow(3)) ws.getRow(3).font = { bold: true };
    if (ws.getRow(1)) ws.getRow(1).font = { bold: true, size: 13 };
  }

  // Charts sheet — embed each live graph as an image.
  const shots = _finChartShots();
  const cs = wb.addWorksheet('Charts');
  cs.getColumn(1).width = 110;
  let row = 1;
  if (!shots.length) {
    cs.getCell('A1').value = 'Open the Financials screen (and the Media-Buyer tab) before exporting so the charts can be captured.';
  }
  for (const shot of shots) {
    cs.getCell(`A${row}`).value = shot.title;
    cs.getCell(`A${row}`).font = { bold: true, size: 12 };
    row += 1;
    const b64 = (shot.dataURL.split(',')[1]) || shot.dataURL;  // ExcelJS wants raw base64
    const imgId = wb.addImage({ base64: b64, extension: 'png' });
    // Scale to a sensible width; keep aspect ratio.
    const maxW = 760;
    const scale = Math.min(1, maxW / shot.w);
    const w = Math.round(shot.w * scale), h = Math.round(shot.h * scale);
    cs.addImage(imgId, { tl: { col: 0, row: row - 1 }, ext: { width: w, height: h } });
    row += Math.ceil(h / 18) + 2; // leave vertical room below the image
  }

  try {
    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Protech_Financial_Report_${_today()}.xlsx`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    showToast('Financial report (Excel + charts) downloaded ✓');
  } catch (e) {
    showToast('Excel export failed: ' + e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
//  📄 DOWNLOAD FINANCIALS PDF
//  One-click PDF of the whole Financials screen — opens the browser's
//  print dialog with the screen isolated + printer-friendly styling.
//  From there the user picks "Save as PDF" (or prints).
//  Works on every desktop + mobile browser without an external lib.
// ═══════════════════════════════════════════════════════════════════
function downloadFinancialsPDF() {
  const screen = document.getElementById('screen-financials');
  if (!screen) { showToast('Open the Financials screen first'); return; }

  // Force a full render so open <details> drawers etc. print with the data.
  if (typeof renderFinancials === 'function') renderFinancials();

  // Inject a temporary print-only stylesheet: hide everything on the
  // page EXCEPT the financials screen, expand all <details>, drop
  // interactive buttons, tighten margins so it fits letter/A4.
  const styleId = 'pt-print-css';
  document.getElementById(styleId)?.remove();
  const style = document.createElement('style');
  style.id = styleId;
  style.media = 'print';
  style.textContent = `
    @page { size: A4; margin: 12mm; }
    body * { visibility: hidden !important; }
    #screen-financials, #screen-financials * { visibility: visible !important; }
    #screen-financials { position: absolute !important; left: 0; top: 0; width: 100%; padding: 0 !important; margin: 0 !important; }
    .page-header .btn, .card .btn, .card-header .btn, [onclick] { display: none !important; }
    details, details > * { display: block !important; }
    details > summary { list-style: none !important; }
    .table-wrap { max-height: none !important; overflow: visible !important; }
    .card { break-inside: avoid; page-break-inside: avoid; box-shadow: none !important; border: 1px solid #ccc; margin-bottom: 10px !important; }
    canvas { max-width: 100% !important; height: auto !important; }
  `;
  document.head.appendChild(style);

  // Give the render + style a beat to settle, then invoke print.
  const cleanup = () => { document.getElementById(styleId)?.remove(); };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(() => window.print(), 250);
}

// ═══════════════════════════════════════════════════════════════════
//  ANALYTICS — Customer funnel (product views → checkout → orders)
// ═══════════════════════════════════════════════════════════════════
const ANALYTICS_SB_URL = 'https://wljxplbcfoorqpoflcdz.supabase.co';
const ANALYTICS_SB_KEY = 'sb_publishable_zsHh-eOarHI7BSGtuP6WWQ_PQ4ACoHG';
let analyticsCache = { events: [], loaded: false, loading: false, sinceISO: null, ceilISO: null };
let analyticsRange = 7; // days back; 0 = today only; null = all time

async function loadAnalytics() {
  analyticsCache.loading = true;
  renderAnalytics();
  let sinceISO = null;
  let params = 'select=*&order=created_at.desc&limit=10000';
  if (analyticsRange !== null) {
    const since = new Date();
    // "Today" = strictly since 00:00 today (in the user's local zone), so
    // subtract 0 days and zero the time. 7d/30d subtract that many days.
    since.setDate(since.getDate() - analyticsRange);
    since.setHours(0, 0, 0, 0);
    sinceISO = since.toISOString();
    params += `&created_at=gte.${encodeURIComponent(sinceISO)}`;
  }
  // No cache-buster query param — PostgREST 12+ rejects unknown query
  // params as failed filter parses ("failed to parse filter (…)"),
  // which killed the whole analytics fetch. Cache: 'no-store' on the
  // request below is enough to prevent stale responses.
  const url = `${ANALYTICS_SB_URL}/rest/v1/analytics_events?${params}`;
  analyticsCache.sinceISO = sinceISO;
  try {
    const res = await fetch(url, {
      headers: { apikey: ANALYTICS_SB_KEY, Authorization: 'Bearer ' + (accessToken || ANALYTICS_SB_KEY) },
      cache: 'no-store',
    });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      analyticsCache.events = [];
      showToast('Analytics: ' + (data?.message || 'table not found — run the SQL migration'));
    } else {
      analyticsCache.events = data;
    }
    analyticsCache.loaded = true;
  } catch (e) {
    analyticsCache.events = [];
    showToast('Analytics load failed: ' + e.message);
  }
  analyticsCache.loading = false;
  renderAnalytics();
}

function setAnalyticsRange(days) {
  analyticsRange = days;
  loadAnalytics();
}

function renderAnalytics() {
  const el = document.getElementById('screen-analytics');
  if (!el) return;

  const ev = analyticsCache.events || [];
  const pv = ev.filter(e => e.event_type === 'product_view');
  const cv = ev.filter(e => e.event_type === 'checkout_view');
  const oc = ev.filter(e => e.event_type === 'order_confirmed');
  const uniq = arr => new Set(arr.map(e => e.session_id).filter(Boolean)).size;
  const upv = uniq(pv), ucv = uniq(cv), uoc = uniq(oc);
  // Total visitors = every unique session that did ANYTHING (landing 'visit' events plus
  // any product view / checkout / order), so it includes people who only browsed.
  const visitors = uniq(ev);
  // Transparency: what the server was asked for vs what came back.
  // If 7d/30d/all all show the same numbers, this reveals why — most
  // often "no data older than last week", not "the filter is broken".
  const _dates = ev.map(e => (e.created_at || '').slice(0, 10)).filter(Boolean).sort();
  const gotSpan = _dates.length
    ? `${ev.length} events · ${_dates[0]} → ${_dates[_dates.length - 1]}`
    : 'no events in this range';
  const asked = analyticsCache.sinceISO
    ? `since ${analyticsCache.sinceISO.slice(0, 16).replace('T', ' ')} UTC`
    : 'all time (no lower bound)';
  const dataSpan = `Asked: ${asked} — Got: ${gotSpan}`;

  const checkoutRate = upv ? Math.round(ucv / upv * 100) : 0;
  const convRate = ucv ? Math.round(uoc / ucv * 100) : 0;
  const overall = upv ? Math.round(uoc / upv * 100) : 0;

  // Top products by unique viewers
  const map = {};
  pv.forEach(e => {
    const k = e.product_code || e.product_id; if (!k) return;
    if (!map[k]) map[k] = { code: e.product_code, name: e.product_name, views: 0, sessions: new Set() };
    map[k].views++; map[k].sessions.add(e.session_id);
  });
  const top = Object.values(map).map(p => ({ ...p, u: p.sessions.size })).sort((a, b) => b.u - a.u).slice(0, 15);

  // Daily trend (last 14 days present in data)
  const daily = {};
  ev.forEach(e => {
    const d = (e.created_at || '').slice(0, 10); if (!d) return;
    if (!daily[d]) daily[d] = { pv: 0, cv: 0, oc: 0 };
    if (e.event_type === 'product_view') daily[d].pv++;
    else if (e.event_type === 'checkout_view') daily[d].cv++;
    else if (e.event_type === 'order_confirmed') daily[d].oc++;
  });
  const days = Object.entries(daily).sort((a, b) => a[0].localeCompare(b[0])).slice(-14);
  const maxD = Math.max(1, ...days.map(([, d]) => Math.max(d.pv, d.cv, d.oc)));

  const ranges = [{ l: 'Today', d: 0 }, { l: '7 Days', d: 7 }, { l: '30 Days', d: 30 }, { l: 'All Time', d: null }];
  const rangeBtns = ranges.map(r =>
    `<button class="btn ${analyticsRange === r.d ? 'btn-primary' : 'btn-ghost'} btn-sm" onclick="setAnalyticsRange(${r.d})">${r.l}</button>`
  ).join('');

  // Design-system palette (kept off #ec3013 so bars/funnels stay distinct
  // from primary action-orange used elsewhere on the page).
  const C = { view: '#2563eb', checkout: '#d97706', order: '#16a34a' };

  const funnelBar = (label, val, color) => {
    const pct = upv ? Math.round(val / upv * 100) : 0;
    return `
      <div style="margin-bottom:14px">
        <div style="display:flex;justify-content:space-between;font-size:12px;letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px">
          <span style="color:var(--ink-4);font-weight:700">${label}</span>
          <strong style="color:${color};font-family:'Archivo',sans-serif;font-size:14px">${val}</strong>
        </div>
        <div style="height:24px;background:var(--chip);overflow:hidden;border:1px solid var(--line-soft)">
          <div style="height:100%;width:${Math.max(pct, val > 0 ? 3 : 0)}%;background:${color};display:flex;align-items:center;padding-inline-start:10px;color:#fff;font-size:11px;font-weight:700;letter-spacing:.04em">${pct > 12 ? pct + '%' : ''}</div>
        </div>
      </div>`;
  };

  const legendDot = (c, label) =>
    `<span style="display:inline-flex;align-items:center;gap:6px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-4);font-weight:700"><span style="display:inline-block;width:10px;height:10px;background:${c}"></span>${label}</span>`;

  const trendChart = days.length ? `
    <div style="display:flex;gap:18px;margin-bottom:14px;flex-wrap:wrap">
      ${legendDot(C.view, 'Views')}
      ${legendDot(C.checkout, 'Checkout')}
      ${legendDot(C.order, 'Orders')}
    </div>
    <div style="display:flex;align-items:flex-end;gap:6px;height:170px;overflow-x:auto;padding-bottom:6px">
      ${days.map(([day, d]) => `
        <div style="flex:1;min-width:34px;display:flex;flex-direction:column;align-items:center;gap:4px">
          <div style="display:flex;gap:2px;align-items:flex-end;height:130px;width:100%">
            <div title="Views: ${d.pv}" style="flex:1;height:${Math.round(d.pv / maxD * 100)}%;background:${C.view};min-height:${d.pv ? 3 : 0}px"></div>
            <div title="Checkout: ${d.cv}" style="flex:1;height:${Math.round(d.cv / maxD * 100)}%;background:${C.checkout};min-height:${d.cv ? 3 : 0}px"></div>
            <div title="Orders: ${d.oc}" style="flex:1;height:${Math.round(d.oc / maxD * 100)}%;background:${C.order};min-height:${d.oc ? 3 : 0}px"></div>
          </div>
          <span style="font-size:10px;color:var(--ink-5);white-space:nowrap;letter-spacing:.02em;font-family:'Archivo',sans-serif">${day.slice(5)}</span>
        </div>`).join('')}
    </div>` : '<div class="empty">No daily data in this range</div>';

  const topRows = top.length ? top.map((p, i) => `
    <tr>
      <td style="color:var(--ink-5);font-family:'Archivo',sans-serif;font-weight:700;width:36px">${String(i + 1).padStart(2, '0')}</td>
      <td><strong style="color:var(--ink)">${esc(p.name) || '—'}</strong></td>
      <td style="font-family:'Archivo',sans-serif;font-size:12px;font-weight:700;letter-spacing:.02em">${esc(p.code) || '—'}</td>
      <td style="text-align:end;font-family:'Archivo',sans-serif;font-weight:800;color:var(--ink)">${p.u}</td>
      <td style="text-align:end;color:var(--ink-4);font-family:'Archivo',sans-serif">${p.views}</td>
    </tr>`).join('') : '<tr><td colspan="5"><div class="empty"><div class="empty-icon">👁</div>No product views yet</div></td></tr>';

  // Header rows for stat cells: eyebrow label + big number, borrowed from
  // the design mock. Wrapped in .stat-grid so they share one 2px border.
  const statCell = (label, val, accent) => `
    <div class="stat-card">
      <div class="stat-label">${label}</div>
      <div class="stat-val"${accent ? ' style="color:' + accent + '"' : ''}>${val}</div>
    </div>`;

  el.innerHTML = `
    <div style="max-width:1200px;margin:0 auto">
      <div class="page-header">
        <div>
          <div style="font-size:11px;letter-spacing:.16em;text-transform:uppercase;color:var(--ink-4);font-weight:700">Analytics</div>
          <h1 class="page-title" style="margin-top:8px">Website <span>performance</span></h1>
          <div style="font-size:12px;color:var(--ink-5);margin-top:8px;letter-spacing:.02em">${analyticsCache.loading ? 'Loading…' : esc(dataSpan)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${rangeBtns}
          <button class="btn btn-ghost btn-sm" onclick="loadAnalytics()">↻ Refresh</button>
        </div>
      </div>

      <div class="stat-grid">
        ${statCell('Store visitors', visitors)}
        ${statCell('Product viewers', upv)}
        ${statCell('Reached checkout', ucv)}
        ${statCell('Orders confirmed', uoc, 'var(--success)')}
        ${statCell('View → Order', overall + '%', overall >= 2 ? 'var(--success)' : 'var(--acc)')}
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">Conversion funnel</span></div>
        <div class="card-body">
          ${funnelBar('Product viewers', upv, C.view)}
          <div style="text-align:center;color:var(--ink-5);font-size:10px;letter-spacing:.14em;text-transform:uppercase;margin:4px 0 8px;font-weight:700">▼ ${checkoutRate}% proceed to checkout</div>
          ${funnelBar('Reached checkout', ucv, C.checkout)}
          <div style="text-align:center;color:var(--ink-5);font-size:10px;letter-spacing:.14em;text-transform:uppercase;margin:4px 0 8px;font-weight:700">▼ ${convRate}% complete the order</div>
          ${funnelBar('Orders confirmed', uoc, C.order)}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">Daily trend</span></div>
        <div class="card-body">${trendChart}</div>
      </div>

      <div class="card">
        <div class="card-header"><span class="card-title">Most viewed products</span></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th style="width:36px">#</th>
                <th>Product</th>
                <th>Code</th>
                <th style="text-align:end">Unique</th>
                <th style="text-align:end">Total views</th>
              </tr>
            </thead>
            <tbody>${topRows}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}

// Inject the Analytics screen + nav buttons at runtime (no index.html edit needed)
function injectAnalyticsUI() {
  if (document.getElementById('screen-analytics')) return;
  const home = document.getElementById('screen-home');
  if (!home) return;

  const scr = document.createElement('div');
  scr.id = 'screen-analytics';
  scr.className = home.className.replace('active', '').trim();
  home.parentElement.appendChild(scr);

  const topNav = document.getElementById('top-nav');
  if (topNav) {
    const sample = topNav.querySelector('.nav-tab');
    const tab = sample ? sample.cloneNode(false) : document.createElement('button');
    if (sample) tab.className = sample.className.replace('active', '').trim();
    tab.textContent = '📊 Analytics';
    tab.onclick = () => go('analytics');
    topNav.appendChild(tab);
  }

  const bnavSample = document.querySelector('.bnav-btn');
  if (bnavSample && bnavSample.parentElement) {
    const b = bnavSample.cloneNode(false);
    b.className = bnavSample.className.replace('active', '').trim();
    b.innerHTML = '<span style="font-size:18px">📊</span><span>Stats</span>';
    b.onclick = () => go('analytics');
    bnavSample.parentElement.appendChild(b);
  }
}

(function initAnalytics() {
  const run = () => { injectAnalyticsUI(); loadAnalytics(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
// ═══════════════════════════════════════════════════════════════════
//  SUPPLIER ACCOUNT — Elashry (money owed for goods + payments made)
// ═══════════════════════════════════════════════════════════════════
const SUPPLIER_SB_URL = 'https://wljxplbcfoorqpoflcdz.supabase.co';
const SUPPLIER_SB_KEY = 'sb_publishable_zsHh-eOarHI7BSGtuP6WWQ_PQ4ACoHG';
let supplierCache = { payments: [], charges: [], loaded: false, loading: false };

// Returns an array on success, or `null` on any failure. Callers MUST treat
// `null` as "no fresh data — keep whatever you already had", never as "empty".
// A silent [] fallback here was the cause of receipts vanishing on the laptop
// after a network hiccup even though the row was safely in the DB.
async function sbSupplierGet(table) {
  try {
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/${table}?select=*&order=created_at.desc`, {
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY) }
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? data : null;
  } catch (e) { return null; }
}

async function loadSupplierPayments() {
  supplierCache.loading = true;
  renderSupplierAccount();
  const rows = await sbSupplierGet('supplier_payments');
  if (rows) supplierCache.payments = rows;
  else if (supplierCache.loaded) showToast('Could not refresh Elashry payments — showing the last saved copy');
  supplierCache.loaded = true;
  supplierCache.loading = false;
  renderSupplierAccount();
  if (typeof renderBostaCash === 'function') renderBostaCash(); // cash-on-hand uses Elashry payments
}

// Owed to Elashry = buy-price cost of goods for:
//   • Delivered orders, and
//   • Returned orders that have NOT yet been returned to the warehouse (!warehouse_confirmed).
// A returned order already restocked (warehouse_confirmed) is settled and does NOT count.
// In-Transit / Processing / On-its-way / Awaiting / Cancelled do not count.
function owesElashry(o) {
  if (o.status === 'Delivered') return true;
  if (o.status === 'Returned' && !o.warehouse_confirmed) return true;
  return false;
}
// Prefer the per-order snapshot (orders.products[i].buy_price). It's set
// explicitly on three paths: order creation (snapshotted from the product's
// then-current buy price), the view-modal "💾 Save buy prices (this order
// only)" button, and the invoice-match propagator that writes list × 0.97
// back to every linked order. Falling back to the product's live buy_price
// would silently clobber all three, so we only reach for it when the line
// has no snapshot (missing on legacy orders written before this field
// existed).
function lineBuyPrice(p, products) {
  if (p && p.buy_price != null && p.buy_price !== '' && !isNaN(parseFloat(p.buy_price))) {
    return parseFloat(p.buy_price) || 0;
  }
  const pr = products.find(pp => pp.code === p.code);
  if (pr && pr.buy_price != null && pr.buy_price !== '') return parseFloat(pr.buy_price) || 0;
  return 0;
}

function computeSupplierOwed() {
  const orders = (typeof cache !== 'undefined' && cache.orders) ? cache.orders : [];
  const products = (typeof cache !== 'undefined' && cache.products) ? cache.products : [];
  let owed = 0;
  orders.forEach(o => {
    if (!owesElashry(o)) return;
    (o.products || []).forEach(p => {
      owed += lineBuyPrice(p, products) * parseInt(p.qty || 1);
    });
  });
  return owed;
}

// Itemized breakdown of exactly which order lines make up the Elashry "goods owed",
// so over-valued / wrongly-counted orders are easy to spot.
function downloadSupplierBreakdownExcel() {
  const products = cache.products;
  const rows = [];
  cache.orders.filter(owesElashry).forEach(o => {
    (o.products || []).forEach(p => {
      const bp = lineBuyPrice(p, products);
      const qty = parseInt(p.qty || 1);
      rows.push({
        'Order Code': o.code || '',
        'Status': o.status || '',
        'Date': o.date || '',
        'Customer': o.customer_name || '',
        'Product Code': p.code || '',
        'Product': p.name || (products.find(x => x.code === p.code)?.name) || p.code || '',
        'Qty': qty,
        'Buy Price': bp,
        'Line Total': Math.round(bp * qty * 100) / 100,
      });
    });
  });
  if (!rows.length) { showToast('No orders are counted toward Elashry'); return; }
  const total = rows.reduce((a, r) => a + r['Line Total'], 0);
  rows.push({});
  rows.push({ 'Product': 'TOTAL OWED (goods)', 'Line Total': Math.round(total * 100) / 100 });
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [{ wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 20 }, { wch: 14 }, { wch: 34 }, { wch: 6 }, { wch: 12 }, { wch: 12 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Elashry Owed');
  XLSX.writeFile(wb, `Elashry_Owed_Breakdown_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast('Breakdown downloaded ✓');
}

// ═══════════════════════════════════════════════════════════════════
//  RETURN INVOICES (Phase 4) — scan Elashry's return invoice, compare the
//  credited buy prices against what the system recorded for those items,
//  flag any mismatch before saving, and on save subtract the credit from
//  what we owe Elashry. Also auto-learns each product's Elashry item code.
// ═══════════════════════════════════════════════════════════════════
let _ri = { parsed: null, pendingFile: null };

function openReturnInvoice() {
  const overlay = document.getElementById('overlay');
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:14px;max-width:920px;width:96%;padding:22px;max-height:92vh;overflow:auto">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <h3 style="margin:0;font-size:17px">📄 Record Elashry return invoice</h3>
        <button class="btn btn-ghost btn-xs" onclick="closeModal()">✕</button>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <input type="file" id="ri-file" accept="application/pdf,text/plain" onchange="onReturnFileChosen(event)" style="font-size:12px">
        <input type="text" id="ri-serial" placeholder="إذن مرتجع # (serial)" style="padding:8px 10px;border:1px solid var(--line);border-radius:6px;font-size:12px">
        <input type="text" id="ri-date" placeholder="Return date (YYYY-MM-DD)" style="padding:8px 10px;border:1px solid var(--line);border-radius:6px;font-size:12px">
      </div>
      <textarea id="ri-text" rows="6" placeholder="Paste the return-invoice text here (or load a PDF above), then press Scan…" style="width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;font-family:inherit;font-size:12px"></textarea>
      <div style="display:flex;gap:8px;margin:10px 0">
        <button class="btn btn-primary btn-sm" onclick="scanReturnInvoice()">🔍 Scan &amp; compare</button>
      </div>
      <div id="ri-compare"></div>
      <div style="display:flex;gap:10px;margin-top:14px">
        <button class="btn btn-dark" style="flex:1" onclick="saveReturnInvoice()">💾 Save return invoice</button>
        <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  _ri = { parsed: null, pendingFile: null, _codeEdits: {} };
}
window.openReturnInvoice = openReturnInvoice;

function onReturnFileChosen(e) {
  const f = e.target.files?.[0]; if (!f) return;
  const reader = new FileReader();
  reader.onload = () => { _ri.pendingFile = { name: f.name || 'return', type: f.type || '', data_url: reader.result || '', size: f.size || 0 }; };
  reader.readAsDataURL(f);
  const ta = document.getElementById('ri-text');
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    extractPdfText(f).then(t => { if (t && t.trim()) { ta.value = t; showToast('Loaded PDF text · press Scan'); } else showToast('No embedded text — paste it manually.'); }).catch(err => showToast('PDF read failed: ' + err.message));
  } else { f.text().then(t => { ta.value = t; showToast('Loaded · press Scan'); }); }
}
window.onReturnFileChosen = onReturnFileChosen;

function scanReturnInvoice() {
  const raw = (document.getElementById('ri-text')?.value || '').trim();
  if (!raw) { showToast('Paste the return invoice text first'); return; }
  const codes = (cache.products || []).map(p => p.code).filter(Boolean);
  _ri.parsed = parseElashryInvoice(raw, codes);
  if (_ri.parsed.serial) { const el = document.getElementById('ri-serial'); if (el && !el.value) el.value = _ri.parsed.serial; }
  renderReturnInvoiceCompare();
  const n = Object.keys(_ri.parsed.invoiceMap).length;
  showToast(`Scanned · ${n} product${n === 1 ? '' : 's'} matched`);
}
window.scanReturnInvoice = scanReturnInvoice;

// Reconcile the parsed return invoice against what the warehouse actually
// has pending for Elashry (returnsAwaitingSupplier): per returned ORDER it
// gets X = total buy price at shipping, and Z = total buy from this return
// invoice, and per PRODUCT it compares the returned quantity vs the invoice's.
function _riReconcile() {
  const parsed = _ri.parsed;
  const byCodeProd = new Map((cache.products || []).map(p => [String(p.code || '').toUpperCase(), p]));
  const invoiceBuy = {}, invoiceQty = {};
  if (parsed) {
    for (const code of Object.keys(parsed.invoiceMap)) {
      invoiceQty[code] = parsed.invoiceMap[code] || 0;
      const list = parseFloat((parsed.priceMap[code] || {}).list || 0) || 0;
      invoiceBuy[code] = Math.round(list * 0.97 * 100) / 100;
    }
  }
  // Expected returns = lines of orders in the Elashry list (received back,
  // pending supplier credit). Each line carries its shipping buy price (X).
  const exp = (typeof returnsAwaitingSupplier === 'function' ? returnsAwaitingSupplier() : [])
    .filter(l => l.status !== 'reused'); // "reused" lines are kept/sold, not returned to Elashry
  const ordersMap = new Map();
  const expQty = {};
  for (const l of exp) {
    const code = String(l.code || '').toUpperCase();
    expQty[code] = (expQty[code] || 0) + l.qty;
    let o = ordersMap.get(l.orderId);
    if (!o) { o = { orderId: l.orderId, orderCode: l.orderCode, customer: l.customer, lines: [] }; ordersMap.set(l.orderId, o); }
    o.lines.push({ code, name: l.name, qty: l.qty, buyX: parseFloat(l.buyPrice || 0) || 0 });
  }
  const orders = [];
  for (const o of ordersMap.values()) {
    let X = 0, Z = 0; let onInvoice = false;
    for (const ln of o.lines) {
      X += ln.buyX * ln.qty;
      const zUnit = invoiceBuy[ln.code];
      if (zUnit != null) { Z += zUnit * ln.qty; onInvoice = true; }
    }
    orders.push({ ...o, X: Math.round(X * 100) / 100, Z: Math.round(Z * 100) / 100, onInvoice, match: Math.abs(X - Z) < 0.01 });
  }
  const codes = new Set([...Object.keys(invoiceQty), ...Object.keys(expQty)]);
  const qtyRows = [];
  for (const code of codes) {
    const iq = invoiceQty[code] || 0, eq = expQty[code] || 0;
    const prod = byCodeProd.get(code);
    qtyRows.push({ code, name: prod?.name || '', invoiceQty: iq, expectedQty: eq, dq: iq - eq, buyUnit: invoiceBuy[code] || 0, elashry_code: prod?.elashry_code || '', productId: prod?.id || null });
  }
  qtyRows.sort((a, b) => Math.abs(b.dq) - Math.abs(a.dq));
  const creditTotal = Math.round(Object.keys(invoiceQty).reduce((a, c) => a + (invoiceBuy[c] || 0) * invoiceQty[c], 0) * 100) / 100;
  const coveredOrders = orders.filter(o => o.onInvoice);
  const priceMismatch = coveredOrders.filter(o => !o.match).length;
  const qtyMismatch = qtyRows.filter(r => r.dq !== 0).length;
  return { orders, coveredOrders, qtyRows, creditTotal, priceMismatch, qtyMismatch };
}

function renderReturnInvoiceCompare() {
  const host = document.getElementById('ri-compare'); if (!host) return;
  if (!_ri.parsed || !Object.keys(_ri.parsed.invoiceMap).length) { host.innerHTML = '<div style="color:var(--muted);padding:10px">No products matched — check the pasted text, or set the products\' Elashry codes.</div>'; return; }
  const rec = _riReconcile();
  const qtyTable = `
    <div style="font-weight:800;font-size:13px;margin:4px 0 2px">1) Loss / theft check — did everything that shipped come back?</div>
    <div style="font-size:11px;color:var(--muted);margin-bottom:6px">Shipped (from the returned orders) vs what Elashry actually credited on the return invoice. A shortfall means units went missing in transit or weren't returned by the customer.</div>
    <div class="table-wrap"><table style="width:100%;font-size:12px">
      <thead><tr><th>Code</th><th>Name</th><th style="text-align:center">Shipped</th><th style="text-align:center">Returned (invoice)</th><th style="text-align:center">Missing</th><th style="text-align:right">Buy/unit</th><th>Elashry code</th></tr></thead>
      <tbody>${rec.qtyRows.map(r => {
        const missing = r.expectedQty - r.invoiceQty; // >0 = short (possible loss/theft)
        const label = missing > 0 ? `⚠️ −${missing}` : (missing < 0 ? `+${-missing} extra` : '✓ 0');
        return `
        <tr style="${missing !== 0 ? 'background:#fef2f2' : ''}">
          <td style="font-family:var(--f-mono,monospace)">${esc(r.code)}</td>
          <td>${esc(r.name)}</td>
          <td style="text-align:center">${r.expectedQty}</td>
          <td style="text-align:center"><input value="${r.invoiceQty}" onchange="editReturnQty('${esc(r.code)}', this.value)" style="width:46px;text-align:center;border:1px solid var(--line);border-radius:5px;padding:3px"></td>
          <td style="text-align:center;font-weight:800;color:${missing === 0 ? '#16a34a' : '#dc2626'}">${label}</td>
          <td style="text-align:right">EGP ${fmt(r.buyUnit)}</td>
          <td><input value="${esc(r.elashry_code)}" placeholder="كود الصنف" onchange="setRowElashryCode('${esc(r.code)}', this.value)" style="width:84px;border:1px solid var(--line);border-radius:5px;padding:3px;font-size:11px"></td>
        </tr>`; }).join('')}</tbody>
    </table></div>`;
  const orderTable = rec.coveredOrders.length ? `
    <div style="font-weight:800;font-size:13px;margin:14px 0 6px">2) Per-order buy price — X (at shipping) vs Z (this return invoice)</div>
    <div class="table-wrap"><table style="width:100%;font-size:12px">
      <thead><tr><th>Order</th><th>Customer</th><th style="text-align:right">X — shipping buy</th><th style="text-align:right">Z — return buy</th><th style="text-align:right">Δ</th><th style="text-align:center">Match</th></tr></thead>
      <tbody>${rec.coveredOrders.map(o => `
        <tr style="${o.match ? '' : 'background:#fef2f2'}">
          <td style="font-family:var(--f-mono,monospace)">${esc(o.orderCode)}</td>
          <td>${esc(o.customer)}</td>
          <td style="text-align:right">EGP ${fmt(o.X)}</td>
          <td style="text-align:right">EGP ${fmt(o.Z)}</td>
          <td style="text-align:right;font-weight:800;color:${o.match ? '#16a34a' : '#dc2626'}">${o.X - o.Z > 0 ? '+' : ''}${fmt(o.X - o.Z)}</td>
          <td style="text-align:center">${o.match ? '✅' : '⚠️'}</td>
        </tr>`).join('')}</tbody>
    </table></div>` : '<div style="margin-top:12px;color:var(--muted);font-size:12px">No warehouse returns in the Elashry list match these products — mark the returned orders with 📦 Send to Elashry list first, or this invoice covers returns not yet in the warehouse.</div>';
  const problems = rec.qtyMismatch + rec.priceMismatch;
  host.innerHTML = qtyTable + orderTable + `
    <div class="fin-row" style="margin-top:12px;font-weight:800"><span>Total return credit (subtracted from what you owe Elashry)</span><span>EGP ${fmt(rec.creditTotal)}</span></div>
    ${problems
      ? `<div style="margin-top:6px;color:#dc2626;font-size:12px">⚠️ ${rec.qtyMismatch} product${rec.qtyMismatch === 1 ? '' : 's'} with a quantity shortfall/extra (possible loss or theft) · ${rec.priceMismatch} order${rec.priceMismatch === 1 ? '' : 's'} where X ≠ Z — you'll be asked to confirm before saving.</div>`
      : '<div style="margin-top:6px;color:#16a34a;font-size:12px">✓ Everything that shipped came back and all buy prices match.</div>'}`;
}
window.renderReturnInvoiceCompare = renderReturnInvoiceCompare;

function editReturnQty(code, val) {
  if (!_ri.parsed) return;
  const n = parseInt(String(val || '').replace(/\D/g, ''), 10);
  if (!Number.isFinite(n) || n < 0) return;
  if (n === 0) delete _ri.parsed.invoiceMap[code];
  else { _ri.parsed.invoiceMap[code] = n; if (_ri.parsed.priceMap[code]) _ri.parsed.priceMap[code].qty = n; }
  renderReturnInvoiceCompare();
}
window.editReturnQty = editReturnQty;

function setRowElashryCode(code, val) {
  _ri._codeEdits = _ri._codeEdits || {};
  _ri._codeEdits[String(code).toUpperCase()] = String(val || '').trim();
}
window.setRowElashryCode = setRowElashryCode;

async function saveReturnInvoice() {
  if (!_ri.parsed || !Object.keys(_ri.parsed.invoiceMap).length) { showToast('Scan a return invoice first'); return; }
  const rec = _riReconcile();
  if (rec.qtyMismatch || rec.priceMismatch) {
    const qd = rec.qtyRows.filter(r => r.dq !== 0).map(r => { const m = r.expectedQty - r.invoiceQty; return `• ${r.code}: shipped ${r.expectedQty}, returned ${r.invoiceQty}${m > 0 ? ` — ${m} MISSING (loss/theft?)` : ` — ${-m} extra`}`; });
    const pd = rec.coveredOrders.filter(o => !o.match).map(o => `• ${o.orderCode}: X ${fmt(o.X)} vs Z ${fmt(o.Z)}`);
    const detail = [...qd, ...pd].join('\n');
    if (!confirm(`Mismatches found:\n\n${detail}\n\nSave the return invoice anyway?\n(Cancel to discard and upload a corrected one.)`)) return;
  }
  const serial = (document.getElementById('ri-serial')?.value || '').trim() || null;
  const rdate = (document.getElementById('ri-date')?.value || '').trim() || null;
  const record = {
    id: genId(),
    name: `Elashry return — ${rdate || today()}${serial ? ' (#' + serial + ')' : ''}`,
    return_date: rdate, dispense_date: null, invoice_serial: serial,
    lines: rec.qtyRows.map(r => ({ code: r.code, name: r.name, invoice_qty: r.invoiceQty, warehouse_qty: r.expectedQty, dq: r.dq, buy: r.buyUnit, line_credit: Math.round(r.buyUnit * r.invoiceQty * 100) / 100 })),
    orders: rec.coveredOrders.map(o => ({ code: o.orderCode, X: o.X, Z: o.Z, match: o.match })),
    credit_total: rec.creditTotal,
    invoice_text: (document.getElementById('ri-text')?.value || '').trim(),
    original_file: _ri.pendingFile || null,
    has_mismatch: (rec.qtyMismatch + rec.priceMismatch) > 0,
    created_at: new Date().toISOString(),
  };
  try {
    await dbInsert('supplier_returns', record);
    (cache.supplierReturns = cache.supplierReturns || []).unshift(record);
    // Auto-learn Elashry codes.
    const edits = _ri._codeEdits || {};
    let learned = 0;
    for (const r of rec.qtyRows) {
      const entered = String(edits[String(r.code).toUpperCase()] ?? r.elashry_code ?? '').trim();
      if (entered && r.productId) {
        const prod = cache.products.find(p => p.id === r.productId);
        if (prod && String(prod.elashry_code || '') !== entered) {
          try { await dbUpdate('products', r.productId, { elashry_code: entered }); prod.elashry_code = entered; learned++; } catch (_) {}
        }
      }
    }
    // Stamp the covered orders as credited so they clear from "credits pending".
    for (const o of rec.coveredOrders) {
      try { await dbUpdate('orders', o.orderId, { supplier_return_invoice_id: record.id }); const i = cache.orders.findIndex(x => x.id === o.orderId); if (i >= 0) cache.orders[i].supplier_return_invoice_id = record.id; } catch (_) {}
    }
    try { logAudit('return.save', { entity: 'supplier_returns', entity_id: serial || record.id, summary: `Return invoice ${serial ? '#' + serial : ''} — credit EGP ${fmt(rec.creditTotal)} · ${rec.coveredOrders.length} orders${record.has_mismatch ? ' · mismatch saved' : ''}`, new_value: { credit: rec.creditTotal, orders: rec.coveredOrders.length, qtyMismatch: rec.qtyMismatch, priceMismatch: rec.priceMismatch } }); } catch (_) {}
    showToast(`Return saved ✓ — EGP ${fmt(rec.creditTotal)} credited${learned ? ` · ${learned} codes learned` : ''}`);
    closeModal();
    renderAll();
  } catch (e) {
    const msg = String(e.message || '');
    if (/supplier_returns/i.test(msg) && /relation|does not exist|schema cache/i.test(msg)) alert('The supplier_returns table is missing.');
    else showToast('Save failed: ' + msg);
  }
}
window.saveReturnInvoice = saveReturnInvoice;

function renderSupplierAccount() {
  const host = document.getElementById('supplier-account');
  if (!host) return;

  // ── Owed to Elashry — match the supplier's own bookkeeping.
  //
  // Rule (business logic, not a suggestion):
  //   1. Start with the total cost of products pulled from the
  //      supplier's warehouse — a fixed number confirmed by Elashry:
  //      ELASHRY_TOTAL_TAKEN. Use it as-is; do not compute from
  //      order buy prices (our buy-price data drifted from theirs).
  //   2. Subtract the buy cost of Returned orders — those goods went
  //      back to their warehouse. Uses our stored buy prices, since
  //      that's the best per-return figure we have.
  //   3. Subtract cash we've already paid Elashry.
  //   remaining = TOTAL_TAKEN − returned buy cost − payments made.
  //
  //   Cash-cycle-closed is a Bosta invoicing detail and does not
  //   filter here.
  // Computed from the financial model (pinned months use your locked totals,
  // others compute) — no static supplier numbers.
  const _eo = finElashryOwed();              // ONE source (KPIs & net-profit use the same)
  const ELASHRY_TOTAL_TAKEN    = _eo.taken;
  const ELASHRY_TOTAL_RETURNED = _eo.returned;
  const orders = cache.orders || [];
  const buyCostOf = finBuyCostOf;  // single source of truth

  // Our-side view is now informational only — every Returned order
  // was physically sent back to Elashry, so the gap between our
  // dynamic sum and Elashry's confirmed number is pure buy-price
  // inflation on the returned mix (some product buy_prices are
  // higher in our DB than what Elashry actually credited).
  const returnedOrders  = orders.filter(o => o.status === 'Returned');
  const returnedBuyCostOurs = returnedOrders.reduce((a, o) => a + buyCostOf(o), 0);
  const returnedBuyCost = ELASHRY_TOTAL_RETURNED;
  const returnedDiff = returnedBuyCostOurs - ELASHRY_TOTAL_RETURNED;

  const paid = _eo.paid;
  // Phase 4: credits from saved Elashry return invoices reduce what we owe.
  const returnCredits = _eo.credits;
  const remaining = _eo.owed;
  const settled = remaining <= 0;

  const payRows = (supplierCache.payments || []).length
    ? supplierCache.payments.map(p => `
        <tr>
          <td>${esc(p.date) || '—'}</td>
          <td><strong>EGP ${fmt(p.amount)}</strong></td>
          <td>${esc(p.note) || '—'}</td>
          <td><button class="btn btn-danger btn-xs" onclick="delSupplierPayment('${p.id}')">✕</button></td>
        </tr>`).join('')
    : '<tr><td colspan="4"><div class="empty">No payments to Elashry recorded yet</div></td></tr>';

  // Per-order breakdown of the Returned orders whose buy cost is
  // being subtracted from the total taken. Shows each returned order
  // so the deduction is transparent.
  const breakdownRows = returnedOrders.length
    ? returnedOrders.slice()
        .sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || '')))
        .map(o => {
          const buy = buyCostOf(o);
          return `
            <tr>
              <td style="padding:4px">${esc(o.code || '')}</td>
              <td style="padding:4px;opacity:.75">${esc(String(o.created_at || o.date || '').slice(0, 10))}</td>
              <td style="padding:4px">${esc(o.customer_name || '')}</td>
              <td style="padding:4px;text-align:right"><b>EGP ${fmt(buy)}</b></td>
            </tr>`;
        }).join('')
    : '<tr><td colspan="4"><div class="empty">No returned orders yet</div></td></tr>';

  host.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <h3 style="margin:0;font-size:16px;display:flex;align-items:center;gap:8px">
          🏭 Elashry — Supplier
          ${supplierCache.loading ? '<span style="font-size:12px;color:var(--muted)">loading…</span>' : ''}
        </h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" onclick="downloadSupplierBreakdownExcel()">📥 Excel</button>
          <button class="btn btn-ghost btn-sm" onclick="openReturnInvoice()">📄 Return invoice</button>
          <button class="btn btn-primary btn-sm" onclick="openSupplierPayment()">+ Record Payment</button>
        </div>
      </div>

      <div class="fin-row" style="opacity:.75;font-size:12px">
        <span>Computed from your monthly buying costs (pinned months use your locked totals)</span>
        <span>${(supplierCache.payments || []).length} payments · ${returnedOrders.length} returned orders</span>
      </div>
      <div class="fin-row"><span>📦 Total taken from Elashry (Σ monthly buying cost)</span><span class="fin-val">EGP ${fmt(ELASHRY_TOTAL_TAKEN)}</span></div>
      <div class="fin-row"><span>↩️ Returned to Elashry (Σ monthly returns buying cost)</span><span class="fin-val deduct">− EGP ${fmt(returnedBuyCost)}</span></div>
      ${returnCredits > 0 ? `<div class="fin-row"><span>📄 Return invoices credited (${(cache.supplierReturns || []).length})</span><span class="fin-val deduct">− EGP ${fmt(returnCredits)}</span></div>` : ''}
      <div class="fin-row"><span>💵 Already paid to Elashry</span><span class="fin-val deduct">− EGP ${fmt(paid)}</span></div>
      <div class="fin-row ${settled ? 'profit' : 'loss'}" style="border-top:2px solid var(--line);padding-top:14px;margin-top:8px;font-size:1.15rem">
        <span>${settled ? (remaining < 0 ? '🟢 Overpaid / Credit' : '🟢 Fully Settled ✓') : '🔴 Remaining to pay'}</span>
        <span>EGP ${fmt(Math.abs(remaining))}</span>
      </div>

      <details style="margin:16px 0 6px;border:1px solid var(--line);padding:8px 12px">
        <summary style="cursor:pointer;font-weight:600;font-size:13px">🔍 Returned orders subtracted (${returnedOrders.length})</summary>
        <div style="max-height:340px;overflow:auto;margin-top:8px">
          <table style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr style="text-align:left;border-bottom:1px solid var(--line)">
                <th style="padding:6px 4px">Order</th>
                <th style="padding:6px 4px">Date</th>
                <th style="padding:6px 4px">Customer</th>
                <th style="padding:6px 4px;text-align:right">Buy cost</th>
              </tr>
            </thead>
            <tbody>${breakdownRows}</tbody>
          </table>
        </div>
      </details>

      <h4 style="margin:18px 0 6px;font-size:13px;color:var(--muted)">💵 Payments to Elashry</h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Amount</th><th>Note</th><th></th></tr></thead>
          <tbody>${payRows}</tbody>
        </table>
      </div>
    </div>`;
}

function openSupplierPayment() {
  const overlay = document.getElementById('overlay');
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:14px;max-width:440px;width:92%;padding:24px;max-height:90vh;overflow:auto">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
        <h3 style="margin:0;font-size:17px">🏭 Record Payment to Elashry</h3>
        <button class="btn btn-ghost btn-xs" onclick="closeModal()">✕</button>
      </div>
      <div class="form-group">
        <label>Amount Paid (EGP) *</label>
        <input type="number" id="sp-amt" min="0" placeholder="0" inputmode="decimal">
      </div>
      <div class="form-group">
        <label>Date</label>
        <input type="text" id="sp-date" value="${today()}">
      </div>
      <div class="form-group">
        <label>Note (optional)</label>
        <input type="text" id="sp-note" placeholder="e.g. cash for June batch">
      </div>
      <div style="display:flex;gap:10px;margin-top:8px">
        <button class="btn btn-primary" style="flex:1" onclick="saveSupplierPayment()">Save Payment</button>
        <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('sp-amt')?.focus(), 60);
}

async function saveSupplierPayment() {
  const amount = parseFloat(document.getElementById('sp-amt').value || 0);
  const note = document.getElementById('sp-note').value.trim();
  const date = document.getElementById('sp-date').value.trim() || today();
  if (!amount || amount <= 0) { showToast('Please enter a valid amount'); return; }
  const data = { id: genId(), amount, note, date, created_at: new Date().toISOString() };
  try {
    // Use `return=representation` so the server hands back the actually-committed
    // row(s). If nothing lands (RLS drop, network truncation, etc) the response
    // array is empty and we treat it as a failure — no more phantom "saved"
    // states where the toast said ✓ but the row was never in the DB.
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/supplier_payments`, {
      method: 'POST',
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(data)
    });
    if (!res.ok) throw new Error(await res.text());
    const saved = await res.json().catch(() => []);
    if (!Array.isArray(saved) || !saved.length) throw new Error('Row not persisted');
    // Re-fetch the whole list from the server so every device sees the same
    // ordering / de-duped view — belt-and-braces against local cache drift.
    const fresh = await sbSupplierGet('supplier_payments');
    if (fresh) supplierCache.payments = fresh;
    else supplierCache.payments = [saved[0], ...supplierCache.payments];
    showToast('Payment to Elashry recorded ✓');
    closeModal();
    renderSupplierAccount();
    if (typeof renderBostaCash === 'function') renderBostaCash();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function delSupplierPayment(id) {
  if (!confirm('Delete this payment record?')) return;
  try {
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/supplier_payments?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), Prefer: 'return=minimal' }
    });
    if (!res.ok) throw new Error(await res.text());
    supplierCache.payments = supplierCache.payments.filter(p => p.id !== id);
    showToast('Payment deleted');
    renderSupplierAccount();
  } catch (e) { showToast('Error: ' + e.message); }
}


// The supplier card lives inside a static <div id="supplier-account"> in
// index.html now, so no DOM injection is needed. This init just kicks off
// the payment ledger load on boot so the card renders with fresh data.
function injectSupplierUI() { /* not needed — div is in index.html */ }

(function initSupplier() {
  const run = () => { loadSupplierPayments(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();

// ═══════════════════════════════════════════════════════════════════
//  SAFE / BANK — money received from Bosta (logged manually)
// ═══════════════════════════════════════════════════════════════════
let bostaCashCache = { receipts: [], loading: false, loaded: false };

async function loadBostaReceipts() {
  bostaCashCache.loading = true;
  renderBostaCash();
  const rows = await sbSupplierGet('bosta_receipts');
  if (rows) { bostaCashCache.receipts = rows; bostaCashCache.loaded = true; }
  else if (bostaCashCache.loaded) showToast('Could not refresh Bosta payments — showing the last saved copy');
  bostaCashCache.loading = false;
  renderBostaCash();
}

// Normalise a stored order_codes value into an array of upper-cased codes.
// Accepts JSONB array, comma / newline separated string, or null.
function _receiptOrderCodes(r) {
  if (!r) return [];
  const raw = r.order_codes;
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(/[\s,;]+/);
  return arr.map(x => String(x || '').trim().toUpperCase()).filter(Boolean);
}

function renderBostaCash() {
  const host = document.getElementById('bosta-cash');
  if (!host) return;
  const orders = (typeof cache !== 'undefined' && cache.orders) ? cache.orders : [];

  // ── Money I SHOULD receive from Bosta ──────────────────────────────
  //
  // Rule (business logic, matching how Bosta actually settles):
  //   1. Total collected = Σ order.total for all Delivered orders
  //      (the canonical pinned+computed figure).
  //   2. Subtract total shipping — the ONE canonical shipping number:
  //      pinned monthly Bosta totals for past months, auto-computed for
  //      new months (delivered + returned legs combined).
  //   3. Result = total amount Bosta should send.
  //   4. Subtract cash Bosta has already transferred to our bank.
  //   Result = still owed.
  //
  //   In-flight orders (In Transit / Heading / etc.) live in their
  //   own section and are NOT counted here.
  const deliveredAll = orders.filter(o => o.status === 'Delivered');
  const returnedAll  = orders.filter(o => o.status === 'Returned');

  const _bs = finBostaSettlement();          // ONE source (KPIs & net-profit use the same)
  const totalCollected = _bs.collected;
  const totalShipping  = _bs.shipping;
  const shouldReceive  = _bs.shouldReceive;

  // Legacy names kept for the per-order breakdown + paid-orders check
  // below (unchanged behaviour). "receivableAll" is the pool the
  // paid/unpaid check uses.
  const receivableAll = deliveredAll;
  const shippingFeeFor = (o) => {
    const a = parseFloat(o.actual_shipping || 0);
    return a > 0 ? a : parseFloat(o.est_shipping || 0);
  };

  // ── Received so far — sum of manually-recorded bank transfers ───────
  const receipts = (bostaCashCache.receipts || [])
    .slice()
    .sort((a, b) => String(b.date || b.created_at || '').localeCompare(String(a.date || a.created_at || '')));
  const received = receipts.reduce((a, r) => a + parseFloat(r.amount || 0), 0);

  // ── Per-order paid map from every receipt's order_codes list ────────
  // paidBy[code] = list of receipt objects that referenced this order.
  const paidBy = new Map();
  for (const r of receipts) {
    for (const code of _receiptOrderCodes(r)) {
      if (!paidBy.has(code)) paidBy.set(code, []);
      paidBy.get(code).push(r);
    }
  }

  // Split DELIVERED orders into paid / unpaid by whether any receipt
  // covers them. Only delivered orders can be "paid out" by Bosta;
  // In-Transit / Heading rows can't be paid yet, so they always show
  // as pending.
  const paidOrders   = deliveredAll.filter(o => paidBy.has(String(o.code || '').toUpperCase()));
  const unpaidOrders = deliveredAll
    .filter(o => !paidBy.has(String(o.code || '').toUpperCase()))
    .sort((a, b) => String(a.created_at || a.date || '').localeCompare(String(b.created_at || b.date || '')));

  // Money still to receive = total should receive − what Bosta has
  // already transferred. Matches the owner's spec: "subtract whatever
  // Bosta has already transferred to our bank account."
  const stillToReceive = shouldReceive - received;

  // Sanity metric: does the cash we've received match the paid orders' net?
  const paidNet = paidOrders.reduce((a, o) =>
    a + (parseFloat(o.total || 0) - shippingFeeFor(o)), 0);
  const diff = received - paidNet;

  // ── Bank transfers table ────────────────────────────────────────────
  const transferRows = receipts.length
    ? receipts.map(r => {
        const codes = _receiptOrderCodes(r);
        const codesHtml = codes.length
          ? `<div style="max-height:80px;overflow:auto;font-size:11px;line-height:1.5">
               ${codes.map(c => `<span class="badge b-orange" style="margin:1px 3px 1px 0">${esc(c)}</span>`).join('')}
             </div>`
          : '<span style="opacity:.6;font-size:12px">— no orders listed —</span>';
        return `
          <tr>
            <td>${esc(r.date) || '—'}</td>
            <td><strong>EGP ${fmt(r.amount)}</strong></td>
            <td>${codes.length} orders${codesHtml}</td>
            <td>${esc(r.note) || '—'}</td>
            <td>
              <button class="btn btn-ghost btn-xs" onclick="editBostaReceipt('${r.id}')">✎</button>
              <button class="btn btn-danger btn-xs" onclick="delBostaReceipt('${r.id}')">✕</button>
            </td>
          </tr>`;
      }).join('')
    : '<tr><td colspan="5"><div class="empty">No bank transfers logged yet</div></td></tr>';

  // ── Unpaid orders table ─────────────────────────────────────────────
  const unpaidRows = unpaidOrders.length
    ? unpaidOrders.map(o => {
        const net = parseFloat(o.total || 0) - parseFloat(o.actual_shipping || 0);
        return `
          <tr>
            <td><span class="badge b-orange">${esc(o.code || '')}</span></td>
            <td style="opacity:.75">${esc(String(o.created_at || o.date || '').slice(0, 10))}</td>
            <td>${esc(o.customer_name || '')}</td>
            <td>EGP ${fmt(o.total)}</td>
            <td>EGP ${fmt(o.actual_shipping)}</td>
            <td><strong>EGP ${fmt(net)}</strong></td>
          </tr>`;
      }).join('')
    : '<tr><td colspan="6"><div class="empty">🎉 Every delivered order has been paid out by Bosta</div></td></tr>';

  host.innerHTML = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <h3 style="margin:0;font-size:16px;display:flex;align-items:center;gap:8px">💰 Money From Bosta
          ${bostaCashCache.loading ? '<span style="font-size:12px;color:var(--muted)">loading…</span>' : ''}
        </h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" onclick="downloadBostaExcel()">📥 Excel</button>
          <button class="btn btn-primary btn-sm" onclick="openBostaReceipt()">+ Record Bank Transfer</button>
        </div>
      </div>

      <div class="fin-row" style="opacity:.75;font-size:12px">
        <span>Matches how Bosta actually settles · canonical monthly shipping totals</span>
        <span>${deliveredAll.length} delivered · ${returnedAll.length} returned · ${receipts.length} transfers</span>
      </div>
      <div class="fin-row"><span>💰 Total collected (delivered orders)</span><span class="fin-val">EGP ${fmt(totalCollected)}</span></div>
      <div class="fin-row"><span>🔒 Shipping deducted — Bosta (delivered + returned, monthly totals)</span><span class="fin-val deduct">− EGP ${fmt(totalShipping)}</span></div>
      <div class="fin-row"><span>🏦 Already received (bank transfers)</span><span class="fin-val deduct">− EGP ${fmt(received)}</span></div>
      <div class="fin-row ${stillToReceive > 0 ? 'loss' : 'profit'}" style="border-top:2px solid var(--line);padding-top:14px;margin-top:8px;font-size:1.15rem">
        <span>${stillToReceive > 0 ? '🔴 Still to receive' : '🟢 All settled ✓'}</span>
        <span>EGP ${fmt(Math.abs(stillToReceive))}</span>
      </div>
      <div style="font-size:12px;color:var(--muted);margin:10px 0 0">
        Total Bosta should send: <b>EGP ${fmt(shouldReceive)}</b> &nbsp;•&nbsp; Received: <b>EGP ${fmt(received)}</b>
        ${Math.abs(diff) >= 1
          ? `<div style="margin-top:4px;color:${diff > 0 ? '#d97706' : '#dc2626'}">
              ⚠️ Cash received (${fmt(received)}) ${diff > 0 ? 'exceeds' : 'is short of'} the paid orders' net (${fmt(paidNet)}) by EGP ${fmt(Math.abs(diff))} — check the order-code lists on the transfers below.
            </div>` : ''}
      </div>

      <details style="margin:10px 0 6px;border:1px solid var(--line);padding:8px 12px">
        <summary style="cursor:pointer;font-weight:600;font-size:13px">🔍 Per-order breakdown (${deliveredAll.length} delivered)</summary>
        <div style="max-height:340px;overflow:auto;margin-top:8px">
          <table style="width:100%;border-collapse:collapse;font-size:12px">
            <thead>
              <tr style="text-align:left;border-bottom:1px solid var(--line)">
                <th style="padding:6px 4px">Order</th>
                <th style="padding:6px 4px">Cycle</th>
                <th style="padding:6px 4px;text-align:right">Total</th>
                <th style="padding:6px 4px;text-align:right">Est. ship</th>
                <th style="padding:6px 4px;text-align:right">Actual ship</th>
                <th style="padding:6px 4px;text-align:right">Used</th>
                <th style="padding:6px 4px;text-align:right">Net</th>
              </tr>
            </thead>
            <tbody>
              ${deliveredAll.slice().sort((a, b) => String(b.created_at || b.date || '').localeCompare(String(a.created_at || a.date || ''))).map(o => {
                const used = shippingFeeFor(o);
                const net  = parseFloat(o.total || 0) - used;
                const cyc  = o.cash_cycle_closed === true ? '🔒 closed' : '🕒 open';
                return `<tr>
                  <td style="padding:4px">${esc(o.code || '')}</td>
                  <td style="padding:4px">${cyc}</td>
                  <td style="padding:4px;text-align:right">${fmt(o.total)}</td>
                  <td style="padding:4px;text-align:right">${fmt(o.est_shipping)}</td>
                  <td style="padding:4px;text-align:right">${fmt(o.actual_shipping)}</td>
                  <td style="padding:4px;text-align:right"><b>${fmt(used)}</b></td>
                  <td style="padding:4px;text-align:right"><b>${fmt(net)}</b></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </details>

      <h4 style="margin:18px 0 6px;font-size:13px;color:var(--muted)">🏦 Bank transfers from Bosta</h4>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Amount</th><th>Orders covered</th><th>Note</th><th></th></tr></thead>
          <tbody>${transferRows}</tbody>
        </table>
      </div>

    </div>`;
}

// Starting capital is a manual figure (cash the owner put in that isn't already
// recorded as an expense). Stored locally in the browser.
function saveStartingCapital(v) {
  const n = parseFloat(v || 0) || 0;
  localStorage.setItem('protech_starting_capital', String(n));
  renderBostaCash();
  showToast('Starting capital saved ✓');
}

function openBostaReceipt(existingId) {
  const editing = existingId ? (bostaCashCache.receipts || []).find(r => r.id === existingId) : null;
  const codesText = editing ? _receiptOrderCodes(editing).join('\n') : '';
  const overlay = document.getElementById('overlay');
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:14px;max-width:520px;width:92%;padding:24px;max-height:90vh;overflow:auto">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
        <h3 style="margin:0;font-size:17px">💰 ${editing ? 'Edit' : 'Record'} Bank Transfer from Bosta</h3>
        <button class="btn btn-ghost btn-xs" onclick="closeModal()">✕</button>
      </div>
      <div class="form-group"><label>Amount Received (EGP) *</label>
        <input type="number" id="br-amt" min="0" placeholder="0" inputmode="decimal" value="${editing ? esc(editing.amount) : ''}">
      </div>
      <div class="form-group"><label>Date</label>
        <input type="text" id="br-date" value="${editing ? esc(editing.date || '') : today()}">
      </div>
      <div class="form-group"><label>Note (optional)</label>
        <input type="text" id="br-note" placeholder="e.g. bank transfer reference" value="${editing ? esc(editing.note || '') : ''}">
      </div>
      <div class="form-group">
        <label>Orders covered by this transfer</label>
        <textarea id="br-codes" rows="6" placeholder="Paste the order codes from Bosta's transfer breakdown, one per line (or separated by spaces / commas):
ORD-3AT4Q
ORD-UYD68
ORD-XXXXX">${esc(codesText)}</textarea>
        <div style="font-size:11px;color:var(--muted);margin-top:4px">
          Each Bosta bank transfer lists which orders it covered. Paste those codes here so the dashboard can mark those orders as paid and only count the rest as "still to receive".
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-top:8px">
        <button class="btn btn-primary" style="flex:1" onclick="saveBostaReceipt(${editing ? `'${editing.id}'` : 'null'})">${editing ? 'Save changes' : 'Save'}</button>
        <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('br-amt')?.focus(), 60);
}

function editBostaReceipt(id) { openBostaReceipt(id); }

async function saveBostaReceipt(existingId) {
  const amount = parseFloat(document.getElementById('br-amt').value || 0);
  const note = document.getElementById('br-note').value.trim();
  const date = document.getElementById('br-date').value.trim() || today();
  const codesRaw = document.getElementById('br-codes')?.value || '';
  const order_codes = codesRaw.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
  if (!amount || amount <= 0) { showToast('Please enter a valid amount'); return; }
  try {
    if (existingId) {
      const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/bosta_receipts?id=eq.${encodeURIComponent(existingId)}`, {
        method: 'PATCH',
        headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ amount, note, date, order_codes })
      });
      if (!res.ok) throw new Error(await res.text());
    } else {
      const data = { id: genId(), amount, note, date, order_codes, created_at: new Date().toISOString() };
      const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/bosta_receipts`, {
        method: 'POST',
        headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(data)
      });
      if (!res.ok) throw new Error(await res.text());
      const saved = await res.json().catch(() => []);
      if (!Array.isArray(saved) || !saved.length) throw new Error('Row not persisted');
    }
    const fresh = await sbSupplierGet('bosta_receipts');
    if (fresh) { bostaCashCache.receipts = fresh; bostaCashCache.loaded = true; }
    showToast(existingId ? 'Transfer updated ✓' : 'Transfer recorded ✓');
    closeModal();
    renderBostaCash();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function delBostaReceipt(id) {
  if (!confirm('Delete this receipt?')) return;
  try {
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/bosta_receipts?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), Prefer: 'return=minimal' }
    });
    if (!res.ok) throw new Error(await res.text());
    bostaCashCache.receipts = bostaCashCache.receipts.filter(r => r.id !== id);
    showToast('Receipt deleted');
    renderBostaCash();
  } catch (e) { showToast('Error: ' + e.message); }
}

// ═══════════════════════════════════════════════════════════════════
//  ABANDONED CARTS — people who reached checkout but didn't finish
// ═══════════════════════════════════════════════════════════════════
let cartsCache = { rows: [], loaded: false, loading: false, error: null };

async function loadAbandonedCarts() {
  cartsCache.loading = true;
  cartsCache.error = null;
  renderAbandonedCarts();
  try {
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/abandoned_carts?status=eq.open&order=updated_at.desc`, {
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY) }
    });
    if (!res.ok) {
      const txt = await res.text();
      cartsCache.rows = [];
      cartsCache.error = /does not exist|relation|42P01|PGRST205/i.test(txt)
        ? 'الجدول غير موجود — شغّل ملف create_abandoned_carts.sql في Supabase'
        : ('تعذّر تحميل السلات: ' + txt.slice(0, 140));
    } else {
      const data = await res.json();
      cartsCache.rows = Array.isArray(data) ? data : [];
    }
  } catch (e) { cartsCache.rows = []; cartsCache.error = e.message; }
  cartsCache.loaded = true;
  cartsCache.loading = false;
  renderAbandonedCarts();
}

function timeAgo(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(diff)) return '—';
  if (diff < 3600) return `منذ ${Math.max(1, Math.round(diff / 60))} دقيقة`;
  if (diff < 86400) return `منذ ${Math.round(diff / 3600)} ساعة`;
  return `منذ ${Math.round(diff / 86400)} يوم`;
}

function cartWaLink(c) {
  const items = (Array.isArray(c.items) ? c.items : []).map(i => `• ${i.name || i.code} × ${i.qty || 1}`).join('\n');
  const msg = encodeURIComponent(
`مرحباً ${c.name || ''}
لاحظنا إنك بدأت طلب من *بروتيك* ولم تكمله 🛒

المنتجات في سلتك:
${items}

تحب نساعدك تكمل طلبك؟ إحنا متاحين لأي استفسار 🙏
الدفع عند الاستلام والشحن لكل المحافظات.`);
  const waPhone = String(c.phone || '').startsWith('0') ? '2' + c.phone : c.phone;
  return `https://wa.me/${waPhone}?text=${msg}`;
}

function renderAbandonedCarts() {
  const stats = document.getElementById('carts-stats');
  const body = document.getElementById('carts-body');
  if (!body) return;
  // Keep only the latest open cart per phone (a phone can have more than one open row).
  const byPhone = {};
  for (const c of (cartsCache.rows || [])) {
    const k = c.phone || c.id;
    if (!byPhone[k] || (c.updated_at || '') > (byPhone[k].updated_at || '')) byPhone[k] = c;
  }
  // Hide carts from customers who already placed an order. An order row exists
  // only after a completed checkout, so if this phone appears in cache.orders the
  // cart is done — drop it. Normalize both sides (strip spaces/+/leading 0 or 20)
  // so "01034482071", "201034482071" and "+20 103…" all match the same person.
  const corePhone = (p) => {
    let d = String(p || '').replace(/\D/g, '').replace(/^0+/, '');
    if (d.length > 10 && d.startsWith('20')) d = d.slice(2);
    return d;
  };
  const orderedPhones = new Set((cache.orders || []).map(o => corePhone(o.phone)).filter(Boolean));
  const rows = Object.values(byPhone)
    .filter(c => { const k = corePhone(c.phone); return !k || !orderedPhones.has(k); })
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  const potential = rows.reduce((a, c) => a + parseFloat(c.total || 0), 0);
  if (stats) stats.innerHTML = `
    <div class="stat-card orange"><div class="stat-val">${rows.length}</div><div class="stat-label">Open Carts</div></div>
    <div class="stat-card green"><div class="stat-val">EGP ${fmt(potential)}</div><div class="stat-label">Potential Value</div></div>`;
  if (cartsCache.error) {
    body.innerHTML = `<div style="background:#fef2f2;border:1px solid #fecaca;color:#dc2626;border-radius:10px;padding:16px;font-weight:700">⚠️ ${esc(cartsCache.error)}</div>`;
    return;
  }
  body.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead><tr><th>Customer</th><th>Phone</th><th>Items</th><th>Total</th><th>When</th><th>Action</th></tr></thead>
        <tbody>${rows.length ? rows.map(c => {
          const items = (Array.isArray(c.items) ? c.items : []).map(i => `${esc(i.name || i.code)} × ${i.qty || 1}`).join('<br>');
          return `<tr>
            <td><strong>${esc(c.name) || '—'}</strong></td>
            <td>${esc(c.phone)}</td>
            <td style="font-size:12px;line-height:1.7">${items || '—'}</td>
            <td>EGP ${fmt(c.total || 0)}</td>
            <td style="font-size:12px;color:var(--muted)">${esc(timeAgo(c.updated_at || c.created_at))}</td>
            <td><div class="actions" style="gap:6px">
              <a href="${cartWaLink(c)}" target="_blank" class="btn btn-xs" style="background:#25D366;color:#fff">📲 ذكّره</a>
              <button class="btn btn-ghost btn-xs" onclick="dismissCart('${esc(c.id)}')">Dismiss</button>
            </div></td>
          </tr>`;
        }).join('') : `<tr><td colspan="6"><div class="empty"><div class="empty-icon">🛒</div>${cartsCache.loading ? 'loading…' : 'No abandoned carts 🎉'}</div></td></tr>`}</tbody>
      </table>
    </div>`;
}

async function dismissCart(id) {
  try {
    const res = await fetch(`${SUPPLIER_SB_URL}/rest/v1/abandoned_carts?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ status: 'dismissed' })
    });
    if (!res.ok) throw new Error(await res.text());
    cartsCache.rows = cartsCache.rows.filter(c => c.id !== id);
    showToast('Cart dismissed');
    renderAbandonedCarts();
  } catch (e) { showToast('Error: ' + e.message); }
}

function injectBostaCashUI() {
  if (document.getElementById('bosta-cash')) return;
  const fin = document.getElementById('screen-financials');
  if (!fin) return;
  const div = document.createElement('div');
  div.id = 'bosta-cash';
  const netCard = document.getElementById('fin-net-card');
  if (netCard) fin.insertBefore(div, netCard); else fin.appendChild(div);
}

(function initBostaCash() {
  const run = () => {
    injectBostaCashUI();
    if (typeof renderFinancials === 'function' && !renderFinancials.__bostaCashPatched) {
      const orig = renderFinancials;
      renderFinancials = function () { orig.apply(this, arguments); renderBostaCash(); };
      renderFinancials.__bostaCashPatched = true;
    }
    loadBostaReceipts();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();

  // Re-sync payment ledgers whenever the tab regains focus. Without this,
  // records typed on the phone don't appear on the laptop until a full
  // reload — which is exactly what the "found on phone, not on laptop"
  // report was about.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (typeof loadBostaReceipts === 'function') loadBostaReceipts();
    if (typeof loadSupplierPayments === 'function') loadSupplierPayments();
  });
})();
// ═══════════════════════════════════════════════════════════════════
//  ORDER PROGRESS TRACKER — 3 ticks per order
//  1) Confirmation sent (WhatsApp)  2) Delivered  3) Feedback sent (WhatsApp)
// ═══════════════════════════════════════════════════════════════════
const TRACK_SB_URL = 'https://wljxplbcfoorqpoflcdz.supabase.co';
const TRACK_SB_KEY = 'sb_publishable_zsHh-eOarHI7BSGtuP6WWQ_PQ4ACoHG';

// Mark a tracking flag true/false in DB + cache, then refresh views
async function setOrderFlag(orderId, field, value) {
  try {
    const res = await fetch(`${TRACK_SB_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: { apikey: TRACK_SB_KEY, Authorization: 'Bearer ' + (accessToken || TRACK_SB_KEY), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ [field]: value })
    });
    if (!res.ok) throw new Error(await res.text());
    const i = cache.orders.findIndex(x => x.id === orderId);
    if (i >= 0) cache.orders[i][field] = value;
  } catch (e) { showToast('Error: ' + e.message); }
}

// Called by the WhatsApp confirmation button — auto-marks confirm_sent
async function markConfirmSent(orderId) {
  await setOrderFlag(orderId, 'confirm_sent', true);
  showToast('Confirmation marked as sent ✓');
  renderOrderTracker(orderId);
}

// Called by the WhatsApp feedback button — auto-marks feedback_sent
async function markFeedbackSent(orderId) {
  await setOrderFlag(orderId, 'feedback_sent', true);
  showToast('Feedback marked as sent ✓');
  renderOrderTracker(orderId);
}

// Build the 3-tick HTML for one order
function orderTrackerHTML(o) {
  const delivered = o.status === 'Delivered';
  const steps = [
    { on: !!o.confirm_sent, label: 'Confirmation Sent', icon: '📲' },
    { on: delivered,        label: 'Delivered',         icon: '🚚' },
    { on: !!o.feedback_sent, label: 'Feedback Sent',     icon: '⭐' },
  ];
  return `
    <div style="display:flex;align-items:center;gap:0;flex-wrap:wrap;margin:4px 0">
      ${steps.map((s, i) => `
        <div style="display:flex;align-items:center;gap:6px">
          <div title="${s.label}" style="display:flex;flex-direction:column;align-items:center;gap:3px;min-width:70px">
            <div style="width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-size:14px;font-weight:800;
              background:${s.on ? '#16a34a' : '#e5e7eb'};color:${s.on ? '#fff' : '#9ca3af'};
              border:2px solid ${s.on ? '#16a34a' : '#e5e7eb'};transition:all .2s">
              ${s.on ? '✓' : s.icon}
            </div>
            <span style="font-size:10px;font-weight:600;color:${s.on ? '#16a34a' : '#9ca3af'};text-align:center;white-space:nowrap">${s.label}</span>
          </div>
          ${i < steps.length - 1 ? `<div style="width:24px;height:3px;background:${steps[i + 1].on ? '#16a34a' : '#e5e7eb'};margin:0 2px;margin-bottom:18px;border-radius:2px"></div>` : ''}
        </div>`).join('')}
    </div>`;
}

// Re-render just the tracker inside the open order detail (if present)
function renderOrderTracker(orderId) {
  const host = document.getElementById('order-tracker-' + orderId);
  const o = cache.orders.find(x => x.id === orderId);
  if (host && o) host.innerHTML = orderTrackerHTML(o);
}
// Small inline progress indicator for the orders table row
function orderProgressBadge(o) {
  const c = !!o.confirm_sent;
  const d = o.status === 'Delivered';
  const f = !!o.feedback_sent;
  const done = [c, d, f].filter(Boolean).length;

  if (done === 3) {
    return `<span title="All steps complete: confirmed, delivered, feedback sent"
      style="display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#16a34a;color:#fff;font-size:12px;font-weight:800;vertical-align:middle;margin-right:4px">✓</span>`;
  }

  // Partial: 3 mini dots showing which steps are done
  const dot = (on, label) =>
    `<span title="${label}" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${on ? '#16a34a' : '#d1d5db'};margin:0 1px"></span>`;
  return `<span style="display:inline-flex;align-items:center;gap:1px;vertical-align:middle;margin-right:4px">
    ${dot(c, 'Confirmation sent')}${dot(d, 'Delivered')}${dot(f, 'Feedback sent')}
  </span>`;
}

// Small badge next to the order code showing Bosta's cash-cycle status.
//  🔒 green  = cash cycle closed (definitive invoice, actual_shipping is exact)
//  🕒 amber  = delivered but cash cycle still open (actual_shipping is estimated)
// Nothing shown for orders that aren't Delivered/Returned yet.
function cashCycleBadge(o) {
  const isFinal = o.status === 'Delivered' || o.status === 'Returned';
  if (!isFinal) return '';
  if (o.cash_cycle_closed === true) {
    return ' <span title="Bosta cash cycle closed — this is the exact invoiced amount" style="display:inline-block;background:#dcfce7;color:#166534;font-weight:700;font-size:11px;padding:2px 6px;border-radius:10px;border:1px solid #86efac;margin-right:4px">🔒 Final</span>';
  }
  return ' <span title="Cash cycle not closed yet — actual shipping is still an estimate; Bosta will finalise within ~2 days" style="display:inline-block;background:#fef3c7;color:#92400e;font-weight:700;font-size:11px;padding:2px 6px;border-radius:10px;border:1px solid #fcd34d;margin-right:4px">🕒 Estimate</span>';
}

// ═══════════════════════════════════════════════════════════════════
//  PICKER ACCOUNTS — admin CRUD screen
//  Manages `picker_accounts` rows via /api/sync-status?action=accounts.
//  Admin PIN is prompted once per session and cached in sessionStorage;
//  wrong PIN clears the cache so a fresh prompt appears on next attempt.
// ═══════════════════════════════════════════════════════════════════
const ACCT_PIN_KEY = 'protech_admin_pin_v1';
function getAdminPin() { try { return sessionStorage.getItem(ACCT_PIN_KEY) || ''; } catch { return ''; } }
function saveAdminPin(p) { try { sessionStorage.setItem(ACCT_PIN_KEY, p); } catch {} }
function clearAdminPin() { try { sessionStorage.removeItem(ACCT_PIN_KEY); } catch {} }

let accountsCache = { rows: [], loaded: false, me: null };

async function acctApi(op, extra = {}, init = {}) {
  let pin = getAdminPin();
  if (!pin) {
    pin = (prompt('أدخل رمز المسؤول (Admin PIN):') || '').trim();
    if (!pin) return { __cancelled: true };
    saveAdminPin(pin);
  }
  const q = new URLSearchParams({ action: 'accounts', op, adminPin: pin, ...extra }).toString();
  const r = await fetch('/api/sync-status?' + q, init);
  if (r.status === 401) { clearAdminPin(); throw new Error('Wrong admin PIN — try again'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function loadAccounts() {
  const host = document.getElementById('accounts-body');
  if (!host) return;
  host.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted)">جاري التحميل…</div>';
  try {
    // Grab the caller's own admin row so we know which one is "me" — used
    // to hide destructive controls on the currently-logged-in admin.
    const who = await acctApi('login');
    if (who.__cancelled) { host.innerHTML = '<div style="padding:20px;color:var(--muted)">أدخل رمز المسؤول للمتابعة.</div>'; return; }
    accountsCache.me = who.admin || null;
    const j = await acctApi('list');
    accountsCache.rows = j.accounts || [];
    accountsCache.loaded = true;
    renderAccounts();
    // Seed the month picker to current month on first open, then auto-load.
    const monthEl = document.getElementById('payroll-month');
    if (monthEl && !monthEl.value) {
      const now = new Date();
      monthEl.value = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    loadPayroll();
  } catch (e) {
    host.innerHTML = `<div style="padding:20px;color:var(--danger)">${esc(e.message)}</div>
      <div style="padding:0 20px 20px"><button class="btn btn-ghost btn-sm" onclick="loadAccounts()">إعادة المحاولة</button></div>`;
  }
}

function accountRoleBadge(role) {
  if (role === 'admin') return '<span style="background:#7c3aed;color:#fff;font-weight:700;font-size:11px;padding:3px 8px;border-radius:8px">Admin</span>';
  return '<span style="background:#f59e0b;color:#fff;font-weight:700;font-size:11px;padding:3px 8px;border-radius:8px">Picker</span>';
}

function renderAccounts() {
  const host = document.getElementById('accounts-body');
  if (!host) return;
  const rows = accountsCache.rows;
  const me = accountsCache.me;
  if (!rows.length) {
    host.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted)">لا توجد حسابات — أضف أول حساب.</div>';
    return;
  }
  host.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead><tr>
          <th>Username</th><th>Label</th><th>Role</th><th>PIN</th>
          <th>Active</th><th>Last login</th><th>Actions</th>
        </tr></thead>
        <tbody>${rows.map(a => `
          <tr${a.active ? '' : ' style="opacity:.5"'}>
            <td><b>${esc(a.username)}</b>${me && a.id === me.id ? ' <span style="font-size:10px;color:var(--muted);font-weight:600">(you)</span>' : ''}</td>
            <td>${esc(a.label || '')}</td>
            <td>${accountRoleBadge(a.role)}</td>
            <td><code style="font-family:monospace;background:#f3f4f6;padding:2px 6px;border-radius:4px">${esc(a.pin)}</code></td>
            <td>${a.active ? '✅' : '⛔'}</td>
            <td style="font-size:12px;color:var(--muted)">${a.last_login_at ? new Date(a.last_login_at).toLocaleString() : '—'}</td>
            <td><div class="actions">
              <button class="btn btn-ghost btn-xs" onclick='openAccountEditor(${JSON.stringify(a).replace(/'/g, "&#39;")})'>Edit</button>
              ${me && a.id === me.id ? '' : `<button class="btn btn-danger btn-xs" onclick="deleteAccount('${esc(a.id)}', '${esc(a.username)}')">Delete</button>`}
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

async function loadPayroll() {
  const host = document.getElementById('payroll-body');
  const monthEl = document.getElementById('payroll-month');
  if (!host || !monthEl) return;
  const month = monthEl.value;
  if (!month) { host.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted)">Pick a month.</div>'; return; }
  host.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted)">جاري التحميل…</div>';
  try {
    const j = await acctApi('payroll', { month });
    if (j.__cancelled) { host.innerHTML = '<div style="padding:20px;color:var(--muted)">أدخل رمز المسؤول للمتابعة.</div>'; return; }
    const total = j.total || 0;
    const byPicker = j.byPicker || {};
    const unattributed = j.unattributed || 0;
    const columnPresent = j.columnPresent !== false;
    const accounts = (accountsCache.rows || []).filter(a => a.role === 'picker');
    const extraUsernames = Object.keys(byPicker).filter(u => !accounts.some(a => a.username === u));
    const combined = [
      ...accounts.map(a => ({ username: a.username, label: a.label || '', count: byPicker[a.username] || 0, known: true, active: a.active !== false })),
      ...extraUsernames.map(u => ({ username: u, label: '(not in current accounts)', count: byPicker[u] || 0, known: false, active: false })),
    ].sort((a, b) => b.count - a.count || a.username.localeCompare(b.username));
    const [yearStr, monthStr] = month.split('-');
    const monthName = new Date(Date.UTC(+yearStr, +monthStr - 1, 1)).toLocaleString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const columnWarning = columnPresent ? '' : `<div style="margin-top:10px;padding:10px 12px;background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;font-size:12px;color:#92400e;line-height:1.5">⚠️ The <code>picker_prepared_by</code> column isn't on your <code>orders</code> table yet, so per-picker attribution isn't available. The <b>total count is accurate</b>. Run this once in Supabase SQL editor to enable per-picker tracking for new orders:<pre style="margin:8px 0 0;padding:8px 10px;background:#fff;border-radius:6px;font-family:monospace;font-size:11px;white-space:pre-wrap;color:#111">ALTER TABLE orders ADD COLUMN IF NOT EXISTS picker_prepared_by text;</pre></div>`;
    const unattributedNote = unattributed > 0 && columnPresent ? `<div style="margin-top:10px;padding:8px 10px;background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;font-size:12px;color:#92400e">ℹ️ ${unattributed} order${unattributed === 1 ? '' : 's'} this month ${unattributed === 1 ? 'was' : 'were'} prepared before per-picker attribution was turned on. They're counted in the total but not in any picker's row.</div>` : '';
    host.innerHTML = `<div style="display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;margin-bottom:14px"><div style="font-size:30px;font-weight:900;color:#10b981;font-family:var(--f-mono,monospace)">${total}</div><div style="color:var(--muted);font-size:13px">orders packaged in <b>${esc(monthName)}</b></div></div>${combined.length ? `<div class="table-wrap"><table><thead><tr><th>Picker</th><th>Label</th><th style="text-align:center">Orders packaged</th><th style="text-align:center">% of total</th><th></th></tr></thead><tbody>${combined.map(p => { const pct = total ? Math.round((p.count / total) * 100) : 0; return `<tr${p.active ? '' : ' style="opacity:.6"'}><td><b>${esc(p.username)}</b></td><td style="color:var(--muted);font-size:12px">${esc(p.label)}</td><td style="text-align:center;font-family:var(--f-mono,monospace);font-weight:700;font-size:16px;color:#10b981">${p.count}</td><td style="text-align:center;font-family:var(--f-mono,monospace);color:var(--muted)">${pct}%</td><td>${p.known ? '' : '<span class="badge b-gray" style="font-size:10px">removed</span>'}</td></tr>`; }).join('')}</tbody></table></div>` : '<div style="padding:14px;color:var(--muted);text-align:center">No pickers set up yet.</div>'}${unattributedNote}${columnWarning}`;
  } catch (e) {
    host.innerHTML = `<div style="padding:14px;color:#dc2626;font-size:13px">خطأ: ${esc(e.message)}</div><div style="padding:0 14px 14px"><button class="btn btn-ghost btn-sm" onclick="loadPayroll()">إعادة المحاولة</button></div>`;
  }
}

function openAccountEditor(existing) {
  const a = existing || { id: '', username: '', pin: '', role: 'picker', label: '', active: true };
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:14px;max-width:460px;width:92%;padding:24px;max-height:90vh;overflow:auto">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
        <h3 style="margin:0;font-size:17px">${existing ? 'Edit account' : 'New account'}</h3>
        <button class="btn btn-ghost btn-xs" onclick="closeModal()">✕</button>
      </div>
      <div class="form-group"><label>Username *</label>
        <input type="text" id="ac-username" value="${esc(a.username)}" placeholder="e.g. picker, ahmed" autocomplete="off"></div>
      <div class="form-group"><label>Label (display name, optional)</label>
        <input type="text" id="ac-label" value="${esc(a.label || '')}" placeholder="e.g. موظف التجهيز"></div>
      <div class="form-group"><label>PIN *</label>
        <input type="text" id="ac-pin" value="${esc(a.pin)}" placeholder="4–8 digits" inputmode="numeric" autocomplete="off"></div>
      <div class="form-group"><label>Role</label>
        <select id="ac-role">
          <option value="picker" ${a.role === 'picker' ? 'selected' : ''}>Picker — /picker.html (order fulfilment)</option>
          <option value="admin" ${a.role === 'admin' ? 'selected' : ''}>Admin — manages accounts</option>
        </select>
      </div>
      <div class="form-group" style="display:flex;align-items:center;gap:8px">
        <input type="checkbox" id="ac-active" ${a.active !== false ? 'checked' : ''} style="width:18px;height:18px">
        <label for="ac-active" style="margin:0;cursor:pointer">Active (uncheck to disable this account)</label>
      </div>
      <div style="display:flex;gap:10px;margin-top:16px">
        <button class="btn btn-primary" style="flex:1" onclick="saveAccount('${esc(a.id || '')}')">Save</button>
        <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  setTimeout(() => document.getElementById('ac-username')?.focus(), 60);
}

async function saveAccount(id) {
  const username = document.getElementById('ac-username').value.trim();
  const pin = document.getElementById('ac-pin').value.trim();
  const label = document.getElementById('ac-label').value.trim();
  const role = document.getElementById('ac-role').value;
  const active = document.getElementById('ac-active').checked;
  if (!username || !pin) { showToast('Username and PIN are required'); return; }
  try {
    await acctApi('save', {}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id || undefined, username, pin, role, label, active }),
    });
    showToast('Account saved ✓');
    closeModal();
    loadAccounts();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function deleteAccount(id, username) {
  if (!confirm(`Delete account "${username}"?\nThis account will no longer be able to log in.`)) return;
  try {
    await acctApi('delete', { id }, { method: 'DELETE' });
    showToast('Account deleted');
    loadAccounts();
  } catch (e) { showToast('Error: ' + e.message); }
}

// Auto-load whenever the accounts screen becomes visible.
(function initAccounts() {
  const hook = () => {
    if (typeof go === 'function' && !go.__accountsPatched) {
      const orig = go;
      window.go = function (name) {
        const r = orig.apply(this, arguments);
        if (name === 'accounts' && !accountsCache.loaded) loadAccounts();
        return r;
      };
      window.go.__accountsPatched = true;
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hook);
  else hook();
})();

// ═══════════════════════════════════════════════════════════════════
//  ADMIN TO-DO LIST — voice + typed, synced across devices via Supabase.
//  Backed by admin_tasks table (see SQL in the deploy notes).
//  Uses the browser's SpeechRecognition (Web Speech API) with lang=ar-EG
//  so the admin can dictate tasks in Egyptian Arabic and they land as
//  text. On unsupported browsers the mic button hides itself and only
//  typed input is available.
// ═══════════════════════════════════════════════════════════════════
let tasksCache = { rows: [], loaded: false, filter: 'all' };
const TASKS_URL = SUPPLIER_SB_URL + '/rest/v1/admin_tasks';
const TASK_H = () => ({ apikey: SUPPLIER_SB_KEY, Authorization: 'Bearer ' + (accessToken || SUPPLIER_SB_KEY), 'Content-Type': 'application/json' });

async function loadTasks() {
  const host = document.getElementById('tasks-body');
  if (!host) return;
  host.innerHTML = '<div style="padding:20px;text-align:center;color:var(--muted)">جاري التحميل…</div>';
  try {
    const r = await fetch(`${TASKS_URL}?select=*&order=created_at.desc&limit=500`, { headers: TASK_H() });
    if (!r.ok) throw new Error(await r.text());
    const rows = await r.json();
    tasksCache.rows = Array.isArray(rows) ? rows : [];
    tasksCache.loaded = true;
    renderTasks();
  } catch (e) {
    host.innerHTML = `<div style="padding:20px;color:var(--danger)">تعذّر التحميل: ${esc(e.message)}</div>`;
  }
}

function setTaskFilter(f) {
  tasksCache.filter = f;
  document.querySelectorAll('.task-fbtn').forEach(b => b.classList.toggle('active', b.dataset.filter === f));
  renderTasks();
}

function renderTasks() {
  const host = document.getElementById('tasks-body');
  if (!host) return;
  const filter = tasksCache.filter;
  const filtered = filter === 'all' ? tasksCache.rows : tasksCache.rows.filter(t => t.status === filter);
  if (!filtered.length) {
    host.innerHTML = '<div style="padding:30px;text-align:center;color:var(--muted)"><div style="font-size:32px;margin-bottom:8px">📝</div>لا توجد مهام</div>';
    return;
  }
  // Sort: in_progress first, then todo, then done (all newest-first within each group).
  const rank = { in_progress: 0, todo: 1, done: 2 };
  const sorted = [...filtered].sort((a, b) => {
    const r = (rank[a.status] ?? 3) - (rank[b.status] ?? 3);
    if (r !== 0) return r;
    return (b.created_at || '').localeCompare(a.created_at || '');
  });
  const iconFor = (s) => s === 'done' ? '✅' : s === 'in_progress' ? '🔄' : '🔲';
  const bgFor = (s) => s === 'done' ? '#dcfce7' : s === 'in_progress' ? '#fef3c7' : '#fff';
  host.innerHTML = sorted.map(t => `
    <div style="display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px;background:${bgFor(t.status)}">
      <button onclick="cycleTaskStatus('${t.id}')" title="Tap to change status" style="background:none;border:0;font-size:22px;cursor:pointer;padding:2px 6px">${iconFor(t.status)}</button>
      <div style="flex:1;font-size:15px;${t.status==='done'?'text-decoration:line-through;color:var(--muted)':''}">${esc(t.text)}</div>
      <button class="btn btn-danger btn-xs" onclick="deleteTask('${t.id}')" title="Delete">✕</button>
    </div>
  `).join('');
}

async function addTask(text) {
  text = String(text || '').trim();
  if (!text) return;
  try {
    const r = await fetch(TASKS_URL, {
      method: 'POST',
      headers: { ...TASK_H(), Prefer: 'return=representation' },
      body: JSON.stringify({ text, status: 'todo' }),
    });
    if (!r.ok) throw new Error(await r.text());
    const saved = await r.json().catch(() => []);
    if (Array.isArray(saved) && saved[0]) tasksCache.rows.unshift(saved[0]);
    else await loadTasks();
    renderTasks();
    showToast('✓ Task added');
  } catch (e) { showToast('Error: ' + e.message); }
}

async function cycleTaskStatus(id) {
  // Click to cycle: todo → in_progress → done → todo
  const t = tasksCache.rows.find(x => x.id === id);
  if (!t) return;
  const next = t.status === 'todo' ? 'in_progress' : t.status === 'in_progress' ? 'done' : 'todo';
  try {
    const r = await fetch(`${TASKS_URL}?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...TASK_H(), Prefer: 'return=minimal' },
      body: JSON.stringify({ status: next, updated_at: new Date().toISOString() }),
    });
    if (!r.ok) throw new Error(await r.text());
    t.status = next;
    renderTasks();
  } catch (e) { showToast('Error: ' + e.message); }
}

async function deleteTask(id) {
  if (!confirm('حذف هذه المهمة؟')) return;
  try {
    const r = await fetch(`${TASKS_URL}?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { ...TASK_H(), Prefer: 'return=minimal' },
    });
    if (!r.ok) throw new Error(await r.text());
    tasksCache.rows = tasksCache.rows.filter(x => x.id !== id);
    renderTasks();
  } catch (e) { showToast('Error: ' + e.message); }
}

function submitTypedTask() {
  const el = document.getElementById('task-input');
  if (!el) return;
  const text = el.value.trim();
  if (!text) return;
  addTask(text);
  el.value = '';
}

// ─── Voice input via Web Speech API ─────────────────────────────
// Some browsers expose SpeechRecognition, others webkitSpeechRecognition.
// If neither, hide the mic button.
let _speech = null;
let _speechActive = false;

function _initSpeech() {
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R) return null;
  const rec = new R();
  rec.lang = 'ar-EG';                  // Egyptian Arabic — falls back to MSA well.
  rec.interimResults = true;           // Show partial words while speaking.
  rec.continuous = false;              // Stops when the user pauses.
  rec.maxAlternatives = 1;
  return rec;
}

function toggleVoiceCapture() {
  const btn = document.getElementById('voice-btn');
  const icon = document.getElementById('voice-icon');
  const label = document.getElementById('voice-label');
  const hint = document.getElementById('voice-hint');
  if (!_speech) _speech = _initSpeech();
  if (!_speech) {
    hint.textContent = 'Voice input is not supported in this browser. Use Chrome on Android or desktop.';
    btn.style.opacity = '.5'; btn.disabled = true;
    return;
  }
  if (_speechActive) {
    try { _speech.stop(); } catch {}
    return;
  }
  let finalTxt = '';
  _speech.onstart = () => {
    _speechActive = true;
    btn.style.background = '#dc2626';
    icon.textContent = '⏹';
    label.textContent = 'Tap to stop — listening…';
    hint.textContent = 'Speak clearly, then wait…';
  };
  _speech.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const t = ev.results[i][0].transcript;
      if (ev.results[i].isFinal) finalTxt += t + ' ';
      else interim += t;
    }
    hint.textContent = (finalTxt + interim).trim() || '…';
  };
  _speech.onerror = (ev) => {
    hint.textContent = 'Error: ' + (ev.error || 'unknown') + (ev.error === 'not-allowed' ? ' — allow the microphone in the browser settings' : '');
  };
  _speech.onend = () => {
    _speechActive = false;
    btn.style.background = 'var(--orange)';
    icon.textContent = '🎤';
    label.textContent = 'Tap to speak and add a task';
    const txt = finalTxt.trim();
    if (txt) { addTask(txt); hint.textContent = '✓ Added: ' + txt; }
    else if (!hint.textContent.startsWith('Error')) hint.textContent = 'No speech captured. Try again.';
  };
  try { _speech.start(); }
  catch (e) { hint.textContent = 'Could not start: ' + e.message; }
}

// Auto-load when the tasks screen is opened for the first time.
(function initTasks() {
  const hook = () => {
    if (typeof go === 'function' && !go.__tasksPatched) {
      const orig = go;
      window.go = function (name) {
        const r = orig.apply(this, arguments);
        if (name === 'tasks' && !tasksCache.loaded) loadTasks();
        return r;
      };
      window.go.__tasksPatched = true;
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hook);
  else hook();
})();

// ═══════════════════════════════════════════════════════════════════
//  SIDEBAR DRAWER — slide-in nav that replaces bottom-nav on mobile.
//  Hamburger toggles it; backdrop / Esc / picking any nav item closes.
// ═══════════════════════════════════════════════════════════════════
function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebar-backdrop');
  if (!sb || !bd) return;
  const willOpen = !sb.classList.contains('open');
  sb.classList.toggle('open', willOpen);
  bd.classList.toggle('open', willOpen);
  document.body.style.overflow = willOpen ? 'hidden' : '';
  if (willOpen) _highlightActiveSidebarItem();
}
function closeSidebar() {
  const sb = document.getElementById('sidebar');
  const bd = document.getElementById('sidebar-backdrop');
  if (sb) sb.classList.remove('open');
  if (bd) bd.classList.remove('open');
  document.body.style.overflow = '';
}
// Sidebar nav click — navigate then close the drawer.
function goSb(name) { if (typeof go === 'function') go(name); closeSidebar(); }
function _highlightActiveSidebarItem() {
  const active = SCREENS.find(s => document.getElementById('screen-' + s)?.classList.contains('active'));
  document.querySelectorAll('.sidebar-btn').forEach(b => {
    const onclick = b.getAttribute('onclick') || '';
    const m = onclick.match(/goSb\(['"]([^'"]+)['"]\)/);
    b.classList.toggle('active', !!(m && m[1] === active));
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSidebar();
});

// First-paint sync for the orders FAB stack. go() handles subsequent
// screen switches, but on initial load if the orders screen happens
// to already be active (deep-linked or restored), nothing else makes
// the sticky stack visible. We also re-render the Elashry badge here
// so the count is correct the moment orders data lands.
function _initOrdersFabStack() {
  const fabStack = document.getElementById('orders-fab-stack');
  if (!fabStack) return;
  const ordersActive = document.getElementById('screen-orders')?.classList.contains('active');
  fabStack.style.display = ordersActive ? 'flex' : 'none';
  try { renderElashryFab(); } catch {}
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initOrdersFabStack);
} else {
  _initOrdersFabStack();
}
