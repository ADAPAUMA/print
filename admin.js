(() => {
  'use strict';

  const CHANNEL_NAME = 'xerox_instant_print';
  const STORAGE_KEY = 'xerox_latest_upload';
  const CLOUD_OVERRIDE_KEY = 'xerox_cloud_override';
  const AUTH_SESSION_KEY = 'xerox_supabase_admin_session';
  const requestedShopId = new URLSearchParams(window.location.search).get('shop') || '';

  const receivedJobs = [];
  const seenIds = new Set();
  let activePopupJob = null;
  let activeBlobUrl = null;
  let activePreviewUrl = '';
  let previewRequestId = 0;
  let soundEnabled = true;
  let cloudPollTimer = null;
  let currentTab = 'all';
  let isUnlocked = false;
  let availableShops = [];
  let activeShopId = '';

  function getConfig() {
    const base = window.XEROX_CONFIG || {};
    let override = {};
    try {
      override = JSON.parse(localStorage.getItem(CLOUD_OVERRIDE_KEY) || '{}');
    } catch {
      override = {};
    }
    return {
      SHOP_ID: override.SHOP_ID || base.SHOP_ID || '',
      SHOP_NAME: override.SHOP_NAME || base.SHOP_NAME || 'Smart Xerox & Print',
      SUPABASE_URL: (override.SUPABASE_URL || base.SUPABASE_URL || '').replace(/\/+$/, ''),
      SUPABASE_ANON_KEY: override.SUPABASE_ANON_KEY || base.SUPABASE_ANON_KEY || '',
      STORAGE_BUCKET: base.STORAGE_BUCKET || 'print-files'
    };
  }

  let cfg = getConfig();

  function buildSupabaseHeaders(key, extra = {}) {
    const headers = { apikey: key, ...extra };
    if (key && !key.startsWith('sb_publishable_')) {
      headers.Authorization = `Bearer ${key}`;
    }
    return headers;
  }

  // Lock Screen DOM
  const adminLockScreen = document.getElementById('adminLockScreen');
  const adminApp = document.getElementById('adminApp');
  const adminLoginForm = document.getElementById('adminLoginForm');
  const adminEmailInput = document.getElementById('adminEmailInput');
  const adminPasswordInput = document.getElementById('adminPasswordInput');
  const loginErrorText = document.getElementById('loginErrorText');
  const lockAdminBtn = document.getElementById('lockAdminBtn');

  // Admin DOM
  const adminShopTitle = document.getElementById('adminShopTitle');
  const modeStatusBadge = document.getElementById('modeStatusBadge');
  const modeStatusText = document.getElementById('modeStatusText');
  const soundToggleBtn = document.getElementById('soundToggleBtn');
  const openCloudSetupBtn = document.getElementById('openCloudSetupBtn');
  const customerUploadLink = document.getElementById('customerUploadLink');
  const bwPrintLink = document.getElementById('bwPrintLink');
  const colorPrintLink = document.getElementById('colorPrintLink');
  const shopManagerLink = document.getElementById('shopManagerLink');

  const statPending = document.getElementById('statPending');
  const statPrinted = document.getElementById('statPrinted');
  const statCopies = document.getElementById('statCopies');
  const queueFilterTabs = document.getElementById('queueFilterTabs');
  const queueList = document.getElementById('queueList');
  const clearQueueBtn = document.getElementById('clearQueueBtn');

  const printPopup = document.getElementById('printPopup');
  const popupFileName = document.getElementById('popupFileName');
  const popupFileMeta = document.getElementById('popupFileMeta');
  const popupColorBadge = document.getElementById('popupColorBadge');
  const popupColorText = document.getElementById('popupColorText');
  const popupCopiesText = document.getElementById('popupCopiesText');
  const popupColorInput = document.getElementById('popupColorInput');
  const popupCopiesInput = document.getElementById('popupCopiesInput');
  const popupPreview = document.getElementById('popupPreview');
  const instantPrintBtn = document.getElementById('instantPrintBtn');
  const openPreviewBtn = document.getElementById('openPreviewBtn');
  const closePopupBtn = document.getElementById('closePopupBtn');

  const cloudModal = document.getElementById('cloudModal');
  const closeCloudModalBtn = document.getElementById('closeCloudModalBtn');
  const cfgSupabaseUrl = document.getElementById('cfgSupabaseUrl');
  const cfgSupabaseKey = document.getElementById('cfgSupabaseKey');
  const saveCloudBtn = document.getElementById('saveCloudBtn');
  const resetCloudBtn = document.getElementById('resetCloudBtn');

  const printArea = document.getElementById('printArea');
  const pdfPrintFrame = document.getElementById('pdfPrintFrame');

  function readAuthSession() {
    try {
      return JSON.parse(sessionStorage.getItem(AUTH_SESSION_KEY) || 'null');
    } catch {
      return null;
    }
  }

  function saveAuthSession(session) {
    sessionStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  }

  async function signIn(email, password) {
    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.SUPABASE_ANON_KEY, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ email, password })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.msg || result.message || 'Sign-in failed. Check your email and password.');
    saveAuthSession({
      access_token: result.access_token,
      refresh_token: result.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + Number(result.expires_in || 3600)
    });
  }

  async function getAccessToken() {
    let session = readAuthSession();
    if (!session?.access_token || !session.refresh_token) return '';
    if (Number(session.expires_at) > Math.floor(Date.now() / 1000) + 60) return session.access_token;

    const response = await fetch(`${cfg.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.SUPABASE_ANON_KEY, { 'Content-Type': 'application/json' }),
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
    saveAuthSession(session);
    return session.access_token;
  }

  async function authenticatedHeaders(extra = {}) {
    const token = await getAccessToken();
    if (!token) throw new Error('Admin session expired. Please sign in again.');
    return { apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, ...extra };
  }

  async function loadShopAccess(preferredShopId = '') {
    const userResponse = await fetch(`${cfg.SUPABASE_URL}/auth/v1/user`, {
      headers: await authenticatedHeaders()
    });
    if (!userResponse.ok) throw new Error('Could not verify the signed-in Supabase user.');
    const user = await userResponse.json();

    const superAdminResponse = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/super_admins?user_id=eq.${encodeURIComponent(user.id)}&select=user_id`,
      { headers: await authenticatedHeaders(), cache: 'no-store' }
    );
    let isSuperAdmin = false;
    if (superAdminResponse.ok) {
      const superAdmins = await superAdminResponse.json();
      isSuperAdmin = Array.isArray(superAdmins) && superAdmins.length > 0;
    }
    shopManagerLink.hidden = !isSuperAdmin;

    const shopsResponse = await fetch(
      `${cfg.SUPABASE_URL}/rest/v1/print_shops?select=id,name,owner_id,is_active&order=id.asc`,
      { headers: await authenticatedHeaders(), cache: 'no-store' }
    );
    if (!shopsResponse.ok) {
      const detail = await shopsResponse.text();
      throw new Error(`Could not load shops: ${detail || shopsResponse.status}`);
    }
    const allAssignedShops = await shopsResponse.json();
    if (!Array.isArray(allAssignedShops)) throw new Error('The shops response was invalid.');
    availableShops = isSuperAdmin
      ? allAssignedShops
      : allAssignedShops.filter((shop) => shop.owner_id === user.id && shop.is_active === true);
    const isShopOwner = availableShops.length > 0;
    if (!isShopOwner) {
      throw new Error('No shop is assigned to this account. Ask the super admin to assign its Auth UID.');
    }

    if (requestedShopId && !availableShops.some((shop) => shop.id === requestedShopId)) {
      throw new Error('This admin account is not assigned to the requested shop.');
    }

    const selectedShop = availableShops.find((shop) => shop.id === requestedShopId)
      || availableShops.find((shop) => shop.id === preferredShopId)
      || availableShops.find((shop) => shop.id === cfg.SHOP_ID)
      || availableShops[0];
    setActiveShop(selectedShop || null, false);
  }

  function setActiveShop(shop, restartPolling = true) {
    activeShopId = shop ? shop.id : '';
    cfg.SHOP_ID = shop ? shop.id : '';
    cfg.SHOP_NAME = shop ? shop.name : 'Shop Management';
    customerUploadLink.href = shop
      ? `customer.html?shop=${encodeURIComponent(shop.id)}`
      : 'customer.html';
    bwPrintLink.href = shop
      ? `bw-print.html?shop=${encodeURIComponent(shop.id)}`
      : 'bw-print.html';
    colorPrintLink.href = shop
      ? `color-print.html?shop=${encodeURIComponent(shop.id)}`
      : 'color-print.html';
    receivedJobs.length = 0;
    seenIds.clear();
    closePopup();
    updateHeaderAndStatus();
    renderQueue();
    if (restartPolling) startCloudPolling();
  }

  async function unlockAdmin(preferredShopId = '') {
    await loadShopAccess(preferredShopId);
    isUnlocked = true;
    adminLockScreen.hidden = true;
    adminApp.hidden = false;
    loginErrorText.textContent = '';

    updateHeaderAndStatus();
    renderQueue();
    startCloudPolling();
  }

  async function lockAdmin() {
    const token = await getAccessToken();
    if (token && cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      fetch(`${cfg.SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: cfg.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
      }).catch(() => {});
    }
    isUnlocked = false;
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    if (cloudPollTimer) {
      clearInterval(cloudPollTimer);
      cloudPollTimer = null;
    }
    closePopup();
    cloudModal.hidden = true;
    adminApp.hidden = true;
    adminLockScreen.hidden = false;
    adminPasswordInput.value = '';
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    adminEmailInput.focus();
  }

  function updateHeaderAndStatus() {
    adminShopTitle.innerHTML = `${escapeHtml(cfg.SHOP_NAME)} <strong>Admin</strong>`;
    const isCloud = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
    if (isCloud) {
      modeStatusBadge.classList.remove('amber');
      modeStatusText.textContent = 'Cloud Live (Mobile Data Ready)';
    } else {
      modeStatusBadge.classList.add('amber');
      modeStatusText.textContent = 'Local Mode (Add Key)';
    }
  }

  function playAlertBeep() {
    if (!soundEnabled || !isUnlocked) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1174, ctx.currentTime + 0.11);
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch {
      // Ignore audio block
    }
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function dataUrlToBlobUrl(dataUrl) {
    const [header, base64] = dataUrl.split(',');
    const mimeMatch = header.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  }

  function receiveJob(job, silent = false) {
    if (!job || !job.id || seenIds.has(job.id)) return;
    seenIds.add(job.id);
    if (!job.status) job.status = 'pending';
    receivedJobs.unshift(job);
    renderQueue();
    if (!silent && isUnlocked && job.status === 'pending') {
      playAlertBeep();
      showPrintPopup(job);
    }
  }

  function updateStats() {
    let pending = 0;
    let printed = 0;
    let copies = 0;
    for (const j of receivedJobs) {
      if (j.status === 'printed') printed++;
      else pending++;
      copies += Number(j.copies) || 1;
    }
    statPending.textContent = String(pending);
    statPrinted.textContent = String(printed);
    statCopies.textContent = String(copies);
  }

  function renderQueue() {
    updateStats();

    const filtered = receivedJobs.filter((j) => {
      if (currentTab === 'pending') return j.status !== 'printed';
      if (currentTab === 'printed') return j.status === 'printed';
      return true;
    });

    if (filtered.length === 0) {
      queueList.innerHTML = `<div class="empty-queue">No ${currentTab === 'all' ? '' : currentTab + ' '}files right now.</div>`;
      return;
    }

    queueList.innerHTML = filtered
      .map((job) => {
        const isColor = job.colorMode === 'color';
        const isPrinted = job.status === 'printed';
        const copiesCount = Number(job.copies) || 1;
        return `
          <div class="queue-item ${isPrinted ? 'is-printed' : ''}">
            <div class="queue-meta">
              <strong title="${escapeHtml(job.name)}">${escapeHtml(job.name)}</strong>
              <div class="queue-tags">
                <span class="mini-tag ${isColor ? 'tag-color' : 'tag-bw'}">${isColor ? 'Color' : 'B&W'}</span>
                <span class="mini-tag tag-copies">${copiesCount} ${copiesCount === 1 ? 'Copy' : 'Copies'}</span>
                <span class="mini-tag ${isPrinted ? 'tag-done' : 'tag-pending'}">${isPrinted ? 'Printed' : 'Pending'}</span>
                <span class="queue-time">${formatBytes(job.size)} • ${escapeHtml(job.receivedAt || 'Just now')}</span>
              </div>
            </div>
            <div class="queue-item-btns">
              <button type="button" class="btn btn-primary btn-sm" data-print-id="${escapeHtml(job.id)}">
                ${isPrinted ? 'Reprint' : 'Preview'}
              </button>
              <button type="button" class="btn btn-ghost btn-sm" data-delete-id="${escapeHtml(job.id)}" title="Remove">
                &times;
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function createSignedFileUrl(storagePath) {
    const response = await fetch(`${cfg.SUPABASE_URL}/storage/v1/object/sign/${cfg.STORAGE_BUCKET}`, {
      method: 'POST',
      headers: await authenticatedHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ expiresIn: 3600, path: storagePath })
    });
    if (!response.ok) throw new Error('Could not create a signed file URL.');
    const result = await response.json();
    const signedPath = result.signedURL || result.signedUrl;
    if (!signedPath) throw new Error('Supabase did not return a signed file URL.');
    return `${cfg.SUPABASE_URL}${signedPath.startsWith('/') ? '' : '/'}${signedPath}`;
  }

  function legacyStoragePath(job) {
    if (job.storagePath) return job.storagePath;
    if (!job.fileUrl) return '';
    const marker = `/object/public/${cfg.STORAGE_BUCKET}/`;
    const markerIndex = job.fileUrl.indexOf(marker);
    if (markerIndex >= 0) {
      return decodeURIComponent(job.fileUrl.slice(markerIndex + marker.length));
    }
    return '';
  }

  async function resolvePreviewUrl(job) {
    if (job.dataUrl) {
      if (job.type === 'application/pdf' || job.name.toLowerCase().endsWith('.pdf')) {
        activeBlobUrl = dataUrlToBlobUrl(job.dataUrl);
        return activeBlobUrl;
      }
      return job.dataUrl;
    }
    if (job.isCloud) {
      const storagePath = legacyStoragePath(job);
      if (!storagePath) throw new Error('This legacy job has no readable storage path.');
      return createSignedFileUrl(storagePath);
    }
    return '';
  }

  async function showPrintPopup(job) {
    activePopupJob = job;
    const requestId = ++previewRequestId;
    popupFileName.textContent = job.name;
    popupFileMeta.textContent = `${(job.type || 'FILE').toUpperCase()} • ${formatBytes(job.size)}`;

    popupColorInput.value = job.colorMode === 'color' ? 'color' : 'bw';
    popupCopiesInput.value = String(Math.max(1, Math.min(100, Number(job.copies) || 1)));
    updatePopupPrintSettings();

    if (activeBlobUrl) {
      URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = null;
    }

    activePreviewUrl = '';
    openPreviewBtn.disabled = true;
    popupPreview.innerHTML = '<div style="color:#64748b;font-size:0.9rem;">Loading preview...</div>';
    printPopup.hidden = false;

    try {
      const srcUrl = await resolvePreviewUrl(job);
      if (requestId !== previewRequestId) return;
      activePreviewUrl = srcUrl;
      openPreviewBtn.disabled = !srcUrl;
      popupPreview.innerHTML = '';

      if (job.type && job.type.startsWith('image/')) {
        const img = document.createElement('img');
        img.src = srcUrl;
        img.alt = job.name;
        popupPreview.appendChild(img);
      } else if (job.type === 'application/pdf' || job.name.toLowerCase().endsWith('.pdf')) {
        const frame = document.createElement('iframe');
        frame.src = srcUrl;
        frame.title = job.name;
        popupPreview.appendChild(frame);
      } else if (job.textContent) {
        const pre = document.createElement('pre');
        pre.textContent = job.textContent;
        popupPreview.appendChild(pre);
      } else {
        popupPreview.innerHTML = `<div style="color:#64748b;font-size:0.9rem;">Preview is not available for this file type. Use Full Preview to open it.</div>`;
      }
      updatePopupPreviewColor();
    } catch (error) {
      if (requestId !== previewRequestId) return;
      popupPreview.textContent = `Preview could not be loaded: ${error.message || 'Please check the file and storage access.'}`;
    }
  }

  function updatePopupPrintSettings() {
    if (!activePopupJob) return;
    const isColor = popupColorInput.value === 'color';
    const copiesCount = Math.max(1, Math.min(100, Number.parseInt(popupCopiesInput.value, 10) || 1));
    popupCopiesInput.value = String(copiesCount);
    activePopupJob.colorMode = isColor ? 'color' : 'bw';
    activePopupJob.copies = copiesCount;
    popupColorText.textContent = isColor ? 'COLOR' : 'B&W (Black & White)';
    popupColorBadge.className = `spec-chip ${isColor ? 'chip-color' : 'chip-bw'}`;
    popupCopiesText.textContent = `${copiesCount} ${copiesCount === 1 ? 'Copy' : 'Copies'}`;
    updatePopupPreviewColor();
    renderQueue();
  }

  function updatePopupPreviewColor() {
    const preview = popupPreview.querySelector('img, iframe');
    if (preview) preview.classList.toggle('bw-filter', popupColorInput.value !== 'color');
  }

  function closePopup() {
    printPopup.hidden = true;
    activePopupJob = null;
    previewRequestId++;
  }

  async function markCloudJobPrinted(job) {
    job.status = 'printed';
    renderQueue();
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !job.isCloud) return;
    try {
      await fetch(`${cfg.SUPABASE_URL}/rest/v1/print_jobs?id=eq.${encodeURIComponent(job.id)}`, {
        method: 'PATCH',
        headers: await authenticatedHeaders({
          'Content-Type': 'application/json'
        }),
        body: JSON.stringify({ status: 'printed' })
      });
    } catch {
      // Ignore transient errors
    }
  }

  async function deleteJob(jobId) {
    const idx = receivedJobs.findIndex((j) => j.id === jobId);
    if (idx === -1) return;
    const [removed] = receivedJobs.splice(idx, 1);
    renderQueue();

    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && removed.isCloud) {
      try {
        await fetch(`${cfg.SUPABASE_URL}/rest/v1/print_jobs?id=eq.${encodeURIComponent(removed.id)}`, {
          method: 'DELETE',
          headers: await authenticatedHeaders()
        });
        if (removed.storagePath) {
          const encodedPath = removed.storagePath.split('/').map(encodeURIComponent).join('/');
          await fetch(`${cfg.SUPABASE_URL}/storage/v1/object/${cfg.STORAGE_BUCKET}/${encodedPath}`, {
            method: 'DELETE',
            headers: await authenticatedHeaders()
          });
        }
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async function printJob(job) {
    if (!job) return;
    markCloudJobPrinted(job);

    const isBw = job.colorMode !== 'color';
    const src = await resolvePreviewUrl(job);

    if (job.type && job.type.startsWith('image/')) {
      printArea.innerHTML = '';
      const img = document.createElement('img');
      img.src = src;
      img.alt = job.name;
      if (isBw) img.classList.add('bw-filter');
      printArea.appendChild(img);

      const trigger = () => window.print();
      if (img.complete) trigger();
      else img.onload = trigger;
      return;
    }

    if (job.type === 'application/pdf' || job.name.toLowerCase().endsWith('.pdf')) {
      let pdfSrc = src;
      if (job.dataUrl) {
        pdfSrc = dataUrlToBlobUrl(job.dataUrl);
      }

      pdfPrintFrame.onload = () => {
        try {
          pdfPrintFrame.contentWindow.focus();
          pdfPrintFrame.contentWindow.print();
        } catch {
          window.open(pdfSrc, '_blank');
        }
      };
      pdfPrintFrame.src = pdfSrc;
      return;
    }

    if (job.textContent) {
      printArea.innerHTML = '';
      const pre = document.createElement('pre');
      pre.textContent = job.textContent;
      printArea.appendChild(pre);
      window.print();
      return;
    }

    window.open(src, '_blank');
  }

  async function pollCloudJobs() {
    if (!isUnlocked || !activeShopId || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return;
    try {
      const endpoint = `${cfg.SUPABASE_URL}/rest/v1/print_jobs?shop_id=eq.${encodeURIComponent(cfg.SHOP_ID)}&order=created_at.desc&limit=25`;
      const res = await fetch(endpoint, {
        headers: await authenticatedHeaders(),
        cache: 'no-store'
      });
      if (!res.ok) return;
      const rows = await res.json();
      if (!Array.isArray(rows)) return;

      rows.slice().reverse().forEach((r) => {
        const isFirstLoad = receivedJobs.length === 0 && r.status === 'printed';
        receiveJob(
          {
            id: r.id,
            isCloud: true,
            name: r.file_name,
            type: r.file_type || 'application/octet-stream',
            size: Number(r.file_size) || 0,
            colorMode: r.color_mode || 'bw',
            copies: Number(r.copies) || 1,
            fileUrl: r.file_url,
            storagePath: r.storage_path || '',
            status: r.status || 'pending',
            receivedAt: r.created_at
              ? new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              : 'Just now'
          },
          isFirstLoad
        );
      });
    } catch {
      // Retry on next tick
    }
  }

  function startCloudPolling() {
    if (cloudPollTimer) {
      clearInterval(cloudPollTimer);
      cloudPollTimer = null;
    }
    if (isUnlocked && activeShopId && cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      pollCloudJobs();
      cloudPollTimer = setInterval(pollCloudJobs, 2000);
    }
  }

  // Local Channels (for testing on PC)
  window.addEventListener('message', (event) => {
    if (event.data && event.data.channel === CHANNEL_NAME && event.data.job) {
      receiveJob(event.data.job);
    }
  });

  if ('BroadcastChannel' in window) {
    const bc = new BroadcastChannel(CHANNEL_NAME);
    bc.onmessage = (event) => {
      if (event.data && event.data.job) {
        receiveJob(event.data.job);
      }
    };
  }

  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY && event.newValue) {
      try {
        receiveJob(JSON.parse(event.newValue));
      } catch {
        // Ignore malformed
      }
    }
  });

  // Login / Lock Handlers
  adminLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginErrorText.textContent = '';
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      loginErrorText.textContent = 'Supabase URL and publishable key are required.';
      return;
    }
    try {
      await signIn(adminEmailInput.value.trim(), adminPasswordInput.value);
      await unlockAdmin();
      adminPasswordInput.value = '';
    } catch (error) {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      loginErrorText.textContent = error instanceof TypeError
        ? 'Could not reach Supabase. Check Cloud Setup URL/key and your internet connection.'
        : (error.message || 'Sign-in failed. Please try again.');
      adminPasswordInput.select();
    }
  });

  lockAdminBtn.addEventListener('click', lockAdmin);

  soundToggleBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    soundToggleBtn.textContent = `Sound: ${soundEnabled ? 'ON' : 'OFF'}`;
  });

  queueFilterTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    currentTab = btn.dataset.tab;
    queueFilterTabs.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderQueue();
  });

  clearQueueBtn.addEventListener('click', () => {
    receivedJobs.length = 0;
    renderQueue();
  });

  queueList.addEventListener('click', (e) => {
    const printBtn = e.target.closest('[data-print-id]');
    if (printBtn) {
      const job = receivedJobs.find((j) => j.id === printBtn.dataset.printId);
      if (job) showPrintPopup(job);
      return;
    }

    const delBtn = e.target.closest('[data-delete-id]');
    if (delBtn) {
      deleteJob(delBtn.dataset.deleteId);
    }
  });

  instantPrintBtn.addEventListener('click', () => {
    if (activePopupJob) printJob(activePopupJob);
  });

  popupColorInput.addEventListener('change', updatePopupPrintSettings);
  popupCopiesInput.addEventListener('input', updatePopupPrintSettings);

  openPreviewBtn.addEventListener('click', () => {
    if (activePreviewUrl) window.open(activePreviewUrl, '_blank', 'noopener');
  });

  closePopupBtn.addEventListener('click', closePopup);
  printPopup.addEventListener('click', (e) => {
    if (e.target === printPopup) closePopup();
  });

  // Cloud Setup Modal
  function openCloudSetupModal() {
    cfgSupabaseUrl.value = cfg.SUPABASE_URL;
    cfgSupabaseKey.value = cfg.SUPABASE_ANON_KEY;
    cloudModal.hidden = false;
  }

  openCloudSetupBtn.addEventListener('click', openCloudSetupModal);

  closeCloudModalBtn.addEventListener('click', () => { cloudModal.hidden = true; });
  cloudModal.addEventListener('click', (e) => {
    if (e.target === cloudModal) cloudModal.hidden = true;
  });

  saveCloudBtn.addEventListener('click', () => {
    const updated = {
      SUPABASE_URL: cfgSupabaseUrl.value.trim().replace(/\/+$/, ''),
      SUPABASE_ANON_KEY: cfgSupabaseKey.value.trim()
    };
    localStorage.setItem(CLOUD_OVERRIDE_KEY, JSON.stringify(updated));
    cfg = getConfig();
    const currentShop = availableShops.find((shop) => shop.id === activeShopId);
    if (currentShop) setActiveShop(currentShop, false);
    updateHeaderAndStatus();
    startCloudPolling();
    loginErrorText.textContent = '';
    cloudModal.hidden = true;
  });

  resetCloudBtn.addEventListener('click', () => {
    localStorage.removeItem(CLOUD_OVERRIDE_KEY);
    cfg = getConfig();
    const currentShop = availableShops.find((shop) => shop.id === activeShopId);
    if (currentShop) setActiveShop(currentShop, false);
    updateHeaderAndStatus();
    startCloudPolling();
    loginErrorText.textContent = '';
    cloudModal.hidden = true;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!printPopup.hidden) closePopup();
      if (!cloudModal.hidden) cloudModal.hidden = true;
    }
  });

  // Boot
  (async () => {
    try {
      if (await getAccessToken()) {
        await unlockAdmin();
        return;
      }
    } catch (error) {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
      loginErrorText.textContent = error.message || 'Could not restore the admin session.';
    }
    adminLockScreen.hidden = false;
    adminApp.hidden = true;
  })();
})();
