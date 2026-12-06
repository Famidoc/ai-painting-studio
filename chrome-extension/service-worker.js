/**
 * 雲巔畫坊 (AI Painting Studio) — Manifest V3 Service Worker
 */

const MENU_ID_SEND_IDEA = 'studio-send-idea';
const ALARM_CLEAR_BADGE = 'studio-clear-badge';

async function configureSidePanelBehavior() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn('setPanelBehavior failed:', err);
  }
}

async function setupContextMenus() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_ID_SEND_IDEA,
      title: '⚡ 送進「雲巔畫坊」創作副駕',
      contexts: ['selection']
    });
  } catch (err) {
    console.warn('setupContextMenus failed:', err);
  }
}

async function flashSuccessBadge() {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    await chrome.action.setBadgeText({ text: '✓' });
    await chrome.alarms.create(ALARM_CLEAR_BADGE, { delayInMinutes: 0.05 });
  } catch (err) {
    console.warn('flashSuccessBadge failed:', err);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanelBehavior();
  await setupContextMenus();
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanelBehavior();
  await setupContextMenus();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_CLEAR_BADGE) {
    try {
      await chrome.action.setBadgeText({ text: '' });
    } catch {
      // ignore
    }
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID_SEND_IDEA) return;
  const text = String(info.selectionText || '').trim();
  if (!text) return;

  // Preserve user gesture by calling sidePanel.open synchronously before awaiting storage
  if (tab && typeof tab.windowId === 'number') {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }

  (async () => {
    await chrome.storage.local.set({ pendingIdea: text });
    try {
      await chrome.runtime.sendMessage({ type: 'STUDIO_INJECT_IDEA', text });
    } catch {
      // Side panel may still be initializing; it will read pendingIdea on load
    }
    await flashSuccessBadge();
  })();
});

configureSidePanelBehavior();
