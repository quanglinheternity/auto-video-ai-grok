// background.js — MV3 Service Worker
// Nhận lệnh từ Python (qua CDP Runtime.evaluate) và điều phối content scripts

const state = {
  status: "idle",
  currentTab: null,
  prompt: "",
  videoCount: 3,
  imageIndex: 0,
  log: []
};

// ── Ghi log nội bộ ──
function log(msg) {
  const ts = new Date().toTimeString().slice(0, 8);
  const line = `[${ts}] ${msg}`;
  state.log.push(line);
  if (state.log.length > 200) state.log.shift();
  console.log("[BG]", msg);
}

// ── API cho Python gọi qua CDP ──
// QUAN TRỌNG: Dùng function declaration (không phải arrow/const) và gán lên
// cả self lẫn globalThis để Playwright CDP evaluate() có thể gọi được.
async function bgAPI(method, args) {
  args = args || {};
  try {
    switch (method) {

      case "ping":
        return "pong";

      case "getState":
        return Object.assign({}, state);

      case "getLog": {
        const lines = state.log.slice();
        state.log = [];
        return lines;
      }

      case "setConfig":
        state.videoCount = args.videoCount != null ? args.videoCount : 3;
        state.prompt = args.prompt != null ? args.prompt : "";
        log("Config: " + state.videoCount + " video/ảnh");
        return "ok";

      case "setPrompt":
        state.prompt = args.prompt != null ? args.prompt : "";
        log("Prompt cập nhật (" + state.prompt.length + " ký tự)");
        return "ok";

      case "setStatus":
        state.status = args.status;
        return "ok";

      // Gửi lệnh tới content script của tab đang active
      case "sendToContent": {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tabs.length) return { error: "Không có tab active" };
        const tab = tabs[0];
        try {
          const result = await chrome.tabs.sendMessage(tab.id, {
            action: args.action,
            data: args.data || {}
          });
          return result;
        } catch (e) {
          return { error: e.message };
        }
      }

      // Gửi lệnh tới tab theo ID cụ thể
      case "sendToTab": {
        try {
          const result = await chrome.tabs.sendMessage(args.tabId, {
            action: args.action,
            data: args.data || {}
          });
          return result;
        } catch (e) {
          return { error: e.message };
        }
      }

      // Lấy tab ID của tab match URL pattern
      case "findTab": {
        const tabs = await chrome.tabs.query({});
        const found = tabs.find(function (t) { return t.url && t.url.includes(args.urlPattern); });
        return found ? { tabId: found.id, url: found.url } : { tabId: null };
      }

      default:
        return { error: "Unknown method: " + method };
    }
  } catch (e) {
    log("❌ Lỗi bgAPI (" + method + "): " + e.message);
    return { error: e.message };
  }
}

// Expose lên global scope để Playwright CDP có thể gọi
self.bgAPI = bgAPI;
// Một số môi trường Playwright CDP map globalThis khác với self
if (typeof globalThis !== "undefined") {
  globalThis.bgAPI = bgAPI;
}

log("🚀 bgAPI has been exposed to global scope");

// ── Lắng nghe message từ content scripts ──
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  log("[Content→BG] " + msg.type + ": " + JSON.stringify(msg.data || "").slice(0, 80));

  if (msg.type === "LOG") {
    log("[" + (sender.tab && sender.tab.url ? sender.tab.url.slice(8, 30) : "?") + "] " + msg.data);
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "GET_PROMPT") {
    sendResponse({ prompt: state.prompt });
    return true;
  }

  if (msg.type === "GET_VIDEO_COUNT") {
    sendResponse({ count: state.videoCount });
    return true;
  }

  if (msg.type === "STATUS_UPDATE") {
    state.status = msg.data;
    sendResponse({ ok: true });
    return true;
  }

  sendResponse({ ok: false, error: "Unknown message type" });
  return true;
});

log("✅ Background service worker khởi động");
