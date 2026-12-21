(() => {
  'use strict';

  const CHANNEL_NAME = 'xerox_instant_print';
  const STORAGE_KEY = 'xerox_latest_upload';
  const CLOUD_OVERRIDE_KEY = 'xerox_cloud_override';

  const params = new URLSearchParams(window.location.search);
  const baseCfg = window.XEROX_CONFIG || {};
  let overrideCfg = {};
  try {
    overrideCfg = JSON.parse(localStorage.getItem(CLOUD_OVERRIDE_KEY) || '{}');
  } catch {
    overrideCfg = {};
  }

  const cfg = {
    SHOP_ID: params.get('shop') || '',
    SHOP_NAME: overrideCfg.SHOP_NAME || baseCfg.SHOP_NAME || 'Smart Xerox & Print',
    SUPABASE_URL: (overrideCfg.SUPABASE_URL || baseCfg.SUPABASE_URL || '').replace(/\/+$/, ''),
    SUPABASE_ANON_KEY: overrideCfg.SUPABASE_ANON_KEY || baseCfg.SUPABASE_ANON_KEY || '',
    STORAGE_BUCKET: baseCfg.STORAGE_BUCKET || 'print-files'
  };

  let pendingFile = null;
  let colorMode = 'bw';
  let copies = 1;

  const shopTitleText = document.getElementById('shopTitleText');
  const dropzone = document.getElementById('customerDropzone');
  const fileInput = document.getElementById('customerFileInput');
  const selectedFileBox = document.getElementById('selectedFileBox');
  const selectedFileType = document.getElementById('selectedFileType');
  const selectedFileName = document.getElementById('selectedFileName');
  const selectedFileSize = document.getElementById('selectedFileSize');
  const clearSelectedBtn = document.getElementById('clearSelectedBtn');
  const copiesInput = document.getElementById('copiesInput');
  const uploadErrorText = document.getElementById('uploadErrorText');
  const sendToPrintBtn = document.getElementById('sendToPrintBtn');

  const uploadFormView = document.getElementById('uploadFormView');
  const uploadSuccessView = document.getElementById('uploadSuccessView');
  const successSummaryText = document.getElementById('successSummaryText');
  const sendAnotherBtn = document.getElementById('sendAnotherBtn');

  const customerQrCode = document.getElementById('customerQrCode');
  const customerQrUrlInput = document.getElementById('customerQrUrlInput');
  const copyCustomerQrBtn = document.getElementById('copyCustomerQrBtn');
  const printCustomerQrBtn = document.getElementById('printCustomerQrBtn');
  const printArea = document.getElementById('printArea');

  shopTitleText.textContent = 'Checking shop...';

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildSupabaseHeaders(key, extra = {}) {
    const headers = { apikey: key, ...extra };
    if (key && !key.startsWith('sb_publishable_')) {
      headers.Authorization = `Bearer ${key}`;
    }
    return headers;
  }

  async function validateShop() {
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !cfg.SHOP_ID) {
      blockShop('Invalid or missing shop link. Ask the shop for a valid QR code.');
      return false;
    }

    try {
      const response = await fetch(
        `${cfg.SUPABASE_URL}/rest/v1/print_public_shops?id=eq.${encodeURIComponent(cfg.SHOP_ID)}&select=id,name,is_active`,
        { headers: buildSupabaseHeaders(cfg.SUPABASE_ANON_KEY), cache: 'no-store' }
      );
      if (!response.ok) throw new Error('Could not validate this shop link.');
      const shops = await response.json();
      const shop = Array.isArray(shops) ? shops.find((item) => item.id === cfg.SHOP_ID) : null;
      if (!shop || shop.is_active !== true) {
        blockShop('This shop is invalid or temporarily disabled.');
        return false;
      }

      cfg.SHOP_NAME = shop.name;
      shopTitleText.textContent = cfg.SHOP_NAME;
      uploadFormView.hidden = false;
      sendToPrintBtn.disabled = true;
      return true;
    } catch (error) {
      blockShop(error.message || 'Could not validate this shop link.');
      return false;
    }
  }

  function blockShop(message) {
    shopTitleText.textContent = 'Shop unavailable';
    uploadFormView.hidden = true;
    uploadSuccessView.hidden = true;
    uploadErrorText.textContent = message;
    sendToPrintBtn.disabled = true;
  }

  function initCustomerQr() {
    const shareUrl = new URL('index.html', window.location.href);
    shareUrl.searchParams.set('shop', cfg.SHOP_ID);
    const urlStr = shareUrl.href;
    customerQrUrlInput.value = urlStr;

    customerQrCode.innerHTML = '';
    if (typeof window.QRCode === 'function') {
      new window.QRCode(customerQrCode, {
        text: urlStr,
        width: 210,
        height: 210,
        colorDark: '#0f172a',
        colorLight: '#ffffff',
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } else {
      customerQrCode.innerHTML = '<div style="font-size:0.8rem;color:#64748b;padding:12px;">QR library offline.<br/>Use link below.</div>';
    }
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function setFile(file) {
    uploadErrorText.textContent = '';
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      uploadErrorText.textContent = 'File is larger than 20 MB. Please choose a smaller file.';
      return;
    }

    pendingFile = file;
    const ext = (file.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
    selectedFileType.textContent = ext;
    selectedFileName.textContent = file.name;
    selectedFileSize.textContent = formatBytes(file.size);
    selectedFileBox.hidden = false;
    sendToPrintBtn.disabled = false;
  }

  function clearFile() {
    pendingFile = null;
    fileInput.value = '';
    selectedFileBox.hidden = true;
    sendToPrintBtn.disabled = true;
    uploadErrorText.textContent = '';
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read file'));
      reader.readAsDataURL(file);
    });
  }

  function readAsText(file) {
    return new Promise((resolve) => {
      if (!file.type.startsWith('text/') && !file.name.toLowerCase().endsWith('.txt')) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    });
  }

  async function uploadToSupabase(jobId) {
    const safeName = pendingFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const shopFolder = encodeURIComponent(cfg.SHOP_ID);
    const jobFolder = encodeURIComponent(jobId);
    const fileName = encodeURIComponent(safeName);
    const objectPath = `${shopFolder}/${jobFolder}/${fileName}`;
    const uploadEndpoint = `${cfg.SUPABASE_URL}/storage/v1/object/${cfg.STORAGE_BUCKET}/${objectPath}`;

    const storageRes = await fetch(uploadEndpoint, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.SUPABASE_ANON_KEY, {
        'Content-Type': pendingFile.type || 'application/octet-stream'
      }),
      body: pendingFile
    });

    if (!storageRes.ok) {
      const errText = await storageRes.text();
      throw new Error(`Storage upload failed: ${errText}`);
    }

    const row = {
      id: jobId,
      shop_id: cfg.SHOP_ID,
      file_name: pendingFile.name,
      file_type: pendingFile.type || 'application/octet-stream',
      file_size: pendingFile.size,
      color_mode: colorMode,
      copies,
      storage_path: `${cfg.SHOP_ID}/${jobId}/${safeName}`,
      status: 'pending'
    };

    const dbRes = await fetch(`${cfg.SUPABASE_URL}/rest/v1/print_jobs`, {
      method: 'POST',
      headers: buildSupabaseHeaders(cfg.SUPABASE_ANON_KEY, {
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      }),
      body: JSON.stringify(row)
    });

    if (!dbRes.ok) {
      const errText = await dbRes.text();
      throw new Error(`Database insert failed: ${errText}`);
    }
  }

  async function dispatchFile() {
    if (!pendingFile) return;

    uploadErrorText.textContent = '';
    sendToPrintBtn.disabled = true;
    sendToPrintBtn.textContent = 'Uploading...';

    const jobId = `JOB-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    try {
      const useCloud = Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);

      if (useCloud) {
        await uploadToSupabase(jobId);
      } else {
        const [dataUrl, textContent] = await Promise.all([
          readAsDataUrl(pendingFile),
          readAsText(pendingFile)
        ]);

        const job = {
          id: jobId,
          shopId: cfg.SHOP_ID,
          name: pendingFile.name,
          size: pendingFile.size,
          type: pendingFile.type || 'application/octet-stream',
          colorMode,
          copies,
          dataUrl,
          textContent,
          receivedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };

        if (window.opener && !window.opener.closed) {
          window.opener.postMessage({ channel: CHANNEL_NAME, job }, '*');
        }

        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel(CHANNEL_NAME);
          bc.postMessage({ job });
          bc.close();
        }

        try {
          if (dataUrl.length < 4.5 * 1024 * 1024) {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(job));
          }
        } catch {
          // Ignore quota issues
        }
      }

      const colorLabel = colorMode === 'color' ? 'Color' : 'B&W';
      successSummaryText.textContent = `${pendingFile.name} (${colorLabel} • ${copies} ${copies === 1 ? 'copy' : 'copies'}) sent to shop screen!`;
      uploadFormView.hidden = true;
      uploadSuccessView.hidden = false;
    } catch (err) {
      uploadErrorText.textContent = err.message || 'Upload failed. Please try again.';
    } finally {
      sendToPrintBtn.textContent = 'Send to Print';
      sendToPrintBtn.disabled = !pendingFile;
    }
  }

  // Upload Events
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setFile(e.dataTransfer.files[0]);
    }
  });

  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      setFile(e.target.files[0]);
    }
  });

  clearSelectedBtn.addEventListener('click', clearFile);

  document.querySelectorAll('.choice-btn[data-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      colorMode = btn.dataset.color;
      document.querySelectorAll('.choice-btn[data-color]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  document.getElementById('decCopiesBtn').addEventListener('click', () => {
    copies = Math.max(1, copies - 1);
    copiesInput.value = copies;
  });

  document.getElementById('incCopiesBtn').addEventListener('click', () => {
    copies = Math.min(100, copies + 1);
    copiesInput.value = copies;
  });

  copiesInput.addEventListener('input', () => {
    copies = Math.max(1, Math.min(100, parseInt(copiesInput.value, 10) || 1));
  });

  sendToPrintBtn.addEventListener('click', dispatchFile);

  sendAnotherBtn.addEventListener('click', () => {
    clearFile();
    uploadSuccessView.hidden = true;
    uploadFormView.hidden = false;
  });

  // QR Actions
  copyCustomerQrBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(customerQrUrlInput.value);
      copyCustomerQrBtn.textContent = 'Copied';
      setTimeout(() => { copyCustomerQrBtn.textContent = 'Copy'; }, 1400);
    } catch {
      alert(customerQrUrlInput.value);
    }
  });

  printCustomerQrBtn.addEventListener('click', () => {
    const qrCanvas = customerQrCode.querySelector('canvas');
    const qrImg = customerQrCode.querySelector('img');
    const qrDataSrc = qrCanvas ? qrCanvas.toDataURL('image/png') : (qrImg ? qrImg.src : '');
    if (!qrDataSrc) {
      alert('QR code is not ready yet.');
      return;
    }

    printArea.innerHTML = `
      <div class="qr-poster-print">
        <h2>${escapeHtml(cfg.SHOP_NAME)}</h2>
        <h1>SCAN TO PRINT</h1>
        <p>1. Scan QR with Phone Camera &nbsp;•&nbsp; 2. Upload PDF / Photo &nbsp;•&nbsp; 3. Choose B&amp;W or Color &amp; Copies</p>
        <img src="${qrDataSrc}" alt="Shop QR Code" />
        <div class="poster-note">No Phone Number or App Needed</div>
      </div>
    `;
    window.print();
  });

  (async () => {
    const validShop = await validateShop();
    if (validShop) initCustomerQr();
  })();
})();
