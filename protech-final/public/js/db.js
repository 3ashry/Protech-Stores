// ── SUPABASE CONFIG ──
const SUPABASE_URL = 'https://wljxplbcfoorqpoflcdz.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_zsHh-eOarHI7BSGtuP6WWQ_PQ4ACoHG';

// ── AUTH (real Supabase Auth — no hardcoded password) ──
// Create your login user in Supabase → Authentication → Users (email + password).
// The dashboard signs in with it and uses the returned JWT for all DB access,
// so Row Level Security can restrict everything to authenticated admins.
let isLoggedIn = false;
let accessToken = sessionStorage.getItem('pt_access') || null;
let refreshToken = localStorage.getItem('pt_refresh') || null;

function setSession(d) {
  accessToken = d.access_token;
  refreshToken = d.refresh_token;
  sessionStorage.setItem('pt_access', accessToken);
  localStorage.setItem('pt_refresh', refreshToken);
  sessionStorage.setItem('pt_auth', '1');
}

function clearSession() {
  accessToken = null; refreshToken = null;
  sessionStorage.removeItem('pt_access');
  localStorage.removeItem('pt_refresh');
  sessionStorage.removeItem('pt_auth');
}

async function refreshSession() {
  if (!refreshToken) return false;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    if (!res.ok) { clearSession(); return false; }
    const d = await res.json();
    if (!d.access_token) { clearSession(); return false; }
    setSession(d);
    return true;
  } catch { return false; }
}

// ── APP ROLE (Phase 1) ──────────────────────────────────────────────
// The DB is the real guard: every money/cost table is gated to is_admin()
// via RLS, so a non-admin login simply gets no rows. This layer is the
// cosmetic companion — it hides money UI so a non-admin never sees empty
// Financials/Invoices/Inventory panels. It fails OPEN to 'admin' on any
// network error so the owner can never be locked out of their own tools.
let currentUserRole = 'admin';
function isAdminRole() { return currentUserRole === 'admin'; }

async function loadUserRole() {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/profiles?select=role`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + (accessToken || SUPABASE_ANON_KEY) }
    });
    if (r.ok) {
      const rows = await r.json().catch(() => []);
      // Successful read + an admin row → admin. Successful read with no
      // row (a fresh account) or an explicit non-admin role → warehouse.
      currentUserRole = (Array.isArray(rows) && rows[0] && rows[0].role === 'admin') ? 'admin' : 'warehouse';
    } else {
      currentUserRole = 'admin'; // couldn't check — don't lock the owner out
    }
  } catch { currentUserRole = 'admin'; }
  applyRoleGating();
}

// Hide money/admin navigation for non-admins. Operational screens
// (home, orders, returns, carts, to-do) stay visible.
function applyRoleGating() {
  try {
    document.body.dataset.role = currentUserRole;
    const adminOnly = ['financials', 'invoices', 'analytics', 'accounts', 'inventory', 'invoice-match'];
    const hide = !isAdminRole();
    document.querySelectorAll('#top-nav .nav-tab, .bnav-btn, .sidebar-btn').forEach(btn => {
      const oc = btn.getAttribute('onclick') || '';
      const m = oc.match(/go(?:Sb)?\(['"]([^'"]+)['"]\)/);
      if (m && adminOnly.includes(m[1])) btn.style.display = hide ? 'none' : '';
    });
    // If a non-admin is parked on a now-hidden money screen, bounce home.
    if (hide && typeof go === 'function') {
      const active = document.querySelector('.screen.active');
      const activeId = active ? active.id.replace(/^screen-/, '') : '';
      if (adminOnly.includes(activeId)) go('home');
    }
  } catch {}
}

function showApp() {
  isLoggedIn = true;
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').style.display = 'block';
  loadUserRole();
  loadAll();
}

async function doLogin() {
  const email = document.getElementById('l-user').value.trim();
  const pass = document.getElementById('l-pass').value;
  const errEl = document.getElementById('login-error');
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pass })
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.access_token) throw new Error('bad credentials');
    setSession(d);
    showApp();
    showToast('Welcome back, Protech! 🔧');
  } catch {
    errEl.style.display = 'block';
    errEl.textContent = 'Incorrect email or password.';
    document.getElementById('l-pass').value = '';
  }
}

async function doLogout() {
  if (!confirm('Are you sure you want to log out?')) return;
  try {
    await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
      method: 'POST',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + (accessToken || SUPABASE_ANON_KEY) }
    });
  } catch (e) {}
  clearSession();
  isLoggedIn = false;
  document.getElementById('app').style.display = 'none';
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('l-pass').value = '';
}

// Restore an existing session on load by refreshing the stored token.
(async () => {
  if (refreshToken && await refreshSession()) {
    showApp();
  }
})();

// Keep the access token fresh. Supabase JWTs are ~1h TTL; refresh every
// 20 minutes so we always have a huge safety margin, and also refresh
// whenever the tab regains focus (covers the "laptop was asleep" case).
setInterval(() => { if (refreshToken) refreshSession(); }, 20 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && refreshToken) refreshSession();
});

// Allow Enter key on login
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('l-pass')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') doLogin();
  });
  document.getElementById('l-user')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('l-pass').focus();
  });
});

// ── DB LAYER ──
// Uses Supabase REST API directly (no SDK needed)
// Falls back to localStorage if Supabase not configured yet

const USE_SUPABASE = SUPABASE_URL !== 'YOUR_SUPABASE_URL';

// Build headers for Supabase requests — supports both sb_publishable_ and eyJ key formats
function sbHeaders(extra = {}) {
  return {
    'apikey': SUPABASE_ANON_KEY,
    // Use the signed-in admin's JWT when available so RLS sees an authenticated user;
    // fall back to the publishable key (used only for reads before login / if RLS is open).
    'Authorization': 'Bearer ' + (accessToken || SUPABASE_ANON_KEY),
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...extra
  };
}

async function dbFetch(table, options = {}) {
  if (!USE_SUPABASE) return localGet(table);
  const { filter, order } = options;
  let url = `${SUPABASE_URL}/rest/v1/${table}?select=*`;
  if (filter) url += `&${filter}`;
  if (order) url += `&order=${order}`;
  const res = await fetch(url, { headers: sbHeaders() });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function dbInsert(table, data) {
  if (!USE_SUPABASE) return localInsert(table, data);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: sbHeaders({ 'Prefer': 'return=representation' }),
    body: JSON.stringify(data)
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// ── AUDIT LOG ──────────────────────────────────────────────────────
// Records a manual change to money-related data. The DB stamps `actor`
// from the logged-in JWT (auth.uid()) and `at` from now(), so the "who"
// and "when" can't be forged by the client. Best-effort and non-blocking:
// a failed audit write must never break the action it is logging.
//   action    short machine tag, e.g. 'order.buy_price', 'invoice.save'
//   opts      { entity, entity_id, summary, old_value, new_value }
async function logAudit(action, opts = {}) {
  try {
    if (!USE_SUPABASE || !accessToken) return; // only log real, authenticated writes
    await fetch(`${SUPABASE_URL}/rest/v1/audit_log`, {
      method: 'POST',
      headers: sbHeaders({ 'Prefer': 'return=minimal' }),
      body: JSON.stringify({
        action,
        entity: opts.entity || null,
        entity_id: opts.entity_id != null ? String(opts.entity_id) : null,
        summary: opts.summary || null,
        old_value: opts.old_value !== undefined ? opts.old_value : null,
        new_value: opts.new_value !== undefined ? opts.new_value : null,
      }),
    });
  } catch (e) { console.warn('audit log failed:', e && e.message); }
}

async function dbUpdate(table, id, data) {
  if (!USE_SUPABASE) return localUpdate(table, id, data);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: sbHeaders({ 'Prefer': 'return=representation' }),
    body: JSON.stringify(data)
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function dbDelete(table, id) {
  if (!USE_SUPABASE) return localDelete(table, id);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: sbHeaders()
  });
  if (!res.ok) throw new Error(await res.text());
}

// ── LOCAL STORAGE FALLBACK ──
function localGet(table) {
  try { return JSON.parse(localStorage.getItem('pt_' + table) || '[]'); }
  catch { return []; }
}
function localSave(table, data) {
  localStorage.setItem('pt_' + table, JSON.stringify(data));
}
function localInsert(table, item) {
  const rows = localGet(table);
  item.id = item.id || Date.now().toString(36) + Math.random().toString(36).slice(2);
  rows.push(item);
  localSave(table, rows);
  return [item];
}
function localUpdate(table, id, data) {
  const rows = localGet(table);
  const idx = rows.findIndex(r => r.id === id);
  if (idx >= 0) { rows[idx] = { ...rows[idx], ...data }; localSave(table, rows); return [rows[idx]]; }
  return [];
}
function localDelete(table, id) {
  const rows = localGet(table).filter(r => r.id !== id);
  localSave(table, rows);
}

// ── IN-MEMORY CACHE ──
let cache = { products: [], orders: [], expenses: [], feedbacks: [], metaAdSpend: [], supplierReturns: [], mbMonths: [], finOverrides: [] };

async function loadAll() {
  try {
    const [products, orders, expenses, feedbacks] = await Promise.all([
      dbFetch('products', { order: 'created_at.asc' }),
      dbFetch('orders', { order: 'created_at.desc' }),
      dbFetch('expenses', { order: 'created_at.desc' }),
      dbFetch('feedbacks', { order: 'created_at.desc' })
    ]);
    cache.products = products || [];
    // Seed the notification "seen" set with everything present at login so we
    // don't fire N notifications for orders that were already there.
    try { if (typeof notifyForNewOrders === 'function') notifyForNewOrders(orders || []); } catch(_) {}
    cache.orders = orders || [];
    cache.expenses = expenses || [];
    cache.feedbacks = feedbacks || [];
    // Meta ad spend — best-effort so a missing table/perms never blocks the
    // dashboard. Empty until /api/meta-sync has run with a Meta token.
    try { cache.metaAdSpend = await dbFetch('meta_ad_spend_daily', { order: 'spend_date.desc' }) || []; }
    catch (_) { cache.metaAdSpend = cache.metaAdSpend || []; }
    // Elashry return invoices — credits that reduce what we owe the supplier.
    try { cache.supplierReturns = await dbFetch('supplier_returns', { order: 'created_at.desc' }) || []; }
    catch (_) { cache.supplierReturns = cache.supplierReturns || []; }
    // Media-buyer per-month records (adjustments + lock snapshots).
    try { cache.mbMonths = await dbFetch('media_buyer_months', { order: 'month.desc' }) || []; }
    catch (_) { cache.mbMonths = cache.mbMonths || []; }
    // Manual corrections for historical months (collected / buying cost /
    // returns credit) that the raw order data can't reproduce.
    try { cache.finOverrides = await dbFetch('fin_month_overrides', { order: 'month.desc' }) || []; }
    catch (_) { cache.finOverrides = cache.finOverrides || []; }
  } catch (e) {
    console.warn('DB load error:', e);
    showToast('Connection error — check your internet');
  }

  renderAll();


  // Auto-refresh every 30 seconds
  if (!window._autoRefreshStarted) {
    window._autoRefreshStarted = true;
    let lastSig = '';
    setInterval(async () => {
      // Don't refresh a tab nobody is looking at.
      if (document.hidden) return;
      try {
        const [products, orders, expenses, feedbacks] = await Promise.all([
          dbFetch('products', { order: 'created_at.asc' }),
          dbFetch('orders', { order: 'created_at.desc' }),
          dbFetch('expenses', { order: 'created_at.desc' }),
          dbFetch('feedbacks', { order: 'created_at.desc' })
        ]);
        cache.products = products || [];
        // Fire browser push notifications for any newly-arrived orders BEFORE
        // updating the cache (notifyForNewOrders seeds on first call and only
        // fires on subsequent refreshes for order IDs not seen before).
        try { if (typeof notifyForNewOrders === 'function') notifyForNewOrders(orders || []); } catch(_) {}
        // Only redraw when something actually changed.
        const sig = JSON.stringify([products, orders, expenses, feedbacks]);
        if (sig === lastSig) return;
        lastSig = sig;
        cache.orders = orders || [];
        cache.expenses = expenses || [];
        cache.feedbacks = feedbacks || [];
        renderAll();
      } catch(e) {}
    }, 30000);
  }

  // Silent background sync with Bosta so `status` and `actual_shipping` update
  // automatically once an order is delivered — no dashboard button press
  // needed. Runs once ~5s after login (giving the initial render a beat),
  // then every 5 minutes while the tab is open. Silent: no toast, no reload
  // spam (the 30s auto-refresh above picks up any DB changes it produces).
  if (!window._bostaAutoSyncStarted) {
    window._bostaAutoSyncStarted = true;
    const silentBostaSync = async () => {
      if (document.hidden) return; // don't hammer Bosta from a backgrounded tab
      try { await fetch('/api/sync-status', { method: 'POST' }); } catch(_) {}
    };
    setTimeout(silentBostaSync, 5000);
    setInterval(silentBostaSync, 5 * 60 * 1000);
  }

  // Silent Bosta push-updates loop: if the admin edits an order after it
  // was sent to Bosta (COD, allow-open, phone, address), the change gets
  // mirrored to the Bosta shipment automatically. See ?action=push-updates
  // in /api/sync-status for the diff / seed / push logic.
  //
  // Runs every 5 min while the tab is open — that's frequent enough for
  // dashboard-typed edits to reach Bosta before the parcel is picked up,
  // but rare enough not to jam the browser or blow past Vercel's 10s
  // function timeout on the first (seeding) run. Guarded so overlapping
  // calls are impossible: if the previous request is still in flight,
  // the next tick just skips.
  // Bosta is no longer used (Aramex since Nov 2026): the push-updates loop is
  // switched off. Flip BOSTA_PUSH_UPDATES to true to bring it back.
  const BOSTA_PUSH_UPDATES = false;
  if (BOSTA_PUSH_UPDATES && !window._bostaPushUpdatesStarted) {
    window._bostaPushUpdatesStarted = true;
    let pushRunning = false;
    const pushUpdates = async () => {
      if (document.hidden || pushRunning) return;
      pushRunning = true;
      // 12s abort so a slow Bosta doesn't hang the browser call.
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      try {
        const r = await fetch('/api/sync-status?action=push-updates',
          { method: 'POST', signal: ctl.signal });
        const j = await r.json().catch(() => null);
        clearTimeout(timer);
        if (j && j.pushed) {
          console.log('[bosta push-updates]', j);
          showToast(`↗️ تم تحديث ${j.pushed} طلب في بوسطة`);
        }
      } catch (e) {
        // Fully silent — the loop retries on the next tick. Common reason
        // is Vercel's 10 s cold-start on the very first run.
        clearTimeout(timer);
      } finally { pushRunning = false; }
    };
    // First tick 30 s after login so the initial data render finishes first.
    setTimeout(pushUpdates, 30 * 1000);
    setInterval(pushUpdates, 5 * 60 * 1000);
  }
}

