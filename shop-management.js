(() => {
  'use strict';

  const CLOUD_OVERRIDE_KEY = 'xerox_cloud_override';
  const AUTH_SESSION_KEY = 'xerox_supabase_admin_session';
  const baseConfig = window.XEROX_CONFIG || {};
  let overrideConfig = {};
  try {
    overrideConfig = JSON.parse(localStorage.getItem(CLOUD_OVERRIDE_KEY) || '{}');
  } catch {
    overrideConfig = {};
  }
  const cfg = {
    SUPABASE_URL: (overrideConfig.SUPABASE_URL || baseConfig.SUPABASE_URL || '').replace(/\/+$/, ''),
    SUPABASE_ANON_KEY: overrideConfig.SUPABASE_ANON_KEY || baseConfig.SUPABASE_ANON_KEY || ''
  };

  const lockScreen = document.getElementById('shopManagerLockScreen');
  const loginForm = document.getElementById('shopManagerLoginForm');
  const emailInput = document.getElementById('shopManagerEmail');
  const passwordInput = document.getElementById('shopManagerPassword');
  const loginError = document.getElementById('shopManagerLoginError');
  const app = document.getElementById('shopManagerApp');
  const signOutButton = document.getElementById('shopManagerSignOut');
  const createForm = document.getElementById('shopCreateForm');
  const shopNameInput = document.getElementById('newShopNameInput');
  const adminUidInput = document.getElementById('newShopAdminUidInput');
  const managerError = document.getElementById('shopManagerError');
  const shopQrGrid = document.getElementById('shopQrGrid');
  const printArea = document.getElementById('printArea');
  let nextShopNumber = 2;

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

  function apiHeaders(key, extra = {}) {
    const headers = { apikey: cfg.SUPABASE_ANON_KEY, ...extra };
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  }

  async function accessToken() {
    let session = readSession();
    if (!session || !session.access_token || !session.refresh_token) return '';
    if (Number(session.expires_at) > Math.floor(Date.now() / 1000) + 60) return session.access_token;

    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: apiHeaders('', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
    const result = await response.json();
    if (!response.ok) {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      throw new Error(result.msg || result.message || 'Owner session expired. Please sign in again.');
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
    if (!token) throw new Error('Please sign in with the owner account.');
    return apiHeaders(token, extra);
  }

  async function verifyOwner() {
    const userResponse = await fetch(`${cfg.SUPABASE_URL}/auth/v1/user`, {
      headers: await authHeaders()
    });
    if (!userResponse.ok) throw new Error('Could not verify the signed-in Supabase user.');
    const user = await userResponse.json();
    const ownerResponse = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/print_shop_owners?user_id=eq.${encodeURIComponent(user.id)}&select=user_id`,
      { headers: await authHeaders(), cache: 'no-store' }
    );
    if (!ownerResponse.ok) {
      const ownerError = await ownerResponse.text();
      if (ownerResponse.status === 404 || ownerError.includes('PGRST205')) {
        throw new Error('Multi-shop tables are missing. Run the Shop Management SQL setup first.');
      }
      throw new Error(`Could not check owner access: ${ownerError || ownerResponse.status}`);
    }
    const owners = await ownerResponse.json();
    if (!Array.isArray(owners) || owners.length === 0) {
      throw new Error('This account is not a shop owner. Sign in with the owner account.');
    }
  }

  async function loadShops() {
    const response = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/print_shops?select=id,name,admin_user_id&order=id.asc`,
      { headers: await authHeaders(), cache: 'no-store' }
    );
    if (!response.ok) throw new Error('Could not load shops. Check the multi-shop SQL policies.');
    const shops = await response.json();
    if (!Array.isArray(shops)) throw new Error('The shops response was invalid.');
    renderShops(shops);
    updateNextShop(shops);
  }

  function updateNextShop(shops) {
    const largestNumber = shops.reduce((largest, shop) => {
      const match = /^SHOP-(\d+)$/i.exec(shop.id);
      return match ? Math.max(largest, Number(match[1])) : largest;
    }, 1);
    nextShopNumber = largestNumber + 1;
  }

  function renderShops(shops) {
    shopQrGrid.replaceChildren();
    shops.slice().sort((a, b) => {
      const aNumber = Number(/^SHOP-(\d+)$/i.exec(a.id)?.[1]) || Number.MAX_SAFE_INTEGER;
      const bNumber = Number(/^SHOP-(\d+)$/i.exec(b.id)?.[1]) || Number.MAX_SAFE_INTEGER;
      return aNumber - bNumber || a.id.localeCompare(b.id);
    }).forEach((shop) => {
      const uploadUrl = new URL('index.html', window.location.href);
      uploadUrl.searchParams.set('shop', shop.id);
      const adminUrl = new URL('admin.html', window.location.href);
      adminUrl.searchParams.set('shop', shop.id);

      const card = document.createElement('article');
      card.className = 'shop-qr-card';
      const name = document.createElement('strong');
      name.textContent = shop.name;
      const id = document.createElement('small');
      id.textContent = shop.id;
      const qr = document.createElement('div');
      qr.className = 'shop-qr-code';
      qr.setAttribute('aria-label', `${shop.name} customer QR code`);
      const customerLink = document.createElement('a');
      customerLink.href = uploadUrl.href;
      customerLink.target = '_blank';
      customerLink.rel = 'noopener';
      customerLink.textContent = 'Open customer upload page';
      const adminLink = document.createElement('a');
      adminLink.href = adminUrl.href;
      adminLink.textContent = 'Open shop print page';
      const printButton = document.createElement('button');
      printButton.type = 'button';
      printButton.className = 'btn btn-sm btn-outline';
      printButton.textContent = 'Print QR Code';
      printButton.addEventListener('click', () => printShopQr(shop.name, qr));

      card.append(name, id, qr, customerLink, adminLink, printButton);
      shopQrGrid.appendChild(card);
      if (typeof window.QRCode === 'function') {
        new window.QRCode(qr, {
          text: uploadUrl.href,
          width: 140,
          height: 140,
          colorDark: '#0f172a',
          colorLight: '#ffffff',
          correctLevel: window.QRCode.CorrectLevel.M
        });
      } else {
        qr.textContent = 'QR library unavailable. Use the link below.';
      }
    });
  }

  function printShopQr(shopName, qrElement) {
    const qrCanvas = qrElement.querySelector('canvas');
    const qrImage = qrElement.querySelector('img');
    const imageSrc = qrCanvas ? qrCanvas.toDataURL('image/png') : (qrImage ? qrImage.src : '');
    if (!imageSrc) {
      managerError.textContent = 'QR code is not ready yet.';
      return;
    }

    const poster = document.createElement('div');
    poster.className = 'qr-poster-print';
    const title = document.createElement('h2');
    title.textContent = shopName;
    const heading = document.createElement('h1');
    heading.textContent = 'SCAN TO PRINT';
    const instructions = document.createElement('p');
    instructions.textContent = 'Scan this QR code to upload your file to this shop.';
    const image = document.createElement('img');
    image.src = imageSrc;
    image.alt = `${shopName} customer QR code`;
    poster.append(title, heading, instructions, image);
    printArea.replaceChildren(poster);
    window.print();
  }

  async function openOwnerApp() {
    await verifyOwner();
    await loadShops();
    lockScreen.hidden = true;
    app.hidden = false;
  }

  async function signIn(email, password) {
    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: apiHeaders('', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ email, password })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.msg || result.message || 'Sign-in failed. Check your email and password.');
    saveSession({
      access_token: result.access_token,
      refresh_token: result.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(result.expires_in || 3600)
    });
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.textContent = '';
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      loginError.textContent = 'Supabase URL and publishable key are required in config.js.';
      return;
    }
    try {
      await signIn(emailInput.value.trim(), passwordInput.value);
      await openOwnerApp();
      passwordInput.value = '';
    } catch (error) {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      loginError.textContent = error instanceof TypeError
        ? 'Could not reach Supabase. Check the project URL and internet connection.'
        : (error.message || 'Could not open shop management.');
      passwordInput.select();
    }
  });

  createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    managerError.textContent = '';
    const shopName = shopNameInput.value.trim();
    const adminUid = adminUidInput.value.trim();
    if (!shopName) {
      managerError.textContent = 'Enter a shop name.';
      return;
    }
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(adminUid)) {
      managerError.textContent = 'Enter a valid Auth UID from Supabase Authentication.';
      return;
    }

    const submitButton = createForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const shopId = `SHOP-${String(nextShopNumber).padStart(2, '0')}`;
      const response = await fetch(`${cfg.SUPABASE_URL}/rest/v1/print_shops`, {
        method: 'POST',
        headers: await authHeaders({
          'Content-Type': 'application/json',
          Prefer: 'return=minimal'
        }),
        body: JSON.stringify({ id: shopId, name: shopName, admin_user_id: adminUid })
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(detail || `Shop creation failed (${response.status}).`);
      }
      createForm.reset();
      await loadShops();
    } catch (error) {
      managerError.textContent = error.message || 'Could not create shop.';
    } finally {
      submitButton.disabled = false;
    }
  });

  signOutButton.addEventListener('click', () => {
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    app.hidden = true;
    lockScreen.hidden = false;
    passwordInput.value = '';
  });

  (async () => {
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;
    if (!readSession()) return;
    try {
      await openOwnerApp();
    } catch (error) {
      loginError.textContent = error.message || 'Could not restore owner session.';
    }
  })();
})();
