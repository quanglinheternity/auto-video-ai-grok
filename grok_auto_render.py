import asyncio
import json
import os
import shutil
import time
import argparse
import requests
from playwright.async_api import async_playwright

async def wait_for_element(page, selectors, timeout=30000):
    start_time = time.time()
    while (time.time() - start_time) * 1000 < timeout:
        for sel in selectors:
            try:
                locator = page.locator(sel).first
                if await locator.is_visible():
                    return locator
            except Exception:
                pass
        await asyncio.sleep(0.5)
    return None

async def download_video(url, output_path):
    print(f"Downloading video from {url} to {output_path}...")
    def _download():
        response = requests.get(url, stream=True)
        response.raise_for_status()
        with open(output_path, 'wb') as f:
            for chunk in response.iter_content(chunk_size=8192):
                f.write(chunk)
    await asyncio.to_thread(_download)
    print("Download completed.")

EXTENSION_ID = "mmmkpmeobomeebcjjjcjdbophphdepep"
POPUP_URL = f"chrome-extension://{EXTENSION_ID}/popup.html"

async def run_automation(job, input_dir, output_dir, cdp_url="http://localhost:9222"):
    image_name = job.get("image")
    prompt_text = job.get("prompt")
    download_dir = job.get("download_dir", "GrokFashion")
    file_name = job.get("file_name", "")
    
    if not image_name or not prompt_text:
        print("Job missing 'image' or 'prompt', skipping...")
        return False
        
    full_image_path = os.path.join(input_dir, image_name)
    if not os.path.exists(full_image_path):
        print(f"Image {full_image_path} not found in Input folder!")
        return False
            
    print(f"\n--- Processing Image: {image_name} (via Extension) ---")
    print(f"Prompt: {prompt_text}")
    print(f"Connecting to Chrome via CDP: {cdp_url}...")
    
    async with async_playwright() as p:
        try:
            browser = await p.chromium.connect_over_cdp(cdp_url)
        except Exception as e:
            print(f"Failed to connect to Chrome. Error: {e}")
            return False
            
        context = browser.contexts[0]
        
        # Find and activate Grok tab to ensure expansion's 'activeTab' works
        grok_page = None
        for p_test in context.pages:
            url = p_test.url.lower()
            if "grok.com" in url and "imagine" in url:
                grok_page = p_test
                break
        
        if not grok_page:
            # Try a broader search if specific imagine URL not found
            for p_test in context.pages:
                if "grok.com" in p_test.url.lower():
                    grok_page = p_test
                    break

        if grok_page:
            print(f"Found Grok tab: {grok_page.url}. Activating and Reloading...")
            await grok_page.bring_to_front()
            await grok_page.reload()
            await asyncio.sleep(4)
        else:
            print("Warning: No Grok tab found. Attempting to open one...")
            grok_page = await context.new_page()
            await grok_page.goto("https://grok.com/imagine")
            await asyncio.sleep(5)
        print(f"Opening extension popup: {POPUP_URL}")
        page = await context.new_page()
        await page.goto(POPUP_URL)
        await page.bring_to_front()
        await asyncio.sleep(2)
        
        # Bypass overlay if it exists
        print("Bypassing extension overlay...")
        try:
            await page.add_style_tag(content="#tabOverlay { display: none !important; } .panel { display: block !important; opacity: 1 !important; pointer-events: auto !important; }")
            await page.evaluate("""() => {
                const overlay = document.getElementById('tabOverlay');
                if (overlay) overlay.remove();
            }""")
        except Exception as e:
            print(f"Warning: Could not hide overlay via script: {e}")
        await asyncio.sleep(1)

        # 1. Reset extension state
        print("Resetting extension...")
        clear_btn = page.locator('#btnClear')
        if await clear_btn.count() > 0:
            await clear_btn.click(force=True)
            await asyncio.sleep(1)

        # 2. Configure Settings
        duration = job.get("duration", "6s")
        quality = job.get("quality", "480p")
        aspect = job.get("aspect", "9:16")
        
        print(f"Configuring settings: {aspect}, {duration}, {quality}")
        await page.locator('#tabSetting').click(force=True)
        await asyncio.sleep(0.5)
        
        await page.select_option('#sAspect', aspect)
        await page.select_option('#sDuration', duration)
        await page.select_option('#sQuality', quality)
        
        # New: Set custom download folder
        print(f"Setting Download Folder: {download_dir}")
        await page.locator('#sFolder').fill(download_dir)
        
        # New: Set custom filename (hidden field)
        if file_name:
            print(f"Setting Custom Filename: {file_name}")
            await page.evaluate(f"() => {{ document.getElementById('sCustomFileName').value = '{file_name}'; }}")
        else:
            await page.evaluate("() => { document.getElementById('sCustomFileName').value = ''; }")

        await page.locator('#btnSaveSettings').click(force=True)
        await asyncio.sleep(0.5)
        await page.locator('#tabControl').click(force=True)
        await asyncio.sleep(0.5)

        # 3. Upload image
        print(f"Uploading image: {image_name}...")
        file_input = page.locator('#fileInput')
        await file_input.set_input_files(full_image_path)
        await asyncio.sleep(1.5)
        
        # 4. Fill Prompt
        print("Filling prompt...")
        prompt_area = page.locator('#promptArea')
        await prompt_area.fill(prompt_text)
        await asyncio.sleep(1)

        # 5. Click Run
        print("Starting extension process...")
        run_btn = page.locator('#btnRun')
        await run_btn.click(force=True)
        
        # 6. Monitor Status
        print("Waiting for extension to finish (monitoring status pill)...")
        success = False
        start_wait = time.time()
        last_seen_log = ""
        
        while (time.time() - start_wait) < 420: # 7 minutes max
            status_pill = page.locator('#statusPill')
            status_text = await status_pill.inner_text()
            
            if "DONE" in status_text:
                print("\nExtension reported SUCCESS!")
                success = True
                break
            elif "ERROR" in status_text:
                print("\nExtension reported ERROR!")
                success = False
                break
            
            # Print last log entry for progress info
            try:
                log_entries = await page.locator('#logBox > div').all_inner_texts()
                if log_entries:
                    current_log = log_entries[-1]
                    if current_log != last_seen_log:
                        print(f"  [Extension Log]: {current_log}")
                        last_seen_log = current_log
                    
                    # Robust break: if the log says it's done, then it's done!
                    if any("Hoàn thành" in log or "DONE" in log for log in log_entries[-3:]):
                        print("\nExtension reported SUCCESS (via Log)!")
                        success = True
                        break
            except:
                pass
                
            await asyncio.sleep(2)

        # Give a moment for the download to start/finish
        await asyncio.sleep(3)
        await page.close()
        
        return success

async def process_queue(input_dir, completed_dir, failed_dir, output_dir, cdp_url):
    config_path = os.path.join(input_dir, "scene_config.json")
    if not os.path.exists(config_path):
        print(f"Config file not found: {config_path}")
        return
        
    with open(config_path, 'r', encoding='utf-8') as f:
        try:
            jobs = json.load(f)
        except json.JSONDecodeError:
            print("Error parsing JSON config file.")
            return
            
    if not isinstance(jobs, list):
        print("JSON config should be a list of job objects (array).")
        return
        
    for job in jobs:
        image_name = job.get("image")
        if not image_name:
            continue
            
        full_image_path = os.path.join(input_dir, image_name)
        if not os.path.exists(full_image_path):
            print(f"Skipping {image_name} (File not found in Input folder)")
            continue
            
        print(f"\nProcessing job for {image_name}...")
        
        # Determine download directory if not specified
        if not job.get("download_dir"):
            # If image is in a subfolder, e.g. "HeroA/img.png", use "GrokFashion/HeroA"
            image_rel_dir = os.path.dirname(image_name) # "HeroA"
            if image_rel_dir:
                job["download_dir"] = f"GrokFashion/{image_rel_dir}"
            else:
                job["download_dir"] = "GrokFashion"
                
        success = await run_automation(job, input_dir, output_dir, cdp_url)
        
        # Move image to completed or failed folder, preserving subfolder structure
        if success:
            dest_path = os.path.join(completed_dir, image_name)
            os.makedirs(os.path.dirname(dest_path), exist_ok=True)
            shutil.move(full_image_path, dest_path)
            print(f"Moved {image_name} to Completed folder.")
        else:
            dest_path = os.path.join(failed_dir, image_name)
            os.makedirs(os.path.dirname(dest_path), exist_ok=True)
            shutil.move(full_image_path, dest_path)
            print(f"Moved {image_name} to Failed folder.")
            
        await asyncio.sleep(2) # Rest before next job
        
    print("\nBatch processing finished!")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Auto Render Video Batch on Grok")
    parser.add_argument("--input", default="Input", help="Path to Input folder (contains images and scene_config.json)")
    parser.add_argument("--completed", default="Completed", help="Path to Completed folder")
    parser.add_argument("--failed", default="Failed", help="Path to Failed folder")
    parser.add_argument("--output", default="Outputs", help="Path to Outputs folder (for mp4 videos)")
    parser.add_argument("--cdp", default="http://localhost:9222", help="CDP URL to connect to Chrome")
    args = parser.parse_args()
    
    base_dir = os.path.dirname(os.path.abspath(__file__))
    input_dir = os.path.join(base_dir, args.input)
    completed_dir = os.path.join(base_dir, args.completed)
    failed_dir = os.path.join(base_dir, args.failed)
    output_dir = os.path.join(base_dir, args.output)
    
    # Ensure directories exist
    os.makedirs(input_dir, exist_ok=True)
    os.makedirs(completed_dir, exist_ok=True)
    os.makedirs(failed_dir, exist_ok=True)
    os.makedirs(output_dir, exist_ok=True)
    
    asyncio.run(process_queue(input_dir, completed_dir, failed_dir, output_dir, args.cdp))
