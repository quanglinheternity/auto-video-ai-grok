#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Grok Fashion Video Tool v4
Logic: đọc dữ liệu từ Google Sheets (public), download ảnh, bắn prompt vào Grok.
Không cần ChatGPT — người dùng tự viết prompt trên Sheets.
"""

import tkinter as tk
from tkinter import scrolledtext, messagebox, ttk
import threading, time, os, requests, subprocess, json, csv, re, tempfile
from pathlib import Path
from datetime import datetime
from io import StringIO

from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout

# ===== PATHS =====
ROOT_DIR      = Path(__file__).resolve().parent.parent
EXTENSION_DIR = str(ROOT_DIR / "extension")
PROFILE_DIR   = str(ROOT_DIR / "profile")
DOWNLOAD_DIR  = str(Path.home() / "Downloads" / "GrokVideos")
TEMP_IMG_DIR  = str(Path(tempfile.gettempdir()) / "GrokToolImages")

GROK_URL = "https://grok.com/imagine"

DEFAULT_VIDEOS       = 3
LOGIN_WAIT_TIMEOUT   = 300   # 5 phút chờ đăng nhập
VIDEO_RENDER_TIMEOUT = 360   # 6 phút chờ render

# ── Cột Google Sheets (0-indexed) ──
COL_IMAGE   = 0   # A: URL ảnh sản phẩm
COL_PRODUCT = 1   # B: Tên sản phẩm
COL_MODEL   = 2   # C: URL ảnh người mẫu (có thể để trống)
COL_PROMPT  = 3   # D: Prompt hoàn chỉnh
COL_NOTE    = 4   # E: Ghi chú (chỉ để xem, tool bỏ qua)
COL_STATUS  = 5   # F: Tool tự cập nhật: done / error / (trống = chờ)


def beep():
    try:
        subprocess.Popen(["paplay", "/usr/share/sounds/freedesktop/stereo/complete.oga"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        try:
            subprocess.Popen(["aplay", "-q", "/usr/share/sounds/alsa/Front_Left.wav"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass


# ══════════════════════════════════════════════════════
#  GOOGLE SHEETS READER (Public sheet, no auth needed)
# ══════════════════════════════════════════════════════
class SheetJob:
    """Một hàng dữ liệu từ Google Sheets"""
    def __init__(self, row_idx, image_url, product, model_url, prompt, note):
        self.row_idx   = row_idx      # Vị trí hàng trong sheet (để cập nhật status)
        self.image_url = image_url.strip()
        self.product   = product.strip()
        self.model_url = model_url.strip()
        self.prompt    = prompt.strip()
        self.note      = note.strip()
        # Đường dẫn local sau khi download
        self.local_image = None
        self.local_model = None

    def __repr__(self):
        return f"SheetJob(row={self.row_idx}, product={self.product!r})"


def extract_sheet_id(url_or_id: str):
    """Trích xuất Spreadsheet ID từ URL hoặc ID thuần."""
    url_or_id = url_or_id.strip()
    # Nếu là URL đầy đủ
    m = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", url_or_id)
    if m:
        return m.group(1)
    # Nếu là ID thuần (chỉ có ký tự an toàn)
    if re.fullmatch(r"[a-zA-Z0-9_-]+", url_or_id):
        return url_or_id
    return None


def load_sheet_jobs(url_or_id: str, gid: str = "0") -> list:
    """
    Đọc Google Sheets public dạng CSV export.
    Sheet phải được chia sẻ: "Anyone with the link can view".
    Trả về list SheetJob (bỏ header, bỏ hàng trống, bỏ hàng đã có status).
    """
    sheet_id = extract_sheet_id(url_or_id)
    if not sheet_id:
        raise ValueError(f"URL / ID sheet không hợp lệ: {url_or_id!r}")

    csv_url = (
        f"https://docs.google.com/spreadsheets/d/{sheet_id}"
        f"/export?format=csv&gid={gid}"
    )
    resp = requests.get(csv_url, timeout=20)
    resp.encoding = 'utf-8'
    if resp.status_code != 200:
        raise Exception(
            f"Không đọc được sheet (HTTP {resp.status_code}). "
            "Kiểm tra sheet ở chế độ 'Anyone can view'."
        )

    jobs = []
    reader = csv.reader(StringIO(resp.text))
    for i, row in enumerate(reader):
        if i == 0:
            continue  # Bỏ header
        # Pad hàng nếu thiếu cột
        while len(row) < 6:
            row.append("")

        image_url = row[COL_IMAGE].strip()
        prompt    = row[COL_PROMPT].strip()
        status    = row[COL_STATUS].strip().lower()

        # Bỏ hàng: trống image/prompt, hoặc đã xong
        if not image_url or not prompt:
            continue
        if status in ("done", "error", "skip"):
            continue

        jobs.append(SheetJob(
            row_idx   = i + 1,   # 1-indexed cho dễ đọc log
            image_url = image_url,
            product   = row[COL_PRODUCT],
            model_url = row[COL_MODEL],
            prompt    = prompt,
            note      = row[COL_NOTE] if len(row) > COL_NOTE else "",
        ))

    return jobs


def _download_image_to_temp(url: str, prefix: str = "img") -> str:
    """Download ảnh từ URL về thư mục temp, trả về đường dẫn local."""
    os.makedirs(TEMP_IMG_DIR, exist_ok=True)

    # Xử lý Google Drive share link → direct download
    gd_match = re.search(r"/file/d/([a-zA-Z0-9_-]+)", url)
    if gd_match:
        file_id = gd_match.group(1)
        url = f"https://drive.google.com/uc?export=download&id={file_id}"

    resp = requests.get(url, timeout=60, allow_redirects=True)
    resp.raise_for_status()

    # Đoán extension từ Content-Type
    ct = resp.headers.get("Content-Type", "")
    ext = ".jpg"
    if "png" in ct:
        ext = ".png"
    elif "webp" in ct:
        ext = ".webp"

    ts   = datetime.now().strftime("%H%M%S%f")
    path = os.path.join(TEMP_IMG_DIR, f"{prefix}_{ts}{ext}")
    with open(path, "wb") as f:
        f.write(resp.content)
    return path


# ══════════════════════════════════════════════════════
#  ENGINE
# ══════════════════════════════════════════════════════
class PlaywrightEngine:

    def __init__(self, log_fn, stop_event, notify_fn=None):
        self.log    = log_fn
        self.stop   = stop_event
        self.notify = notify_fn
        self.pw     = None
        self.ctx    = None
        self._worker = None
        os.makedirs(DOWNLOAD_DIR, exist_ok=True)
        os.makedirs(PROFILE_DIR,  exist_ok=True)

    # ── helpers ──────────────────────────────────────────────
    def _chk(self):
        if self.stop.is_set():
            raise InterruptedError("Dừng bởi người dùng")

    def _sleep(self, ms):
        end = time.time() + ms / 1000
        while time.time() < end:
            self._chk()
            self._sync_logs()
            time.sleep(0.2)

    def _wait_secs(self, secs, label=""):
        end      = time.time() + secs
        last_log = time.time() - 11
        while time.time() < end:
            self._chk()
            self._sync_logs()
            if time.time() - last_log >= 10:
                remain = int(end - time.time())
                if label:
                    self.log(f"   ⏳ {label}... còn {remain}s")
                last_log = time.time()
            time.sleep(0.3)

    def quit(self):
        for obj, m in [(self.ctx, "close"), (self.pw, "stop")]:
            try:
                if obj: getattr(obj, m)()
            except Exception:
                pass

    # ── Extension Bridge ──────────────────────────────────────
    def _get_worker(self):
        if self._worker:
            try:
                # Kiểm tra nhanh worker còn sống không
                self._worker.evaluate("1+1")
                return self._worker
            except Exception:
                self._worker = None

        self.log("🔍 Đang kết nối Extension Bridge...")
        for i in range(30):
            self._chk()
            workers = self.ctx.service_workers
            
            if not workers:
                if i % 5 == 0: self.log(f"   ⏳ Đang chờ Playwright nhận diện Chrome Extension... (giây thứ {i})")
                time.sleep(1)
                continue

            # Nếu có worker, thử gọi ping
            w = workers[0]
            try:
                # Kiểm tra bgAPI có tồn tại trước khi gọi để tránh treo hoặc ReferenceError
                # w.evaluate() trên ServiceWorker không có timeout param
                res = w.evaluate("typeof bgAPI !== 'undefined' ? bgAPI('ping') : 'loading'")
                
                if res == "pong":
                    self._worker = w
                    self.log("🚀 Extension Bridge ready")
                    return self._worker
                else:
                    if i % 3 == 0: self.log(f"   ⏳ Bridge chưa sẵn sàng (status: {res!r}, giây {i})")
            except Exception as e:
                if i % 5 == 0: 
                    msg = str(e).split('\n')[0][:80]
                    self.log(f"   ⏳ Worker đang khởi chạy: {msg}")
            
            time.sleep(1)

        self.log("❌ Không kết nối được Extension Bridge sau 30s")
        self.log("💡 Mẹo: Hãy thử Reload Extension trong Chrome hoặc đóng Chrome chạy lại tool.")
        return None

    def _bg_call(self, method, **args):
        worker = self._get_worker()
        if not worker:
            self.log("⚠️ Không tìm thấy background worker!")
            return {"error": "No worker"}
        arg_str = json.dumps(args)
        cmd = f"bgAPI('{method}', {arg_str})"
        try:
            # ServiceWorker.evaluate() KHÔNG có tham số timeout
            return worker.evaluate(cmd)
        except Exception as e:
            self.log(f"⚠️ Lỗi gọi background ({method}): {e}")
            return {"error": str(e)}

    def _content_call(self, page, action, data=None):
        """Gửi lệnh tới content script của tab tương ứng page.
        
        Bug fix: trước đây khi gọi _content_call(page, 'sendPrompt', data={...})
        thì background nhận args.data = {'data': {...}} → content script lấy
        msg.data.prompt = undefined (nested sai). Giờ data được pass trực tiếp.
        """
        if data is None:
            data = {}
        res = self._bg_call("findTab", urlPattern=page.url)
        tab_id = res.get("tabId")
        if not tab_id:
            return self._bg_call("sendToContent", action=action, data=data)
        return self._bg_call("sendToTab", tabId=tab_id, action=action, data=data)

    def _sync_logs(self):
        now = time.time()
        if not hasattr(self, "_last_sync"):
            self._last_sync = 0
        if now - self._last_sync < 1.0:
            return
        self._last_sync = now
        try:
            if not self._worker:
                return
            # ServiceWorker.evaluate() KHÔNG có tham số timeout
            lines = self._worker.evaluate("bgAPI('getLog')")
            if isinstance(lines, list):
                for line in lines:
                    self.log(f"   🌐 {line}")
        except Exception:
            pass

    # ── khởi động browser ────────────────────────────────────
    def start(self):
        self.log("🚀 Khởi động Chrome...")
        self.pw  = sync_playwright().start()
        self.ctx = self.pw.chromium.launch_persistent_context(
            user_data_dir       = PROFILE_DIR,
            headless            = False,
            args                = [
                f"--disable-extensions-except={EXTENSION_DIR}",
                f"--load-extension={EXTENSION_DIR}",
                "--no-sandbox",
                "--disable-blink-features=AutomationControlled",
                "--start-maximized",
            ],
            viewport            = None,
            accept_downloads    = True,
            downloads_path      = DOWNLOAD_DIR,
            ignore_https_errors = True,
        )
        self.log(f"✅ Chrome mở!  Profile: {PROFILE_DIR}")

    def _tab(self, host, nav_url):
        for p in self.ctx.pages:
            if host in p.url:
                p.bring_to_front()
                return p
        page = self.ctx.new_page()
        page.goto(nav_url, wait_until="domcontentloaded", timeout=30000)
        return page

    def _wait_login(self, page, name, ok_fn):
        if ok_fn(page):
            self.log(f"   ✅ [{name}] Đã đăng nhập sẵn")
            return
        self.log(f"🔐 [{name}] CHƯA đăng nhập!")
        self.log(f"   👉 Hãy đăng nhập vào {name} trong Chrome.")
        self.log(f"   ⏳ Chờ tối đa {LOGIN_WAIT_TIMEOUT // 60} phút...")
        end  = time.time() + LOGIN_WAIT_TIMEOUT
        tick = 0
        while time.time() < end:
            self._chk()
            self._sync_logs()
            time.sleep(1)
            tick += 1
            if tick % 20 == 0:
                self.log(f"   ⏳ Vẫn chờ đăng nhập {name}... còn {int(end - time.time())}s")
            try:
                if ok_fn(page):
                    self.log(f"   ✅ Đã đăng nhập {name}! Tiếp tục sau 2s...")
                    self._sleep(2000)
                    return
            except Exception:
                pass
        raise Exception(f"Timeout {LOGIN_WAIT_TIMEOUT}s chờ đăng nhập {name}")

    def _grok_ok(self, page):
        if "grok.com" not in page.url:
            return False
        return not any(k in page.url for k in ("login", "signin", "/auth"))

    # ══════════════════════════════════════════════════════
    #  BƯỚC DUY NHẤT: GROK → tạo video
    # ══════════════════════════════════════════════════════
    def step_grok(self, job: SheetJob, video_count: int):
        self.log("━" * 56)
        self.log("🌐 GROK: Upload ảnh + gửi prompt")
        self.log(f"   Sản phẩm  : {job.product or job.image_url}")
        self.log(f"   Prompt    : {job.prompt[:80]}...")
        if job.model_url:
            self.log(f"   Người mẫu : {job.model_url[:60]}...")
        self.log("━" * 56)

        # A. Download ảnh sản phẩm
        self.log("   [1/4] Download ảnh sản phẩm...")
        try:
            job.local_image = _download_image_to_temp(job.image_url, prefix="product")
            self.log(f"   ✅ Ảnh SP: {os.path.basename(job.local_image)}")
        except Exception as e:
            raise Exception(f"Không download được ảnh sản phẩm: {e}")

        # B. Download ảnh người mẫu (nếu có)
        if job.model_url:
            self.log("   [2/4] Download ảnh người mẫu...")
            try:
                job.local_model = _download_image_to_temp(job.model_url, prefix="model")
                self.log(f"   ✅ Ảnh mẫu: {os.path.basename(job.local_model)}")
            except Exception as e:
                self.log(f"   ⚠️ Không download được ảnh mẫu: {e} → bỏ qua")
                job.local_model = None
        else:
            self.log("   [2/4] Bỏ qua ảnh người mẫu (không có)")

        # C. Mở Grok
        page = self._tab("grok.com", GROK_URL)
        page.bring_to_front()
        self._sleep(3000)

        self._wait_login(page, "Grok", self._grok_ok)

        # D. Về trang imagine
        if "grok.com/imagine" not in page.url or "/post/" in page.url:
            self.log("   🔄 Về trang Grok Imagine...")
            page.goto(GROK_URL, wait_until="domcontentloaded", timeout=20000)
            self._sleep(2500)
        self.log("   ✅ Đang ở trang Grok Imagine")

        # E. Upload ảnh sản phẩm
        self.log(f"   [3/4] Upload ảnh: {os.path.basename(job.local_image)}")
        try:
            page.wait_for_selector('input[type="file"]', state="attached", timeout=15000)
            page.query_selector('input[type="file"]').set_input_files(job.local_image)
            self.log("   ✅ Đã upload ảnh")
        except Exception as e:
            raise Exception(f"Upload Grok thất bại: {e}")

        # F. Chờ vào post page
        self.log("   [4/4] Chờ Grok xử lý ảnh → vào post page...")
        try:
            page.wait_for_url("**/imagine/post/**", timeout=45000)
            self.log("   ✅ ĐÃ VÀO POST PAGE!")
        except PWTimeout:
            raise Exception("Không vào được post page Grok sau 45s")
        self._sleep(2000)

        # G. Vòng lặp từng video
        base  = job.product or os.path.splitext(os.path.basename(job.local_image))[0]
        done  = 0
        label = job.product or "sp"

        self.log(f"\n   🎬 Bắt đầu tạo {video_count} video...")
        for i in range(1, video_count + 1):
            self._chk()
            page.bring_to_front()
            self._sleep(500)

            self.log(f"\n{'─' * 56}")
            self.log(f"   🎬 VIDEO {i}/{video_count}  [{label}]")
            self.log(f"{'─' * 56}")

            # A: Điền prompt + submit
            self.log("   [A] Điền prompt và nhấn Tạo video (qua Extension)...")
            self.log(f"DEBUG PROMPT: {job.prompt}")
            res = self._content_call(page, "sendPrompt", data={"prompt": job.prompt, "isFirst": (i == 1)})
            if not res or not res.get("ok"):    
                self.log(f"   ❌ Không submit được: {res.get('error') if res else 'Unknown'}")
                continue
            self.log("   ✅ ĐÃ NHẤN TẠO VIDEO")

            # B: Chờ render
            self.log(f"   [B] Chờ video render xong (qua Extension)...")
            finished = False
            render_end = time.time() + VIDEO_RENDER_TIMEOUT
            while time.time() < render_end:
                self._chk()
                self._sync_logs()
                res = self._content_call(page, "waitVideoReady")
                if res and res.get("ok"):
                    finished = True
                    break
                if res and res.get("error"):
                    self.log(f"   ❌ Lỗi render: {res['error']}")
                    break
                time.sleep(3)

            if not finished:
                self.log(f"   ❌ Render timeout hoặc lỗi → bỏ video {i}")
                continue
            self.log("   ✅ VIDEO ĐÃ RENDER XONG!")

            # # C: Upscale HD
            # if not res.get("isHD"):
            #     self.log(f"   [C] Upscale HD (qua Extension)...")
            #     res_hd = self._content_call(page, "doUpscale")
            #     if res_hd and res_hd.get("ok"):
            #         self.log("   ✅ UPSCALE XONG!")
            #     else:
            #         self.log("   ⚠️ Upscale lỗi → tải bản hiện tại")
            # else:
            #     self.log("   [C] Video đã HD sẵn ✅")

            # D: Lấy URL + download
            self.log("   [D] Lấy URL video...")
            res_url = self._content_call(page, "getVideoUrl")
            url = res_url.get("url") if res_url else None

            if not url:
                self.log("   ❌ Không lấy được URL")
                continue

            ts  = datetime.now().strftime("%m%d_%H%M%S")
            fn  = f"{base}_v{i}_{ts}.mp4"
            self._download(page, url, fn)
            done += 1

            msg = f"🔔 Xong video {i}/{video_count}: {fn}"
            self.log(f"\n   {msg}")
            beep()
            if self.notify:
                self.notify(msg)

            self._sleep(2000)

        self.log(f"\n   📊 Kết quả: {done}/{video_count} video thành công")
        return done

    def _download(self, page, url, filename):
        self.log(f"   ⬇️  Tải về: {filename}")
        try:
            ua      = page.evaluate("navigator.userAgent")
            cookies = {c["name"]: c["value"] for c in self.ctx.cookies()}
            r = requests.get(url, headers={"User-Agent": ua},
                             cookies=cookies, stream=True, timeout=120)
            r.raise_for_status()
            out = os.path.join(DOWNLOAD_DIR, filename)
            with open(out, "wb") as f:
                for chunk in r.iter_content(65536):
                    if chunk:
                        f.write(chunk)
            mb = os.path.getsize(out) / 1024 / 1024
            self.log(f"   ✅ ĐÃ LƯU: {filename}  ({mb:.1f} MB)")
        except Exception as e:
            self.log(f"   ❌ Download lỗi: {e}")

    # ══════════════════════════════════════════════════════
    #  VÒNG LẶP CHÍNH
    # ══════════════════════════════════════════════════════
    def run(self, jobs: list, video_count: int):
        try:
            self.start()
            total      = len(jobs)
            total_done = 0

            for idx, job in enumerate(jobs, 1):
                self._chk()
                self.log(f"\n{'═' * 58}")
                self.log(f"📋 HÀNG [{idx}/{total}]: {job.product or job.image_url}")
                if job.note:
                    self.log(f"   📝 Note: {job.note}")
                self.log(f"{'═' * 58}")

                try:
                    done = self.step_grok(job, video_count)
                    total_done += done
                    self.log(f"\n   ✅ XONG hàng [{idx}] — {done}/{video_count} video")
                except InterruptedError:
                    raise
                except Exception as e:
                    self.log(f"\n❌ LỖI hàng [{idx}]: {e}")
                    self.log("   ⏭️  Sang hàng tiếp theo...")

            self.log(f"\n{'═' * 58}")
            self.log(f"🎉 TẤT CẢ HOÀN THÀNH!")
            self.log(f"   Tổng: {total_done} video từ {total} sản phẩm")
            self.log(f"📁 Thư mục: {DOWNLOAD_DIR}")
            self.log(f"🔵 Chrome vẫn mở — nhấn [Đóng Chrome] khi xong")
            self.log(f"{'═' * 58}")
            beep()
            if self.notify:
                self.notify(f"🎉 Xong! {total_done} video → {DOWNLOAD_DIR}")

        except InterruptedError:
            self.log("⛔ Đã dừng theo yêu cầu")
        except Exception as e:
            self.log(f"❌ Lỗi nghiêm trọng: {e}")


# ══════════════════════════════════════════════════════
#  GUI
# ══════════════════════════════════════════════════════
class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("🎬 Grok Fashion Tool v4 — Google Sheets")
        self.geometry("920x760")
        self.configure(bg="#0d1117")
        self.resizable(True, True)
        self.jobs: list[SheetJob] = []
        self.stop_event = threading.Event()
        self.engine     = None
        self._build_ui()
        self._log(f"📂 Profile  : {PROFILE_DIR}")
        self._log(f"📂 Extension: {EXTENSION_DIR}")
        self._log(f"📂 Download : {DOWNLOAD_DIR}")
        self._log("─" * 54)
        self._log("ℹ️  Dán URL Google Sheets vào ô bên trên → nhấn Load")
        self._log("ℹ️  Sheet phải ở chế độ 'Anyone with the link can view'")
        self._log("ℹ️  Cột sheet: [A] Image URL | [B] Product | [C] Model | [D] Prompt | [E] Note")

    # ── UI ───────────────────────────────────────────────────
    def _build_ui(self):
        # Title
        tk.Label(self, text="🎬 Grok Fashion Video Tool  ·  Google Sheets Edition",
                 font=("Helvetica", 16, "bold"),
                 bg="#0d1117", fg="#58a6ff").pack(pady=(14, 2))
        tk.Label(self,
                 text="Viết prompt trên Google Sheets → tool tự động tạo video trên Grok",
                 font=("Helvetica", 9), bg="#0d1117", fg="#8b949e").pack(pady=(0, 10))

        # Info bar
        info = tk.Frame(self, bg="#161b22")
        info.pack(fill="x", padx=18, pady=(0, 8))
        tk.Label(info, text=f"  📁 Download: {DOWNLOAD_DIR}",
                 bg="#161b22", fg="#3fb950", font=("Courier", 8), anchor="w").pack(fill="x", padx=4, pady=4)

        # ── Google Sheets URL input ──
        sf = tk.LabelFrame(self, text=" 📊  Google Sheets ",
                           bg="#0d1117", fg="#58a6ff",
                           font=("Helvetica", 10, "bold"), bd=1, relief="solid")
        sf.pack(fill="x", padx=18, pady=(0, 8))

        row1 = tk.Frame(sf, bg="#0d1117")
        row1.pack(fill="x", padx=8, pady=(6, 4))
        tk.Label(row1, text="URL / ID Sheet:", bg="#0d1117", fg="#c9d1d9",
                 font=("Helvetica", 9)).pack(side="left", padx=(0, 6))
        self.sheet_url_var = tk.StringVar()
        self.sheet_entry = tk.Entry(row1, textvariable=self.sheet_url_var,
                                    bg="#161b22", fg="#e6edf3", font=("Courier", 9),
                                    relief="flat", insertbackground="white")
        self.sheet_entry.pack(side="left", fill="x", expand=True, padx=(0, 6))

        row1b = tk.Frame(sf, bg="#0d1117")
        row1b.pack(fill="x", padx=8, pady=(0, 4))
        tk.Label(row1b, text="Sheet Tab (GID):", bg="#0d1117", fg="#c9d1d9",
                 font=("Helvetica", 9)).pack(side="left", padx=(0, 6))
        self.gid_var = tk.StringVar(value="0")
        tk.Entry(row1b, textvariable=self.gid_var, width=12,
                 bg="#161b22", fg="#e6edf3", font=("Courier", 9),
                 relief="flat", insertbackground="white").pack(side="left", padx=(0, 6))
        tk.Label(row1b, text="  ← 0 = tab đầu tiên (xem URL sheet để lấy gid=...)",
                 bg="#0d1117", fg="#6e7681", font=("Helvetica", 8)).pack(side="left")

        self._btn(sf, "📥 Load từ Sheets", "#1f6feb", self._load_sheet).pack(
            anchor="w", padx=8, pady=(0, 8))

        # ── Preview table ──
        pf = tk.LabelFrame(self, text=" 📋  Danh sách sản phẩm sẽ xử lý ",
                           bg="#0d1117", fg="#f78166",
                           font=("Helvetica", 9, "bold"), bd=1, relief="solid")
        pf.pack(fill="both", padx=18, pady=(0, 6), expand=False)

        cols = ("row", "product", "prompt", "note")
        self.tree = ttk.Treeview(pf, columns=cols, show="headings", height=6)
        self.tree.heading("row",     text="Hàng")
        self.tree.heading("product", text="Sản phẩm")
        self.tree.heading("prompt",  text="Prompt (preview)")
        self.tree.heading("note",    text="Note")
        self.tree.column("row",     width=45,  anchor="center")
        self.tree.column("product", width=160, anchor="w")
        self.tree.column("prompt",  width=430, anchor="w")
        self.tree.column("note",    width=140, anchor="w")

        style = ttk.Style()
        style.configure("Treeview",
                         background="#161b22", foreground="#c9d1d9",
                         fieldbackground="#161b22", rowheight=22,
                         font=("Courier", 8))
        style.configure("Treeview.Heading",
                         background="#21262d", foreground="#58a6ff",
                         font=("Helvetica", 8, "bold"))
        style.map("Treeview", background=[("selected", "#1f6feb")])

        vsb = ttk.Scrollbar(pf, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=vsb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        vsb.pack(side="right", fill="y")

        # ── Số video ──
        nf = tk.Frame(self, bg="#0d1117")
        nf.pack(fill="x", padx=18, pady=(0, 6))
        tk.Label(nf, text="Số video/sản phẩm:", bg="#0d1117",
                 fg="#c9d1d9", font=("Helvetica", 10)).pack(side="left")
        self.vc_var = tk.IntVar(value=DEFAULT_VIDEOS)
        tk.Spinbox(nf, from_=1, to=10, textvariable=self.vc_var,
                   width=4, font=("Helvetica", 11), bg="#161b22", fg="white",
                   buttonbackground="#21262d", relief="flat").pack(side="left", padx=(6, 0))
        tk.Label(nf, text="  ← tạo tuần tự từng video, chờ xong mới tiếp",
                 bg="#0d1117", fg="#6e7681", font=("Helvetica", 8)).pack(side="left")

        # ── Buttons ──
        bf = tk.Frame(self, bg="#0d1117")
        bf.pack(fill="x", padx=18, pady=6)
        self._btn(bf, "▶  BẮT ĐẦU",    "#238636", self._start        ).pack(side="left", padx=(0, 6))
        self._btn(bf, "⏹  DỪNG",       "#da3633", self._stop         ).pack(side="left", padx=(0, 6))
        self._btn(bf, "🔴 Đóng Chrome", "#6e40c9", self._close_browser).pack(side="left")

        # ── Log ──
        tk.Label(self, text="📋 Log:", bg="#0d1117",
                 fg="#c9d1d9", font=("Helvetica", 9, "bold")).pack(anchor="w", padx=18)
        self.log_box = scrolledtext.ScrolledText(
            self, height=14, bg="#0d1117", fg="#3fb950",
            font=("Courier", 9), relief="flat", borderwidth=0, state="disabled")
        self.log_box.pack(fill="both", expand=True, padx=18, pady=(4, 0))

        self.status_var = tk.StringVar(value="⬜ Sẵn sàng")
        tk.Label(self, textvariable=self.status_var,
                 bg="#161b22", fg="#8b949e",
                 font=("Helvetica", 9), anchor="w", padx=12).pack(fill="x", side="bottom")

    def _btn(self, parent, text, bg, cmd, w=None):
        kw = {"width": w} if w else {}
        return tk.Button(parent, text=text, bg=bg, fg="white",
                         font=("Helvetica", 10, "bold"), relief="flat",
                         cursor="hand2", padx=10, pady=7, command=cmd,
                         activebackground=bg, activeforeground="white", bd=0, **kw)

    # ── Load sheet ───────────────────────────────────────────
    def _load_sheet(self):
        url = self.sheet_url_var.get().strip()
        gid = self.gid_var.get().strip() or "0"
        if not url:
            messagebox.showwarning("Thiếu URL", "Nhập URL hoặc ID Google Sheets!")
            return
        self._log(f"📊 Đang đọc Google Sheets...")
        self.status_var.set("⏳ Đang load sheet...")

        def worker():
            try:
                jobs = load_sheet_jobs(url, gid)
                self.after(0, lambda: self._on_sheet_loaded(jobs))
            except Exception as e:
                self.after(0, lambda: self._on_sheet_error(str(e)))

        threading.Thread(target=worker, daemon=True).start()

    def _on_sheet_loaded(self, jobs):
        self.jobs = jobs
        # Xóa tree cũ
        for item in self.tree.get_children():
            self.tree.delete(item)
        # Điền dữ liệu
        for j in jobs:
            prompt_preview = j.prompt[:60] + "..." if len(j.prompt) > 60 else j.prompt
            self.tree.insert("", "end", values=(
                j.row_idx,
                j.product or "—",
                prompt_preview,
                j.note or "—",
            ))
        msg = f"✅ Đã load {len(jobs)} sản phẩm từ Sheets"
        self._log(msg)
        self.status_var.set(f"⬜ Sẵn sàng — {len(jobs)} sản phẩm")
        if not jobs:
            messagebox.showinfo("Không có dữ liệu",
                "Không tìm thấy hàng nào hợp lệ.\n\n"
                "Kiểm tra:\n"
                "• Cột D (prompt) không được trống\n"
                "• Cột A (image_url) không được trống\n"
                "• Cột F (status) phải trống (hoặc chưa có cột F)\n"
                "• Sheet ở chế độ 'Anyone with the link can view'")

    def _on_sheet_error(self, err):
        self._log(f"❌ Lỗi load sheet: {err}")
        self.status_var.set("❌ Lỗi load sheet")
        messagebox.showerror("Lỗi", f"Không đọc được Google Sheets:\n\n{err}")

    # ── Start/Stop ───────────────────────────────────────────
    def _start(self):
        if not self.jobs:
            messagebox.showwarning("Chưa có dữ liệu", "Nhấn '📥 Load từ Sheets' trước!")
            return
        vc = self.vc_var.get()
        self.stop_event.clear()
        self.status_var.set("🟢 Đang chạy...")
        self._log("═" * 54)
        self._log(f"▶ {len(self.jobs)} sản phẩm × {vc} video/sản phẩm")
        self._log("═" * 54)

        jobs_copy = list(self.jobs)

        def worker():
            self.engine = PlaywrightEngine(self._log, self.stop_event, self._notify)
            self.engine.run(jobs_copy, vc)
            self.after(0, lambda: self.status_var.set("✅ Hoàn thành — nhấn [Đóng Chrome] khi xong"))

        threading.Thread(target=worker, daemon=True).start()

    def _stop(self):
        self.stop_event.set()
        self.status_var.set("⛔ Đang dừng...")
        self._log("⛔ Dừng — chờ bước hiện tại hoàn thành...")

    def _close_browser(self):
        self._log("🔴 Đóng Chrome...")
        def do():
            try:
                if self.engine:
                    self.engine.quit()
                    self.engine = None
                self._log("✅ Đã đóng Chrome")
                self.after(0, lambda: self.status_var.set("⬜ Sẵn sàng"))
            except Exception as ex:
                self._log(f"⚠️ Lỗi: {ex}")
        threading.Thread(target=do, daemon=True).start()

    # ── Log / Notify ─────────────────────────────────────────
    def _log(self, msg):
        def _do():
            self.log_box.config(state="normal")
            ts = datetime.now().strftime("%H:%M:%S")
            self.log_box.insert("end", f"[{ts}] {msg}\n")
            self.log_box.see("end")
            self.log_box.config(state="disabled")
        self.after(0, _do)

    def _notify(self, msg):
        def _do():
            pop = tk.Toplevel(self)
            pop.title("🔔")
            pop.configure(bg="#161b22")
            pop.geometry("420x80")
            pop.attributes("-topmost", True)
            tk.Label(pop, text=msg, bg="#161b22", fg="#3fb950",
                     font=("Helvetica", 10), wraplength=400).pack(expand=True)
            pop.after(5000, pop.destroy)
        self.after(0, _do)


if __name__ == "__main__":
    app = App()
    app.mainloop()