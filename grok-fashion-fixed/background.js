// Open side panel when extension icon is clicked
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Handle messages
chrome.runtime.onMessage.addListener((msg, sender) => {
  // Download request from content script
  if (msg.type === 'DOWNLOAD') {
    let finalName = msg.filename || 'video.mp4';
    // Remove invalid characters for Windows/Linux paths (except slash)
    finalName = finalName.replace(/[<>:"|?*]/g, '_');
    
    console.log('[GrokAuto] Downloading:', finalName);
    chrome.downloads.download({
      url: msg.url,
      filename: finalName,
      saveAs: false,
      conflictAction: 'uniquify'
    }, id => {
      if (chrome.runtime.lastError) {
        console.warn('[GrokAuto] Download error:', chrome.runtime.lastError.message, 'Filename:', finalName);
      }
    });
  }

  // FAB click from content script → open side panel
  if (msg.type === 'OPEN_SIDE_PANEL') {
    chrome.sidePanel.open({ tabId: sender.tab.id });
  }
});
