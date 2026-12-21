(() => {
  'use strict';

  const mode = document.body.dataset.printMode === 'color' ? 'color' : 'bw';
  const modeLabel = mode === 'color' ? 'Color' : 'B&W';
  const CLOUD_OVERRIDE_KEY = 'xerox_cloud_override';
  const AUTH_SESSION_KEY = 'xerox_supabase_admin_session';

  const params = new URLSearchParams(window.location.search);
  const requestedShopId = params.get('shop') || '';
  const baseConfig = window.XEROX_CONFIG || {};
  let overrideConfig = {};
  try {
    overrideConfig = JSON.parse(localStorage.getItem(CLOUD_OVERRIDE_KEY) || '{}');
  } catch {
    overrideConfig = {};
  }
  let cfg = {
    SUPABASE_URL: (overrideConfig.SUPABASE_URL || baseConfig.SUPABASE_URL || '').replace(/\/+$/, ''),
    SUPABASE_ANON_KEY: overrideConfig.SUPABASE_ANON_KEY || baseConfig.SUPABASE_ANON_KEY || '',
    STORAGE_BUCKET: baseConfig.STORAGE_BUCKET || 'print-files',
    SHOP_ID: requestedShopId,
    SHOP_NAME: 'Print Shop'
  };

  let activeShop = null;
  let jobs = [];

  const lockScreen = document.getElementById('printLockScreen');
  const app = document.getElementById('printApp');
  const loginForm = document.getElementById('printLoginForm');
  const emailInput = document.getElementById('printEmailInput');
  const passwordInput = document.getElementById('printPasswordInput');
  const loginError = document.getElementById('printLoginError');
  const title = document.getElementById('printPageTitle');
  const shopTitle = document.getElementById('printShopTitle');
  const queue = document.getElementById('printQueue');
  const printArea = document.getElementById('printArea');
  const signOutButton = document.getElementById('printSignOutBtn');
  const adminLink = document.getElementById('printAdminLink');

  function readSession() {
    try {
      return JSON.parse(sessionStorage.getItem(AUTH_SESSION_KEY) || 'null');
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    sessionStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  }

  async function accessToken() {
    let session = readSession();
    if (!session?.access_token || !session.refresh_token) return '';
    if (Number(session.expires_at) > Math.floor(Date.now() / 1000) + 60) return session.access_token;

    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: cfg.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    const result = await response.json();
    if (!response.ok) {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      return '';
    }
    session = {
      access_token: result.access_token,
      refresh_token: result.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(result.expires_in || 3600)
    };
    saveSession(session);
    return session.access_token;
  }

  async function authHeaders(extra = {}) {
    const token = await accessToken();
    if (!token) throw new Error('Admin session expired. Please sign in again.');
    return { apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, ...extra };
  }

  async function signIn(email, password) {
    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: cfg.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.msg || result.message || 'Sign-in failed.');
    saveSession({
      access_token: result.access_token,
      refresh_token: result.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(result.expires_in || 3600)
    });
  }

  async function loadShop() {
    const userResponse = await fetch(`${cfg.SUPABASE_URL}/auth/v1/user`, { headers: await authHeaders() });
    if (!userResponse.ok) throw new Error('Could not verify the admin account.');
    const user = await userResponse.json();

    const shopsResponse = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/print_shops?select=id,name,owner_id,is_active&order=id.asc`,
      { headers: await authHeaders(), cache: 'no-store' }
    );
    if (!shopsResponse.ok) throw new Error('Could not load assigned shops.');
    const shops = await shopsResponse.json();
    if (!Array.isArray(shops)) throw new Error('The shops response was invalid.');

    const isSuperAdminResponse = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/super_admins?user_id=eq.${encodeURIComponent(user.id)}&select=user_id`,
      { headers: await authHeaders(), cache: 'no-store' }
    );
    const superAdmins = isSuperAdminResponse.ok ? await isSuperAdminResponse.json() : [];
    const isSuperAdmin = Array.isArray(superAdmins) && superAdmins.length > 0;
    const assigned = isSuperAdmin
      ? shops
      : shops.filter((shop) => shop.owner_id === user.id && shop.is_active === true);

    activeShop = requestedShopId
      ? assigned.find((shop) => shop.id === requestedShopId) || null
      : assigned[0] || null;

    if (!activeShop) throw new Error('No active shop is assigned to this account for this print page.');
    cfg.SHOP_ID = activeShop.id;
    cfg.SHOP_NAME = activeShop.name;
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function loadJobs() {
    const endpoint = `${cfg.SUPABASE_URL}/rest/v1/print_jobs?shop_id=eq.${encodeURIComponent(cfg.SHOP_ID)}&color_mode=eq.${mode}&order=created_at.desc&limit=100`;
    const response = await fetch(endpoint, { headers: await authHeaders(), cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load print jobs.');
    jobs = await response.json();
    renderJobs();
  }

  function renderJobs() {
    if (!Array.isArray(jobs) || jobs.length === 0) {
      queue.innerHTML = `<div class="empty-queue">No ${modeLabel} jobs waiting.</div>`;
      return;
    }

    queue.innerHTML = jobs.map((job) => {
      const copies = Number(job.copies) || 1;
      const printed = job.status === 'printed';
      return `
        <article class="print-job-row ${printed ? 'is-printed' : ''}">
          <div>
            <strong>${escapeHtml(job.file_name)}</strong>
            <small>${copies} ${copies === 1 ? 'copy' : 'copies'} • ${escapeHtml(job.file_type || 'FILE')}</small>
          </div>
          <button type="button" class="btn btn-primary" data-print-job="${escapeHtml(job.id)}">${printed ? 'Reprint' : 'Print'}</button>
        </article>`;
    }).join('');
  }

  async function downloadJob(job) {
    let path = String(job.storage_path || '');
    if (!path && job.file_url) {
      const marker = `/object/public/${cfg.STORAGE_BUCKET}/`;
      const markerIndex = job.file_url.indexOf(marker);
      if (markerIndex >= 0) {
        path = decodeURIComponent(job.file_url.slice(markerIndex + marker.length));
      }
    }
    if (!path) throw new Error('This job has no storage path.');
    const response = await fetch(`${cfg.SUPABASE_URL}/storage/v1/object/sign/${cfg.STORAGE_BUCKET}`, {
      method: 'POST',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ expiresIn: 3600, path })
    });
    if (!response.ok) throw new Error('Could not create a signed file URL.');
    const result = await response.json();
    const signedPath = result.signedURL || result.signedUrl;
    if (!signedPath) throw new Error('Supabase did not return a signed file URL.');
    return `${cfg.SUPABASE_URL}${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;
  }

  async function printJob(job) {
    const url = await downloadJob(job);
    printArea.innerHTML = '';

    if ((job.file_type || '').startsWith('image/') || /\.(jpg|jpeg|png|gif|webp)$/i.test(job.file_name || '')) {
      const image = document.createElement('img');
      image.src = url;
      image.alt = job.file_name;
      if (mode === 'bw') image.classList.add('bw-filter');
      printArea.appendChild(image);
      if (image.complete) window.print();
      else image.onload = () => window.print();
    } else if ((job.file_type || '') === 'application/pdf' || /\.pdf$/i.test(job.file_name || '')) {
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.className = 'print-pdf-frame';
      printArea.appendChild(frame);
      frame.onload = () => frame.contentWindow?.print();
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }

    await fetch(`${cfg.SUPABASE_URL}/rest/v1/print_jobs?id=eq.${encodeURIComponent(job.id)}&shop_id=eq.${encodeURIComponent(cfg.SHOP_ID)}`, {
      method: 'PATCH',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ status: 'printed', copies: Number(job.copies) || 1 })
    });
  }

  async function openApp() {
    await loadShop();
    title.textContent = `${modeLabel} Print Queue`;
    shopTitle.textContent = cfg.SHOP_NAME;
    adminLink.href = `admin.html?shop=${encodeURIComponent(cfg.SHOP_ID)}`;
    lockScreen.hidden = true;
    app.hidden = false;
    await loadJobs();
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.textContent = '';
    try {
      await signIn(emailInput.value.trim(), passwordInput.value);
      await openApp();
      passwordInput.value = '';
    } catch (error) {
      loginError.textContent = error.message || 'Sign-in failed.';
    }
  });

  signOutButton.addEventListener('click', () => {
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    app.hidden = true;
    lockScreen.hidden = false;
  });

  queue.addEventListener('click', (event) => {
    const button = event.target.closest('[data-print-job]');
    if (!button) return;
    const job = jobs.find((item) => item.id === button.dataset.printJob);
    if (job) printJob(job).catch((error) => alert(error.message || 'Print failed.'));
  });

  (async () => {
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;
    if (!readSession()) return;
    try {
      await openApp();
    } catch (error) {
      loginError.textContent = error.message || 'Could not restore the print session.';
    }
  })();
})();
