/* ReelScroll options: fully customizable up/down keys + scroll feel. No inline handlers. */
const DEFAULTS = {
  enabled: true,
  smooth: true,
  cooldownMs: 800,
  nextKey: 'KeyS',
  prevKey: 'KeyW',
  nextLabel: 'S',
  prevLabel: 'W',
  allowArrows: false
};

// Full factory state, including controller settings the options page doesn't show.
const RESET_ALL = {
  ...DEFAULTS,
  controllerEnabled: true,
  autoAdvance: true,
  playbackRate: 1,
  controllerMini: false,
  controllerPos: null,
  controllerAnchor: 'bottom-center',
  controllerTheme: 'auto'
};

function prettyLabel(e) {
  if (e.key === ' ') return 'Space';
  if (e.key === 'ArrowUp') return '↑';
  if (e.key === 'ArrowDown') return '↓';
  if (e.key === 'ArrowLeft') return '←';
  if (e.key === 'ArrowRight') return '→';
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.key;
}

async function load() {
  const stored = await chrome.storage.sync.get(null);
  return { ...DEFAULTS, ...stored };
}

function flash(msg, isError = false) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.style.color = isError ? '#ff3b30' : '#34c759';
  clearTimeout(flash._t);
  flash._t = setTimeout(() => { el.textContent = ''; }, isError ? 2500 : 1500);
}

// Only one key capture at a time; a second click cancels the running one.
let activeCapture = null;

function armCapture(btn, get, set, otherCode) {
  btn.addEventListener('click', () => {
    if (activeCapture) {
      const wasThis = activeCapture.btn === btn;
      activeCapture.cancel();
      if (wasThis) return;
    }
    const previousLabel = get().label;
    btn.classList.add('capturing');
    btn.textContent = 'Press a key… (Esc cancels)';
    const finish = () => {
      btn.classList.remove('capturing');
      window.removeEventListener('keydown', handler, true);
      activeCapture = null;
    };
    const cancel = () => {
      btn.textContent = previousLabel;
      finish();
    };
    const handler = async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        cancel();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return; // keep pure keys, modifiers reserved
      if (['ShiftLeft', 'ShiftRight', 'Tab', 'Enter', 'NumpadEnter'].includes(e.code) || !e.code) return;
      const code = e.code;
      if (code === otherCode()) {
        flash('That key is already used for the other direction', true);
        return;
      }
      const label = prettyLabel(e);
      finish();
      btn.textContent = label;
      await chrome.storage.sync.set(set(code, label));
      flash('Saved ✓');
    };
    activeCapture = { btn, cancel };
    window.addEventListener('keydown', handler, true);
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const s = await load();

  const enabled = document.getElementById('enabled');
  const smooth = document.getElementById('smooth');
  const allowArrows = document.getElementById('allowArrows');
  const cooldown = document.getElementById('cooldownMs');
  const cooldownVal = document.getElementById('cooldownVal');
  const prevBtn = document.getElementById('prevCapture');
  const nextBtn = document.getElementById('nextCapture');

  enabled.checked = s.enabled;
  smooth.checked = s.smooth;
  allowArrows.checked = s.allowArrows;
  cooldown.value = s.cooldownMs;
  cooldownVal.textContent = `${s.cooldownMs} ms`;
  prevBtn.textContent = s.prevLabel;
  nextBtn.textContent = s.nextLabel;

  const save = async (patch) => {
    await chrome.storage.sync.set(patch);
    flash('Saved ✓');
  };

  enabled.addEventListener('change', () => save({ enabled: enabled.checked }));
  smooth.addEventListener('change', () => save({ smooth: smooth.checked }));
  allowArrows.addEventListener('change', () => save({ allowArrows: allowArrows.checked }));
  cooldown.addEventListener('input', () => { cooldownVal.textContent = `${cooldown.value} ms`; });
  cooldown.addEventListener('change', () => save({ cooldownMs: Number(cooldown.value) }));

  // Live copy of the bound codes, for the duplicate-key check.
  const codes = { prev: s.prevKey, next: s.nextKey };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    if (changes.prevKey) codes.prev = changes.prevKey.newValue || DEFAULTS.prevKey;
    if (changes.nextKey) codes.next = changes.nextKey.newValue || DEFAULTS.nextKey;
  });

  armCapture(prevBtn, () => ({ label: prevBtn.textContent }),
    (code, label) => ({ prevKey: code, prevLabel: label }), () => codes.next);
  armCapture(nextBtn, () => ({ label: nextBtn.textContent }),
    (code, label) => ({ nextKey: code, nextLabel: label }), () => codes.prev);

  document.getElementById('reset').addEventListener('click', async () => {
    if (activeCapture) activeCapture.cancel();
    await chrome.storage.sync.set(RESET_ALL);
    codes.prev = DEFAULTS.prevKey;
    codes.next = DEFAULTS.nextKey;
    prevBtn.textContent = DEFAULTS.prevLabel;
    nextBtn.textContent = DEFAULTS.nextLabel;
    enabled.checked = DEFAULTS.enabled;
    smooth.checked = DEFAULTS.smooth;
    allowArrows.checked = DEFAULTS.allowArrows;
    cooldown.value = DEFAULTS.cooldownMs;
    cooldownVal.textContent = `${DEFAULTS.cooldownMs} ms`;
    flash('Defaults restored ✓');
  });
});