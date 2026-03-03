// content_grok.js — Inject vào https://grok.com/imagine*
// Nhận lệnh từ Python (qua bgAPI → sendToContent) và thao tác DOM Grok

const log = (msg) => {
  chrome.runtime.sendMessage({ type: "LOG", data: `[GROK] ${msg}` });
  console.log("[GROK CS]", msg);
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── Helpers DOM ──
function setNativeValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(el.__proto__, "value")?.set;
  if (setter) setter.call(el, value);
}

function humanClick(el) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  ["pointerdown", "mousedown", "mouseup", "click"].forEach(t =>
    el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
  );
}

async function waitEl(sels, timeout = 20000, visible = true) {
  const selList = Array.isArray(sels) ? sels : [sels];
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const sel of selList) {
      const el = document.querySelector(sel);
      if (el && (!visible || el.offsetParent !== null)) return el;
    }
    await sleep(300);
  }
  return null;
}

function isHD() {
  return [...document.querySelectorAll("div")]
    .some(d => d.textContent?.trim() === "HD");
}

// Kiểm tra video đã render xong: có thẻ <video> với src thực sự
function getReadyVideo() {
  const videos = [...document.querySelectorAll("video[src]")];
  return videos.find(v => {
    const src = v.src || "";
    // Phải có src thực (blob hoặc https), không phải rỗng hoặc chính trang hiện tại
    if (!src || src === "" || src === location.href) return false;
    // Bỏ qua các video placeholder hoặc thumbnail nhỏ
    if (src.startsWith('data:')) return false;

    // Kiểm tra visibility
    const style = window.getComputedStyle(v);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  }) || null;
}

function getMoreBtn() {
  // Tìm bằng aria-label (VN hoặc EN)
  const byLabel = document.querySelector(
    'button[aria-label="Tùy chọn khác"], button[aria-label="More options"], button[aria-label="More"]'
  );
  if (byLabel && byLabel.offsetParent && !byLabel.closest(".pointer-events-none")) return byLabel;

  // Fallback: tìm button chứa icon "..." (ellipsis) gần video
  const video = getReadyVideo();
  if (!video) return null;
  const container = video.closest('[class]') || video.parentElement;
  if (!container) return null;
  const btns = [...container.querySelectorAll('button')];
  return btns.find(b => b.offsetParent && !b.disabled) || null;
}

async function waitVideoReady(timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    // Bỏ qua survey nếu có
    const skip = [...document.querySelectorAll("button")]
      .find(b => b.textContent?.trim() === "Bỏ qua" && b.offsetParent);
    if (skip) { skip.click(); await sleep(800); continue; }

    // Ưu tiên: phát hiện qua video element có src
    if (getReadyVideo()) return true;

    // Fallback cũ: tìm nút More
    if (getMoreBtn()) return true;

    await sleep(500);
  }
  return false;
}

async function clickUpscale(timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const menu = document.querySelector('div[role="menu"][data-state="open"]');
    if (menu) {
      const items = [...menu.querySelectorAll('[role="menuitem"]')];
      const upscale = items.find(el => {
        if (el.textContent?.trim() !== "Nâng cấp video") return false;
        if (el.getAttribute("aria-disabled") === "true") return false;
        return true;
      });
      if (upscale) { upscale.click(); return true; }
    }
    await sleep(300);
  }
  return false;
}

async function waitUpscaleDone(timeout = 300000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (isHD()) return true;
    await sleep(1500);
  }
  return false;
}

function getVideoUrl() {
  // Thử nhiều selector vì Grok đổi ID hoặc class liên tục
  const selectors = [
    'video#hd-video[src]',
    'video[src*="blob:"]',
    'video[src^="http"]',
    'video'
  ];

  for (const sel of selectors) {
    const v = document.querySelector(sel);
    const src = v?.src || "";
    if (src && src !== location.href && !src.startsWith('data:')) {
      // Kiểm tra visibility
      const style = window.getComputedStyle(v);
      if (style.display !== "none" && style.visibility !== "hidden") {
        return src;
      }
    }
  }
  return null;
}

// ── Lệnh nhận từ background ──
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.action) {

        // Kiểm tra trang sẵn sàng
        case "ping":
          sendResponse({ ok: true, url: location.href });
          break;

        // Upload ảnh (Python đã set file vào input qua Playwright)
        case "checkUploadReady": {
          const input = document.querySelector('input[type="file"]');
          sendResponse({ ok: !!input });
          break;
        }

        // Điền prompt và nhấn tạo video
        case "sendPrompt": {
          const { prompt, isFirst } = msg.data;
          log("=== DEBUG SENDPROMPT CALLED ===");
          log("Prompt nhận được: " + prompt);
          log("isFirst: " + isFirst);
          if (isFirst) {
            log("Kiểm tra chế độ Video...");
            // Tìm nút chọn chế độ Video nếu chưa chọn
            const videoTab = [...document.querySelectorAll('button, div[role="tab"]')]
              .find(el => {
                const text = (el.textContent || "").trim().toLowerCase();
                return (text === "video" || text === "tạo video") && el.offsetParent !== null;
              });

            if (videoTab) {
              const rect = videoTab.getBoundingClientRect();
              const isSelected = videoTab.getAttribute('aria-selected') === 'true' ||
                videoTab.classList.contains('bg-surface-active') ||
                videoTab.classList.contains('text-fg-active'); // Guessing classes based on common Grok UI

              if (!isSelected) {
                log("Đang chọn chế độ Video...");
                humanClick(videoTab);
                await sleep(1000);
              } else {
                log("Chế độ Video đã được chọn");
              }
            } else {
              log("⚠️ Không tìm thấy nút chọn chế độ Video, bỏ qua...");
            }

            log("Điền prompt — tìm textarea...");

            // === Dùng đúng selectors đã test được từ Grok.user.js ===
            const BOX_SELS = [
              'textarea[aria-label="Tạo video"]',
              'textarea[aria-label="Create video"]',
              'textarea[placeholder*="video" i]',
              'textarea[placeholder*="image" i]',
              'textarea',
            ];

            let box = null;
            // Thử ngay
            for (const sel of BOX_SELS) {
              const el = document.querySelector(sel);
              if (el && el.offsetParent !== null) { box = el; log(`✅ Ô nhập tìm thấy ngay: ${sel}`); break; }
            }

            // Chờ tối đa 10s nếu chưa thấy
            if (!box) {
              log("Chưa thấy textarea → chờ 10s...");
              box = await waitEl(BOX_SELS, 10000);
              if (box) log(`✅ Ô nhập tìm thấy sau chờ: ${box.tagName}`);
            }

            // Fallback contenteditable
            if (!box) {
              log("Thử contenteditable...");
              box = document.querySelector('[contenteditable="true"]');
              if (box && box.offsetParent !== null) {
                log(`✅ Dùng contenteditable: ${box.tagName}`);
              } else {
                box = null;
              }
            }

            if (!box) {
              // Debug: log tất cả textarea + contenteditable đang có
              const dbg = [...document.querySelectorAll('textarea, [contenteditable]')]
                .map(e => `${e.tagName} al="${e.getAfalsettribute('aria-label') || ''}" ph="${e.getAttribute('placeholder') || ''}"`)
                .join(' || ');
              log(`❌ KHÔNG THẤY ô nhập. Trên trang có: ${dbg || 'KHÔNG CÓ GÌ'}`);
              sendResponse({ ok: false, error: "Không tìm thấy ô nhập prompt" });
              return;
            }

            // === Điền prompt - dùng đúng logic Grok.user.js ===
            box.focus();
            await sleep(50);

            setNativeValue(box, "");
            box.dispatchEvent(new Event("input", { bubbles: true }));

            setNativeValue(box, prompt);
            box.dispatchEvent(new Event("input", { bubbles: true }));

            box.blur();
            await sleep(200);
          }

          // === Tìm nút Tạo video ===
          log("Tìm nút Tạo video...");
          let btn = null;

          // 1. Kiểm tra xem có Project Modal đang mở không -> Đóng nó lại
          const closeBtn = document.querySelector('button[aria-label="Close"], button[aria-label="Đóng"], button svg[viewBox*="0 0 24 24"]')?.closest('button');
          const isProjectModal = document.body.innerText.includes('Project name') || document.body.innerText.includes('Tên dự án');
          if (isProjectModal && closeBtn) {
            log("⚠️ Phát hiện Project Modal đang mở -> Đang đóng...");
            humanClick(closeBtn);
            await sleep(500);
          }

          // 2. Thử selector chính xác (ưu tiên tuyệt đối)
          const EXACT_BTN_SELS = [
            'button[aria-label="Tạo video"]',
            'button[aria-label="Create video"]',
            'button[aria-label="Make video"]',
            'button[aria-label="tạo video" i]',
            'button[aria-label="create video" i]',
            'button[aria-label="make video" i]',
          ];

          for (const sel of EXACT_BTN_SELS) {
            const el = document.querySelector(sel);
            if (el && el.offsetParent !== null && !el.disabled) {
              btn = el;
              log(`✅ Nút tìm thấy bằng selector chính xác: ${sel}`);
              break;
            }
          }

          // 3. Fallback: tìm theo text (Cẩn thận để không bấm trúng nút Create Project)
          if (!btn) {
            for (let i = 0; i < 20; i++) {
              const candidates = [
                ...document.querySelectorAll('button'),
                ...document.querySelectorAll('[role="button"]'),
              ];

              btn = candidates.find(b => {
                if (b.offsetParent === null || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
                const al = (b.getAttribute('aria-label') || '').toLowerCase();
                const txt = (b.textContent || '').trim().toLowerCase();

                // LOẠI TRỪ TRIỆT ĐỂ các nút không liên quan
                const blacklist = [
                  'project', 'dự án', 'new', 'mới', 'logout', 'đăng xuất', 'chat',
                  'cancel', 'hủy', 'share', 'chia sẻ', 'download', 'tải', 'delete', 'xóa',
                  'close', 'đóng', 'dismiss', 'bỏ qua'
                ];
                if (blacklist.some(word => al.includes(word) || txt.includes(word))) return false;

                // Nút đúng thường có chữ Video hoặc Tạo video
                return al.includes('video') || txt.includes('video') ||
                  (txt.includes('tạo') && !txt.includes('mới')) ||
                  (al.includes('create') && !al.includes('project'));
              });

              if (btn) {
                log(`✅ Nút tìm thấy bằng fallback: al="${btn.getAttribute('aria-label')}" txt="${btn.textContent.trim().substring(0, 30)}"`);
                break;
              }

              if (i === 5) {
                const all = [...document.querySelectorAll('button')]
                  .filter(b => b.offsetParent !== null)
                  .map(b => `al="${b.getAttribute('aria-label')}" txt="${b.textContent.trim().substring(0, 15)}"`)
                  .join(' | ');
                log(`DEBUG buttons current: ${all.substring(0, 300)}`);
              }
              await sleep(500);
            }
          }

          if (!btn) {
            log("❌ Không tìm thấy nút Tạo video phù hợp sau 10s");
            sendResponse({ ok: false, error: "Không tìm thấy nút Tạo video" });
            return;
          }

          humanClick(btn);
          log(`✅ Đã nhấn nút: al="${btn.getAttribute('aria-label')}" txt="${btn.textContent.trim().substring(0, 30)}"`);

          // Kiểm tra lại sau khi bấm 1s, nếu vẫn hiện Modal Project thì đóng tiếp
          await sleep(1000);
          const modalAgain = document.body.innerText.includes('Project name') || document.body.innerText.includes('Tên dự án');
          if (modalAgain) {
            const cBtn = document.querySelector('button[aria-label="Close"], button[aria-label="Đóng"]')?.closest('button');
            if (cBtn) {
              log("⚠️ Bấm xong lại hiện Project Modal -> Đang đóng lại...");
              humanClick(cBtn);
            }
          }

          sendResponse({ ok: true });
          break;
        }

        // Chờ video render xong
        case "waitVideoReady": {
          log("Chờ video render...");
          // Polling 5s, sau đó Python gọi lại nếu chưa xong
          const ready = await waitVideoReady(5000);
          if (!ready) {
            // Chưa xong — báo Python tiếp tục poll
            sendResponse({ ok: false, retry: true });
            return;
          }
          const hdNow = isHD();
          const vid = getReadyVideo();
          log(`Video sẵn sàng! isHD=${hdNow} src=${vid?.src?.substring(0, 60)}`);
          sendResponse({ ok: true, isHD: hdNow });
          break;
        }

        // Mở menu → click upscale
        case "doUpscale": {
          const moreBtn = getMoreBtn();
          if (!moreBtn) { sendResponse({ ok: false, error: "Không tìm thấy More btn" }); return; }
          humanClick(moreBtn);
          await sleep(800);
          const clicked = await clickUpscale();
          if (!clicked) { sendResponse({ ok: false, error: "Không tìm thấy Nâng cấp video" }); return; }
          log("Đã click Nâng cấp video, chờ HD...");
          const done = await waitUpscaleDone(180000);
          if (done) log("Nâng cấp HD hoàn tất");
          else log("⚠️ Không phát hiện được logo HD sau khi nâng cấp");
          sendResponse({ ok: done });
          break;
        }

        // Lấy URL video
        case "getVideoUrl": {
          // Ưu tiên getReadyVideo(), fallback getVideoUrl() cũ
          const vid = getReadyVideo();
          const url = vid?.src || getVideoUrl();
          log(`getVideoUrl: ${url ? url.substring(0, 80) : 'không tìm thấy'}`);
          sendResponse({ ok: !!url, url: url || null });
          break;
        }

        // Lấy trạng thái tổng quan
        case "getPageInfo": {
          sendResponse({
            ok: true,
            url: location.href,
            isPostPage: location.href.includes("/imagine/post/"),
            isHD: isHD(),
            videoUrl: getVideoUrl(),
            hasMoreBtn: !!getMoreBtn(),
          });
          break;
        }

        default:
          sendResponse({ ok: false, error: `Unknown action: ${msg.action}` });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  })();
  return true; // async response
});

log("Content script Grok đã load");
