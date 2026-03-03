// content_chatgpt.js — Inject vào https://chatgpt.com/*
// Nhận lệnh từ Python để upload ảnh và lấy prompt

const log = (msg) => {
  chrome.runtime.sendMessage({ type: "LOG", data: `[GPT] ${msg}` });
  console.log("[GPT CS]", msg);
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function setNativeValue(el, value) {
  const isTA = el.tagName === "TEXTAREA";
  const proto = isTA ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

async function waitEl(sels, timeout = 20000) {
  const list = Array.isArray(sels) ? sels : [sels];
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const sel of list) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    await sleep(300);
  }
  return null;
}

function isGenerating() {
  return !!document.querySelector(
    'button[aria-label="Stop streaming"], [data-testid="stop-button"], button[aria-label*="Stop"]'
  );
}

async function getLastAssistantText(timeout = 90000) {
  const end = Date.now() + timeout;
  let lastText = "";
  let stableCount = 0;

  while (Date.now() < end) {
    const msgs = document.querySelectorAll(
      '[data-message-author-role="assistant"] .markdown p, ' +
      '[data-message-author-role="assistant"] p, ' +
      '.agent-turn .markdown p'
    );

    if (msgs.length) {
      const text = [...msgs].map(m => m.textContent).join("\n").trim();
      const generating = isGenerating();

      if (!generating && text && text === lastText) {
        stableCount++;
        if (stableCount >= 3) return text;
      } else {
        stableCount = 0;
        lastText = text;
      }
    }
    await sleep(800);
  }
  return lastText || null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.action) {

        case "ping":
          sendResponse({ ok: true, url: location.href });
          break;

        // Kiểm tra đã đăng nhập chưa
        case "checkLoggedIn": {
          const url = location.href;
          const loggedIn = !url.includes("/auth") && !url.includes("/login");
          sendResponse({ ok: true, loggedIn });
          break;
        }

        // Gửi ảnh + câu hỏi vào ChatGPT, trả về prompt text
        case "askForPrompt": {
          const { question } = msg.data;
          log("Tìm ô nhập ChatGPT...");

          // Tìm textarea / contenteditable
          const textarea = await waitEl([
            "#prompt-textarea",
            'div[contenteditable="true"][data-placeholder]',
            'div[contenteditable="true"]',
            'textarea',
          ], 15000);

          if (!textarea) {
            sendResponse({ ok: false, error: "Không tìm thấy ô nhập ChatGPT" });
            return;
          }

          // Điền câu hỏi
          const tag = textarea.tagName.toLowerCase();
          if (tag === "textarea") {
            setNativeValue(textarea, question);
          } else {
            textarea.focus();
            await sleep(100);
            document.execCommand("selectAll", false, null);
            document.execCommand("delete", false, null);
            await sleep(50);
            document.execCommand("insertText", false, question);
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
          }

          await sleep(500);

          // Nhấn Send
          const sendBtn = document.querySelector(
            'button[data-testid="send-button"], button[aria-label*="Send"], button[aria-label*="send"]'
          );
          if (sendBtn && !sendBtn.disabled) {
            sendBtn.click();
          } else {
            textarea.dispatchEvent(new KeyboardEvent("keydown", {
              key: "Enter", code: "Enter", bubbles: true, ctrlKey: true
            }));
          }

          log("Đã gửi, chờ ChatGPT trả lời...");
          await sleep(2000);

          let result = null;
          for (let attempt = 0; attempt < 30; attempt++) {
            result = await getLastAssistantText(3000);
            if (result) break;
            if (attempt % 5 === 0) log(`Đang chờ phản hồi... (${attempt * 3}s)`);
            await sleep(1000);
          }

          if (result) {
            log(`Lấy được prompt (${result.length} ký tự): "${result.substring(0, 200)}${result.length > 200 ? '...' : ''}"`);
            sendResponse({ ok: true, prompt: result });
          } else {
            log("❌ Timeout chờ ChatGPT trả lời");
            sendResponse({ ok: false, error: "ChatGPT không trả lời" });
          }
          break;
        }

        // Xóa conversation để bắt đầu fresh
        case "newConversation": {
          const newBtn = document.querySelector(
            'a[href="/"], button[aria-label*="New"], nav a[href="/"]'
          );
          if (newBtn) {
            newBtn.click();
            await sleep(1500);
            sendResponse({ ok: true });
          } else {
            sendResponse({ ok: false, error: "Không tìm thấy nút New Chat" });
          }
          break;
        }

        default:
          sendResponse({ ok: false, error: `Unknown: ${msg.action}` });
      }
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  })();
  return true;
});

log("Content script ChatGPT đã load");
