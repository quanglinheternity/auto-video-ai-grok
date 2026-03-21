// ===== GROK AUTOMATION v3 - CONTENT SCRIPT =====
(function () {
  'use strict';
  if (window.__GROK_V3__) return;
  window.__GROK_V3__ = true;

  // ===== STATE =====
  let STOP = false;
  let CFG = null;

  // ===== COMMS =====
  const send = (type, payload = {}) => {
    try { chrome.runtime.sendMessage({ type, ...payload }); } catch (_) { }
  };
  const log = (text, level = 'info') => send('LOG', { text, level });
  const prog = (val) => send('PROGRESS', { value: val });
  const qUpd = (idx, status) => send('QUEUE_UPDATE', { idx, status });
  const done = () => send('DONE');
  const err = (text) => send('ERROR', { text });

  // ===== SELECTORS — bilingual via settings =====
  const S = {
    videoBtn() { return CFG?.settings?.videoBtn === 'en' ? 'Edit' : 'Chỉnh sửa'; },
    moreBtn() { return CFG?.settings?.moreBtn === 'en' ? 'More' : 'Tùy chọn khác'; },
    upscaleLabel() { return CFG?.settings?.upscaleLabel === 'en' ? 'Upscale video' : 'Nâng cấp video'; },
    skipBtn() { return CFG?.settings?.skipBtn === 'en' ? 'Skip' : 'Bỏ qua'; },
  };

  // ===== UTILS =====
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const chkStop = () => { if (STOP) throw 'STOPPED'; };

  async function waitFor(fn, timeout = 30000, interval = 300) {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      try {
        const res = fn();
        if (res) return res;
      } catch (e) {
        // Log errors only occasionally to avoid spam
        if (Math.random() < 0.1) console.warn('[GrokAuto] Error in waitFor:', e);
      }
      await sleep(interval);
    }
    return null;
  }

  function deepQuery(selector, root = document) {
    const el = root.querySelector(selector);
    if (el) return el;
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) {
        const found = deepQuery(selector, node.shadowRoot);
        if (found) return found;
      }
    }
    return null;
  }

  function deepQueryAll(selector, root = document) {
    let results = [...root.querySelectorAll(selector)];
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) {
        results = results.concat(deepQueryAll(selector, node.shadowRoot));
      }
    }
    return results;
  }

  function setVal(el, v) {
    const setter = Object.getOwnPropertyDescriptor(el.__proto__, 'value')?.set;
    if (setter) setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function click(el) {
    if (!el) return;
    try { el.focus && el.focus(); } catch (e) { }
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    ['pointerenter', 'pointerover', 'pointerdown', 'mousedown', 'mouseup', 'click', 'pointerup'].forEach(t => {
      try {
        el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      } catch (e) { }
    });
    try { el.click && el.click(); } catch (e) { }
  }

  // ===== WAIT FOR POST PAGE =====
  async function waitPostPage(timeout = 30000) {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      if (location.href.includes('/imagine/post/')) return true;
      await sleep(300);
    }
    return false;
  }

  // ===== WAIT FOR PROMPT BOX =====
  async function waitPromptBox(timeout = 20000) {
    return waitFor(() => {
      for (const sel of [
        'div.tiptap.ProseMirror',
        'div.ProseMirror',
        'div[contenteditable="true"]',
        '[data-placeholder*="Nhập để chỉnh sửa"]',
        '[data-placeholder*="Type to edit"]',
        'textarea[placeholder*="video"]',
        'textarea[aria-label*="video"]',
        'textarea'
      ]) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
      return null;
    }, timeout);
  }

  // ===== WAIT FOR IMAGE PROCESSED (after upload) =====
  async function waitImageProcessed(timeout = 30000) {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      const editBtn =
        deepQuery('button[aria-label="Edit"]') ||
        deepQuery('button[aria-label="Chỉnh sửa hình ảnh"]');
      const preview = deepQuery('img[src*="blob:"]');

      if ((editBtn && editBtn.offsetParent) || (preview && preview.offsetParent)) {
        await sleep(1500);
        return true;
      }
      await sleep(500);
    }
    return false;
  }

  async function waitDraftImageLoaded(timeout = 30000) {
    log('⏳ Chờ ảnh upload xong (kiểm tra nút Remove)...', 'info');
    const res = await waitFor(() => {
      const removeBtn = deepQuery('button[aria-label="Remove image"]') ||
        deepQuery('button[aria-label*="Remove"]');
      const loader = deepQuery('.animate-spin');
      if (removeBtn && !loader) return true;
      return false;
    }, timeout);

    if (res) {
      log('📸 Ảnh đã load xong!', 'ok');
      await sleep(800);
      return true;
    }
    log('⚠️ Cảnh báo: Đợi ảnh load xong bị timeout...', 'warn');
    return false;
  }

  // ===== VIDEO SETTINGS CONFIGURATION =====
  async function selectSettingOption(label, timeout = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      chkStop();

      // 1. Thử tìm trong các nhóm nút Radio (vd: Chế độ tạo, Độ phân giải)
      const radioBtns = [...deepQueryAll('button[role="radio"]')];
      const radio = radioBtns.find(el => el.textContent?.trim().includes(label));
      if (radio && radio.offsetParent) {
        if (radio.getAttribute('aria-checked') !== 'true') {
          click(radio);
          await sleep(600);
        }
        return true;
      }

      // 2. Thử tìm trong Menu Dropdown đang mở (vd: Tỷ lệ khung hình, Upscale)
      const menu = deepQuery('div[role="menu"][data-state="open"]');
      if (menu) {
        const item = [...deepQueryAll('[role="menuitem"], button', menu)]
          .find(el => {
            const txt = el.textContent?.trim();
            return txt && txt.includes(label) && el.offsetParent !== null;
          });
        if (item) {
          click(item);
          await sleep(600);
          return true;
        }
      }
      await sleep(400);
    }
    return false;
  }

  async function configureVideoSettings() {
    const duration = CFG?.settings?.duration || '6s';
    const quality = CFG?.settings?.quality || '480p';
    const aspect = CFG?.settings?.aspect || '9:16';

    log(`⚙️ Đang cấu hình video (Dài: ${duration}, CL: ${quality}, TL: ${aspect})...`, 'info');

    // 1. Đảm bảo chọn đúng Chế độ tạo: Video (Trực tiếp)
    await selectSettingOption('Video');

    // 2. Chọn Thời lượng video (Trực tiếp)
    await selectSettingOption(duration);

    // 3. Chọn Độ phân giải (Trực tiếp)
    await selectSettingOption(quality);

    // 4. Chọn Tỷ lệ khung hình (Click dropdown trước rồi mới chọn)
    const aspectBtn = deepQuery('button[aria-label="Tỷ lệ khung hình"]') ||
      deepQuery('button[id*="aspect"]');
    if (aspectBtn) {
      const current = aspectBtn.textContent?.trim();
      if (!current.includes(aspect)) {
        click(aspectBtn);
        await sleep(800);
        await selectSettingOption(aspect);
      }
    }

    log('🎬 Click nút Tạo video...', 'info');
    // Với giao diện mới, ta thử tìm nút "Tạo video" để nhấn nếu có
    await selectSettingOption('Tạo video');
  }

  // ===== WAIT FOR MAIN PROMPT INPUT (text modes) =====
  async function waitMainPromptBox(timeout = 15000) {
    return waitFor(() => {
      // Try to find the main text input on the /imagine page
      for (const sel of [
        'textarea[placeholder*="Imagine"]',
        'textarea[placeholder*="imagine"]',
        'textarea[placeholder*="Describe"]',
        'textarea[placeholder*="prompt"]',
        'textarea[data-testid="chat-input"]',
        'div[contenteditable="true"]',
        'textarea'
      ]) {
        const el = deepQuery(sel);
        if (el?.offsetParent) return el;
      }
      return null;
    }, timeout);
  }

  async function setVideoPrompt(prompt) {
    const box = await waitPromptBox(20000);
    if (!box) throw 'Không tìm thấy ô nhập prompt';

    log(`📝 Nhập prompt: ${prompt.substring(0, 30)}...`, 'info');
    box.focus(); await sleep(200);

    if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
      setVal(box, ''); await sleep(100);
      setVal(box, prompt);
    } else {
      // contenteditable / ProseMirror
      box.innerHTML = `<p>${prompt}</p>`;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }

    await sleep(400);
    box.blur(); await sleep(500);
    log('📝 Đã nhập prompt xong!', 'dim');
  }

  // ===== SEND PROMPT (video modes) =====
  async function sendVideoPrompt(prompt) {
    await setVideoPrompt(prompt);

    const btn = await waitFor(() => {
      const el =
        deepQuery('button[aria-label="Submit"]') ||
        deepQuery(`button[aria-label="${S.videoBtn()}"]`) ||
        deepQuery('button[aria-label="Make video"]') ||
        deepQuery('button[aria-label="Chỉnh sửa"]') ||
        deepQuery('button[aria-label="Edit"]') ||
        deepQuery('button[aria-label="Tạo video"]') ||
        deepQuery('button[aria-label="Create video"]');
      return el?.offsetParent ? el : null;
    }, 12000);

    if (!btn) throw `Không thấy nút "${S.videoBtn()}"`;
    click(btn);
  }

  // ===== SEND PROMPT (text-to-image / text-to-video without frame) =====
  async function sendTextPrompt(prompt) {
    const box = await waitMainPromptBox(15000);
    if (!box) throw 'Không tìm thấy ô nhập prompt';
    box.focus(); await sleep(80);

    if (box.tagName === 'TEXTAREA') {
      setVal(box, prompt);
    } else {
      // contenteditable
      box.textContent = prompt;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleep(300);

    // Find & click submit button
    const submitBtn = await waitFor(() => {
      return (
        deepQuery('button[aria-label="Submit"]') ||
        deepQuery('button[type="submit"]') ||
        deepQuery('button[aria-label*="Send"]') ||
        deepQuery('button[aria-label*="Gửi"]') ||
        [...deepQueryAll('button')].find(b => {
          const t = b.textContent.trim();
          return (t === 'Generate' || t === 'Tạo' || t === 'Create' || t === 'Send' || t === 'Submit') && b.offsetParent;
        })
      );
    }, 8000);

    if (submitBtn) click(submitBtn);
    else {
      // Try pressing Enter
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    }
  }

  // ===== WAIT VIDEO READY =====
  async function waitVideoReady(timeout = 180000) {
    const start = Date.now();

    while (Date.now() - start < timeout) {
      chkStop();

      // 1️⃣ Auto Skip nếu có
      const skip = [...deepQueryAll('button')]
        .find(b => {
          const txt = b.textContent.trim();
          return txt === S.skipBtn() || txt === 'Skip' || txt === 'Bỏ qua';
        });

      if (skip && skip.offsetParent !== null) {
        skip.click();
        await sleep(800);
        continue;
      }

      // 2️⃣ Nếu còn chữ "Đang tạo" hoặc còn nút Hủy video => chưa xong
      const generating = document.body.innerText.includes('Đang tạo') || document.body.innerText.includes('Generating');
      const cancelBtn = [...deepQueryAll('button')]
        .find(b => {
          const t = b.textContent.trim();
          return t === 'Hủy video' || t === 'Cancel video' || t === 'Cancel' || t === 'Discard' || t === 'Stop generating';
        });

      if (generating || cancelBtn) {
        log('Video chưa render xong');
        await sleep(800);
        continue;
      }

      // 3️⃣ Tìm nút More
      const more =
        deepQuery('button[aria-label="Tùy chọn khác"]') ||
        deepQuery('button[aria-label="More"]');

      // 4️⃣ Tìm nút Edit
      const moreEdit =
        deepQuery('button[aria-label="Edit"]') ||
        deepQuery('button[aria-label="Chỉnh sửa hình ảnh"]');

      if (
        more &&
        more.offsetParent !== null &&
        getComputedStyle(more).pointerEvents !== 'none' &&
        moreEdit &&
        moreEdit.offsetParent !== null
      ) {
        return more;
      }

      await sleep(600);
    }

    throw '⏰ Timeout: video chưa render xong sau 3 phút';
  }

  // ===== WAIT IMAGE READY =====
  async function waitImageReady(timeout = 60000) {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      // Look for rendered image(s) that aren't skeleton/loading
      const imgs = [...deepQueryAll('img[src*="blob:"], img[src*="https://"]')]
        .filter(img => img.naturalWidth > 100 && img.naturalHeight > 100 && img.offsetParent);
      if (imgs.length > 0) return imgs;
      await sleep(500);
    }
    throw '⏰ Timeout: ảnh chưa render xong sau 1 phút';
  }

  // ===== UPSCALE =====
  async function upscaleVideo(moreBtn) {
    if (!moreBtn) return false;
    log('🎬 Mở menu tùy chọn...', 'dim');
    click(moreBtn);
    await sleep(1000);
    const success = await clickUpscaleMenu(15000);
    if (success) {
      log('🎬 Đã chọn Nâng cấp video', 'dim');
      return true;
    }
    return false;
  }

  async function clickUpscaleMenu(timeout = 20000) {
    const label = S.upscaleLabel();
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      const menu = deepQuery('div[role="menu"][data-state="open"]');
      if (menu) {
        const item = [...deepQueryAll('[role="menuitem"]', menu)]
          .find(el => {
            const txt = el.textContent?.trim();
            if (txt !== label && txt !== 'Nâng cấp video' && txt !== 'Upscale video') return false;
            if (el.getAttribute('aria-disabled') === 'true') return false;
            if (el.classList.contains('opacity-50') || el.classList.contains('pointer-events-none')) return false;
            return true;
          });
        if (item) { item.click(); return true; }
      }
      await sleep(300);
    }
    return false;
  }

  function isHD() {
    return [...deepQueryAll('div')]
      .some(el => el.textContent?.trim() === 'HD');
  }

  async function waitHD(timeout = 180000) {
    const t = Date.now();
    while (Date.now() - t < timeout) {
      chkStop();
      if (isHD()) return true;
      await sleep(1500);
    }
    throw '⏰ Timeout upscale HD (3 phút)';
  }

  // ===== GET VIDEO URL =====
  function getVideoUrl() {
    // 1. Prioritize HD video with explicit ID
    const hdVideo = deepQuery('video#hd-video');
    if (hdVideo && hdVideo.src && hdVideo.offsetParent && getComputedStyle(hdVideo).visibility !== 'hidden') {
      return hdVideo.src;
    }

    // 2. Look for any visible video with a valid source
    const videos = [...deepQueryAll('video')]
      .filter(v => v.src && v.offsetParent && getComputedStyle(v).visibility !== 'hidden');

    if (videos.length > 0) {
      // If we have multiple, the one with "hd" in ID or class is likely the one after upscale
      const best = videos.find(v => v.id.includes('hd') || v.className.includes('hd')) || videos[0];
      return best.src;
    }

    return null;
  }

  // ===== FILENAME =====
  function buildFilename(baseName, videoIndex, piIndex, settings, resultIndex, totalResults) {
    let base = baseName.replace(/\.[^/.]+$/, '');
    if (settings?.customFileName) {
      base = settings.customFileName.replace(/\.[^/.]+$/, '');
    }

    let name;
    switch (settings?.naming) {
      case 'timestamp': name = `${base}_${Date.now()}`; break;
      case 'both': name = `${base}_vi${videoIndex}_${Date.now()}`; break;
      default: name = `${base}_vi${videoIndex}_pi${piIndex + 1}`; break;
    }

    if (totalResults > 1 && resultIndex !== undefined) {
      name += `_r${resultIndex}`;
    }

    return name + ".mp4";
  }

  // ===== DOWNLOAD =====
  function download(url, filename, folder) {
    const fullPath = `${folder || 'GrokFashion'}/${filename}`;
    log(`📡 Gửi lệnh download: ${fullPath}`, 'dim');
    send('DOWNLOAD', { url, filename: fullPath });
  }

  // ===== UPLOAD IMAGE =====
  async function uploadImage(fileData) {
    log('🖱 Đang tìm ô upload ảnh (hỗ trợ Shadow DOM)...', 'dim');
    const input = await waitFor(
      () => {
        const selectors = [
          'input[type="file"]',
          'input[accept*="image"]',
          '#file-upload-input',
          'div[role="button"] input',
          'label input[type="file"]'
        ];
        for (const s of selectors) {
          const el = deepQuery(s);
          if (el) {
            log(`🎯 Tìm thấy ô upload: ${s}`, 'dim');
            return el;
          }
        }
        return null;
      },
      20000
    );

    if (!input) {
      log('❌ Không tìm thấy ô upload sau 20 giây!', 'err');
      throw 'Không tìm thấy ô chọn ảnh (input[type="file"])';
    }

    log(`📤 Đang nạp dữ liệu: ${fileData.name}...`, 'dim');
    try {
      const res = await fetch(fileData.data);
      const blob = await res.blob();
      const file = new File([blob], fileData.name, { type: fileData.type });

      log('🧬 Đang gán file vào input...', 'dim');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;

      log('📡 Đang kích hoạt sự kiện (change/input)...', 'dim');
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('input', { bubbles: true }));

      await sleep(1500);
      log(`✅ Đã nạp ảnh ${fileData.name} xong!`, 'ok');
    } catch (e) {
      log(`❌ Lỗi khi nạp ảnh: ${e}`, 'err');
      throw e;
    }
  }

  // ===== NAVIGATE BACK =====
  async function goBackToImagine() {
    const a = document.querySelector('a[href="/imagine"]');
    if (a) click(a); else history.back();
    await sleep(2000);
  }

  // ===== BATCH: FRAME → VIDEO / IMAGE → IMAGE =====
  async function runBatchWithImages(files) {
    const { prompts, settings, delay } = CFG || {};
    if (!files || !files.length) throw 'Danh sách file trống hoặc không hợp lệ';
    if (!prompts || !prompts.length) throw 'Chưa nhập prompt để bắt đầu batch';

    const qty = settings?.qty || 1;
    const folder = settings?.folder || 'GrokFashion';
    const doUpscale = settings?.upscale !== false;
    const skipIfHD = settings?.skipHD !== false;
    const total = files.length * qty * prompts.length;
    let done_Count = 0, qIdx = 0;

    log(`📦 ${files.length} ảnh × ${qty} video × ${prompts.length} prompt = ${total} tác vụ`, 'info');

    for (let fi = 0; fi < files.length; fi++) {
      const file = files[fi];

      for (let vi = 1; vi <= qty; vi++) {
        chkStop();
        for (let pi = 0; pi < prompts.length; pi++) {
          chkStop();
          const prompt = prompts[pi];
          const currentQIdx = qIdx++;

          qUpd(currentQIdx, 'running');
          log(`🎬 Tác vụ ${vi}.${pi + 1} — Video ${vi}/${qty} — Prompt ${pi + 1}/${prompts.length}`, 'info');

          try {
            // STEP 0: Đảm bảo đang ở trang Draft
            if (!window.location.href.includes('/imagine') || window.location.href.includes('/post/')) {
              log('🏠 Quay lại trang Draft...', 'dim');
              await goBackToImagine();
              await sleep(1500);
            }

            // STEP 1: Upload ảnh
            log(`🖼 Upload: ${file.name}`, 'info');
            await uploadImage(file);
            await waitDraftImageLoaded(25000);

            // STEP 2: Nhập Prompt và Cấu hình ngay tại trang Draft
            await setVideoPrompt(prompt);
            await sleep(800);
            await configureVideoSettings();

            // STEP 3: Click nút Gửi (Imagine/Submit) để sang trang Post
            log('🚀 Bấm nút Gửi (Imagine)...', 'info');
            const submitBtn = await waitFor(() => {
              const btn =
                deepQuery('button[aria-label="Imagine labels.Imagine"]') ||
                deepQuery('button[aria-label="Imagine"]') ||
                deepQuery('button[aria-label="Submit"]') ||
                deepQuery('button[type="submit"]') ||
                deepQuery('button[aria-label="Gửi"]');
              return btn?.offsetParent ? btn : null;
            }, 10000);

            if (submitBtn) {
              click(submitBtn);
              log('✅ Đã gửi!', 'dim');
            } else {
              log('⚠️ Không tìm thấy nút Submit, hy vọng trang đã tự chuyển...', 'warn');
            }

            // STEP 4: Chờ sang trang Post và đợi video
            await waitPostPage(25000);
            await sleep(2500);

            if (delay > 0) { log(`⏳ Delay ${delay}s...`, 'dim'); await sleep(delay * 1000); }
            await sleep(4000);

            log('⏳ Chờ video render...', 'info');
            await waitVideoReady(130000);

            // 🎞 Tìm danh sách thumbnail bên trái (snap-y)
            const thumbImgs = [...deepQueryAll('div.snap-y button img[alt*="Thumbnail"]')];
            const numResults = thumbImgs.length > 0 ? thumbImgs.length : 1;
            log(`🎞 Tìm thấy ${numResults} kết quả...`, 'info');

            for (let ri = 0; ri < numResults; ri++) {
              chkStop();
              if (thumbImgs.length > 0) {
                const btn = thumbImgs[ri].closest('button');
                if (btn) {
                  log(`▶️ Xử lý kết quả ${ri + 1}/${numResults}...`, 'dim');
                  click(btn);
                  await sleep(2500);
                }
              }

              const moreBtn = await waitVideoReady(60000);
              if (doUpscale) {
                log(`⬆️ Upscale HD (kết quả ${ri + 1})...`, 'info');
                const resScale = await upscaleVideo(moreBtn);
                if (resScale) await waitHD(180000);
              }

              const url = getVideoUrl();
              if (url) {
                const filename = buildFilename(file.name, vi, pi, settings, ri + 1, numResults);
                download(url, filename, folder);
                log(`💾 Download: ${filename}`, 'ok');
              } else {
                log(`⚠️ Không lấy được video URL cho kết quả ${ri + 1}`, 'warn');
              }
            }

            qUpd(currentQIdx, 'done');
          } catch (e) {
            if (e === 'STOPPED') throw e;
            log(`❌ Lỗi: ${e}`, 'err');
            qUpd(currentQIdx, 'error');
          }

          done_Count++;
          prog(Math.round((done_Count / total) * 100));

          // STEP 5: Luôn quay lại trang Draft để làm video tiếp theo
          log('🏠 Quay lại Draft để tiếp tục...', 'dim');
          await goBackToImagine();
          await sleep(2000);
        }
      }
    }
  }

  // ===== BATCH: TEXT → VIDEO / TEXT → IMAGE =====
  async function runBatchTextOnly() {
    const { prompts, settings, delay } = CFG;
    const qty = settings?.qty || 3;
    const folder = settings?.folder || 'GrokFashion';
    const total = qty * prompts.length;
    let done_ = 0, qIdx = 0;

    log(`📝 ${prompts.length} prompts × ${qty} = ${total} tác vụ`, 'info');

    for (let vi = 1; vi <= qty; vi++) {
      chkStop();
      for (let pi = 0; pi < prompts.length; pi++) {
        chkStop();
        const prompt = prompts[pi];
        const currentQIdx = qIdx++;

        qUpd(currentQIdx, 'running');
        log(`✨ Lần ${vi}/${qty} — Prompt ${pi + 1}/${prompts.length}`, 'info');

        try {
          await sendTextPrompt(prompt);

          if (delay > 0) { log(`⏳ Delay ${delay}s...`, 'dim'); await sleep(delay * 1000); }
          await sleep(3000);

          if (CFG.mode === 'text-video') {
            log('⏳ Chờ video render...', 'info');
            const moreBtn = await waitVideoReady(130000);
            const url = getVideoUrl();
            if (url) {
              const filename = buildFilename(`text_p${pi + 1}`, vi, pi, settings);
              download(url, filename, folder);
              log(`💾 Download: ${filename}`, 'ok');
            }
          } else {
            // text-to-image
            log('⏳ Chờ ảnh render...', 'info');
            await waitImageReady(60000);
            log('✅ Ảnh đã tạo xong!', 'ok');
            // Note: image download requires user to manually save or we grab blob URLs
            const imgs = [...document.querySelectorAll('img')]
              .filter(img => img.naturalWidth > 200 && img.src.startsWith('http'));
            if (imgs.length) {
              imgs.forEach((img, i) => {
                const filename = `${folder}/text_img_v${vi}_p${pi + 1}_${i + 1}.jpg`;
                send('DOWNLOAD', { url: img.src, filename });
                log(`💾 Download ảnh: ${filename}`, 'ok');
              });
            }
          }

          qUpd(currentQIdx, 'done');
        } catch (e) {
          if (e === 'STOPPED') throw e;
          log(`❌ Lỗi: ${e}`, 'err');
          qUpd(currentQIdx, 'error');
        }

        done_++;
        prog(Math.round((done_ / total) * 100));
        await sleep(1500);
      }
    }
  }

  // ===== MAIN ENTRY =====
  async function start({ files, config }) {
    CFG = config;
    STOP = false;

    log('🚀 OK: Đã nhận lệnh từ extension!', 'ok');
    await sleep(500);

    try {
      const mode = config.mode || 'frame-video';
      if (mode === 'frame-video' || mode === 'image-image') {
        await runBatchWithImages(files);
      } else {
        await runBatchTextOnly();
      }
      if (!STOP) done();
    } catch (e) {
      if (e === 'STOPPED') log('⏹ Đã dừng', 'warn');
      else err(String(e));
    }
  }

  // ===== LISTEN =====
  window.addEventListener('GROK_START', e => start(e.detail));
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'STOP') {
      STOP = true;
      sendResponse({ status: 'stopping' });
    }
    if (msg.type === 'START_BATCH') {
      log('🚀 OK: Đã nhận lệnh qua Messaging!', 'ok');
      start({ files: msg.files, config: msg.config });
      sendResponse({ status: 'started' });
    }
    return true; // Keep channel open if needed
  });

  // ===== FLOATING FAB =====
  // Remove old FAB if exists
  // document.getElementById('grok-fab')?.remove();

  // const fab = document.createElement('button');
  // fab.id = 'grok-fab';
  // fab.innerHTML = '🎬';
  // fab.title = 'Grok Automation — Mở Side Panel';
  // Object.assign(fab.style, {
  //   position: 'fixed', bottom: '22px', right: '22px', zIndex: '99999',
  //   width: '46px', height: '46px', border: 'none', borderRadius: '50%',
  //   background: 'linear-gradient(135deg,#00e87a,#00b4d8)',
  //   fontSize: '20px', cursor: 'pointer',
  //   boxShadow: '0 4px 20px rgba(0,232,122,.4)',
  //   display: 'flex', alignItems: 'center', justifyContent: 'center',
  //   transition: 'transform .2s, box-shadow .2s'
  // });
  // fab.addEventListener('mouseenter', () => {
  //   fab.style.transform = 'scale(1.1)';
  //   fab.style.boxShadow = '0 6px 28px rgba(0,232,122,.6)';
  // });
  // fab.addEventListener('mouseleave', () => {
  //   fab.style.transform = 'scale(1)';
  //   fab.style.boxShadow = '0 4px 20px rgba(0,232,122,.4)';
  // });
  // fab.addEventListener('click', () => {
  //   // Tell background to open side panel
  //   chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
  // });
  // document.body.appendChild(fab);

  console.log('[GrokAuto v3] ✅ Ready — FAB active');
})();
