// protech-final/api/sync-status.js
// Pulls delivery states from Bosta and updates order statuses to match.
// - Matches Bosta deliveries to orders by businessReference (= our order id) or trackingNumber.
// - Auto-advances: Processing -> In Transit -> Delivered -> On its way to me, + Awaiting Action.
// - Never auto-sets Returned or Cancelled (you do those manually), and skips orders already
//   Returned/Cancelled or returned-to-stock.
// - Tries to read the actual shipping fee from Bosta's pricing if present (usually empty).
import { tgNotifyStatusChange, tgSendDailySummary, tgConfigured, tgNotifyBostaLow } from './_telegram.js';
import { aramexCall, aramexErrors, aramexEnvStatus, aramexConfigured, aramexBaseUrl, aramexTrack, aramexStatusOf, aramexStatusFromHistory, aramexLoginShape, aramexLabel } from './_aramex.js';

// Vercel: tell the platform we need the full function-duration window.
// The default on Pro is 10s and the sync (hundreds of per-order Bosta
// calls) runs well beyond that. 300s is the Pro ceiling.
export const config = { maxDuration: 300 };

const BOSTA_API_KEY = process.env.BOSTA_API_KEY;
const BOSTA_BASE_URL = process.env.BOSTA_BASE_URL || 'https://app.bosta.co/api/v2';
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

// ── Actual Bosta shipping cost — same formula used at order creation (bosta.js) ──
const CITY_MAP = {
  'القاهرة':'EG-01','القاهره':'EG-01','الإسكندرية':'EG-02','الاسكندريه':'EG-02','الإسكندريه':'EG-02',
  'الساحل الشمالي':'EG-03','البحيرة':'EG-04','البحيره':'EG-04','الدقهلية':'EG-05','الدقهليه':'EG-05',
  'القليوبية':'EG-06','القليوبيه':'EG-06','الغربية':'EG-07','الغربيه':'EG-07','كفر الشيخ':'EG-08',
  'المنوفية':'EG-09','المنوفيه':'EG-09','الشرقية':'EG-10','الشرقيه':'EG-10','الإسماعيلية':'EG-11',
  'الاسماعيليه':'EG-11','الإسماعيليه':'EG-11','السويس':'EG-12','بورسعيد':'EG-13','بور سعيد':'EG-13',
  'دمياط':'EG-14','الفيوم':'EG-15','بني سويف':'EG-16','أسيوط':'EG-17','اسيوط':'EG-17','سوهاج':'EG-18',
  'المنيا':'EG-19','قنا':'EG-20','أسوان':'EG-21','اسوان':'EG-21','الأقصر':'EG-22','الاقصر':'EG-22',
  'البحر الأحمر':'EG-23','البحر الاحمر':'EG-23','الوادي الجديد':'EG-24','الجيزة':'EG-25','الجيزه':'EG-25',
  'جنوب سيناء':'EG-26','شمال سيناء':'EG-27','مرسي مطروح':'EG-28','مطروح':'EG-28',
};
const SHIPPING_RATES = {
  'EG-01':118,'EG-25':118,'EG-02':124,'EG-04':124,'EG-05':131,'EG-06':131,'EG-07':131,'EG-08':131,
  'EG-09':131,'EG-10':131,'EG-14':131,'EG-11':131,'EG-13':131,'EG-12':131,'EG-15':146,'EG-16':146,
  'EG-19':146,'EG-17':146,'EG-18':146,'EG-20':162,'EG-22':162,'EG-21':162,'EG-23':162,'EG-28':162,
  'EG-03':166,'EG-27':182,'EG-26':182,'EG-24':182,
};
// Bosta's real shipping cost (merchant expense) from the customer's city + COD total.
function calcActualShipping(city, total) {
  const baseRate = SHIPPING_RATES[CITY_MAP[city]] || 131;
  const COD = parseFloat(total) || 0;
  const codFee = Math.max(0, COD - 2000) * 0.01;
  const vat = (baseRate + codFee) * 0.14;
  return Math.ceil(baseRate + codFee + vat);
}

// Pull the COD amount from a Bosta delivery object. Returns 0 if no cash is
// being collected on this leg (which — combined with an "in progress" state
// — is Bosta's way of saying the parcel is on the return trip back to us).
function extractCOD(d) {
  const cands = [
    d?.cod, d?.codAmount, d?.paymentAmount,
    d?.pricing?.cod, d?.pricing?.codAmount, d?.pricing?.cashOnDelivery,
  ];
  for (const c of cands) {
    if (c == null) continue;
    const n = parseFloat(typeof c === 'object' ? (c.amount ?? c.value) : c);
    if (!isNaN(n)) return n;
  }
  return null; // unknown → don't use for return-leg inference
}

// Map a Bosta delivery -> our status (null = leave unchanged / unknown state).
// Takes the whole delivery so we can use the COD-is-zero signal to detect the
// return leg (Bosta shows it as "in progress" with no cash to collect).
function mapState(d) {
  const v = (d?.state?.value || '').toLowerCase();
  if (!v) return null;
  const code = d?.state?.code;

  // 0) Bosta's own numeric state code is the most reliable signal when
  //    present. 45 = delivered (to customer); 46 = returned (back with us).
  if (code === 46) return 'Returned';

  // 0b) Return-to-Origin flag. Bosta sets type.code=20 / type.value="Return
  //     to Origin" (also stamps changedToRTODate) the moment a parcel is
  //     definitively coming back to the merchant — cancellation, repeated
  //     delivery refusal, undeliverable address. Once flipped, the parcel
  //     stays RTO until it actually lands back with us (state code 46,
  //     handled above). Trust it over every other in-transit heuristic:
  //     the physical parcel may still be sitting at a hub with cod > 0
  //     and no failed attempts recorded on the search-hit view, so the
  //     cod===0 / attempts>0 rules missed this case entirely.
  if ((d?.type?.code === 20) || (d?.type?.value === 'Return to Origin') || d?.changedToRTODate) {
    return 'On its way to me';
  }

  // 1) TERMINAL states first — order arrived at its final destination.
  //    Any "returned…" wording means the parcel is (or is being sent) back
  //    to us. Also catch "delivered to <internal Bosta location>" which
  //    Bosta sometimes uses for a completed RETURN leg (not a customer
  //    delivery) — those are Returned, not Delivered.
  if (v === 'returned' || v.startsWith('returned') || v.includes('returned to')) return 'Returned';
  if (v.includes('deliver')) {
    if (v.includes('warehouse') || v.includes('business') || v.includes('merchant')
        || v.includes('sender') || v.includes('back to')) return 'Returned';
    return 'Delivered';
  }

  // 2) Customer refused / order cancelled by anyone — auto-set so the
  //    dashboard reflects reality. (Manual protection lives in the caller:
  //    if the order is ALREADY Cancelled or Returned it won't be re-touched.)
  if (v.includes('cancel') || v.includes('terminat') || v.includes('rejected')) return 'Cancelled';

  // 3) Awaiting merchant action.
  if (v.includes('exception') || v.includes('awaiting your action')
      || v.includes('awaiting action') || v.includes('on hold')
      || v.includes('action required') || v.includes('issue')) return 'Awaiting Action';

  // 4) Return leg heading BACK to the merchant.
  //    Signals — any of these means the parcel is coming back to us:
  //      a) explicit "return" / "back to" word in the state value
  //      b) an in-transit-like state with COD === 0 (no cash to collect,
  //         so this trip is not going TO the customer)
  //      c) an in-transit-like state where Bosta already tried the
  //         customer (deliveryAttemptsLength > 0). By this point we've
  //         already ruled out Delivered / Returned above, so if the
  //         parcel is still moving AND has been to the customer at least
  //         once, it's on its way back to us.
  const cod = extractCOD(d);
  const attempts = parseInt(d?.deliveryAttemptsLength || d?.attemptsCount || 0) || 0;
  const headingToCustomer = v.includes('heading') || v.includes('out for delivery')
      || v.includes('on its way to') || code === 41;
  const inTransitLike = v.includes('transit') || v.includes('progress')
      || v.includes('picked') || v.includes('warehouse')
      || v.includes('dispatch') || headingToCustomer;
  if (v.includes('return') || v.includes('back to')) return 'On its way to me';

  // 5a) Courier is actively going TO the customer — takes priority over
  //     the "already tried" check because a re-attempt is still an
  //     outbound trip, not a return leg.
  if (headingToCustomer) return 'Heading to Customer';

  // Does Bosta have a FUTURE retry scheduled for this parcel? If so
  // the parcel is being held at a hub waiting for another attempt —
  // customer postponed, or address is being corrected.
  const now = Date.now();
  const isFutureIso = (iso) => {
    if (!iso) return false;
    const t = Date.parse(iso);
    return !isNaN(t) && t > now;
  };
  const retryScheduled = isFutureIso(d?.scheduledAt) || isFutureIso(d?.lastChanceToDeliverDate);

  // 5b) A failed attempt + still moving = coming back to us. But only
  //     treat "retry-scheduled" as a blocker when the parcel is
  //     STATIONARY at a hub (state.code 24 = Received at warehouse).
  //     If Bosta is actively moving it between hubs (state.code 30 or
  //     wording like "in transit between hubs"), it's physically on
  //     its way somewhere — after a failed attempt, that's back to us.
  const parcelIsStationaryAtHub = code === 24 || (v.includes('received at') && v.includes('warehouse'));
  const holdingForRetry = retryScheduled && parcelIsStationaryAtHub;
  const alreadyTriedAndFailed = attempts > 0 && !holdingForRetry;
  if (inTransitLike && (cod === 0 || alreadyTriedAndFailed)) return 'On its way to me';

  // 5b) Otherwise, generic outbound in-transit — "picked up",
  //     "received at warehouse", "in transit between hubs", etc.
  if (inTransitLike) return 'In Transit';

  // 6) Not-yet-picked-up.
  if (v === 'processing' || v.includes('created') || v.includes('pending') || v === 'new'
      || v.includes('pickup requested') || v.includes('awaiting pickup')
      || v.includes('ready to')) return 'Processing';

  return null; // unknown -> leave unchanged (logged below)
}

async function fetchAllDeliveries() {
  const all = [];
  // Bosta's `count` field is the current page size, not the grand total,
  // so paginate purely on "did we get a full page?" until we hit an empty
  // page or the safety cap.
  for (let page = 1; page <= 20; page++) {
    const r = await fetch(`${BOSTA_BASE_URL}/deliveries/search`, {
      method: 'POST',
      headers: { 'Authorization': BOSTA_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 100, page, pageNumber: page }),
    });
    const d = await r.json().catch(() => null);
    const list = d?.data?.deliveries || [];
    all.push(...list);
    if (list.length < 100) break;
  }
  return all;
}

// Pull the ACTUAL shipping fee Bosta charged out of a delivery object.
// Priority:
//   1) wallet.cashCycle.bosta_fees   — THE authoritative field. This is the
//      total Bosta actually deducted from the COD (shipping + collection +
//      opening_package + VAT), i.e. `cod − deposited_amt`. Only populated
//      once Bosta has closed the cash cycle for the shipment (i.e. after
//      delivery + confirmation). Includes any mid-trip reclassifications
//      (package resize, destination-sector correction, etc.).
//   2) top-level shipmentFees × 1.14 — the current price before VAT for the
//      delivery. Available earlier than the wallet, but changes if Bosta
//      reclassifies the package en-route (so may not match the invoice).
//   3) pricing.priceAfterVat / other legacy pricing fields.
const VAT_RATE = 0.14;
function pickFee(del) {
  if (!del || typeof del !== 'object') return null;
  // 1) Definitive — actual amount deducted, straight from the cash cycle.
  const walletFee = parseFloat(del.wallet?.cashCycle?.bosta_fees);
  if (!isNaN(walletFee) && walletFee > 0) return Math.round(walletFee);
  // 2) shipmentFees (base, pre-VAT) — reliable but changes if repriced.
  const base = parseFloat(del.shipmentFees);
  if (!isNaN(base) && base > 0) return Math.round(base * (1 + VAT_RATE));
  // 3) Fallbacks — pricing sub-object.
  const p = del.pricing || {};
  const cands = [
    p.priceAfterVat, p.total, p.businessAmount, p.shippingFee, p.deliveryFee,
    p.cost, p.amount, p.deliveryCost, p.finalPrice,
    del.priceAfterVat, del.shippingFee, del.deliveryFee, del.price, del.cost,
  ];
  for (const c of cands) { const n = parseFloat(c && c.amount != null ? c.amount : c); if (!isNaN(n) && n > 0) return n; }
  const preVat = parseFloat(p.priceBeforeVat);
  if (!isNaN(preVat) && preVat > 0) return Math.round(preVat * (1 + VAT_RATE));
  return null;
}

// Get the ACTUAL shipping fee Bosta charged for a delivery, from the individual delivery
// detail endpoint (the list/search leaves pricing empty). Returns { fee, cashCycleClosed }.
async function fetchDeliveryFee(bostaId, searchObj, feeLog) {
  const fromSearch = pickFee(searchObj);
  // Cash cycle is on the detail endpoint; the search hit never has it. So if we
  // short-circuit on the search fee, mark cashCycleClosed=false.
  if (fromSearch) return { fee: fromSearch, cashCycleClosed: false, cashCycleDate: null };
  if (!bostaId) return { fee: null, cashCycleClosed: false, cashCycleDate: null };
  try {
    const r = await fetch(`${BOSTA_BASE_URL}/deliveries/business/${encodeURIComponent(bostaId)}`, {
      headers: { Authorization: BOSTA_API_KEY },
    });
    const d = await r.json().catch(() => null);
    const del = (d && d.data) ? d.data : d;
    if (feeLog && del && del.pricing) feeLog.push({ id: bostaId, pricing: del.pricing });
    const walletFee = parseFloat(del?.wallet?.cashCycle?.bosta_fees);
    const cashCycleClosed = !isNaN(walletFee) && walletFee > 0;
    // The month Bosta assigns the shipment to is its cash-cycle (settlement)
    // date — weeks after delivery. Capture it so the financials can bucket by
    // the same date Bosta does. Fields vary; fall back to null (caller uses now()).
    const cc = del?.wallet?.cashCycle || {};
    const cashCycleDate = cc.date || cc.settlementDate || cc.updatedAt || cc.createdAt || del?.updatedAt || null;
    return { fee: pickFee(del), cashCycleClosed, cashCycleDate };
  } catch { return { fee: null, cashCycleClosed: false, cashCycleDate: null }; }
}

async function sbGet(path) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) { console.error('sbGet failed', path, JSON.stringify(data)); throw new Error(data?.message || 'DB read failed'); }
  return Array.isArray(data) ? data : [];
}
// Timestamp columns must be ISO strings. Bosta sometimes gives dates as
// JS-style text ("Sat Oct 24 2026 22:40:00 GMT+0000 (Coordinated Universal
// Time)") that Postgres rejects — and one bad field made the WHOLE update
// fail, so orders stayed "In Transit" though Bosta said Delivered.
const TS_FIELDS = ['delivered_at', 'settled_at'];
function normalizeTimestamps(body) {
  const out = { ...body };
  for (const k of TS_FIELDS) {
    if (!(k in out) || out[k] == null) continue;
    const t = new Date(out[k]);
    if (isNaN(t.getTime())) delete out[k];
    else out[k] = t.toISOString();
  }
  return out;
}
async function sbPatch(id, body) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(normalizeTimestamps(body)),
  });
  if (!r.ok) {
    const txt = await r.clone().text().catch(() => '');
    console.warn('sbPatch failed', id, r.status, txt.slice(0, 300));
  }
  return r;
}

// Audit every Delivered/Returned order and flag rows where our stored
// `total` doesn't match what Bosta's records say. Bosta's authoritative
// number is `cod_collectedAmount` (what the courier actually took from the
// customer, present once cash cycle closes) falling back to `cod` (what
// we set when creating the shipment; matches the pre-delivery expectation).
// A mismatch means someone edited the amount in the Bosta app after
// creation, or the customer paid a different amount — both are worth
// eyeballing before profit numbers are trusted.
async function runCollectionAudit() {
  const orders = await sbGet('orders?select=id,code,status,total,ship_code,bosta_id,customer_name,city,cash_cycle_closed&limit=5000');
  const targets = orders.filter(o => o.status === 'Delivered' || o.status === 'Returned');
  // Grab everything Bosta returns in one paginated sweep so we can match by
  // trackingNumber / _id in memory. Any target not in that sweep gets an
  // individual detail fetch.
  const deliveries = await fetchAllDeliveries();
  const byId = {}, byTrack = {};
  for (const d of deliveries) {
    if (d._id) byId[d._id] = d;
    if (d.trackingNumber) byTrack[d.trackingNumber] = d;
  }
  const mismatches = [];
  const unresolved = [];
  let checked = 0, missing = 0;
  const asFloat = (v) => { const n = parseFloat(v); return isNaN(n) ? null : n; };

  async function fetchDetail(bostaId) {
    if (!bostaId) return null;
    try {
      const r = await fetch(`${BOSTA_BASE_URL}/deliveries/business/${encodeURIComponent(bostaId)}`, {
        headers: { Authorization: BOSTA_API_KEY },
      });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      return j?.data || j || null;
    } catch { return null; }
  }

  for (const o of targets) {
    checked++;
    const dLite = (o.bosta_id && byId[o.bosta_id]) || (o.ship_code && byTrack[o.ship_code]) || null;
    // Always fetch detail — the search-endpoint lite object doesn't carry
    // cod_collectedAmount reliably. Cheap enough at this scale (a few
    // hundred detail calls at ~30ms each ≈ ~10-15s total).
    const bostaId = o.bosta_id || dLite?._id;
    if (!bostaId) { missing++; unresolved.push({ code: o.code, why: 'no bosta_id and ship_code not in search' }); continue; }
    const detail = await fetchDetail(bostaId);
    if (!detail) { missing++; unresolved.push({ code: o.code, why: 'detail fetch failed' }); continue; }
    const ourTotal = asFloat(o.total) ?? 0;
    const bostaCollected = asFloat(detail.cod_collectedAmount);
    const bostaCod = asFloat(detail.cod);
    // Prefer the collected amount when Bosta has recorded it; otherwise
    // the CoD we set at creation. For Returned parcels no cash changed
    // hands so we compare against cod (the ORIGINAL expected amount) —
    // this catches "the total in our DB was edited after the fact".
    const bostaValue = bostaCollected != null ? bostaCollected : bostaCod;
    const diff = bostaValue != null ? +(bostaValue - ourTotal).toFixed(2) : null;
    if (diff != null && Math.abs(diff) >= 1) {
      mismatches.push({
        code: o.code, status: o.status, customer: o.customer_name || '', city: o.city || '',
        ourTotal, bostaCollected, bostaCod, diff,
        cashCycleClosed: o.cash_cycle_closed === true,
        bostaState: detail?.state?.value || null,
      });
    }
  }
  // Sort worst first — biggest absolute diffs at the top.
  mismatches.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  return {
    ok: true,
    scanned: targets.length,
    checked,
    matched: checked - mismatches.length - missing,
    mismatchedCount: mismatches.length,
    unresolvedCount: missing,
    totalOverclaimed: +mismatches.reduce((s, m) => s + (m.diff < 0 ? -m.diff : 0), 0).toFixed(2),
    totalUndercollected: +mismatches.reduce((s, m) => s + (m.diff > 0 ? m.diff : 0), 0).toFixed(2),
    mismatches,
    unresolved,
  };
}

// Compose today's roll-up from the same Supabase snapshot the sync uses and
// send it to Telegram. Cairo day = UTC day + 2..3h depending on DST; matching
// on `created_at::date` in UTC is close enough for a summary that fires in
// the evening. Returned separately so ?action=daily-summary can call it
// without running the whole sync.
async function sendDailySummaryFromDb() {
  const orders = await sbGet('orders?select=id,status,total,created_at,cash_cycle_closed&limit=5000');
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const isToday = (iso) => !!iso && iso >= startOfDay;
  // Counts: new orders TODAY, all-time in-transit right now, orders placed
  // today that already delivered / returned + their revenue, and open
  // (still-estimated) cash cycles across the whole book.
  let newToday = 0, delivered = 0, returned = 0, inTransit = 0, cashCycleOpen = 0, revenue = 0;
  for (const o of orders) {
    if (isToday(o.created_at)) newToday++;
    const s = o.status;
    if (s === 'Delivered' && isToday(o.created_at)) { delivered++; revenue += parseFloat(o.total || 0); }
    if (s === 'Returned' && isToday(o.created_at)) returned++;
    if (s === 'In Transit' || s === 'Heading to Customer' || s === 'Processing') inTransit++;
    // Cash cycle is a per-order finalisation flag with no timestamp column;
    // we can only report the current open count, not "closed today".
    if ((s === 'Delivered' || s === 'Returned') && o.cash_cycle_closed !== true) cashCycleOpen++;
  }
  const dateLabel = now.toISOString().slice(0, 10);
  return tgSendDailySummary({ newToday, delivered, returned, inTransit, cashCycleOpen, revenue, dateLabel });
}

// Aramex tracking pass. For every open Aramex order (has a tracking number,
// not Cancelled / closed), read the tracking history and apply the latest
// update: status, delivered_at from Aramex's own timestamp, the last update
// text (courier_status), and a "needs call" flag when Aramex reports a
// problem. Telegram gets each status change.
// Bosta "consignee ranking": the customer's delivery success rate across all
// Bosta merchants, looked up by phone (the same call Bosta's create-order page
// makes). Saved on the order (bosta_ranking) so the dashboard can show it
// without exposing anything publicly. Uses the server's BOSTA_API_KEY.
function egPhoneIntl(phone) {
  const d = String(phone || '').replace(/[٠-٩]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x0660 + 48)).replace(/\D/g, '');
  const local = d.startsWith('20') && d.length === 12 ? d.slice(2) : d.startsWith('0') ? d.slice(1) : d;
  return /^1\d{9}$/.test(local) ? '+20' + local : null;
}
async function bostaRanking(phone) {
  const intl = egPhoneIntl(phone);
  if (!intl) return { error: 'bad phone' };
  const url = `${BOSTA_BASE_URL}/consignee/ranking?phone=${encodeURIComponent(intl)}&includeRejectedDeliveries=true`;
  const r = await fetch(url, { headers: { Authorization: BOSTA_API_KEY, Accept: 'application/json' } });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d || d.success === false) return { error: (d && (d.message || d.error)) || `HTTP ${r.status}`, httpStatus: r.status };
  return { data: d.data ?? null };
}
async function fillBostaRankings(limit = 15) {
  // Off until Bosta lets our API key call /consignee/ranking (it currently
  // answers "Invalid authorization token or API key" — dashboard logins only).
  // Turn on with the Vercel env var BOSTA_RANKING=1 once Bosta enables it.
  if (process.env.BOSTA_RANKING !== '1') return { skipped: 'BOSTA_RANKING off' };
  if (!BOSTA_API_KEY) return { skipped: 'no BOSTA_API_KEY' };
  const since = new Date(Date.now() - 21 * 86400000).toISOString();
  const rows = await sbGet(`orders?select=id,code,phone&bosta_ranking_at=is.null&status=neq.Cancelled&created_at=gte.${since}&order=created_at.desc&limit=${limit}`);
  const out = { checked: 0, ok: 0, errors: [] };
  for (const o of rows) {
    out.checked++;
    let res;
    try { res = await bostaRanking(o.phone); } catch (e) { res = { error: e.message }; }
    if (res.error) out.errors.push(`${o.code}: ${res.error}`); else out.ok++;
    await sbPatch(o.id, { bosta_ranking: res, bosta_ranking_at: new Date().toISOString() });
    // Stop early if the key isn't allowed: don't stamp every order with the same error.
    if (res.httpStatus === 401 || res.httpStatus === 403) break;
  }
  return out;
}

async function runAramexSync() {
  if (!aramexConfigured()) return { skipped: 'Aramex settings missing' };
  const orders = await sbGet("orders?select=id,code,status,phone,customer_name,city,total,ship_code,delivered_at,courier_status,needs_call,warehouse_confirmed,shipping_label_url&courier=eq.aramex&ship_code=not.is.null&status=not.in.(Cancelled)&limit=1000");
  const open = orders.filter(o => o.ship_code && !(o.status === 'Returned' && o.warehouse_confirmed) && !(o.status === 'Delivered' && o.delivered_at && Date.now() - Date.parse(o.delivered_at) > 3 * 86400000));
  const out = { checked: open.length, updated: 0, changes: [], errors: [], labels: 0 };
  // Fill in a missing label link (e.g. when saving it failed at creation).
  for (const o of open.filter(x => !x.shipping_label_url && x.status === 'Processing').slice(0, 20)) {
    try {
      const l = await aramexLabel(o.ship_code);
      if (l.ok && (await sbPatch(o.id, { shipping_label_url: l.url })).ok) { out.labels++; out.labelTemplate = l.reportId; if (l.errors.length) out.labelNotes = l.errors; }
      else if (l.errors.length) out.errors.push(`label ${o.code}: ${l.errors.map(e => e.code + ' ' + e.message).join('; ')}`);
    } catch (e) { out.errors.push(`label ${o.code}: ${e.message}`); }
  }
  for (let i = 0; i < open.length; i += 50) {
    const batch = open.slice(i, i + 50);
    let tr;
    try { tr = await aramexTrack(batch.map(o => o.ship_code)); }
    catch (e) { out.errors.push(e.message); continue; }
    if (tr.errors.length) out.errors.push(...tr.errors.map(e => `${e.code} ${e.message}`));
    for (const o of batch) {
      const hist = tr.results.get(String(o.ship_code)) || [];
      if (!hist.length) continue;
      const last = hist[hist.length - 1];
      const derived = aramexStatusFromHistory(hist);
      const mapped = derived ? derived.status : null;
      const patch = {};
      const statusText = [last.description, last.location].filter(Boolean).join(' — ').slice(0, 300);
      if (statusText && statusText !== o.courier_status) { patch.courier_status = statusText; patch.courier_status_at = last.at || new Date().toISOString(); }
      if (mapped && mapped !== o.status && !o.warehouse_confirmed) {
        patch.status = mapped;
        if (mapped === 'Delivered' && !o.delivered_at) patch.delivered_at = (derived.event && derived.event.at) || last.at || new Date().toISOString();
        if (mapped === 'Delivered' && o.needs_call) patch.needs_call = false;
        if (mapped === 'Awaiting Action') { patch.needs_call = true; patch.needs_call_reason = ('أرامكس: ' + (last.description || last.problem || 'مشكلة في التوصيل')).slice(0, 200); }
      }
      if (!Object.keys(patch).length) continue;
      const r = await sbPatch(o.id, patch);
      if (r.ok) {
        out.updated++;
        out.changes.push({ code: o.code, from: o.status, to: patch.status || o.status, update: statusText });
        if (patch.status) {
          // Latest Aramex message (+ its comment and time) for Awaiting Action.
          const when = last.at ? new Date(last.at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
          const note = ['أرامكس: ' + (statusText || last.problem || 'مشكلة في التوصيل'), last.comments, when].filter(Boolean).join(' · ');
          try { await tgNotifyStatusChange(o, o.status, patch.status, note); } catch (_) {}
        }
      }
    }
  }
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return res.status(500).json({ error: 'Server not configured' });
  }

  // ?action=daily-summary short-circuits the sync — just compose today's
  // rollup from Supabase and telegram it. Called from the evening cron.
  const action = (req.query?.action || '').toString();
  if (action === 'daily-summary') {
    try {
      const r = await sendDailySummaryFromDb();
      return res.status(200).json({ ok: true, telegram: r });
    } catch (e) {
      console.error('daily-summary error', e.message);
      return res.status(500).json({ error: e.message });
    }
  }
  // ?action=collection-audit — reconciles our stored `total` against what
  // Bosta actually collected / expected for every Delivered/Returned order.
  // Slow-ish (does a detail fetch per target) so it's on-demand only.
  // ?action=aramex-check[&env=test] — read-only connection test for the
  // Aramex account (or Aramex's sandbox with env=test): lists Egypt's cities,
  // creates nothing. Reports which live settings exist (true/false only,
  // never their values) and Aramex's own error messages.
  // ?action=aramex-track&awb=<number> — read-only: the Aramex tracking history
  // of ONE of our own shipments (must exist in orders) and the status the sync
  // derives from it. Same information as Aramex's public tracking page.
  // ?action=bosta-low-alert — called by a database trigger when an order's
  // Bosta check is saved as LOW. The body is only a hint: the order is re-read
  // from the database and alerted at most once (bosta_low_alerted_at), so a
  // forged call can't send a false alert or repeat one.
  if (action === 'bosta-low-alert') {
    const id = String((req.body && (req.body.record?.id || req.body.id)) || req.query?.id || '').slice(0, 64);
    if (!id) return res.status(400).json({ error: 'id required' });
    const rows = await sbGet(`orders?id=eq.${encodeURIComponent(id)}&select=id,code,customer_name,phone,city,total,status,bosta_ranking,bosta_low_alerted_at&limit=1`);
    const o = rows[0];
    if (!o) return res.status(404).json({ error: 'not found' });
    if (!o.bosta_ranking || o.bosta_ranking.level !== 'low') return res.status(200).json({ ok: true, skipped: 'not low' });
    if (o.bosta_low_alerted_at) return res.status(200).json({ ok: true, skipped: 'already alerted' });
    // Claim first (only one caller wins), then send.
    const claim = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(id)}&bosta_low_alerted_at=is.null`, {
      method: 'PATCH',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ bosta_low_alerted_at: new Date().toISOString() }),
    });
    const claimed = await claim.json().catch(() => []);
    if (!Array.isArray(claimed) || !claimed.length) return res.status(200).json({ ok: true, skipped: 'already alerted' });
    const tg = await tgNotifyBostaLow(o).catch(e => ({ ok: false, error: e.message }));
    return res.status(200).json({ ok: true, alerted: o.code, telegram: !!(tg && tg.ok) });
  }
  if (action === 'aramex-track') {
    const awb = String(req.query?.awb || '').replace(/\D/g, '').slice(0, 20);
    if (!awb) return res.status(400).json({ error: 'awb required' });
    const own = await sbGet(`orders?select=code,status&ship_code=eq.${awb}&limit=1`);
    if (!own.length) return res.status(404).json({ error: 'not one of our shipments' });
    try {
      const tr = await aramexTrack([awb]);
      const hist = tr.results.get(awb) || [];
      const derived = aramexStatusFromHistory(hist);
      return res.status(200).json({ awb, ourStatus: own[0].status, derivedStatus: derived && derived.status,
        events: hist.map(u => ({ at: u.at, code: u.code, description: u.description, location: u.location, problem: u.problem, perEventStatus: aramexStatusOf(u) })),
        errors: tr.errors });
    } catch (e) { return res.status(502).json({ error: e.message }); }
  }
  if (action === 'aramex-check') {
    const mode = req.query?.env === 'test' ? 'test' : 'live';
    const envPresent = aramexEnvStatus();
    if (!aramexConfigured(mode)) return res.status(200).json({ ok: false, mode, reason: 'missing settings', envPresent });
    // Test mode: try Aramex's known sandbox hosts in turn (dev, then sbx).
    if (mode === 'test' && !process.env.ARAMEX_TEST_BASE_URL) {
      const tried = [];
      for (const host of ['https://ws.dev.aramex.net/ShippingAPI.V2', 'https://ws.sbx.aramex.net/ShippingAPI.V2']) {
        process.env.ARAMEX_TEST_BASE_URL = host;
        try {
          const r = await aramexCall('Location', 'FetchCities', { CountryCode: 'EG', State: null, NameStartsWith: null }, mode);
          const cities = Array.isArray(r.data && r.data.Cities) ? r.data.Cities : [];
          tried.push({ host, httpStatus: r.httpStatus, hasErrors: r.data ? r.data.HasErrors : null, notifications: aramexErrors(r.data), cityCount: cities.length, nonJson: r.raw });
          if (r.data && r.data.HasErrors === false) {
            return res.status(200).json({ ok: true, mode, server: host, cityCount: cities.length, cities: req.query?.all === '1' ? cities : cities.slice(0, 25), tried });
          }
        } catch (e) {
          tried.push({ host, error: e.message, cause: e.cause ? String(e.cause.code || e.cause.message || e.cause) : null });
        } finally {
          delete process.env.ARAMEX_TEST_BASE_URL;
        }
      }
      return res.status(200).json({ ok: false, mode, tried });
    }
    try {
      const r = await aramexCall('Location', 'FetchCities', { CountryCode: 'EG', State: null, NameStartsWith: null }, mode);
      const cities = Array.isArray(r.data && r.data.Cities) ? r.data.Cities : [];
      return res.status(200).json({
        ok: r.httpStatus === 200 && r.data && r.data.HasErrors === false,
        mode, httpStatus: r.httpStatus, server: aramexBaseUrl(mode), envPresent,
        loginShape: mode === 'live' ? aramexLoginShape() : undefined,
        hasErrors: r.data ? r.data.HasErrors : null,
        notifications: aramexErrors(r.data),
        cityCount: cities.length, cities: req.query?.all === '1' ? cities : cities.slice(0, 25),
        nonJson: r.raw,
      });
    } catch (e) {
      return res.status(200).json({ ok: false, mode, reason: 'request failed', error: e.message, envPresent });
    }
  }
  if (action === 'collection-audit') {
    try { return res.status(200).json(await runCollectionAudit()); }
    catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // ?action=push-updates — for every order still in Processing that we
  // sent to Bosta, compare a snapshot of {cod, allow_open, phone, address}
  // against the copy we last pushed. If anything changed since then, PATCH
  // Bosta with the updated fields and save the new snapshot. Called every
  // minute from the admin dashboard silent-sync loop.
  //
  // First-time behaviour: if bosta_synced_snapshot IS NULL we seed it with
  // the current values WITHOUT pushing — assumes existing orders are
  // already in sync with Bosta (they were created via /api/bosta), so we
  // only start pushing on genuine drift after the initial seed.
  if (action === 'push-updates') {
    if (!BOSTA_API_KEY) return res.status(500).json({ error: 'BOSTA_API_KEY not set' });
    try {
      // Cap tight so a single run stays well inside Vercel's 10 s
      // function timeout even when many orders need seeding on the very
      // first invocation. Anything unprocessed rolls to the next tick
      // (client runs this every 5 min). Order-by created_at.desc so the
      // freshest / most likely to have drift are checked first.
      const orders = await sbGet('orders?select=id,code,total,allow_open,phone,second_phone,address,city,bosta_id,bosta_synced_snapshot&status=eq.Processing&bosta_id=not.is.null&order=created_at.desc&limit=30');
      const normPhone = (p) => {
        let s = String(p || '').trim().replace(/[\s()-]/g, '');
        if (!s) return '';
        if (s.startsWith('+')) return s;
        if (s.startsWith('00')) return '+' + s.slice(2);
        if (s.startsWith('0'))  return '+20' + s.slice(1);
        if (s.startsWith('20')) return '+' + s;
        return '+20' + s;
      };
      const results = { checked: 0, pushed: 0, unchanged: 0, seeded: 0, errors: [], changes: [] };
      for (const o of (orders || [])) {
        results.checked++;
        const secondPhoneNorm = o.second_phone ? normPhone(o.second_phone) : '';
        const current = {
          cod:        Math.round((Number(o.total) || 0) * 100) / 100,
          allow_open: !!o.allow_open,
          phone:      normPhone(o.phone),
          // Drop second_phone when it ends up identical to the main phone —
          // Bosta rejects duplicates and the data is noise.
          second_phone: (secondPhoneNorm && secondPhoneNorm !== normPhone(o.phone)) ? secondPhoneNorm : '',
          address:    String(o.address || '').trim(),
        };
        const last = (o.bosta_synced_snapshot && typeof o.bosta_synced_snapshot === 'object')
          ? o.bosta_synced_snapshot : null;
        // First encounter — seed the snapshot silently, no Bosta push.
        if (!last) {
          const sr = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(o.id)}`, {
            method: 'PATCH',
            headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ bosta_synced_snapshot: current }),
          });
          if (sr.ok) results.seeded++;
          else results.errors.push({ code: o.code, why: 'seed failed', detail: (await sr.text()).slice(0, 120) });
          continue;
        }
        // Diff — only fields that actually changed.
        const changed = {};
        for (const k of ['cod', 'allow_open', 'phone', 'second_phone', 'address']) {
          if (String(current[k]) !== String(last[k] ?? '')) changed[k] = current[k];
        }
        if (!Object.keys(changed).length) { results.unchanged++; continue; }
        // Build the partial Bosta payload for just the changed fields.
        const payload = {};
        if ('cod' in changed) payload.cod = current.cod;
        if ('allow_open' in changed) payload.allowToOpenPackage = current.allow_open;
        if ('phone' in changed || 'second_phone' in changed) {
          // Bosta's PUT merges receiver, but sending both keeps us consistent
          // when either side drifted — and we always drop the second_phone key
          // from the payload if it's empty so Bosta clears any previously-set
          // secondary number instead of keeping stale data.
          payload.receiver = { phone: current.phone };
          if (current.second_phone) payload.receiver.secondPhone = current.second_phone;
        }
        if ('address' in changed) payload.dropOffAddress = { firstLine: current.address, secondLine: current.address };
        try {
          const br = await fetch(`${BOSTA_BASE_URL}/deliveries/${encodeURIComponent(o.bosta_id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': BOSTA_API_KEY },
            body: JSON.stringify(payload),
          });
          const bodyTxt = await br.text().catch(() => '');
          if (!br.ok) {
            results.errors.push({ code: o.code, status: br.status, err: bodyTxt.slice(0, 200), changed });
            continue;
          }
          // Save the pushed snapshot so we don't push it again until the
          // next real change.
          await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(o.id)}`, {
            method: 'PATCH',
            headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ bosta_synced_snapshot: current }),
          });
          results.pushed++;
          results.changes.push({ code: o.code, changed });
          console.log('push-updates', o.code, JSON.stringify(changed));
        } catch (e) {
          results.errors.push({ code: o.code, err: e.message, changed });
        }
      }
      return res.status(200).json({ ok: true, ...results });
    } catch (e) {
      console.error('push-updates', e.message);
      return res.status(500).json({ error: e.message });
    }
  }

  // Helper: look up an account row by (username, pin) — each packaging
  // person has their own credentials, no shared PINs. `wantRole` filters
  // by role ('picker' or 'admin'). Also touches last_login_at on success.
  // Falls back to PIN-only lookup when username is omitted so the admin
  // dashboard's admin-PIN prompt (which never took a username) still works.
  async function findAccountByPin(pin, wantRole, username) {
    if (!pin) return null;
    const filters = [`pin=eq.${encodeURIComponent(pin)}`, 'active=eq.true'];
    if (username) filters.push(`username=eq.${encodeURIComponent(username)}`);
    const url = `${SUPABASE_URL}/rest/v1/picker_accounts?${filters.join('&')}&limit=1`;
    const r = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
    if (!r.ok) return null;
    const rows = await r.json().catch(() => []);
    const row = Array.isArray(rows) && rows[0];
    if (!row) return null;
    if (wantRole && row.role !== wantRole) return null;
    // Best-effort last_login_at touch — don't block the request on this.
    fetch(`${SUPABASE_URL}/rest/v1/picker_accounts?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ last_login_at: new Date().toISOString() }),
    }).catch(() => {});
    return row;
  }

  // ?action=picker — warehouse-picker role: strictly filtered view of
  // confirmed-but-unshipped orders, with product prices hidden. PIN is
  // checked against the picker_accounts table (role='picker' and
  // active=true) so accounts can be added/rotated without a redeploy.
  // Sub-op via ?op=list|today|mark.
  if (action === 'picker') {
    const pin = (req.query?.pin || '').toString().trim();
    const username = (req.query?.username || '').toString().trim();
    const acct = await findAccountByPin(pin, 'picker', username);
    if (!acct) return res.status(401).json({ error: 'اسم المستخدم أو الرمز غير صحيح' });
    const op = (req.query?.op || 'list').toString();
    try {
      // Bundle-of expansion: any product on an order line whose code
      // maps to a product with a bundle_of composition gets swapped for
      // its components (with qty multiplied by the ordered qty). The
      // picker sees the individual items to grab from the warehouse
      // rather than the bundle name. Bundle products fetched once per
      // request and cached in `bundleMap`.
      let _bundleMap = null;
      async function loadBundleMap() {
        if (_bundleMap) return _bundleMap;
        _bundleMap = new Map();
        try {
          const rows = await sbGet('products?select=code,name,bundle_of&bundle_of=not.is.null&limit=2000');
          for (const p of (rows || [])) {
            if (Array.isArray(p.bundle_of) && p.bundle_of.length && p.code) {
              _bundleMap.set(String(p.code).toUpperCase(), {
                name: p.name || '',
                components: p.bundle_of.map(c => ({ code: String(c.code || '').toUpperCase(), qty: parseInt(c.qty) || 1 })),
              });
            }
          }
        } catch { /* fall through — orders render un-expanded on error */ }
        return _bundleMap;
      }
      // Given a raw products array from an order, return the picker-view
      // version: bundles replaced by their components (with a small
      // "من طقم X" label on each component line so it's obvious where
      // they came from). Non-bundle lines pass through unchanged.
      async function expandBundles(lines) {
        if (!Array.isArray(lines) || !lines.length) return [];
        const map = await loadBundleMap();
        const out = [];
        for (const p of lines) {
          const code = String(p.code || '').toUpperCase();
          const orderQty = parseInt(p.qty || 1) || 1;
          const b = code && map.get(code);
          if (!b) { out.push({ code: p.code || '', name: p.name || '', qty: orderQty }); continue; }
          // Look up each component's real name from cache.products via a
          // lightweight query. Only fetched on demand.
          for (const c of b.components) {
            const compName = await lookupProductName(c.code);
            out.push({
              code: c.code,
              name: (compName || c.code) + ` — من طقم "${b.name}"`,
              qty: orderQty * c.qty,
            });
          }
        }
        return out;
      }
      const _nameCache = new Map();
      async function lookupProductName(code) {
        const key = String(code || '').toUpperCase(); if (!key) return '';
        if (_nameCache.has(key)) return _nameCache.get(key);
        try {
          const rows = await sbGet(`products?select=name&code=eq.${encodeURIComponent(code)}&limit=1`);
          const n = (rows && rows[0] && rows[0].name) || '';
          _nameCache.set(key, n); return n;
        } catch { _nameCache.set(key, ''); return ''; }
      }

      // Sanitise a raw order row into the picker-safe shape (no prices,
      // no buy costs, no shipping figures — only what he needs to pack).
      const strip = (o) => ({
        id: o.id,
        code: o.code,
        customer_name: o.customer_name,
        phone: o.phone,
        city: o.city,
        address: o.address,
        allow_open: !!o.allow_open,
        notes: o.notes || '',
        total: parseFloat(o.total || 0),
        prepaid: parseFloat(o.prepaid_amount || 0),   // deposit already paid (Vodafone Cash / InstaPay)
        ship_code: o.ship_code || '',   // tracking number (label / courier link)
        courier: o.courier || '',
        label_url: o.shipping_label_url || '',
        created_at: o.created_at,
        prepared_at: o.picker_prepared_at || null,
        // Each product line keeps name / code / qty ONLY — no price / buy_price.
        products: Array.isArray(o.products) ? o.products.map(p => ({
          code: p.code || '', name: p.name || '', qty: parseInt(p.qty || 1) || 1,
        })) : [],
      });
      // Expand bundle products in every stripped order's product list so
      // the picker sees the individual items. Runs after strip() so the
      // rest of the shape (customer, phone, total etc.) is untouched.
      async function expandAll(orders) {
        for (const o of orders) o.products = await expandBundles(o.products);
        return orders;
      }
      if (op === 'list' || op === 'today') {
        // Preparing queue — sent by admin, not yet marked prepared, AND
        // Bosta hasn't picked it up (still 'Processing'). Once the picker
        // taps "تم التجهيز" the row moves to the 'ready' queue (below).
        // Once Bosta actually picks the parcel up (status leaves
        // 'Processing') it drops off both queues automatically.
        const rows = await sbGet('orders?select=*&sent_to_picker_at=not.is.null&picker_prepared_at=is.null&status=eq.Processing&order=sent_to_picker_at.desc&limit=500');
        if (op === 'list') return res.status(200).json({ ok: true, orders: await expandAll(rows.map(strip)) });
        // op === 'today' — aggregate products across every visible order
        // (all confirmed & not prepared, not "today" strictly; that's the
        // useful set for the picker to grab from the warehouse in one pass).
        const bag = new Map();
        for (const o of rows) {
          // Expand any bundle before aggregating so the "today's picking
          // list" totals individual components across all queued orders.
          const expanded = await expandBundles(Array.isArray(o.products) ? o.products : []);
          for (const p of expanded) {
            const key = p.code || p.name || '';
            if (!key) continue;
            const cur = bag.get(key) || { code: p.code || '', name: p.name || '', qty: 0, orderCodes: [] };
            cur.qty += (parseInt(p.qty || 1) || 1);
            cur.orderCodes.push(o.code);
            bag.set(key, cur);
          }
        }
        const items = [...bag.values()].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        return res.status(200).json({ ok: true, orderCount: rows.length, items });
      }
      if (op === 'stats') {
        // How many orders this picker (any picker, in aggregate) prepared
        // in the current calendar month — first minute of day 1 to the
        // end of the month. Used for the small counter chip in the header
        // so the ops manager can see his monthly output at a glance.
        // Uses the SERVER's clock; if the picker's phone clock is skewed
        // that's fine, this stays consistent across devices.
        const now = new Date();
        const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
        const startNextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
        const url = `orders?select=id`
          + `&picker_prepared_at=gte.${encodeURIComponent(startOfMonth.toISOString())}`
          + `&picker_prepared_at=lt.${encodeURIComponent(startNextMonth.toISOString())}`
          + `&limit=5000`;
        const rows = await sbGet(url);
        return res.status(200).json({
          ok: true,
          preparedThisMonth: Array.isArray(rows) ? rows.length : 0,
          monthStart: startOfMonth.toISOString(),
          monthLabel: `${String(now.getUTCMonth() + 1).padStart(2, '0')}/${now.getUTCFullYear()}`,
        });
      }
      if (op === 'cancelled') {
        // Orders the customer cancelled AFTER they were prepared, that no one
        // at the prep center has acknowledged yet — the page shows a blocking
        // popup for each until someone taps "got it".
        const rows = await sbGet('orders?select=*&status=eq.Cancelled&post_prep_cancel_at=not.is.null&post_prep_cancel_ack_at=is.null&order=post_prep_cancel_at.asc&limit=50');
        return res.status(200).json({ ok: true, orders: await expandAll(rows.map(o => ({ ...strip(o), cancelled_at: o.post_prep_cancel_at }))) });
      }
      if (op === 'ackcancel') {
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });
        const r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&post_prep_cancel_at=not.is.null`, {
          method: 'PATCH',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ post_prep_cancel_ack_at: new Date().toISOString() }),
        });
        if (!r.ok) return res.status(502).json({ error: 'DB write failed', detail: await r.text() });
        return res.status(200).json({ ok: true });
      }
      if (op === 'ready') {
        // Ready-for-Bosta-pickup queue — the admin must STILL have this
        // order flagged as sent, it must be marked prepared, and Bosta
        // hasn't picked it up yet (status='Processing'). If the admin
        // un-sends an already-prepared order, it drops off this queue
        // (matches the "cancel send" mental model on the admin side).
        const rows = await sbGet('orders?select=*&sent_to_picker_at=not.is.null&picker_prepared_at=not.is.null&status=eq.Processing&order=picker_prepared_at.desc&limit=500');
        return res.status(200).json({ ok: true, orders: await expandAll(rows.map(strip)) });
      }
      // Diagnostic — /api/sync-status?action=picker&op=returning&debug=1
      // returns the raw row count and the exact URL(s) hit so we can see
      // WHY the tab is empty without needing DB access.
      const debug = (req.query?.debug || '') === '1';
      if (op === 'returning') {
        // Parcels heading back to us — customer refused / uncollectable.
        // Semantically "returning" = "coming back and NOT yet confirmed in
        // our warehouse", regardless of whether Bosta still shows the leg
        // as in progress ('On its way to me') or has already finalised it
        // ('Returned'). Bosta flips some parcels straight to Returned
        // (state code 46) as soon as the RTS is issued — before the goods
        // physically arrive here — so filtering only on 'On its way to me'
        // hid those from the picker. Widening to include Returned-but-
        // not-yet-warehouse_confirmed makes every incoming return appear.
        // The row drops off the moment the ops manager taps
        // "تم الاستلام في المخزن" (which flips warehouse_confirmed=true).
        //
        // PostgREST notes:
        //  • Using in.() with values that contain spaces silently matches
        //    nothing unless every value is double-quoted, so we go through
        //    a nested or=() for the status list instead.
        //  • Two or=() at the top level are not reliably AND'd in every
        //    PostgREST version — the second one can be dropped. So we
        //    express the warehouse_confirmed condition as a plain filter
        //    warehouse_confirmed=not.is.true, which is null-safe:
        //      • warehouse_confirmed=true  → row skipped
        //      • warehouse_confirmed=false → row kept
        //      • warehouse_confirmed IS NULL → row kept
        //    That leaves exactly one or=() and one plain filter, which is
        //    the least-magic query PostgREST can accept.
        const q1 = 'orders?select=*'
          + '&or=(status.eq.On%20its%20way%20to%20me,status.eq.Returned)'
          + '&warehouse_confirmed=not.is.true'
          // orders table has no updated_at column — ordering by it made
          // PostgREST reject the whole query and the picker got zero rows.
          + '&order=created_at.desc&limit=500';
        let rows = await sbGet(q1);

        // Diagnostic breadcrumbs so we can see why the returning tab may be
        // empty. Also runs a fallback query that filters on status only —
        // if q1 returns 0 rows but the fallback returns something, the
        // warehouse_confirmed filter is what's dropping them.
        let debugInfo = null;
        if (debug || !rows.length) {
          const q2 = 'orders?select=code,status,warehouse_confirmed,ship_code'
            + '&or=(status.eq.On%20its%20way%20to%20me,status.eq.Returned)'
            + '&limit=50';
          let fallback = [];
          try { fallback = await sbGet(q2); } catch(_) {}
          debugInfo = {
            query_url: q1,
            query_rowCount: rows.length,
            fallback_url: q2,
            fallback_rowCount: fallback.length,
            fallback_sample: fallback.slice(0, 10).map(r => ({
              code: r.code, status: r.status,
              warehouse_confirmed: r.warehouse_confirmed,
              ship_code: r.ship_code,
            })),
          };
          console.log('[returning] debug', JSON.stringify(debugInfo));
        }
        const out = { ok: true, orders: await expandAll(rows.map(strip)) };
        if (debug) out.debug = debugInfo;
        return res.status(200).json(out);
      }
      if (op === 'receive-back') {
        // Ops manager confirms the returning parcel is physically back in
        // the warehouse. This is now the ONLY path that flips
        // warehouse_confirmed=true — the admin dashboard's "Confirm
        // Received in Warehouse" button was removed, so this handler must
        // do everything that used to happen there:
        //   1) Restore each line's qty back to the product row.
        //   2) Set status='Returned' + warehouse_confirmed=true on the order.
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });

        // Fetch the order so we know which products / quantities to restore.
        const ordRow = await sbGet(`orders?select=id,products,warehouse_confirmed&id=eq.${encodeURIComponent(orderId)}&limit=1`);
        const order = ordRow && ordRow[0];
        if (!order) return res.status(404).json({ error: 'Order not found' });

        // Idempotent guard: if it's already confirmed, don't restock again.
        if (!order.warehouse_confirmed) {
          for (const p of (order.products || [])) {
            const code = (p?.code || '').toString().trim();
            const addQty = parseInt(p?.qty || 1) || 1;
            if (!code || addQty <= 0) continue;
            // Look up the product row by code so we can update its qty.
            const prRows = await sbGet(`products?select=id,qty&code=eq.${encodeURIComponent(code)}&limit=1`);
            const pr = prRows && prRows[0];
            if (!pr) continue;
            const newQty = (parseInt(pr.qty || 0) || 0) + addQty;
            await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(pr.id)}`, {
              method: 'PATCH',
              headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify({ qty: newQty }),
            });
          }
        }

        const r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify({ warehouse_confirmed: true, status: 'Returned' }),
        });
        if (!r.ok) return res.status(502).json({ error: 'DB write failed', detail: await r.text() });
        return res.status(200).json({ ok: true });
      }
      if (op === 'label') {
        // Fresh Aramex label (bolisa) link for one order, fetched when the
        // prep staff tap "print" — Aramex's label links are cached reports
        // and may expire, so the stored one is only a fallback.
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });
        const rr = await sbGet(`orders?select=id,ship_code,courier,shipping_label_url&id=eq.${encodeURIComponent(orderId)}&limit=1`);
        const o = rr && rr[0];
        if (!o || !o.ship_code) return res.status(404).json({ error: 'No shipment for this order' });
        if (o.courier !== 'aramex') return res.status(200).json({ ok: true, url: `https://business.bosta.co/orders/${encodeURIComponent(o.ship_code)}` });
        try {
          const l = await aramexLabel(o.ship_code);
          if (l.ok) {
            if (l.url !== o.shipping_label_url) await sbPatch(o.id, { shipping_label_url: l.url });
            return res.status(200).json({ ok: true, url: l.url });
          }
          if (o.shipping_label_url) return res.status(200).json({ ok: true, url: o.shipping_label_url, stale: true });
          return res.status(502).json({ error: 'Aramex: ' + l.errors.map(e => `${e.code} ${e.message}`).join('; ') });
        } catch (e) {
          if (o.shipping_label_url) return res.status(200).json({ ok: true, url: o.shipping_label_url, stale: true });
          return res.status(502).json({ error: e.message });
        }
      }
      if (op === 'invoice') {
        // Full order details for the printed invoice sheet — the ONLY
        // op that returns per-line prices to the picker page. Called on
        // demand when the picker taps "طباعة الفاتورة" for a single order.
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });
        const rr = await sbGet(`orders?select=*&id=eq.${encodeURIComponent(orderId)}&limit=1`);
        const o = rr && rr[0];
        if (!o) return res.status(404).json({ error: 'Order not found' });
        return res.status(200).json({ ok: true, order: {
          id: o.id, code: o.code,
          customer_name: o.customer_name, phone: o.phone, city: o.city, address: o.address,
          allow_open: !!o.allow_open, notes: o.notes || '',
          ship_code: o.ship_code || '', bosta_id: o.bosta_id || '',
          total: parseFloat(o.total || 0),
          est_shipping: parseFloat(o.est_shipping || 0),
          created_at: o.created_at,
          products: Array.isArray(o.products) ? o.products.map(p => ({
            code: p.code || '', name: p.name || '',
            qty: parseInt(p.qty || 1) || 1,
            price: parseFloat(p.price || 0),
          })) : [],
        } });
      }
      if (op === 'mark') {
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });
        // Stamp both the when (picker_prepared_at) and the who
        // (picker_prepared_by) so payroll can attribute each packaged
        // order back to the picker who confirmed it. If the DB doesn't
        // have the column yet, retry without it so the mark still saves.
        const patch = { picker_prepared_at: new Date().toISOString(), picker_prepared_by: acct.username };
        let r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify(patch),
        });
        if (!r.ok) {
          const txt = await r.text().catch(() => '');
          if (/picker_prepared_by/i.test(txt) && /column/i.test(txt)) {
            const { picker_prepared_by: _drop, ...fallback } = patch;
            r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
              method: 'PATCH',
              headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify(fallback),
            });
            if (!r.ok) return res.status(502).json({ error: 'DB write failed', detail: await r.text() });
          } else {
            return res.status(502).json({ error: 'DB write failed', detail: txt });
          }
        }
        return res.status(200).json({ ok: true });
      }
      if (op === 'unmark') {
        // Undo: clear both the timestamp and the attribution. If the
        // column doesn't exist yet the retry drops it from the patch.
        const orderId = (req.query?.orderId || '').toString();
        if (!/^[A-Za-z0-9_-]+$/.test(orderId)) return res.status(400).json({ error: 'Bad orderId' });
        const patch = { picker_prepared_at: null, picker_prepared_by: null };
        let r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
          method: 'PATCH',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
          body: JSON.stringify(patch),
        });
        if (!r.ok) {
          const txt = await r.text().catch(() => '');
          if (/picker_prepared_by/i.test(txt) && /column/i.test(txt)) {
            const { picker_prepared_by: _drop, ...fallback } = patch;
            r = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}`, {
              method: 'PATCH',
              headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
              body: JSON.stringify(fallback),
            });
            if (!r.ok) return res.status(502).json({ error: 'DB write failed', detail: await r.text() });
          } else {
            return res.status(502).json({ error: 'DB write failed', detail: txt });
          }
        }
        return res.status(200).json({ ok: true });
      }
      return res.status(400).json({ error: 'Unknown op. Use list|today|mark' });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // ?action=accounts — admin CRUD for picker_accounts rows. Only an
  // account with role='admin' can call these ops (adminPin query param).
  // ops: list | save (POST body with account fields) | delete (id) |
  //      login (verifies pin and returns the account row for the dashboard
  //             to remember which admin is logged in).
  if (action === 'accounts') {
    const op = (req.query?.op || 'list').toString();
    const adminPin = (req.query?.adminPin || req.query?.pin || '').toString().trim();
    const admin = await findAccountByPin(adminPin, 'admin');
    if (!admin) return res.status(401).json({ error: 'Wrong admin PIN' });
    try {
      if (op === 'login') {
        return res.status(200).json({ ok: true, admin: { id: admin.id, username: admin.username, label: admin.label } });
      }
      if (op === 'list') {
        const url = `${SUPABASE_URL}/rest/v1/picker_accounts?select=*&order=created_at.asc`;
        const r = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
        const rows = await r.json().catch(() => []);
        if (!r.ok) return res.status(502).json({ error: 'DB read failed', detail: rows });
        return res.status(200).json({ ok: true, accounts: rows });
      }
      if (op === 'save') {
        // Accept POST body { id?, username, pin, role, label, active }
        const body = await new Promise((resolve) => {
          if (req.body && typeof req.body === 'object') return resolve(req.body);
          let s = '';
          req.on('data', c => (s += c));
          req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch { resolve({}); } });
        });
        const username = String(body.username || '').trim();
        const pin = String(body.pin || '').trim();
        const role = ['picker', 'admin'].includes(body.role) ? body.role : 'picker';
        const label = String(body.label || '').trim() || null;
        const active = body.active !== false;
        if (!username || !pin) return res.status(400).json({ error: 'username and pin required' });
        // Prevent an admin from locking themselves out — can't demote the
        // last active admin, can't deactivate their own admin row.
        if (body.id === admin.id && (role !== 'admin' || !active)) {
          return res.status(400).json({ error: "You can't demote or deactivate your own admin account" });
        }
        const payload = { username, pin, role, label, active };
        let r;
        if (body.id) {
          r = await fetch(`${SUPABASE_URL}/rest/v1/picker_accounts?id=eq.${encodeURIComponent(body.id)}`, {
            method: 'PATCH',
            headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify(payload),
          });
        } else {
          r = await fetch(`${SUPABASE_URL}/rest/v1/picker_accounts`, {
            method: 'POST',
            headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
            body: JSON.stringify(payload),
          });
        }
        const saved = await r.json().catch(() => null);
        if (!r.ok) {
          const detail = typeof saved === 'string' ? saved : (saved?.message || 'unknown');
          if (/duplicate|unique|23505/i.test(String(detail))) return res.status(409).json({ error: 'اسم المستخدم موجود بالفعل' });
          return res.status(502).json({ error: 'DB write failed', detail });
        }
        return res.status(200).json({ ok: true, account: Array.isArray(saved) ? saved[0] : saved });
      }
      if (op === 'delete') {
        const id = (req.query?.id || '').toString();
        if (!id) return res.status(400).json({ error: 'id required' });
        if (id === admin.id) return res.status(400).json({ error: "You can't delete your own account while logged in" });
        const r = await fetch(`${SUPABASE_URL}/rest/v1/picker_accounts?id=eq.${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, Prefer: 'return=minimal' },
        });
        if (!r.ok) return res.status(502).json({ error: 'DB delete failed', detail: await r.text() });
        return res.status(200).json({ ok: true });
      }
      if (op === 'payroll') {
        // ?month=YYYY-MM — returns the total number of orders packaged in
        // the given calendar month (UTC) plus a per-picker breakdown by
        // username. For months BEFORE picker_prepared_by was introduced
        // the per-picker map will be empty / only hold the current admin
        // if an older row happened to have a value — the total is still
        // accurate because it's derived from picker_prepared_at alone.
        const monthStr = (req.query?.month || '').toString();
        const m = /^(\d{4})-(\d{2})$/.exec(monthStr);
        if (!m) return res.status(400).json({ error: 'month must be YYYY-MM' });
        const year = parseInt(m[1]);
        const monthIdx = parseInt(m[2]) - 1;
        const startOfMonth = new Date(Date.UTC(year, monthIdx, 1, 0, 0, 0));
        const startNextMonth = new Date(Date.UTC(year, monthIdx + 1, 1, 0, 0, 0));
        // Try to pull picker_prepared_by along with the row. If the
        // column doesn't exist yet, retry without it so the total still
        // comes back — the per-picker breakdown will just be empty.
        let selectCols = 'id,picker_prepared_at,picker_prepared_by';
        let url = `${SUPABASE_URL}/rest/v1/orders?select=${selectCols}`
          + `&picker_prepared_at=gte.${encodeURIComponent(startOfMonth.toISOString())}`
          + `&picker_prepared_at=lt.${encodeURIComponent(startNextMonth.toISOString())}`
          + `&limit=10000`;
        let r = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
        let rows;
        if (!r.ok) {
          const txt = await r.text().catch(() => '');
          if (/picker_prepared_by/i.test(txt) && /column/i.test(txt)) {
            selectCols = 'id,picker_prepared_at';
            url = `${SUPABASE_URL}/rest/v1/orders?select=${selectCols}`
              + `&picker_prepared_at=gte.${encodeURIComponent(startOfMonth.toISOString())}`
              + `&picker_prepared_at=lt.${encodeURIComponent(startNextMonth.toISOString())}`
              + `&limit=10000`;
            r = await fetch(url, { headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` } });
            if (!r.ok) return res.status(502).json({ error: 'DB read failed', detail: await r.text() });
            rows = await r.json().catch(() => []);
          } else {
            return res.status(502).json({ error: 'DB read failed', detail: txt });
          }
        } else {
          rows = await r.json().catch(() => []);
        }
        const byPicker = {};
        let unattributed = 0;
        for (const row of (rows || [])) {
          const who = (row.picker_prepared_by || '').toString().trim();
          if (!who) { unattributed++; continue; }
          byPicker[who] = (byPicker[who] || 0) + 1;
        }
        return res.status(200).json({
          ok: true,
          month: monthStr,
          total: Array.isArray(rows) ? rows.length : 0,
          byPicker,
          unattributed,
          columnPresent: selectCols.includes('picker_prepared_by'),
        });
      }
      return res.status(400).json({ error: 'Unknown op. Use list|save|delete|login|payroll' });
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }

  // ?summary=1 runs the normal sync AND fires the summary afterwards.
  const alsoSummary = req.query?.summary === '1' || req.query?.summary === 'true';

  // ── Aramex (the courier since Nov 2026) ─────────────────────────────
  // Track every open Aramex order and move its status. Bosta's sync below
  // only runs when BOSTA_SYNC=1 (we stopped working with Bosta).
  const aramexOut = await runAramexSync().catch(e => ({ error: e.message }));
  aramexOut.bostaRanking = await fillBostaRankings().catch(e => ({ error: e.message }));
  if (process.env.BOSTA_SYNC !== '1' || !BOSTA_API_KEY) {
    if (alsoSummary) { try { await sendDailySummaryFromDb(); aramexOut.summary = true; } catch (e) { console.warn('daily-summary failed', e.message); } }
    console.log('sync-status aramex', JSON.stringify(aramexOut).slice(0, 3000));
    return res.status(200).json({ ok: true, courier: 'aramex', aramex: aramexOut });
  }

  try {
    // Wall-clock budget — Vercel kills the function at 300s. Keep a 40s
    // headroom for DB writes + Telegram fan-out + building the response.
    // ALL loops below (main status loop + the two backfill loops) check
    // outOfBudget() and short-circuit when it fires. Declared at the top
    // of the try block so every loop can see it.
    const BUDGET_MS = 260_000;
    const startMs = Date.now();
    const outOfBudget = () => (Date.now() - startMs) > BUDGET_MS;
    // Per-run cap on the "detail re-fetch" calls fired for every
    // in-transit-looking order from the search hit. Each call is a Bosta
    // round-trip (~500ms); when the shop is busy there can be hundreds of
    // in-transit orders at once, enough to burn the whole budget just on
    // this step. Orders not re-fetched in this run get picked up by the
    // next cron.
    const DETAIL_FETCH_CAP = 120;
    const deliveries = await fetchAllDeliveries();
    const byRef = {}, byTrack = {};
    const unknownStates = new Set();
    for (const d of deliveries) {
      if (d.businessReference) byRef[d.businessReference] = d;
      if (d.trackingNumber) byTrack[d.trackingNumber] = d;
    }

    // select=* so a missing column (e.g. calc_shipping before its migration runs) never
    // breaks the whole sync. Missing fields simply read as undefined below.
    const orders = await sbGet('orders?select=*&limit=3000');
    // Once an order is Returned AND has been received back into the warehouse
    // (warehouse_confirmed=true), it's fully closed — don't let the sync
    // overwrite it with anything else. Everything else (including Cancelled)
    // is fair game so Bosta's authoritative state stays in sync.
    const changes = [];
    const feeLog = [];
    const detailFetchStats = { attempted: 0, ok: 0, failed: 0, remapped: 0, errors: [] };
    // Every status flip goes here as { order, from, to } so we can telegram
    // them all in one Promise.all after the sync finishes — spreads the
    // Telegram rate limit and keeps DB writes on the critical path.
    const statusFlips = [];
    // Also collect cash-cycle closures so we can ping "🔒 cycle closed"
    // (the confirmed-profit moment) separately from the status flip itself.
    const cashCycleFlips = [];
    // Debug trace: when ?only=<code> is passed, emit a step-by-step trace
    // for that one order (whether it was matched to a Bosta delivery,
    // what mapState returned at each step, what patch was applied, etc.)
    const onlyCode = (req.query?.only || '').toString().trim();
    let onlyTrace = null;
    // Closed orders have nothing left to sync (Cancelled; Delivered with the
    // cash cycle closed; Returned and back in the warehouse). Skipping them,
    // and handling still-moving orders FIRST, keeps a run inside Vercel's 300s
    // limit — before, every run walked ~500 orders and asked Bosta about each,
    // timed out, and never reached many in-transit orders.
    const isClosedOrder = (o) => o.status === 'Cancelled'
      || (o.status === 'Delivered' && o.cash_cycle_closed === true)
      || (o.status === 'Returned' && !!o.warehouse_confirmed);
    const isFinalStatus = (st) => st === 'Delivered' || st === 'Returned';
    const mainQueue = (orders || [])
      .filter(o => !isClosedOrder(o) || (onlyCode && o.code === onlyCode))
      .sort((a, b) => (isFinalStatus(a.status) ? 1 : 0) - (isFinalStatus(b.status) ? 1 : 0));
    // Detail calls made only to read the fee / cash cycle of a final order.
    const FEE_DETAIL_CAP = 60;
    let feeDetailCalls = 0;
    let mainBudgetAbort = false;
    let mainProcessed = 0;
    for (const o of mainQueue) {
      if (outOfBudget()) { mainBudgetAbort = true; break; }
      mainProcessed++;
      const trace = (onlyCode && o.code === onlyCode) ? (onlyTrace = { code: o.code, steps: [] }) : null;
      let d = byRef[o.id] || (o.ship_code && byTrack[o.ship_code]);
      if (trace) trace.steps.push({ step: 'match', matchedByRef: !!byRef[o.id], matchedByTrack: !!(o.ship_code && byTrack[o.ship_code]), hasD: !!d });
      if (!d) continue;
      let mapped = mapState(d);
      if (trace) trace.steps.push({ step: 'search-mapState', bostaState: d.state?.value, bostaCode: d.state?.code, mapped });

      // Whenever the search hit maps to In Transit / Processing, re-fetch
      // the detail endpoint (which has deliveryAttemptsLength and
      // cod_collectedAmount) and re-map — this is the only way to tell a
      // real in-transit trip from a return leg. Capped at DETAIL_FETCH_CAP
      // per run and short-circuited once the function budget runs out so
      // slow Bosta responses can't push us past the 300s Vercel limit.
      const isInTransitLike = mapped === 'In Transit' || mapped === 'Processing';
      const bostaIdForDetail = o.bosta_id || d._id;
      if (trace) trace.steps.push({ step: 'inTransitLike?', isInTransitLike, bostaIdForDetail });
      if (isInTransitLike && bostaIdForDetail && !outOfBudget() && detailFetchStats.attempted < DETAIL_FETCH_CAP) {
        detailFetchStats.attempted++;
        try {
          const dr = await fetch(`${BOSTA_BASE_URL}/deliveries/business/${encodeURIComponent(bostaIdForDetail)}`, {
            headers: { Authorization: BOSTA_API_KEY },
          });
          if (dr.ok) {
            detailFetchStats.ok++;
            const dj = await dr.json().catch(() => null);
            const detail = dj?.data || dj;
            if (detail) {
              const newMapped = mapState(detail);
              if (trace) trace.steps.push({ step: 'detail-mapState', detailState: detail.state?.value, detailCode: detail.state?.code, attempts: detail.deliveryAttemptsLength, cod: detail.cod, cod_collected: detail.cod_collectedAmount, prevMapped: mapped, newMapped });
              if (newMapped !== mapped) detailFetchStats.remapped++;
              d = detail; mapped = newMapped;
            }
          } else {
            detailFetchStats.failed++;
            if (detailFetchStats.errors.length < 5) detailFetchStats.errors.push({ code: o.code, status: dr.status });
          }
        } catch (e) {
          detailFetchStats.failed++;
          if (detailFetchStats.errors.length < 5) detailFetchStats.errors.push({ code: o.code, err: e.message });
        }
      }

      const patch = {};

      // 1) Auto-advance status (skip only if warehouse has already reclaimed
      //    the parcel — a full close, nothing more to sync).
      if (!o.warehouse_confirmed) {
        if (mapped && mapped !== o.status) {
          patch.status = mapped;
          // Stamp delivered_at when this sync is the one that flips the
          // order to Delivered — so the Media Buyer salary can bucket
          // sales by the day Bosta actually delivered, not the day we
          // created the order. Prefer Bosta's own delivery timestamp
          // when it's on the delivery object; fall back to server now().
          if (mapped === 'Delivered' && !o.delivered_at) {
            const bostaTs = d?.deliveredAt
              || d?.state?.updateTimestamp
              || d?.stateHistory?.find?.(s => (s?.value || '').toLowerCase().includes('deliver'))?.date
              || null;
            patch.delivered_at = bostaTs || new Date().toISOString();
          }
        }
        else if (!mapped && d.state?.value) unknownStates.add(d.state.value);
      }

      // 2) Actual shipping is only "real" once the order is Delivered or Returned
      //    (return-in-transit "On its way to me" does NOT count). We set it to the exact
      //    Bosta cost recomputed from the city + COD total — the same formula used when the
      //    order was created — so it's always correct (including free-shipping orders).
      const effStatus = patch.status || o.status;
      const isFinal = effStatus === 'Delivered' || effStatus === 'Returned';
      let feeSrc = null;
      if (isFinal) {
        // Prefer the REAL fee from Bosta's dashboard/API (wallet.cashCycle.bosta_fees,
        // then shipmentFees × 1.14); fall back to the formula only if Bosta hasn't
        // populated either yet. When Bosta gives us a real number, ALWAYS overwrite.
        // Use Bosta's internal id from the search hit if the order doesn't have one
        // stored (older orders may pre-date the bosta_id column being populated).
        const bostaId = o.bosta_id || d._id;
        if (!o.bosta_id && d._id) patch.bosta_id = d._id;
        // The cash-cycle state only exists on Bosta's detail endpoint, so ask it
        // (capped per run). Past the cap, take the fee from the search hit and
        // leave the cash-cycle flag as it is (null = unknown) — the old code
        // reported "not closed" there and kept flipping closed orders back.
        let feeInfo;
        if (feeDetailCalls < FEE_DETAIL_CAP && !outOfBudget()) {
          feeDetailCalls++;
          feeInfo = await fetchDeliveryFee(bostaId, null, feeLog);
        } else {
          feeInfo = { fee: pickFee(d), cashCycleClosed: null, cashCycleDate: null };
        }
        let cost = feeInfo.fee;
        let cashCycleClosed = feeInfo.cashCycleClosed;
        feeSrc = 'bosta';
        if (!(typeof cost === 'number' && cost > 0)) {
          cost = calcActualShipping(o.city, o.total);
          feeSrc = 'formula';
          if (cashCycleClosed !== null) cashCycleClosed = false;
        }
        const currentStored = parseFloat(o.actual_shipping || 0);
        // Bosta value: always write when it differs. Formula value: only write when we have none.
        const shouldWrite = feeSrc === 'bosta'
          ? (cost !== currentStored)
          : (currentStored <= 0 && cost > 0);
        if (shouldWrite) patch.actual_shipping = cost;
        else feeSrc = null;
        // Always keep the cash-cycle flag fresh so the dashboard badge is accurate,
        // even on runs where the fee itself didn't change.
        if (cashCycleClosed !== null && o.cash_cycle_closed !== cashCycleClosed) patch.cash_cycle_closed = cashCycleClosed;
        // Stamp the settlement date the first time we OBSERVE the cash cycle
        // close (false → true) and the order has none yet. The financials
        // bucket each month by this date, matching how Bosta reports. Prefer
        // Bosta's own cash-cycle date; fall back to now(). We only stamp on the
        // observed transition, so orders that were already closed before this
        // column existed are never retroactively moved.
        if (cashCycleClosed && o.cash_cycle_closed !== true && !o.settled_at) {
          patch.settled_at = feeInfo.cashCycleDate || new Date().toISOString();
        }
      }

      // No Bosta delivery timestamp means delivered_at fell back to "now".
      // When the cash cycle had already closed, the parcel was delivered
      // before that date — use it, so a late catch-up doesn't move the sale
      // into this month or trigger a fresh "thanks for your order" message.
      if (patch.delivered_at && patch.settled_at) {
        const del = new Date(patch.delivered_at), set = new Date(patch.settled_at);
        if (!isNaN(set.getTime()) && set < del) patch.delivered_at = set.toISOString();
      }
      if (trace) trace.steps.push({ step: 'patch', currentStatus: o.status, finalMapped: mapped, patch, warehouse_confirmed: o.warehouse_confirmed });
      if (Object.keys(patch).length) {
        const r = await sbPatch(o.id, patch);
        // If cash_cycle_closed or delivered_at columns don't exist yet
        // (migration not run), retry without them so the rest of the
        // sync still succeeds.
        if (!r.ok && ('cash_cycle_closed' in patch || 'delivered_at' in patch)) {
          const { cash_cycle_closed, delivered_at, ...rest } = patch;
          if (Object.keys(rest).length) await sbPatch(o.id, rest);
        }
        if (trace) trace.steps.push({ step: 'sbPatch', ok: r.ok, status: r.status });
        changes.push({ code: o.code, from: o.status, bostaState: d.state?.value, ...patch, feeSrc });
        if (patch.status && patch.status !== o.status) {
          statusFlips.push({ order: o, from: o.status, to: patch.status });
        }
        if (patch.cash_cycle_closed === true && o.cash_cycle_closed !== true) {
          cashCycleFlips.push(o);
        }
      } else if (trace) {
        trace.steps.push({ step: 'no-patch', reason: 'empty' });
      }
    }
    // ─── BACKFILL PASS ──────────────────────────────────────────────
    // The search endpoint's paginated fetch can miss deliveries for
    // reasons we don't control (Bosta seems to return only a subset per
    // sweep). Two categories of order fall through and need per-order
    // Bosta lookups here:
    //   A) Order has bosta_id but that _id isn't in the search results.
    //   B) Order has ship_code but that trackingNumber isn't in the
    //      search results (typically newer orders that Bosta hasn't
    //      included yet — no stored bosta_id, we have to hunt for it).
    // Category B is what caused newly-picked-up orders like ORD-3AT4Q to
    // sit stale for hours: search never returned the delivery, backfill
    // ignored it because bosta_id was missing.
    // Both categories are capped so a huge backlog resolves over
    // multiple runs without any single run timing out.
    const seenIds = new Set(deliveries.map(d => d._id).filter(Boolean));
    const seenTracks = new Set(deliveries.map(d => d.trackingNumber).filter(Boolean));
    const isTerminal = (o) => {
      if (o.status === 'Cancelled') return true;
      // Delivered + cash cycle closed = fully settled, nothing to refresh.
      if (o.status === 'Delivered' && o.cash_cycle_closed === true) return true;
      // Returned + warehouse confirmed = goods returned to supplier, fully closed.
      if (o.status === 'Returned' && o.warehouse_confirmed) return true;
      return false;
    };
    // Category A — stored bosta_id, straight detail lookup.
    // Capped at 100 per run so the sync fits inside Vercel's 300s window
    // (each call is a Bosta API round-trip; 100 × ~500ms ≈ 50s). Older
    // candidates will be picked up by subsequent cron runs.
    const backfillCandidates = (orders || []).filter(o =>
      o.bosta_id
      && !isTerminal(o)
      && !seenIds.has(o.bosta_id)
    ).slice(0, 100);
    // Category B — no bosta_id (or bosta_id already handled), have
    // ship_code, and tracking not in search results. Each lookup does up
    // to 15 search calls so this cap is tighter.
    const shipCodeCandidates = (orders || []).filter(o =>
      !!o.ship_code
      && !isTerminal(o)
      && !seenTracks.has(o.ship_code)
      && !(o.bosta_id && seenIds.has(o.bosta_id))
      && !backfillCandidates.includes(o)
    ).slice(0, 10);
    // Budget guard declared at the top of the try block — same instance,
    // kept here as a reminder that the backfill loops read it too.
    const backfillChanges = [];
    const backfillErrors = [];

    // Per-order paginated tracking search — same shape as bosta-debug's
    // findByTracking, but returns the raw delivery for further processing.
    async function findByTracking(track) {
      for (let page = 1; page <= 15; page++) {
        const rr = await fetch(`${BOSTA_BASE_URL}/deliveries/search`, {
          method: 'POST',
          headers: { Authorization: BOSTA_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 100, page, pageNumber: page }),
        });
        const dd = await rr.json().catch(() => null);
        const list = dd?.data?.deliveries || [];
        const hit = list.find(x => x.trackingNumber === track);
        if (hit) return hit;
        if (list.length < 100) break;
      }
      return null;
    }
    let backfillBudgetAbort = false;
    for (const o of backfillCandidates) {
      if (outOfBudget()) { backfillBudgetAbort = true; break; }
      try {
        const r = await fetch(`${BOSTA_BASE_URL}/deliveries/business/${encodeURIComponent(o.bosta_id)}`, {
          headers: { Authorization: BOSTA_API_KEY },
        });
        if (!r.ok) { backfillErrors.push({ code: o.code, why: `fetch ${r.status}` }); continue; }
        const d = await r.json().catch(() => null);
        const del = d?.data || d;
        if (!del) { backfillErrors.push({ code: o.code, why: 'empty response' }); continue; }
        const patch = {};
        // 1) Status — same mapping logic as the main loop.
        if (!o.warehouse_confirmed) {
          const mapped = mapState(del);
          if (mapped && mapped !== o.status) {
          patch.status = mapped;
          // Stamp delivered_at when this sync is the one that flips the
          // order to Delivered — so the Media Buyer salary can bucket
          // sales by the day Bosta actually delivered, not the day we
          // created the order. Prefer Bosta's own delivery timestamp
          // when it's on the delivery object; fall back to server now().
          if (mapped === 'Delivered' && !o.delivered_at) {
            const bostaTs = d?.deliveredAt
              || d?.state?.updateTimestamp
              || d?.stateHistory?.find?.(s => (s?.value || '').toLowerCase().includes('deliver'))?.date
              || null;
            patch.delivered_at = bostaTs || new Date().toISOString();
          }
        }
        }
        // 2) Actual shipping + cash-cycle flag (only meaningful once the
        //    order has reached a final state).
        const effStatus = patch.status || o.status;
        if (effStatus === 'Delivered' || effStatus === 'Returned') {
          const walletFee = parseFloat(del?.wallet?.cashCycle?.bosta_fees);
          const cashCycleClosed = !isNaN(walletFee) && walletFee > 0;
          const cost = pickFee(del);
          if (typeof cost === 'number' && cost > 0 && cost !== parseFloat(o.actual_shipping || 0)) {
            patch.actual_shipping = cost;
          }
          if (o.cash_cycle_closed !== cashCycleClosed) patch.cash_cycle_closed = cashCycleClosed;
        }
        if (Object.keys(patch).length) {
          const pr = await sbPatch(o.id, patch);
          if (!pr.ok && ('cash_cycle_closed' in patch || 'delivered_at' in patch)) {
            const { cash_cycle_closed, delivered_at, ...rest } = patch;
            if (Object.keys(rest).length) await sbPatch(o.id, rest);
          }
          backfillChanges.push({ code: o.code, from: o.status, ...patch });
          if (patch.status && patch.status !== o.status) {
            statusFlips.push({ order: o, from: o.status, to: patch.status });
          }
          if (patch.cash_cycle_closed === true && o.cash_cycle_closed !== true) {
            cashCycleFlips.push(o);
          }
        } else {
          backfillErrors.push({ code: o.code, why: 'no patch', bostaState: del?.state?.value, currentStatus: o.status });
        }
      } catch (e) { backfillErrors.push({ code: o.code, why: 'exception: ' + e.message }); }
    }

    // Category-B loop: orders with ship_code but no matching search hit.
    // We locate the delivery by tracking number, save its _id back to
    // the row so future syncs pick it up in category A, then run the
    // exact same status/fee logic.
    const shipCodeChanges = [];
    let shipCodeBudgetAbort = false;
    for (const o of shipCodeCandidates) {
      if (outOfBudget()) { shipCodeBudgetAbort = true; break; }
      try {
        const hit = await findByTracking(o.ship_code);
        if (!hit) { backfillErrors.push({ code: o.code, why: 'tracking not found in Bosta search' }); continue; }
        const bostaId = hit._id;
        const dr = await fetch(`${BOSTA_BASE_URL}/deliveries/business/${encodeURIComponent(bostaId)}`, {
          headers: { Authorization: BOSTA_API_KEY },
        });
        if (!dr.ok) { backfillErrors.push({ code: o.code, why: `detail fetch ${dr.status}` }); continue; }
        const dj = await dr.json().catch(() => null);
        const del = dj?.data || dj || hit;
        const patch = {};
        // Always backfill bosta_id — this is the whole reason category A
        // missed the order last time. Once written, future runs skip
        // the expensive per-order paginated search.
        if (!o.bosta_id && bostaId) patch.bosta_id = bostaId;
        if (!o.warehouse_confirmed) {
          const mapped = mapState(del);
          if (mapped && mapped !== o.status) {
          patch.status = mapped;
          // Stamp delivered_at when this sync is the one that flips the
          // order to Delivered — so the Media Buyer salary can bucket
          // sales by the day Bosta actually delivered, not the day we
          // created the order. Prefer Bosta's own delivery timestamp
          // when it's on the delivery object; fall back to server now().
          if (mapped === 'Delivered' && !o.delivered_at) {
            const bostaTs = d?.deliveredAt
              || d?.state?.updateTimestamp
              || d?.stateHistory?.find?.(s => (s?.value || '').toLowerCase().includes('deliver'))?.date
              || null;
            patch.delivered_at = bostaTs || new Date().toISOString();
          }
        }
        }
        const effStatus = patch.status || o.status;
        if (effStatus === 'Delivered' || effStatus === 'Returned') {
          const walletFee = parseFloat(del?.wallet?.cashCycle?.bosta_fees);
          const cashCycleClosed = !isNaN(walletFee) && walletFee > 0;
          const cost = pickFee(del);
          if (typeof cost === 'number' && cost > 0 && cost !== parseFloat(o.actual_shipping || 0)) {
            patch.actual_shipping = cost;
          }
          if (o.cash_cycle_closed !== cashCycleClosed) patch.cash_cycle_closed = cashCycleClosed;
        }
        if (Object.keys(patch).length) {
          const pr = await sbPatch(o.id, patch);
          if (!pr.ok && ('cash_cycle_closed' in patch || 'delivered_at' in patch)) {
            const { cash_cycle_closed, delivered_at, ...rest } = patch;
            if (Object.keys(rest).length) await sbPatch(o.id, rest);
          }
          shipCodeChanges.push({ code: o.code, from: o.status, ...patch });
          if (patch.status && patch.status !== o.status) {
            statusFlips.push({ order: o, from: o.status, to: patch.status });
          }
          if (patch.cash_cycle_closed === true && o.cash_cycle_closed !== true) {
            cashCycleFlips.push(o);
          }
        }
      } catch (e) { backfillErrors.push({ code: o.code, why: 'shipCode exception: ' + e.message }); }
    }

    // ── Telegram notifications ──────────────────────────────────────
    // Fan-out is done after all DB writes so a slow/failed Telegram call
    // never delays sync. Serialised (not Promise.all) so we stay well under
    // the 30 msg/sec Telegram limit even on a huge backlog.
    let tgSent = { statusFlips: 0, cashCycleFlips: 0, summary: false, skipped: false };
    if (tgConfigured()) {
      for (const flip of statusFlips) {
        try { await tgNotifyStatusChange(flip.order, flip.from, flip.to); tgSent.statusFlips++; } catch {}
      }
      for (const o of cashCycleFlips) {
        try {
          await tgNotifyStatusChange({ ...o, code: o.code }, o.status, '🔒 Cash Cycle Closed');
          tgSent.cashCycleFlips++;
        } catch {}
      }
      if (alsoSummary) {
        try { await sendDailySummaryFromDb(); tgSent.summary = true; } catch (e) { console.warn('daily-summary from sync failed', e.message); }
      }
    } else {
      tgSent.skipped = true;
    }

    const result = { ok: true, buildMarker: 'v13-iso-timestamps', bostaDeliveries: deliveries.length, ordersChecked: mainProcessed, ordersQueued: mainQueue.length, mainBudgetAborted: mainBudgetAbort, feeDetailCalls, updated: changes.length, changes, unknownStates: [...unknownStates], feeSamples: feeLog.slice(0, 8), detailFetchStats, detailFetchCap: DETAIL_FETCH_CAP, backfill: { checked: backfillCandidates.length, updated: backfillChanges.length, changes: backfillChanges.slice(0, 20), errors: backfillErrors.slice(0, 20), budgetAborted: backfillBudgetAbort }, shipCodeBackfill: { checked: shipCodeCandidates.length, updated: shipCodeChanges.length, changes: shipCodeChanges.slice(0, 20), budgetAborted: shipCodeBudgetAbort }, telegram: tgSent, onlyTrace, elapsedMs: Date.now() - startMs };
    console.log('sync-status', JSON.stringify(result));
    // ?only=<code>: log that order's trace on its own line (the full result
    // line is truncated in the log viewer).
    if (onlyCode) console.log('sync-status trace', JSON.stringify({
      onlyTrace,
      inBackfillById: backfillCandidates.some(o => o.code === onlyCode),
      inBackfillByTracking: shipCodeCandidates.some(o => o.code === onlyCode),
      backfillChange: backfillChanges.find(c => c.code === onlyCode) || null,
      shipCodeChange: shipCodeChanges.find(c => c.code === onlyCode) || null,
      backfillError: backfillErrors.find(c => c.code === onlyCode) || null,
    }));
    return res.status(200).json(result);
  } catch (e) {
    console.error('sync-status error', e.message);
    return res.status(500).json({ error: e.message });
  }
}
