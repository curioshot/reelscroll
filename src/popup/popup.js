/* ReelScroll popup: quick toggles + binding summary. No inline handlers (MV3 CSP). */
const DEFAULTS = {
  enabled: true,
  controllerEnabled: true,
  autoAdvance: true,
  controllerTheme: 'auto', // 'auto' | 'light' | 'dark'
  nextKey: 'KeyS',
  prevKey: 'KeyW',
  nextLabel: 'S',
  prevLabel: 'W'
};

function renderBindings(el, prevLabel, nextLabel) {
  // Built with DOM nodes, so any key label (even '<' or '&') shows literally.
  el.textContent = '';
  const kbd = (label) => {
    const k = document.createElement('kbd');
    k.textContent = String(label);
    return k;
  };
  el.append('Up: ', kbd(prevLabel), '\u00a0\u00a0 Down: ', kbd(nextLabel));
}

document.addEventListener('DOMContentLoaded', async () => {
  const enabledEl = document.getElementById('enabled');
  const controllerEl = document.getElementById('controllerEnabled');
  const advanceEl = document.getElementById('autoAdvance');
  const themeEl = document.getElementById('controllerTheme');
  const bindingsEl = document.getElementById('bindings');

  const stored = await chrome.storage.sync.get(null);
  const s = { ...DEFAULTS, ...stored };
  enabledEl.checked = s.enabled;
  controllerEl.checked = s.controllerEnabled;
  advanceEl.checked = s.autoAdvance;
  themeEl.value = s.controllerTheme || 'auto';
  renderBindings(bindingsEl, s.prevLabel, s.nextLabel);

  enabledEl.addEventListener('change', async () => {
    await chrome.storage.sync.set({ enabled: enabledEl.checked });
  });
  controllerEl.addEventListener('change', async () => {
    await chrome.storage.sync.set({ controllerEnabled: controllerEl.checked });
  });
  advanceEl.addEventListener('change', async () => {
    await chrome.storage.sync.set({ autoAdvance: advanceEl.checked });
  });
  themeEl.addEventListener('change', async () => {
    await chrome.storage.sync.set({ controllerTheme: themeEl.value });
  });

  // Keep the summary current if keys are rebound in the options page meanwhile.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.prevLabel || changes.nextLabel) {
      chrome.storage.sync.get(['prevLabel', 'nextLabel']).then((v) => {
        renderBindings(bindingsEl, v.prevLabel || DEFAULTS.prevLabel, v.nextLabel || DEFAULTS.nextLabel);
      });
    }
  });

  document.getElementById('openOptions').addEventListener('click', async () => {
    await chrome.runtime.openOptionsPage();
  });

  document.getElementById('openShortcuts').addEventListener('click', async () => {
    // chrome:// URLs can't be opened via tabs.create in all builds -- try, else instruct.
    try {
      await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
      window.close();
    } catch (err) {
      bindingsEl.textContent = 'Open chrome://extensions/shortcuts manually to set media keys.';
    }
  });
});