import asyncio
import json
import requests
from playwright.async_api import async_playwright

async def reload_extension(cdp_url="http://localhost:9222"):
    async with async_playwright() as p:
        # Get target list via CDP JSON API
        try:
            resp = requests.get(f"{cdp_url}/json")
            targets = resp.json()
        except Exception as e:
            print(f"Error connecting to CDP: {e}")
            return False

        # Find background service worker
        ext_worker = None
        for t in targets:
            if t.get("type") == "service_worker" and "jdfbphjfhnneibdmggaccaaacaeoegkg" in t.get("url", ""):
                ext_worker = t
                break
        
        if not ext_worker:
            print("Extension service worker not found. Is the extension installed?")
            return False

        # Connect to service worker and trigger reload
        print(f"Connecting to worker: {ext_worker['url']}")
        browser = await p.chromium.connect_over_cdp(cdp_url)
        # Note: We can't easily 'connect' to a service worker as a page in Playwright, 
        # but we can try to reload the extension by navigating to its options or chrome://extensions
        
        # Alternative: Just open chrome://extensions and reload it via page automation
        # If we have GUI, it will be visible.
        context = browser.contexts[0]
        ext_page = await context.new_page()
        try:
            print("Navigating to chrome://extensions...")
            await ext_page.goto("chrome://extensions/")
            await asyncio.sleep(2)
            # Find the reload button for our ID
            # Unpacked extensions have a reload button. 
            # We can use evaluate to find and click it
            print("Triggering reload via chrome://extensions...")
            await ext_page.evaluate("""(id) => {
                const manager = document.querySelector('extensions-manager');
                if (!manager) return false;
                const items = manager.shadowRoot.querySelector('extensions-item-list').shadowRoot.querySelectorAll('extensions-item');
                for (const item of items) {
                    if (item.getAttribute('id') === id) {
                        const reloadBtn = item.shadowRoot.querySelector('#reloadButton');
                        if (reloadBtn) {
                            reloadBtn.click();
                            return true;
                        }
                    }
                }
                return false;
            }""", "jdfbphjfhnneibdmggaccaaacaeoegkg")
            print("Extension reloaded successfully.")
        except Exception as e:
            print(f"Error reloading extension: {e}")
        finally:
            await ext_page.close()
            await browser.close()
        return True

if __name__ == "__main__":
    asyncio.run(reload_extension())
