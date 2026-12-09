/*
 * HA Tweaks v1.21.0 - frontend QoL tweaks for Home Assistant
 * Single-file, zero-dependency frontend plugin for Home Assistant.
 * Load via configuration.yaml:
 *   frontend:
 *     extra_module_url:
 *       - /local/ha-tweaks.js
 *
 * Tweaks:
 *   1. Automation + script context menu (right-click + touch long-press, including quick search and the entity popup)
 *   2. Auto-collapse automation & script editor + Collapse/Expand All toolbar button
 *   3. Dashboard empty-space menu (right-click -> New Automation/Script)
 *   4. Right-click = long press on Lovelace cards, rows, tiles, and badges
 *   5. Editor row context menu (right-click a trigger/condition/action row)
 *   6. Chips: show after active for (Mushroom chips-card `for:` gating)
 *   7. Drag sidebar items to reorder them (mouse drag / touch hold)
 *   8. Chips: disable from the edit-mode "..." menu
 */

(() => {
  // The Marketplace installer registers a Lovelace resource for the plugin file while the README
  // also loads it globally through frontend.extra_module_url. That can import
  // this module twice under different query strings, so the first instance
  // wins and the duplicate exits before registering listeners.
  if (window.HATweaks && window.HATweaks._loaded) return;

  const HA_TWEAKS_VERSION = '1.25.6';
  const CONFIG_KEY = 'ha_tweaks_config';
  // Pre-1.9.0 keys: read once as fallback so existing users keep their toggles.
  const LEGACY_CONFIG_KEY = 'ha_mods_config';
  const LEGACY_DEBUG_KEY = 'ha_mods_debug';
  const LOG_TAG = `[HA Tweaks v${HA_TWEAKS_VERSION}]`;

  /* ---------- debug: gated logging for field diagnosis ---------- */
  // Disabled by default. Enable in the browser console with:
  //   localStorage.ha_tweaks_debug = '1'
  // then reproduce the issue. Disable with:
  //   delete localStorage.ha_tweaks_debug
  function debugLog() {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return;
      let flag = null;
      try {
        flag =
          typeof localStorage.getItem === 'function'
            ? localStorage.getItem('ha_tweaks_debug') || localStorage.getItem(LEGACY_DEBUG_KEY)
            : localStorage.ha_tweaks_debug;
      } catch (e) {
        return;
      }
      if (flag !== '1') return;
      const args = Array.prototype.slice.call(arguments);
      args.unshift(LOG_TAG + ' [debug]');
      try {
        console.log.apply(console, args);
      } catch (e) {
        // ignore
      }
    } catch (e) {
      // never break the tweaks for logging
    }
  }

  /* ---------- tunables: tweak these to taste (see README "Make it yours") ---------- */
  const LONG_PRESS_MS = 550;
  const LONG_PRESS_MOVE_TOLERANCE_PX = 10;
  const LONG_PRESS_SUPPRESS_MS = 2000;
  // Clicks on the backdrop this soon after a long-press menu opens are the
  // lifting finger, not a dismissal tap. HA's own hold fires on release, so
  // without this the menu would close the instant it appears on touch.
  const LIFT_CLICK_IGNORE_MS = 600;

  /* ---------- tiny config store (synced per HA user, all browsers + app) ---------- */
  // localStorage = instant cache + offline fallback.
  // HA backend (frontend user_data WS) = source of truth, follows the user.
  let _memCfg = null;
  let _pushTimer = null;
  let _pulled = false;
  let _pendingPush = false;
  // Fresh-install detection (opt-in defaults): true once this browser ever
  // held stored toggles (new or legacy key).
  let _hadLocalCfg = false;
  // True once the HA account ever held stored toggles (new or legacy key).
  let _hadServerCfg = false;

  function readLocal() {
    try {
      let raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) {
        // Adopt pre-1.9.0 settings once, then persist under the new key.
        raw = localStorage.getItem(LEGACY_CONFIG_KEY);
        if (raw) localStorage.setItem(CONFIG_KEY, raw);
      }
      if (raw) _hadLocalCfg = true;
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeLocal(cfg) {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg || {}));
      // Anything persisted locally means this browser is no longer fresh.
      _hadLocalCfg = true;
    } catch (e) {
      // storage may be unavailable; toggles just won't persist locally
    }
  }

  function loadConfig() {
    if (!_memCfg) _memCfg = readLocal();
    return _memCfg;
  }

  function pullFromServer(hass) {
    if (!hass || typeof hass.callWS !== 'function') {
      console.warn(LOG_TAG, 'sync pull skipped: no callWS');
      _pulled = true;
      return Promise.resolve(null);
    }
    return hass
      .callWS({ type: 'frontend/get_user_data', key: CONFIG_KEY })
      .then((res) => {
        _pulled = true;
        const val = res && res.value !== undefined ? res.value : res;
        let hasServerCfg = false;
        try {
          hasServerCfg = !!(val && typeof val === 'object' && Object.keys(val).length > 0);
        } catch (e) {
          hasServerCfg = false;
        }
        if (hasServerCfg) {
          _hadServerCfg = true;
          _memCfg = val;
          writeLocal(val);
          console.log(LOG_TAG, 'sync pull: using server config', val);
          if (_pendingPush) {
            _pendingPush = false;
            schedulePush();
          }
          return val;
        }
        console.log(LOG_TAG, 'sync pull: no server config yet, checking legacy key');
        return hass
          .callWS({ type: 'frontend/get_user_data', key: LEGACY_CONFIG_KEY })
          .then((legacy) => {
            const val = legacy && legacy.value !== undefined ? legacy.value : legacy;
            let hasLegacyCfg = false;
            try {
              hasLegacyCfg = !!(val && typeof val === 'object' && Object.keys(val).length > 0);
            } catch (e) {
              hasLegacyCfg = false;
            }
            if (hasLegacyCfg) {
              _hadServerCfg = true;
              _memCfg = val;
              writeLocal(val);
              console.log(LOG_TAG, 'sync pull: migrated legacy server config', val);
              _pendingPush = false;
              schedulePush();
              return val;
            }
            console.log(LOG_TAG, 'sync pull: no server config yet, using local');
            return null;
          })
          .catch(() => {
            console.log(LOG_TAG, 'sync pull: no server config yet, using local');
            return null;
          })
          .then((val) => {
            if (_pendingPush) {
              _pendingPush = false;
              schedulePush();
            }
            return val;
          });
      })
      .catch((e) => {
        _pulled = true;
        console.warn(LOG_TAG, 'sync pull failed, using local:', e);
        if (_pendingPush) {
          _pendingPush = false;
          schedulePush();
        }
        return null;
      });
  }

  function pushToServer() {
    try {
      if (!_pulled) {
        // Initial pull hasn't finished; don't clobber server data with local-only.
        _pendingPush = true;
        return;
      }
      const hass = getHass();
      if (!hass || typeof hass.callWS !== 'function') {
        console.warn(LOG_TAG, 'sync push skipped: no callWS');
        return;
      }
      const snapshot = JSON.parse(JSON.stringify(_memCfg || {}));
      hass
        .callWS({ type: 'frontend/set_user_data', key: CONFIG_KEY, value: snapshot })
        .then(() => console.log(LOG_TAG, 'sync push ok', snapshot))
        .catch((e) => console.warn(LOG_TAG, 'sync push failed:', e));
    } catch (e) {
      // offline: local copy already saved
    }
  }

  function pushToServerDirect(hass) {
    _pulled = true;
    _pendingPush = false;
    pushToServer();
  }

  function schedulePush() {
    try {
      clearTimeout(_pushTimer);
    } catch (e) {
      // ignore
    }
    _pushTimer = setTimeout(pushToServer, 400);
  }

  // Fresh installs default everything to OFF (opt-in): a user with no
  // stored toggles anywhere (this browser or the HA account) sees all
  // tweaks and menu items disabled until they toggle them on. Existing
  // users keep their current state via the defaultEnabled fallback below.
  function isFreshInstall() {
    try {
      return !_hadLocalCfg && !_hadServerCfg;
    } catch (e) {
      return false;
    }
  }

  function isTweakEnabled(tweak) {
    try {
      const cfg = loadConfig();
      if (cfg && typeof cfg[tweak.id] === 'boolean') return cfg[tweak.id];
      // Default-fresh installs start opt-in (off); existing users fall
      // through to the tweak's defaultEnabled fallback.
      try {
        if (isFreshInstall()) return false;
      } catch (e) {
        // fall through to defaultEnabled
      }
      return tweak.defaultEnabled !== false;
    } catch (e) {
      try {
        return tweak && tweak.defaultEnabled !== false;
      } catch (err) {
        return false;
      }
    }
  }

  function saveConfig(cfg) {
    _memCfg = cfg || {};
    writeLocal(_memCfg);
    schedulePush();
  }

  function setTweakEnabled(modId, on) {
    const cfg = loadConfig();
    cfg[modId] = !!on;
    saveConfig(cfg);
  }

  function isItemEnabled(modId, itemId) {
    try {
      const cfg = loadConfig();
      const key = modId + '.' + itemId;
      if (cfg && typeof cfg[key] === 'boolean') return cfg[key];
      // Default-fresh installs start opt-in (off); existing users default on.
      try {
        if (isFreshInstall()) return false;
      } catch (e) {
        // fall through to default on
      }
      return true;
    } catch (e) {
      return true;
    }
  }

  function setItemEnabled(modId, itemId, on) {
    const cfg = loadConfig();
    cfg[modId + '.' + itemId] = !!on;
    saveConfig(cfg);
  }

  // Docker installs of Version Control are reached directly instead of
  // through Supervisor ingress. Empty means "use the add-on".
  function getVcDirectUrl() {
    try {
      const cfg = loadConfig();
      return cfg && typeof cfg.vcDirectUrl === 'string'
        ? cfg.vcDirectUrl.trim().replace(/\/+$/, '')
        : '';
    } catch (e) {
      return '';
    }
  }

  /* ---------- core: HA instance ---------- */
  function getHomeAssistant() {
    return document.querySelector('home-assistant');
  }

  function getHass() {
    const ha = getHomeAssistant();
    return ha && ha.hass ? ha.hass : null;
  }

  function waitForHass(timeoutMs) {
    const timeout = timeoutMs || 60000;
    const started = Date.now();
    return new Promise((resolve, reject) => {
      function tick() {
        const hass = getHass();
        if (hass) {
          resolve(hass);
          return;
        }
        if (Date.now() - started > timeout) {
          reject(new Error('timed out waiting for home-assistant .hass'));
          return;
        }
        setTimeout(tick, 250);
      }
      tick();
    });
  }

  /* ---------- core: deep shadow DOM traversal (for future tweaks) ---------- */
  function querySelectorDeep(selector, root) {
    const start = root || document;
    const stack = [start];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node.querySelector !== 'function') continue;
      // querySelector on a ShadowRoot/Document/Element is fine; guard errors
      try {
        const found = node.querySelector(selector);
        if (found) return found;
      } catch (e) {
        // ignore invalid selector for this root
      }
      // push shadow children + light children
      let children = [];
      try {
        children = node.querySelectorAll('*');
      } catch (e) {
        children = [];
      }
      for (let i = children.length - 1; i >= 0; i--) {
        const el = children[i];
        if (el && el.shadowRoot) stack.push(el.shadowRoot);
      }
      if (node.shadowRoot) stack.push(node.shadowRoot);
    }
    return null;
  }

  function querySelectorAllDeep(selector, root) {
    const start = root || document;
    const out = [];
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node.querySelectorAll !== 'function') continue;
      try {
        const list = node.querySelectorAll(selector);
        for (let i = 0; i < list.length; i++) {
          if (!seen.has(list[i])) {
            seen.add(list[i]);
            out.push(list[i]);
          }
        }
      } catch (e) {
        // ignore
      }
      let children = [];
      try {
        children = node.querySelectorAll('*');
      } catch (e) {
        children = [];
      }
      for (let i = children.length - 1; i >= 0; i--) {
        const el = children[i];
        if (el && el.shadowRoot) stack.push(el.shadowRoot);
      }
      if (node.shadowRoot) stack.push(node.shadowRoot);
    }
    return out;
  }

  // Deep collapse-control lookup (Tweak 2 + Tweak 5). Upstream rows render
  // their collapse UI at varying shadow depths: inline mode keeps the
  // ha-expansion-panel under ha-card in the row's own shadow root, sidebar
  // mode uses an inner ha-automation-row (no panel at all), and nested
  // building-block editors add further shadow levels below. A shallow
  // row.shadowRoot.querySelector() misses everything past the first level,
  // so every collapse read/write goes through these helpers rooted at the
  // row. querySelectorAllDeep already pierces row.shadowRoot and every
  // shadow root below it; the row's OWN header panel / inner row sorts
  // first in document order, so index 0 is the row's own control and later
  // entries belong to nested rows.
  function deepPanelsIn(root) {
    try {
      return querySelectorAllDeep('ha-expansion-panel', root) || [];
    } catch (e) {
      return [];
    }
  }

  function deepHaRowsIn(root) {
    try {
      return querySelectorAllDeep('ha-automation-row', root) || [];
    } catch (e) {
      return [];
    }
  }

  /* ---------- core: toast ---------- */
  function toast(message) {
    try {
      window.dispatchEvent(
        new CustomEvent('hass-notification', {
          detail: { message: message },
          bubbles: true,
          composed: true,
        })
      );
    } catch (e) {
      try {
        console.log(LOG_TAG, message);
      } catch (err) {
        // last resort: ignore
      }
    }
  }

  /* ---------- shared: HA quick search (quick bar) rows ---------- */
  // The quick bar renders every result as ha-list-item-option with a value of
  // "<section>________<id>" (SEPARATOR is eight underscores in the frontend),
  // e.g. entity________automation.bedroom_occupancy. Only entity rows for
  // automations and scripts are interesting here.
  const QUICK_BAR_ID_SEPARATOR = '________';

  function quickBarInPath(path) {
    if (!path || !path.length) return null;
    for (let i = 0; i < path.length; i++) {
      const el = path[i];
      if (!el || typeof el !== 'object') continue;
      let tag = '';
      try {
        tag = ((el.tagName || '') + '').toUpperCase();
      } catch (e) {
        tag = '';
      }
      if (tag === 'HA-QUICK-BAR') return el;
    }
    return null;
  }

  // Only automation and script rows are interesting; every other value is null.
  function entityIdFromQuickBarValue(value) {
    if (typeof value !== 'string' || !value) return null;
    const sep = value.lastIndexOf(QUICK_BAR_ID_SEPARATOR);
    if (sep < 0) return null;
    const id = value.slice(sep + QUICK_BAR_ID_SEPARATOR.length);
    if (id.indexOf('automation.') === 0 || id.indexOf('script.') === 0) {
      return id;
    }
    return null;
  }

  function isQuickBarNode(node) {
    try {
      return !!node && ((node.tagName || '') + '').toUpperCase() === 'HA-QUICK-BAR';
    } catch (e) {
      return false;
    }
  }

  function quickBarEntityIdInPath(path) {
    if (!path || !path.length) return null;
    for (let i = 0; i < path.length; i++) {
      const el = path[i];
      if (!el || typeof el !== 'object') continue;
      let value;
      try {
        value = el.value;
      } catch (e) {
        value = undefined;
      }
      const id = entityIdFromQuickBarValue(value);
      if (id) return id;
    }
    return null;
  }

  // Nested modal dialogs sit above HA's own modal dialogs. Their default
  // ::backdrop would dim the page or dialog underneath, so hide it.
  const TOP_LAYER_STYLE_ID = 'ha-tweaks-top-layer-style';
  function ensureTopLayerStyles() {
    try {
      if (typeof document === 'undefined') return;
      if (document.getElementById(TOP_LAYER_STYLE_ID)) return;
      const style = document.createElement('style');
      style.id = TOP_LAYER_STYLE_ID;
      style.textContent =
        'dialog[data-ha-tweaks="top-layer-host"]::backdrop{background:transparent !important;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {
      // ignore
    }
  }

  /* ---------- core: fault-tolerant tweak registry ---------- */
  const TweakRegistry = {
    tweaks: [],
    enabled: {},
    register: function (tweak) {
      this.tweaks.push(tweak);
    },
    initAll: function () {
      const self = this;
      this.tweaks.forEach((tweak) => {
        try {
          const enabled = isTweakEnabled(tweak);
          self.enabled[tweak.id] = enabled;
          if (enabled && typeof tweak.init === 'function') tweak.init();
        } catch (e) {
          console.warn(LOG_TAG, 'init failed for', tweak.id, e);
        }
      });
    },
    onNavigate: function (path) {
      this.tweaks.forEach((tweak) => {
        if (!this.enabled[tweak.id]) return;
        try {
          if (typeof tweak.onNavigate === 'function') tweak.onNavigate(path);
        } catch (e) {
          console.warn(LOG_TAG, 'onNavigate failed for', tweak.id, e);
        }
      });
    },
    destroyAll: function () {
      this.tweaks.forEach((tweak) => {
        try {
          if (typeof tweak.destroy === 'function') tweak.destroy();
        } catch (e) {
          // ignore
        }
      });
    },
    // Settings-page toggling: applies immediately, no reload. Destroy-then-
    // init on enable keeps listener registration exactly-once.
    setEnabled: function (tweak, on) {
      this.enabled[tweak.id] = !!on;
      try {
        if (typeof tweak.destroy === 'function') tweak.destroy();
        if (on && typeof tweak.init === 'function') tweak.init();
      } catch (e) {
        console.warn(LOG_TAG, 'toggle failed for', tweak.id, e);
      }
    },
  };

  /* ---------- core: route listener (debounced) ---------- */
  let routeTimer = null;
  function handleRouteChange() {
    if (routeTimer) clearTimeout(routeTimer);
    routeTimer = setTimeout(() => {
      try {
        TweakRegistry.onNavigate(window.location.pathname);
      } catch (e) {
        // ignore
      }
    }, 100);
  }

  /* ---------- shared: editor-row detection (Tweak 1 yield + Tweak 5) ---------- */
  // Exact row tags known from the automation/script editors.
  const EDITOR_ROW_TAGS = {
    'HA-AUTOMATION-TRIGGER-ROW': 'trigger',
    'HA-AUTOMATION-CONDITION-ROW': 'condition',
    'HA-AUTOMATION-ACTION-ROW': 'action',
    'HA-SCRIPT-ACTION': 'action',
  };

  // Robust route check: tolerates trailing slash, query string, hash, and
  // absolute URLs (pathname alone never carries those, callers sometimes do).
  function isEditorPath(p) {
    let s = p === undefined || p === null ? '' : String(p);
    try {
      const proto = s.indexOf('://');
      if (proto >= 0) {
        try {
          s = new URL(s).pathname;
        } catch (e) {
          s = s.slice(proto + 3);
          const slash = s.indexOf('/');
          s = slash >= 0 ? s.slice(slash) : '/';
        }
      } else {
        const q = s.indexOf('?');
        if (q >= 0) s = s.slice(0, q);
        const h = s.indexOf('#');
        if (h >= 0) s = s.slice(0, h);
      }
    } catch (e) {
      // fall through with raw string
    }
    return (
      /^\/config\/(automation|script)\/edit(\/|$)/.test(s) ||
      /^\/config\/blueprint\/edit(\/|$)/.test(s)
    );
  }

  // Kind from a tag name. Exact known tags first, then a generic net for
  // variant/shadow tag names (e.g. HA-SCRIPT-ACTION-ROW, HA-AUTOMATION-ROW):
  // any *-ROW carrying a kind token. List containers (HA-AUTOMATION-ACTION
  // with no ROW) never match.
  function editorRowKindFor(tag) {
    const t = ((tag || '') + '').toUpperCase();
    if (!t) return null;
    if (EDITOR_ROW_TAGS[t]) return EDITOR_ROW_TAGS[t];
    if (t.indexOf('ROW') < 0) return null;
    if (t.indexOf('TRIGGER') >= 0) return 'trigger';
    if (t.indexOf('CONDITION') >= 0) return 'condition';
    if (
      t.indexOf('ACTION') >= 0 ||
      t.indexOf('SEQUENCE') >= 0 ||
      t.indexOf('STEP') >= 0
    ) {
      return 'action';
    }
    return null;
  }

  function editorRowAttrKind(el) {
    try {
      if (!el || typeof el.getAttribute !== 'function') return null;
      const tag = ((el.tagName || '') + '').toUpperCase();
      // Only trust row-ish hosts so unrelated data-kind attrs can't match.
      if (
        tag.indexOf('ROW') < 0 &&
        tag.indexOf('AUTOMATION') < 0 &&
        tag.indexOf('SCRIPT') < 0 &&
        tag.indexOf('EDITABLE') < 0
      ) {
        return null;
      }
      const raw =
        el.getAttribute('data-row-kind') ||
        el.getAttribute('data-kind') ||
        el.getAttribute('data-row');
      if (!raw) return null;
      const v = ('' + raw).toLowerCase();
      if (v.indexOf('trigger') >= 0) return 'trigger';
      if (v.indexOf('condition') >= 0) return 'condition';
      if (
        v.indexOf('action') >= 0 ||
        v.indexOf('sequence') >= 0 ||
        v.indexOf('step') >= 0
      ) {
        return 'action';
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  // Walk the event path and return the innermost trigger/condition/action
  // row element, if any. Text nodes are skipped (ancestors follow in the
  // path); inputs, dialogs, dropdowns, the code editor, and our own UI
  // never match.
  function resolveEditorRow(path) {
    if (!path || !path.length) return null;

    try {
      let target = null;
      for (let i = 0; i < path.length; i++) {
        const n = path[i];
        if (!n || typeof n !== 'object') continue;
        if (n.nodeType === 3 || n.nodeType === 8) continue;
        if (typeof n.tagName === 'string') {
          target = n;
          break;
        }
      }
      if (target) {
        const tn = ((target.tagName || '') + '').toUpperCase();
        if (
          tn === 'INPUT' ||
          tn === 'TEXTAREA' ||
          tn === 'SELECT' ||
          tn === 'OPTION'
        ) {
          return null;
        }
        if (target.isContentEditable) return null;
      }
    } catch (e) {
      // ignore
    }

    for (let i = 0; i < path.length; i++) {
      const el = path[i];
      if (!el || typeof el !== 'object') continue;
      if (el.nodeType === 3 || el.nodeType === 8) continue;
      try {
        if (el.getAttribute && typeof el.getAttribute === 'function') {
          if (el.getAttribute('data-ha-tweaks')) return null;
        }
      } catch (e) {
        // ignore
      }
      let tag = '';
      try {
        tag = ((el.tagName || '') + '').toUpperCase();
      } catch (e) {
        tag = '';
      }
      if (!tag) continue;
      if (
        tag === 'HA-DIALOG' ||
        tag === 'DIALOG' ||
        tag === 'MWC-MENU' ||
        tag === 'MWC-LIST-ITEM' ||
        tag === 'HA-DROPDOWN' ||
        tag === 'HA-DROPDOWN-ITEM' ||
        tag === 'HA-CODE-EDITOR' ||
        tag.indexOf('CODE-MIRROR') >= 0 ||
        tag.indexOf('MONACO') >= 0
      ) {
        return null;
      }
    }

    for (let j = 0; j < path.length; j++) {
      const el = path[j];
      if (!el || typeof el !== 'object') continue;
      if (el.nodeType === 3 || el.nodeType === 8) continue;
      let tag = '';
      try {
        tag = ((el.tagName || '') + '').toUpperCase();
      } catch (e) {
        tag = '';
      }
      if (tag) {
        const kind = editorRowKindFor(tag);
        if (kind) return { element: el, kind: kind };
        const attrKind = editorRowAttrKind(el);
        if (attrKind) return { element: el, kind: attrKind };
      }
      // closest() covers truncated paths (retargeted events).
      try {
        if (typeof el.closest === 'function') {
          const hit = el.closest(
            'ha-automation-trigger-row,ha-automation-condition-row,' +
              'ha-automation-action-row,ha-script-action'
          );
          if (hit && hit !== el) {
            const htag = ((hit.tagName || '') + '').toUpperCase();
            const hkind = editorRowKindFor(htag);
            if (hkind) return { element: hit, kind: hkind };
          }
        }
      } catch (e) {
        // ignore
      }
      // Fallback: rows also carry their data + index as properties.
      try {
        if (el.trigger && typeof el.trigger === 'object' && typeof el.index === 'number') {
          return { element: el, kind: 'trigger' };
        }
        if (el.condition && typeof el.condition === 'object' && typeof el.index === 'number') {
          return { element: el, kind: 'condition' };
        }
        if (el.action && typeof el.action === 'object' && typeof el.index === 'number') {
          return { element: el, kind: 'action' };
        }
      } catch (e) {
        // ignore
      }
    }
    return null;
  }

  /* ================================================================
   * Tweak 1: automation/script right-click + long-press -> Edit + Delete
   * Surfaces: dashboards, configuration tables, quick search, entity popup.
   * ================================================================ */
  const AutomationContextMenuTweak = {
    id: 'automation-context-menu',
    name: 'Automation + script context menu',
    description:
      'Right-click or long-press an automation or script for Edit and Delete.',
    defaultEnabled: true,
    menuItems: [
      { id: 'edit', label: 'Edit' },
      // { id: 'run', label: 'Run' },
      // { id: 'toggle', label: 'Turn on/off' },
      // { id: 'traces', label: 'View traces' },
      // { id: 'copy', label: 'Copy entity ID' },
      { id: 'delete', label: 'Delete' },
    ],

    _onContextMenu: null,
    _onKeyDown: null,
    _onPointerDown: null,
    _onPointerMove: null,
    _onPointerUp: null,
    _onPointerCancel: null,
    _onScrollCapture: null,
    _lpTimer: null,
    _lpPending: null,
    _lpPointerId: null,
    _suppressContextUntil: 0,
    _menuOpenedAt: 0,
    _swallowNextTouchEnd: false,
    _onTouchEndCapture: null,
    _menuEl: null,
    _backdropEl: null,
    _menuHostEl: null,
    _menuTopLayer: false,
    _quickBarEl: null,
    _quickBarSessionEl: null,
    _quickBarComboEl: null,
    _quickBarHintEl: null,
    _quickBarHintTimer: null,
    _quickBarHintTries: 0,
    _quickBarObserver: null,
    _quickBarSessionHandler: null,
    _onQuickSearchKey: null,
    _onQuickBarInput: null,
    _dialogEl: null,
    _dialogBackdropEl: null,
    _dialogHostEl: null,

    init: function () {
      const self = this;
      this._onContextMenu = function (ev) {
        try {
          self._handleContextMenu(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'contextmenu handler failed', e);
        }
      };
      // capture:true so we see events inside shadow DOM before HA handles them
      window.addEventListener('contextmenu', this._onContextMenu, { capture: true });

      this._onKeyDown = function (ev) {
        try {
          if (ev && ev.key === 'Escape') {
            const menuOpen = !!(self._menuEl || self._menuHostEl || self._dialogEl);
            if (menuOpen) {
              // A modal dialog sits above the quick bar; close only our menu
              // and keep Escape from also closing the dialog underneath.
              try {
                if (ev.cancelable) ev.preventDefault();
                ev.stopPropagation();
              } catch (e) {
                // ignore
              }
            }
            self.closeAll();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('keydown', this._onKeyDown, { capture: true });

      // Quick search rows: arrows edit / delete the highlighted automation or
      // script, plus the hint strip that makes the mapping visible. HA binds
      // neither arrow key on the combo box, so nothing here fights it.
      this._onQuickSearchKey = function (ev) {
        try {
          self._handleQuickSearchKey(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'quick search key handler failed', e);
        }
      };
      window.addEventListener('keydown', this._onQuickSearchKey, { capture: true });

      this._onQuickBarInput = function (ev) {
        try {
          const path =
            ev && typeof ev.composedPath === 'function'
              ? ev.composedPath()
              : [ev && ev.target];
          const quickBar = quickBarInPath(path);
          if (!quickBar) return;
          if (quickBar !== self._quickBarSessionEl) self._attachQuickBarSession(quickBar);
          // HA re-filters the list async: give it a beat before reading the
          // highlight again.
          self._scheduleQuickBarHint(120);
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('input', this._onQuickBarInput, { capture: true });

      // Catch the quick bar opening and closing so the hint never outlives it.
      this._watchQuickBarOpen();

      // Mobile long-press: pointer events only, touch primary pointer only.
      // Never preventDefault here (would break scroll); the menu opens on
      // timer fire and the synthetic contextmenu iOS fires afterwards is
      // suppressed in _handleContextMenu.
      this._onPointerDown = function (ev) {
        try {
          self._handlePointerDown(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'pointerdown handler failed', e);
        }
      };
      this._onPointerMove = function (ev) {
        try {
          self._handlePointerMove(ev);
        } catch (e) {
          // ignore
        }
      };
      this._onPointerUp = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onPointerCancel = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onScrollCapture = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      if (typeof window.PointerEvent !== 'undefined') {
        window.addEventListener('pointerdown', this._onPointerDown, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointermove', this._onPointerMove, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointerup', this._onPointerUp, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
          passive: true,
        });
        window.addEventListener('scroll', this._onScrollCapture, {
          capture: true,
          passive: true,
        });
      }
      // The lift after a long-press keeps the original row as its target
      // (touch retargeting), so HA would read it as a completed hold and
      // open the automation. Swallow exactly one release, set at fire time.
      // passive:false: preventDefault here also kills the synthetic click.
      this._onTouchEndCapture = function (ev) {
        try {
          if (self._swallowNextTouchEnd) {
            self._swallowNextTouchEnd = false;
            if (ev && ev.cancelable) ev.preventDefault();
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('touchend', this._onTouchEndCapture, {
        capture: true,
        passive: false,
      });
      // Warm the registry cache so the first right-click already resolves.
      try {
        this._refreshRegistry(getHass());
      } catch (e) {
        // ignore
      }
    },

    destroy: function () {
      if (this._onContextMenu) {
        window.removeEventListener('contextmenu', this._onContextMenu, { capture: true });
        this._onContextMenu = null;
      }
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, { capture: true });
        this._onKeyDown = null;
      }
      if (this._onQuickSearchKey) {
        window.removeEventListener('keydown', this._onQuickSearchKey, { capture: true });
        this._onQuickSearchKey = null;
      }
      if (this._onQuickBarInput) {
        window.removeEventListener('input', this._onQuickBarInput, { capture: true });
        this._onQuickBarInput = null;
      }
      if (this._quickBarObserver) {
        try {
          this._quickBarObserver.disconnect();
        } catch (e) {
          // ignore
        }
        this._quickBarObserver = null;
      }
      this._endQuickBarSession();
      if (this._onPointerDown) {
        window.removeEventListener('pointerdown', this._onPointerDown, { capture: true });
        this._onPointerDown = null;
      }
      if (this._onPointerMove) {
        window.removeEventListener('pointermove', this._onPointerMove, { capture: true });
        this._onPointerMove = null;
      }
      if (this._onPointerUp) {
        window.removeEventListener('pointerup', this._onPointerUp, { capture: true });
        this._onPointerUp = null;
      }
      if (this._onPointerCancel) {
        window.removeEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
        });
        this._onPointerCancel = null;
      }
      if (this._onScrollCapture) {
        window.removeEventListener('scroll', this._onScrollCapture, { capture: true });
        this._onScrollCapture = null;
      }
      if (this._onTouchEndCapture) {
        window.removeEventListener('touchend', this._onTouchEndCapture, { capture: true });
        this._onTouchEndCapture = null;
      }
      this._cancelLongPress();
      this.closeAll();
    },

    onNavigate: function () {
      this._endQuickBarSession();
      this.closeAll();
      // Registry barely changes, but a background refresh on navigation keeps
      // the cache correct for entities created since load.
      try {
        this._refreshRegistry(getHass());
      } catch (e) {
        // ignore
      }
    },

    _handleContextMenu: function (ev) {
      // Suppress the synthetic contextmenu iOS/Android fires after a
      // long-press we already handled (avoids a double menu).
      try {
        if (Date.now() < this._suppressContextUntil) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
      } catch (e) {
        // fall through to normal handling
      }
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      // Quick search results need a top-layer menu host, since the quick bar
      // is itself a modal dialog.
      const quickBar = quickBarInPath(path);
      // The entity popup is a modal dialog too, so its menu needs the same
      // top-layer host or it would render behind the popup.
      const moreInfo = this._moreInfoInPath(path);
      // Editor rows belong to Tweak 5 (trigger/condition/action row menu):
      // yield so a right-click on an editor row never shows Edit/Delete here.
      try {
        if (resolveEditorRow(path)) return;
      } catch (e) {
        // fall through to normal handling
      }
      const entityId = this._resolveEntityId(path);
      if (!entityId) return; // not an automation row: let native menu through

      ev.preventDefault();
      ev.stopPropagation();

      const hass = getHass();
      if (!hass) {
        toast('HA Tweaks: still loading, try again in a second');
        return;
      }
      const stateObj = hass.states ? hass.states[entityId] : undefined;
      const configId = this._configIdFor(hass, entityId, stateObj, path);
      let friendlyName =
        (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) || undefined;
      if (!friendlyName && path) {
        for (let i = 0; i < path.length; i++) {
          const el = path[i];
          if (!el) continue;
          try {
            if (el.automation && typeof el.automation.name === 'string') {
              friendlyName = el.automation.name;
              break;
            }
            if (el.script && typeof el.script.name === 'string') {
              friendlyName = el.script.name;
              break;
            }
          } catch (e) {
            // ignore
          }
        }
      }
      if (!friendlyName) friendlyName = entityId;

      this.closeAll();
      this._showMenu(ev.clientX, ev.clientY, entityId, friendlyName, configId, {
        quickBar: quickBar,
        topLayer: moreInfo,
      });
      // Background refresh for next time; the open menu used the cache.
      try {
        this._refreshRegistry(hass);
      } catch (e) {
        // ignore
      }
    },

    _handlePointerDown: function (ev) {
      // Any new press clears a stale release-swallow (e.g. page hid mid-press).
      this._swallowNextTouchEnd = false;
      if (!ev || ev.pointerType !== 'touch') return;
      if (ev.isPrimary === false) return;
      // Only arm the timer on an actual automation row; anything else
      // (scrolling a view, tapping buttons) must not start a timer.
      // Editor rows belong to Tweak 5's long-press: yield.
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const quickBar = quickBarInPath(path);
      const moreInfo = this._moreInfoInPath(path);
      try {
        if (resolveEditorRow(path)) return;
      } catch (e) {
        // fall through to normal handling
      }
      const entityId = this._resolveEntityId(path);
      if (!entityId) return;
      // A second finger down replaces any pending press.
      this._cancelLongPress();
      const x = typeof ev.clientX === 'number' ? ev.clientX : 0;
      const y = typeof ev.clientY === 'number' ? ev.clientY : 0;
      this._lpPointerId = ev.pointerId !== undefined ? ev.pointerId : null;
      this._lpPending = {
        entityId: entityId,
        x: x,
        y: y,
        path: path,
        quickBar: quickBar,
        moreInfo: moreInfo,
      };
      const self = this;
      this._lpTimer = setTimeout(function () {
        try {
          self._fireLongPress();
        } catch (e) {
          console.warn(LOG_TAG, 'long-press fire failed', e);
        }
      }, LONG_PRESS_MS);
    },

    _handlePointerMove: function (ev) {
      if (!this._lpTimer || !this._lpPending) return;
      if (ev && this._lpPointerId !== null && ev.pointerId !== this._lpPointerId) return;
      const dx = (ev.clientX || 0) - this._lpPending.x;
      const dy = (ev.clientY || 0) - this._lpPending.y;
      const tol = LONG_PRESS_MOVE_TOLERANCE_PX;
      if (dx * dx + dy * dy > tol * tol) this._cancelLongPress();
    },

    _fireLongPress: function () {
      const pending = this._lpPending;
      this._lpTimer = null;
      this._lpPending = null;
      this._lpPointerId = null;
      if (!pending) return;
      const hass = getHass();
      if (!hass) {
        toast('HA Tweaks: still loading, try again in a second');
        return;
      }
      const stateObj = hass.states ? hass.states[pending.entityId] : undefined;
      const configId = this._configIdFor(hass, pending.entityId, stateObj, pending.path);
      let friendlyName =
        (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) || undefined;
      if (!friendlyName && pending.path) {
        for (let i = 0; i < pending.path.length; i++) {
          const el = pending.path[i];
          if (!el) continue;
          try {
            if (el.automation && typeof el.automation.name === 'string') {
              friendlyName = el.automation.name;
              break;
            }
            if (el.script && typeof el.script.name === 'string') {
              friendlyName = el.script.name;
              break;
            }
          } catch (e) {
            // ignore
          }
        }
      }
      if (!friendlyName) friendlyName = pending.entityId;
      // Arm suppression BEFORE showing the menu: iOS fires its synthetic
      // contextmenu after this timer fires (finger still down).
      this._suppressContextUntil = Date.now() + LONG_PRESS_SUPPRESS_MS;
      // The coming release targets the original row, not our menu: swallow it
      // so HA does not read the lift as a completed hold (opens automation).
      this._swallowNextTouchEnd = true;
      this.closeAll();
      this._showMenu(pending.x, pending.y, pending.entityId, friendlyName, configId, {
        quickBar: pending.quickBar,
        topLayer: pending.moreInfo,
      });
      // Background refresh for next time; the open menu used the cache.
      try {
        this._refreshRegistry(hass);
      } catch (e) {
        // ignore
      }
    },

    _cancelLongPress: function () {
      if (this._lpTimer) {
        clearTimeout(this._lpTimer);
        this._lpTimer = null;
      }
      this._lpPending = null;
      this._lpPointerId = null;
    },


    _isItemEnabled: function (itemId) {
      return isItemEnabled(this.id, itemId);
    },

    _domainFor: function (entityId) {
      const dot = (entityId || '').indexOf('.');
      return dot > 0 ? entityId.slice(0, dot) : 'automation';
    },

    // HA resolves editable configs the same way its own pickers do:
    // attributes.id first, then the entity registry unique_id. Anything with
    // neither (YAML without a UI id) is genuinely not editable from the UI.
    // Note: hass.entities only carries DISPLAY entries (no unique_id), so the
    // registry is fetched over the websocket like the pickers do and cached.
    _entityRegCache: null,
    _entityRegPromise: null,

    _configIdFor: function (hass, entityId, stateObj, path) {
      try {
        if (stateObj && stateObj.attributes && stateObj.attributes.id) {
          return stateObj.attributes.id;
        }
      } catch (e) {
        // ignore
      }
      try {
        if (this._entityRegCache && this._entityRegCache[entityId]) {
          return this._entityRegCache[entityId];
        }
      } catch (e) {
        // ignore
      }
      if (path && path.length) {
        for (let i = 0; i < path.length; i++) {
          const el = path[i];
          if (!el || typeof el !== 'object') continue;
          try {
            if (el.automation && el.automation.attributes && el.automation.attributes.id) {
              return el.automation.attributes.id;
            }
          } catch (e) {
            // ignore
          }
          try {
            if (Array.isArray(el._entityReg)) {
              for (let k = 0; k < el._entityReg.length; k++) {
                const reg = el._entityReg[k];
                if (reg && reg.entity_id === entityId && reg.unique_id) {
                  if (this._entityRegCache) {
                    this._entityRegCache[entityId] = reg.unique_id;
                  }
                  return reg.unique_id;
                }
              }
            }
          } catch (e) {
            // ignore
          }
        }
      }
      return undefined;
    },

    _refreshRegistry: function (hass) {
      if (this._entityRegPromise) return this._entityRegPromise;
      const self = this;
      try {
        if (!hass || typeof hass.callWS !== 'function') {
          return Promise.resolve({});
        }
        this._entityRegPromise = Promise.resolve()
          .then(function () {
            return hass.callWS({ type: 'config/entity_registry/list' });
          })
          .then(function (entries) {
            const map = {};
            try {
              (entries || []).forEach(function (e) {
                if (e && e.entity_id && e.unique_id) map[e.entity_id] = e.unique_id;
              });
            } catch (err) {
              // ignore malformed entries
            }
            self._entityRegCache = map;
            self._entityRegPromise = null;
            return map;
          })
          .catch(function (err) {
            self._entityRegPromise = null;
            console.warn(LOG_TAG, 'entity registry fetch failed', err);
            return {};
          });
        return this._entityRegPromise;
      } catch (e) {
        return Promise.resolve({});
      }
    },

    _makeSeparator: function () {
      // Inset separator: 90% width, centered, never touches the edges.
      const sep = document.createElement('div');
      sep.setAttribute('data-ha-tweaks', 'menu-separator');
      sep.style.cssText =
        'height:1px;width:100%;margin:4px 0;padding:0;border:0;background:var(--divider-color,#e0e0e0);';
      return sep;
    },

    _copyText: function (text) {
      try {
        if (
          typeof navigator !== 'undefined' &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function'
        ) {
          navigator.clipboard.writeText(text).catch(function () {
            // toast already shown; ignore async failure
          });
          return true;
        }
      } catch (e) {
        // fall through to legacy path
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        if (typeof ta.select === 'function') {
          ta.select();
        } else if (typeof ta.setSelectionRange === 'function') {
          ta.setSelectionRange(0, String(text).length);
        }
        const ok =
          typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        return !!ok;
      } catch (e) {
        return false;
      }
    },

    // The entity popup (more-info dialog) is a modal dialog in the browser's
    // top layer. It exposes no entity property, but HA mirrors the open popup
    // into the URL as more-info-entity-id, which works from any page.
    _moreInfoInPath: function (path) {
      if (!path || !path.length) return false;
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (tag === 'HA-MORE-INFO-DIALOG') return true;
      }
      return false;
    },

    _moreInfoEntityId: function () {
      try {
        const id = new URLSearchParams(window.location.search).get('more-info-entity-id');
        return typeof id === 'string' && id ? id : null;
      } catch (e) {
        return null;
      }
    },

    _resolveEntityId: function (path) {
      if (!path || !path.length) return null;

      // Do not trigger inside text inputs or contenteditable
      try {
        const target = path[0];
        if (target) {
          const tn = ((target.tagName || '') + '').toUpperCase();
          if (tn === 'INPUT' || tn === 'TEXTAREA' || tn === 'SELECT' || tn === 'OPTION') {
            return null;
          }
          if (target.isContentEditable) return null;
        }
      } catch (e) {
        // ignore
      }

      // Quick search rows: ha-list-item-option carries the entity id in its
      // value. Only automation/script rows resolve; every other row falls
      // through to the native browser menu.
      try {
        if (quickBarInPath(path)) return quickBarEntityIdInPath(path);
      } catch (e) {
        // fall through to normal handling
      }

      // Entity popup: the same menu applies while looking at an automation or
      // script itself, including its overflow menu. Other domains get null so
      // their native menu is untouched.
      try {
        if (this._moreInfoInPath(path)) {
          const popupId = this._moreInfoEntityId();
          if (
            typeof popupId === 'string' &&
            (popupId.indexOf('automation.') === 0 || popupId.indexOf('script.') === 0)
          ) {
            return popupId;
          }
          return null;
        }
      } catch (e) {
        // fall through to normal handling
      }

      // Check if inside an open dialog or dropdown menu - don't intercept context menu inside them
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        try {
          if (el.getAttribute && typeof el.getAttribute === 'function') {
            if (el.getAttribute('data-ha-tweaks')) return null;
          }
        } catch (e) {
          // ignore
        }
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (
          tag === 'HA-DROPDOWN' ||
          tag === 'HA-DROPDOWN-ITEM' ||
          tag === 'MWC-MENU' ||
          tag === 'MWC-LIST-ITEM' ||
          tag === 'HA-DIALOG' ||
          tag === 'DIALOG' ||
          tag === 'HA-MORE-INFO' ||
          tag === 'MORE-INFO-CONTENT'
        ) {
          return null;
        }
      }

      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        const candidates = [];

        // 1. ha-data-table rowId property (automations & scripts tables use id="entity_id")
        try {
          if (typeof el.rowId === 'string') candidates.push(el.rowId);
        } catch (e) {
          // ignore
        }

        // 2. Automation / script object properties (e.g. on <ha-switch>, <ha-icon-button>, table row)
        try {
          if (el.automation) {
            if (typeof el.automation === 'string') {
              candidates.push(el.automation);
            } else if (typeof el.automation.entity_id === 'string') {
              candidates.push(el.automation.entity_id);
            }
          }
          if (el.script) {
            if (typeof el.script === 'string') {
              candidates.push(el.script);
            } else if (typeof el.script.entity_id === 'string') {
              candidates.push(el.script.entity_id);
            }
          }
          if (el.item && typeof el.item === 'object' && typeof el.item.entity_id === 'string') {
            candidates.push(el.item.entity_id);
          }
          if (el.data && typeof el.data === 'object' && typeof el.data.entity_id === 'string') {
            candidates.push(el.data.entity_id);
          }
          if (el.row && typeof el.row === 'object' && typeof el.row.entity_id === 'string') {
            candidates.push(el.row.entity_id);
          }
          if (el.entry && typeof el.entry === 'object' && typeof el.entry.entity_id === 'string') {
            candidates.push(el.entry.entity_id);
          }
        } catch (e) {
          // ignore
        }

        // 3. Lovelace card / row configuration
        try {
          if (el._config && typeof el._config.entity === 'string') {
            candidates.push(el._config.entity);
          }
          if (el._config && typeof el._config.entity_id === 'string') {
            candidates.push(el._config.entity_id);
          }
          if (el.config && typeof el.config.entity === 'string') {
            candidates.push(el.config.entity);
          }
          if (el.config && typeof el.config.entity_id === 'string') {
            candidates.push(el.config.entity_id);
          }
        } catch (e) {
          // ignore
        }

        // 4. Element entity properties or stateObj
        try {
          if (typeof el.entity === 'string') candidates.push(el.entity);
          if (typeof el.entityId === 'string') candidates.push(el.entityId);
          if (el.stateObj && typeof el.stateObj.entity_id === 'string') {
            candidates.push(el.stateObj.entity_id);
          }
        } catch (e) {
          // ignore
        }

        // 5. DOM attributes
        try {
          if (el.getAttribute && typeof el.getAttribute === 'function') {
            const attr =
              el.getAttribute('data-entity-id') ||
              el.getAttribute('data-row-id') ||
              el.getAttribute('row-id') ||
              el.getAttribute('data-entity');
            if (typeof attr === 'string' && attr) candidates.push(attr);
          }
        } catch (e) {
          // ignore
        }

        for (let j = 0; j < candidates.length; j++) {
          const id = candidates[j];
          if (
            typeof id === 'string' &&
            (id.indexOf('automation.') === 0 || id.indexOf('script.') === 0)
          )
            return id;
        }
      }
      return null;
    },

    _showMenu: function (x, y, entityId, friendlyName, configId, opts) {
      const self = this;
      this._menuOpenedAt = Date.now();
      // The quick bar is a modal dialog in the browser's top layer, so a
      // body-level fixed menu would sit behind it. In that case the menu is
      // hosted inside its own nested modal dialog instead. The entity popup is
      // a modal dialog too and asks for the same treatment via opts.topLayer.
      this._quickBarEl = opts && opts.quickBar ? opts.quickBar : null;
      const topLayer = !!(opts && (opts.quickBar || opts.topLayer));
      // Only the entity popup stays open behind the delete confirmation; the
      // quick bar is closed first, so its confirmation can stay body-level.
      this._menuTopLayer = !!(opts && opts.topLayer);

      // backdrop (the top-layer host doubles as the backdrop)
      if (!topLayer) {
        const backdrop = document.createElement('div');
        backdrop.setAttribute('data-ha-tweaks', 'menu-backdrop');
        backdrop.style.cssText =
          'position:fixed;inset:0;z-index:999998;background:transparent;margin:0;padding:0;border:0;';
        backdrop.addEventListener('click', function () {
          // The finger lifting right after a long-press lands on the backdrop.
          // That click is the end of the press, not a dismissal: ignore it or
          // the menu would close the instant it opens on touch.
          try {
            if (Date.now() - self._menuOpenedAt < LIFT_CLICK_IGNORE_MS) return;
          } catch (e) {
            // fall through to close
          }
          self.closeAll();
        });
        backdrop.addEventListener(
          'contextmenu',
          function (e) {
            e.preventDefault();
            self.closeAll();
          },
          { capture: true }
        );
        document.body.appendChild(backdrop);
        this._backdropEl = backdrop;
      }

      // menu
      const menu = document.createElement('div');
      menu.setAttribute('data-ha-tweaks', 'automation-menu');
      menu.setAttribute('role', 'group');
      menu.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'min-width:230px',
        'max-width:300px',
        'box-sizing:border-box',
        'padding:4px',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:8px',
        'box-shadow:var(--ha-box-shadow-l,0 8px 28px rgba(0,0,0,0.28))',
        'font-family:inherit',
        'font-size:14px',
        'line-height:1.4',
        'overflow:hidden',
      ].join(';');

      // Menu items: icon + label rows using HA's own ha-icon element
      const canAct = !!configId;
      const domain = self._domainFor(entityId);
      const isAutomation = domain === 'automation';
      const liveHass = getHass();
      const liveState =
        liveHass && liveHass.states && liveHass.states[entityId]
          ? liveHass.states[entityId].state
          : undefined;
      const isOn = liveState !== 'off';
      const built = [];
      function navInPlace(path) {
        try {
          history.pushState(null, '', path);
          window.dispatchEvent(
            new CustomEvent('location-changed', { bubbles: true, composed: true })
          );
        } catch (e) {
          window.location.assign(path);
        }
      }
      function makeItem(iconName, label, color, enabled) {
        const btn = document.createElement('button');
        // Pointer-only menu: not reachable from the keyboard tab order.
        btn.setAttribute('tabindex', '-1');
        btn.type = 'button';
        btn.disabled = !enabled;
        btn.style.cssText = [
          'display:flex',
          'align-items:center',
          'gap:10px',
          'width:100%',
          'box-sizing:border-box',
          'min-height:40px',

          'line-height:1.2',
          'text-align:left',
          'padding:7px 14px',
          'margin:0',
          'border:0',
          'border-radius:4px',
          'background:transparent',
          'color:' + (enabled ? color : 'var(--disabled-text-color,#9e9e9e)'),
          'font-size:14px',
          'font-family:inherit',
          'cursor:' + (enabled ? 'pointer' : 'default'),
          'opacity:' + (enabled ? '1' : '0.6'),
          // Pointer-only menu; a programmatic focus (e.g. showModal focusing
          // the first item) must not paint a focus ring on the item.
          'outline:none',
        ].join(';');
        const icon = document.createElement('ha-icon');
        icon.setAttribute('icon', iconName);
        icon.style.cssText = 'flex:0 0 auto;color:inherit;--mdc-icon-size:24px;';
        const span = document.createElement('span');
        span.textContent = label;
        span.style.cssText =
          'flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        btn.appendChild(icon);
        btn.appendChild(span);
        if (enabled) {
          btn.addEventListener('mouseenter', function () {
            btn.style.background =
              'var(--ha-color-fill-neutral-normal-resting,var(--secondary-background-color,#eeeeee))';
          });
          btn.addEventListener('mouseleave', function () {
            btn.style.background = 'transparent';
          });
        }
        return btn;
      }

      // Edit item: in-place navigation, no full page reload
      const editBtn = makeItem(
        'mdi:pencil',
        canAct ? 'Edit' : 'Edit (No UI ID)',
        'var(--primary-text-color,#212121)',
        canAct
      );
      if (!canAct) {
        editBtn.title = 'This entry has no UI id, cannot edit from the UI';
      } else {
        editBtn.addEventListener('click', function () {
          self._closeQuickBar();
          self.closeAll();
          self._openEditor(entityId, configId);
        });
      }
      built.push({ id: 'edit', el: editBtn });

      // TEMP-DISABLED run – uncomment to restore
      // Run: needs only the entity_id, so YAML entries can run too.
      // const runBtn = makeItem(
      //   'mdi:play',
      //   isAutomation ? 'Run actions' : 'Run',
      //   'var(--primary-text-color,#212121)',
      //   true
      // );
      // runBtn.addEventListener('click', function () {
      //   self.closeAll();
      //   const h = getHass();
      //   if (!h) {
      //     toast('HA Tweaks: lost connection to Home Assistant');
      //     return;
      //   }
      //   try {
      //     if (isAutomation) {
      //       h.callService('automation', 'trigger', { entity_id: entityId });
      //     } else {
      //       h.callService('script', 'turn_on', { entity_id: entityId });
      //     }
      //     toast((isAutomation ? 'Triggered ' : 'Started ') + friendlyName);
      //   } catch (e) {
      //     toast('Run failed: ' + ((e && e.message) || e || 'unknown error'));
      //   }
      // });
      // built.push({ id: 'run', el: runBtn });

      // TEMP-DISABLED toggle – uncomment to restore
      // Enable/disable: automations only. Scripts have no disabled state,
      // and toggling needs only the entity_id so YAML automations qualify.
      // const canToggle = isAutomation;
      // const toggleBtn = makeItem(
      //   isOn ? 'mdi:toggle-switch' : 'mdi:toggle-switch-off',
      //   canToggle ? (isOn ? 'Turn off' : 'Turn on') : 'Turn on/off (scripts stay on)',
      //   'var(--primary-text-color,#212121)',
      //   canToggle
      // );
      // if (!canToggle) {
      //   toggleBtn.title = 'Scripts cannot be disabled, so there is nothing to toggle';
      // } else {
      //   toggleBtn.addEventListener('click', function () {
      //     self.closeAll();
      //     const h = getHass();
      //     if (!h) {
      //       toast('HA Tweaks: lost connection to Home Assistant');
      //       return;
      //     }
      //     try {
      //       h.callService('automation', 'toggle', { entity_id: entityId });
      //       toast((isOn ? 'Turned off ' : 'Turned on ') + friendlyName);
      //     } catch (e) {
      //       toast('Toggle failed: ' + ((e && e.message) || e || 'unknown error'));
      //     }
      //   });
      // }
      // built.push({ id: 'toggle', el: toggleBtn });

      // TEMP-DISABLED traces – uncomment to restore
      // Traces: same in-place navigation as Edit, per domain.
      // const traceBtn = makeItem(
      //   'mdi:history',
      //   canAct ? 'View traces' : 'View traces (No UI ID)',
      //   'var(--primary-text-color,#212121)',
      //   canAct
      // );
      // if (!canAct) {
      //   traceBtn.title = 'This entry has no UI id, cannot open traces from the UI';
      // } else {
      //   traceBtn.addEventListener('click', function () {
      //     self.closeAll();
      //     navInPlace('/config/' + domain + '/trace/' + configId);
      //   });
      // }
      // built.push({ id: 'traces', el: traceBtn });

      // TEMP-DISABLED copy – uncomment to restore
      // Copy: needs only the entity_id, always available.
      // const copyBtn = makeItem(
      //   'mdi:content-copy',
      //   'Copy entity ID',
      //   'var(--primary-text-color,#212121)',
      //   true
      // );
      // copyBtn.addEventListener('click', function () {
      //   self.closeAll();
      //   if (self._copyText(entityId)) {
      //     toast('Copied ' + entityId);
      //   } else {
      //     toast('Copy failed for ' + entityId);
      //   }
      // });
      // built.push({ id: 'copy', el: copyBtn });

      // Delete item
      const delBtn = makeItem(
        'mdi:delete',
        canAct ? 'Delete' : 'Delete (No UI ID)',
        'var(--error-color,#db4437)',
        canAct
      );
      if (!canAct) {
        delBtn.title = 'This entry has no UI id, cannot delete from the UI';
      } else {
        delBtn.addEventListener('click', function () {
          self._closeQuickBar();
          self._showDeleteConfirm(entityId, friendlyName, configId);
        });
      }
      built.push({ id: 'delete', el: delBtn });

      // Only enabled items reach the menu, separators between them.
      const visible = built.filter(function (it) {
        return self._isItemEnabled(it.id);
      });
      if (!visible.length) {
        self.closeAll();
        toast('All menu items are off. Press T to choose what shows.');
        return;
      }
      visible.forEach(function (it, i) {
        menu.appendChild(it.el);
        if (i < visible.length - 1) menu.appendChild(self._makeSeparator());
      });

      if (topLayer) {
        const host = this._makeTopLayerHost(friendlyName);
        host.addEventListener('click', function (ev) {
          if (ev.target === host) self.closeAll();
        });
        host.addEventListener(
          'contextmenu',
          function (ev) {
            ev.preventDefault();
            self.closeAll();
          },
          { capture: true }
        );
        host.addEventListener('cancel', function (ev) {
          try {
            ev.preventDefault();
          } catch (e) {
            // ignore
          }
          if (self._menuHostEl === host) self.closeAll();
        });
        host.addEventListener('close', function () {
          // A close we triggered ourselves (menu -> delete confirmation)
          // has already detached the host. Only clean up here when the
          // browser closed the dialog on its own, or it would remove the
          // confirmation that just replaced the menu.
          try {
            if (self._menuHostEl === host) self.closeAll();
          } catch (e) {
            // ignore
          }
        });
        host.appendChild(menu);
        document.body.appendChild(host);
        this._menuHostEl = host;
        try {
          host.showModal();
        } catch (e) {
          // No modal dialog support: fall back to a plain body-level menu.
          try {
            if (host.parentNode) host.parentNode.removeChild(host);
          } catch (err) {
            // ignore
          }
          this._menuHostEl = null;
          document.body.appendChild(menu);
        }
      } else {
        document.body.appendChild(menu);
      }
      this._menuEl = menu;

      // viewport edge collision
      try {
        menu.style.left = '0px';
        menu.style.top = '0px';
        const rect = menu.getBoundingClientRect();
        let left = x;
        let top = y;
        const margin = 8;
        if (left + rect.width > window.innerWidth - margin) {
          left = window.innerWidth - rect.width - margin;
        }
        if (top + rect.height > window.innerHeight - margin) {
          top = window.innerHeight - rect.height - margin;
        }
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
      } catch (e) {
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
      }
    },

    _showDeleteConfirm: function (entityId, friendlyName, configId) {
      const self = this;
      // The entity popup is a modal dialog, so its confirmation has to live in
      // a top-layer dialog too or it would render behind the still-open popup.
      const topLayer = !!this._menuTopLayer;
      this._menuTopLayer = false;
      // remove menu but keep flow: close menu, open dialog
      this._removeMenuOnly();

      if (!topLayer) {
        const backdrop = document.createElement('div');
        backdrop.setAttribute('data-ha-tweaks', 'dialog-backdrop');
        backdrop.style.cssText =
          'position:fixed;inset:0;z-index:999998;background:rgba(0,0,0,0.45);margin:0;padding:0;border:0;';
        backdrop.addEventListener('click', function () {
          self.closeAll();
        });
        document.body.appendChild(backdrop);
        this._dialogBackdropEl = backdrop;
      }

      const dialog = document.createElement('div');
      dialog.setAttribute('data-ha-tweaks', 'delete-dialog');
      dialog.setAttribute('role', 'alertdialog');
      dialog.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'left:50%',
        'top:50%',
        'transform:translate(-50%,-50%)',
        'width:min(360px,calc(100vw - 32px))',
        'padding:0',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:var(--ha-card-border-radius,8px)',
        'box-shadow:0 8px 28px rgba(0,0,0,0.28)',
        'font-family:inherit',
        'overflow:hidden',
      ].join(';');

      const body = document.createElement('div');
      body.style.cssText = 'padding:20px 20px 16px 20px;';
      const h = document.createElement('div');
      h.textContent = 'Delete "' + friendlyName + '"?';
      h.style.cssText = 'font-weight:600;font-size:16px;margin-bottom:8px;';
      const p = document.createElement('div');
      p.textContent = 'This cannot be undone.';
      p.style.cssText = 'font-size:14px;color:var(--secondary-text-color,#727272);';
      body.appendChild(h);
      body.appendChild(p);
      dialog.appendChild(body);

      const actions = document.createElement('div');
      actions.style.cssText =
        'display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.style.cssText =
        'padding:8px 16px;border:1px solid var(--divider-color,#e0e0e0);border-radius:6px;background:transparent;color:var(--primary-text-color,#212121);font-size:14px;font-family:inherit;cursor:pointer;';
      cancelBtn.addEventListener('click', function () {
        self.closeAll();
      });

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.textContent = 'Delete';
      confirmBtn.style.cssText =
        'padding:8px 16px;border:0;border-radius:6px;background:var(--error-color,#db4437);color:#fff;font-size:14px;font-weight:600;font-family:inherit;cursor:pointer;';
      confirmBtn.addEventListener('click', function () {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Deleting…';
        self._doDelete(entityId, friendlyName, configId);
      });

      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);
      dialog.appendChild(actions);

      if (topLayer) {
        const host = this._makeTopLayerHost('Delete ' + friendlyName);
        // The host doubles as the dimmed backdrop, like the body-level one.
        host.style.background = 'rgba(0,0,0,0.45)';
        host.addEventListener('click', function (ev) {
          if (ev.target === host) self.closeAll();
        });
        host.addEventListener('cancel', function (ev) {
          try {
            ev.preventDefault();
          } catch (e) {
            // ignore
          }
          if (self._dialogHostEl === host) self.closeAll();
        });
        host.addEventListener('close', function () {
          // Only clean up when the browser closed this dialog on its own; our
          // own close already detached it.
          if (self._dialogHostEl === host) self.closeAll();
        });
        host.appendChild(dialog);
        document.body.appendChild(host);
        this._dialogHostEl = host;
        try {
          host.showModal();
        } catch (e) {
          // No modal dialog support: fall back to a body-level confirmation.
          try {
            if (host.parentNode) host.parentNode.removeChild(host);
          } catch (err) {
            // ignore
          }
          this._dialogHostEl = null;
          document.body.appendChild(dialog);
        }
      } else {
        document.body.appendChild(dialog);
      }
      this._dialogEl = dialog;
      try {
        cancelBtn.focus();
      } catch (e) {
        // ignore
      }
    },

    _doDelete: function (entityId, friendlyName, configId) {
      const self = this;
      const domain = this._domainFor(entityId);
      const hass = getHass();
      if (!hass) {
        toast('HA Tweaks: lost connection to Home Assistant');
        self.closeAll();
        return;
      }
      Promise.resolve()
        .then(function () {
          return hass.callApi('DELETE', 'config/' + domain + '/config/' + configId);
        })
        .then(function () {
          self.closeAll();
          toast('Deleted ' + friendlyName);
        })
        .catch(function (err) {
          self.closeAll();
          const msg = (err && err.message) || err || 'unknown error';
          toast('Delete failed: ' + msg);
          console.warn(LOG_TAG, 'delete failed for', entityId, err);
        });
    },

    _makeTopLayerHost: function (label) {
      ensureTopLayerStyles();
      const host = document.createElement('dialog');
      host.setAttribute('data-ha-tweaks', 'top-layer-host');
      if (label) host.setAttribute('aria-label', label);
      host.style.cssText = [
        'position:fixed',
        'inset:0',
        'width:100vw',
        'height:100vh',
        'max-width:none',
        'max-height:none',
        'margin:0',
        'padding:0',
        'border:0',
        'background:transparent',
        'color:var(--primary-text-color,#212121)',
        'overflow:visible',
        'outline:none',
      ].join(';');
      return host;
    },

    // ---- quick search: arrow keys + key hint strip ----
    // The quick bar keeps its result list in a private combo box. Its items and
    // list are private fields too, so everything here is read defensively: a
    // different shape means "no active row", never a throw.
    _quickBarActiveId: function (quickBar) {
      try {
        const combo =
          quickBar && quickBar.shadowRoot
            ? quickBar.shadowRoot.querySelector('ha-picker-combo-box')
            : null;
        if (!combo) return null;
        const list = combo._list;
        let items = combo._items;
        if (!Array.isArray(items) && list && Array.isArray(list.items)) {
          items = list.items;
        }
        let index = -1;
        if (list && typeof list.getActiveItemIndex === 'function') {
          index = list.getActiveItemIndex();
        }
        if (typeof index !== 'number' || index < 0) return null;
        if (!Array.isArray(items) || !items[index]) return null;
        return entityIdFromQuickBarValue(items[index].id);
      } catch (e) {
        return null;
      }
    },

    _handleQuickSearchKey: function (ev) {
      if (!ev || ev.isComposing) return;
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const quickBar = quickBarInPath(path);
      // Up/Down/Home/End/typing change what is highlighted: refresh the hint
      // after HA has moved the highlight.
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') {
        if (quickBar) {
          if (quickBar !== this._quickBarSessionEl) this._attachQuickBarSession(quickBar);
          this._scheduleQuickBarHint();
        }
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      // The search field is an input and keeps the arrows; a textarea or a
      // rich-text editor never loses them.
      try {
        const target = path[0] || ev.target;
        if (target) {
          const tn = ((target.tagName || '') + '').toUpperCase();
          if (tn === 'TEXTAREA') return;
          if (target.isContentEditable) return;
        }
      } catch (e) {
        return;
      }
      if (!this._arrowsOn()) return;
      if (quickBar) {
        this._handleQuickBarArrow(ev, quickBar, path);
        return;
      }
      if (this._moreInfoInPath(path)) this._handleMoreInfoArrow(ev, path);
    },

    // Left deletes, right edits, on both surfaces. The switch lives on its own
    // settings row, so the keys can go without losing the menu.
    _arrowsOn: function () {
      try {
        return isTweakEnabled(ArrowKeysTweak);
      } catch (e) {
        return false;
      }
    },

    // Left deletes, right edits, on both surfaces.
    _arrowItemId: function (ev) {
      return ev.key === 'ArrowLeft' ? 'delete' : 'edit';
    },

    _handleQuickBarArrow: function (ev, quickBar, path) {
      const itemId = this._arrowItemId(ev);
      if (!this._isItemEnabled(itemId)) return;
      const entityId = this._quickBarActiveId(quickBar);
      if (!entityId) return;
      const hass = getHass();
      if (!hass) return;
      const stateObj = hass.states ? hass.states[entityId] : undefined;
      const configId = this._configIdFor(hass, entityId, stateObj, path);
      const friendlyName =
        (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) || entityId;
      if (!configId) {
        // Keep the results open: there is nothing to edit or delete.
        toast('This entry has no UI id, cannot ' + itemId + ' from the UI');
        return;
      }
      try {
        if (ev.cancelable) ev.preventDefault();
        ev.stopPropagation();
      } catch (e) {
        // ignore
      }
      this._clearQuickBarHint();
      if (itemId === 'edit') {
        // The editor replaces the page, so the results go with it.
        this._closeQuickBar(quickBar);
        this.closeAll();
        this._openEditor(entityId, configId);
        return;
      }
      // Same confirmation the context menu uses; nothing deletes silently. The
      // results stay open underneath it, so cancelling puts you back on the
      // row you were looking at, and the confirmation lives in the top layer
      // above the still-open search.
      this._menuTopLayer = true;
      this._showDeleteConfirm(entityId, friendlyName, configId);
    },

    // The popup opens on its first page. Home Assistant swaps in settings,
    // history, details or related inside the same dialog, and stacks child
    // views on top, so the keys have to stop there. The page is read from the
    // dialog element, with the rendered settings page as a fallback for a
    // build that renames the fields.
    _moreInfoOnFirstPage: function (path) {
      let dialog = null;
      for (let i = 0; path && i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (tag === 'HA-MORE-INFO-DIALOG') {
          dialog = el;
          break;
        }
      }
      if (!dialog) return false;
      // Home Assistant mirrors the open page into the URL, so this holds even
      // when the dialog's own fields are not readable.
      try {
        const view = new URLSearchParams(window.location.search).get('more-info-view');
        if (view && view !== 'info') return false;
      } catch (e) {
        // fall through to the dialog
      }
      try {
        if (typeof dialog._currView === 'string' && dialog._currView !== 'info') {
          return false;
        }
      } catch (e) {
        // fall through to what the dialog renders
      }
      try {
        if (Array.isArray(dialog._childViewStack) && dialog._childViewStack.length) {
          return false;
        }
      } catch (e) {
        // fall through to what the dialog renders
      }
      // Last word goes to what the dialog actually renders: any page other
      // than the first one lives in a wrapper or an element of its own.
      try {
        const root = dialog.shadowRoot;
        if (
          root &&
          root.querySelector(
            'ha-more-info-settings, ha-more-info-history-and-logbook, ' +
              'ha-more-info-related, ha-more-info-details, ha-more-info-add-to, ' +
              '.settings-view, .child-view'
          )
        ) {
          return false;
        }
      } catch (e) {
        // ignore
      }
      return true;
    },

    // The entity popup is a modal dialog, so it is closed before the editor
    // opens or the confirmation appears.
    _handleMoreInfoArrow: function (ev, path) {
      // Only the popup's first page answers to the arrows: a key pressed
      // inside the entity's settings must never delete the entity being
      // edited or open its editor.
      if (!this._moreInfoOnFirstPage(path)) return;
      const entityId = this._moreInfoEntityId();
      if (
        typeof entityId !== 'string' ||
        (entityId.indexOf('automation.') !== 0 && entityId.indexOf('script.') !== 0)
      ) {
        return;
      }
      const itemId = this._arrowItemId(ev);
      if (!this._isItemEnabled(itemId)) return;
      const hass = getHass();
      if (!hass) return;
      const stateObj = hass.states ? hass.states[entityId] : undefined;
      const configId = this._configIdFor(hass, entityId, stateObj, path);
      if (!configId) {
        toast('This entry has no UI id, cannot ' + itemId + ' from the UI');
        return;
      }
      const friendlyName =
        (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) || entityId;
      try {
        if (ev.cancelable) ev.preventDefault();
        ev.stopPropagation();
      } catch (e) {
        // ignore
      }
      // Delete keeps the popup where it is: the confirmation lives in the top
      // layer above it, so closing it would only add a navigation race. Edit
      // closes it in _openEditor before the URL changes.
      this.closeAll();
      if (itemId === 'edit') {
        this._openEditor(entityId, configId);
        return;
      }
      // The popup may take a frame to leave the top layer; host the
      // confirmation there too so it can never open underneath it.
      this._menuTopLayer = true;
      this._showDeleteConfirm(entityId, friendlyName, configId);
    },

    // ha-more-info-dialog is rendered inside one of the app's shadow roots,
    // so a plain document lookup misses it. Walk open roots until it shows up.
    _findMoreInfoDialog: function () {
      function find(root) {
        if (!root) return null;
        let direct = null;
        try {
          direct = root.querySelector('ha-more-info-dialog');
        } catch (e) {
          direct = null;
        }
        if (direct) return direct;
        let nodes = [];
        try {
          nodes = root.querySelectorAll('*');
        } catch (e) {
          nodes = [];
        }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (!node || !node.shadowRoot) continue;
          const hit = find(node.shadowRoot);
          if (hit) return hit;
        }
        return null;
      }
      try {
        return find(document);
      } catch (e) {
        return null;
      }
    },

    // An in-place navigation does not tear down the modal entity popup, so it
    // would sit on top of the editor it just opened. Close it the same way
    // Home Assistant's own Edit menu item does. The URL check comes first:
    // HA mirrors the open popup into the query string, and by the time the
    // editor path is pushed that marker is gone.
    _closeMoreInfoDialog: function () {
      let open = false;
      try {
        open = !!new URLSearchParams(window.location.search).get(
          'more-info-entity-id'
        );
      } catch (e) {
        open = false;
      }
      if (!open) return false;
      const dialog = this._findMoreInfoDialog();
      if (!dialog) return false;
      try {
        if (typeof dialog.closeDialog === 'function') {
          dialog.closeDialog();
          return true;
        }
      } catch (e) {
        // fall through to the open flag
      }
      try {
        if ('_open' in dialog) {
          dialog._open = false;
          return true;
        }
      } catch (e) {
        // nothing else to try
      }
      return false;
    },

    // Edit action shared by the context menu and the arrow keys. Navigates in
    // place so the page does not reload.
    _openEditor: function (entityId, configId) {
      if (!configId) return false;
      const path = '/config/' + this._domainFor(entityId) + '/edit/' + configId;
      this._closeMoreInfoDialog();
      try {
        history.pushState(null, '', path);
        window.dispatchEvent(
          new CustomEvent('location-changed', { bubbles: true, composed: true })
        );
      } catch (e) {
        window.location.assign(path);
      }
      return true;
    },

    _watchQuickBarOpen: function () {
      const self = this;
      if (this._quickBarObserver || typeof MutationObserver === 'undefined') return;
      try {
        if (typeof document === 'undefined' || !document.body) return;
        this._quickBarObserver = new MutationObserver(function (records) {
          try {
            for (let i = 0; i < records.length; i++) {
              const added = records[i].addedNodes || [];
              for (let j = 0; j < added.length; j++) {
                if (isQuickBarNode(added[j])) self._attachQuickBarSession(added[j]);
              }
              const removed = records[i].removedNodes || [];
              for (let k = 0; k < removed.length; k++) {
                if (removed[k] === self._quickBarSessionEl) self._endQuickBarSession();
              }
            }
          } catch (e) {
            // ignore
          }
        });
        this._quickBarObserver.observe(document.body, { childList: true });
      } catch (e) {
        this._quickBarObserver = null;
      }
    },

    _attachQuickBarSession: function (quickBar) {
      if (!quickBar || quickBar === this._quickBarSessionEl) return;
      const self = this;
      this._endQuickBarSession();
      this._quickBarSessionEl = quickBar;
      this._quickBarSessionHandler = function () {
        try {
          if (self._quickBarSessionEl === quickBar) self._endQuickBarSession();
        } catch (e) {
          // ignore
        }
      };
      try {
        quickBar.addEventListener('dialog-closed', this._quickBarSessionHandler);
        quickBar.addEventListener('close', this._quickBarSessionHandler);
      } catch (e) {
        // ignore
      }
      this._scheduleQuickBarHint();
    },

    _endQuickBarSession: function () {
      const quickBar = this._quickBarSessionEl;
      const handler = this._quickBarSessionHandler;
      this._quickBarSessionEl = null;
      this._quickBarSessionHandler = null;
      if (quickBar && handler) {
        try {
          quickBar.removeEventListener('dialog-closed', handler);
          quickBar.removeEventListener('close', handler);
        } catch (e) {
          // ignore
        }
      }
      this._clearQuickBarHint();
    },

    _scheduleQuickBarHint: function () {
      // Hint strip removed: arrow shortcuts still work, no bottom message.
      try {
        this._clearQuickBarHint();
      } catch (e) {
        // ignore
      }
    },

    _updateQuickBarHint: function () {
      // Hint strip removed: arrow shortcuts still work, no bottom message.
      try {
        this._clearQuickBarHint();
      } catch (e) {
        // ignore
      }
    },

    _ensureQuickBarHint: function () {
      return null;
    },

    _makeQuickHintPart: function () {
      return null;
    },

    _clearQuickBarHint: function () {
      if (this._quickBarHintTimer) {
        clearTimeout(this._quickBarHintTimer);
        this._quickBarHintTimer = null;
      }
      this._quickBarHintTries = 0;
      const strip = this._quickBarHintEl;
      this._quickBarHintEl = null;
      this._quickBarComboEl = null;
      if (strip && strip.parentNode) {
        try {
          strip.parentNode.removeChild(strip);
        } catch (e) {
          // ignore
        }
      }
    },

    _closeQuickBar: function (quickBar) {
      const qb = quickBar || this._quickBarEl;
      this._quickBarEl = null;
      if (!qb) return;
      try {
        if (typeof qb.closeDialog === 'function') qb.closeDialog();
      } catch (e) {
        // ignore
      }
    },

    _removeMenuOnly: function () {
      if (this._menuEl && this._menuEl.parentNode) {
        this._menuEl.parentNode.removeChild(this._menuEl);
      }
      this._menuEl = null;
      if (this._menuHostEl) {
        const host = this._menuHostEl;
        this._menuHostEl = null;
        try {
          if (typeof host.close === 'function' && host.open) host.close();
        } catch (e) {
          // ignore
        }
        if (host.parentNode) host.parentNode.removeChild(host);
      }
      if (this._backdropEl && this._backdropEl.parentNode) {
        this._backdropEl.parentNode.removeChild(this._backdropEl);
      }
      this._backdropEl = null;
    },

    closeAll: function () {
      this._removeMenuOnly();
      if (this._dialogEl && this._dialogEl.parentNode) {
        this._dialogEl.parentNode.removeChild(this._dialogEl);
      }
      this._dialogEl = null;
      if (this._dialogHostEl) {
        const host = this._dialogHostEl;
        this._dialogHostEl = null;
        try {
          if (typeof host.close === 'function' && host.open) host.close();
        } catch (e) {
          // ignore
        }
        if (host.parentNode) host.parentNode.removeChild(host);
      }
      if (this._dialogBackdropEl && this._dialogBackdropEl.parentNode) {
        this._dialogBackdropEl.parentNode.removeChild(this._dialogBackdropEl);
      }
      this._dialogBackdropEl = null;
      this._quickBarEl = null;
      this._menuTopLayer = false;
      this._clearQuickBarHint();
    },
  };

  /* ================================================================
   * Arrow key shortcuts: settings entry only.
   * The keys themselves are handled by the automation + script context
   * menu tweak, which owns the Edit and Delete actions. This entry gives
   * them their own switch, so they can be turned off on their own.
   * ================================================================ */
  const ArrowKeysTweak = {
    id: 'arrow-keys',
    name: 'Arrow keys in search and popup',
    description: 'Part of the automation context menu.',
    newIn: '1.21.0',
    defaultEnabled: true,
    init: function () {},
    destroy: function () {},
    onNavigate: function () {},
  };

  /* ================================================================
   * Tweak 5: Inside-editor row right-click / long-press -> row actions
   * - Only on /config/automation/edit/* and /config/script/edit/*.
   * - Right-click (or touch long-press) a trigger, condition, or action
   *   row: Duplicate, Copy, Cut, YAML toggle, Disable/Enable, Run
   *   (actions only), Delete.
   * - Prefers the row element's own methods when present (see
   *   EDITOR_ROW_NATIVE_METHODS); otherwise edits the saved config via
   *   the same REST config API the table delete uses (GET then POST
   *   config/<domain>/config/<id>), with a best-effort in-memory sync
   *   of the open manual editor so the UI updates immediately.
   * - Config fallback is top-level-rows only; nested rows (inside
   *   Choose/If/etc.) without a native method get a toast pointing at
   *   the row's own overflow menu.
   * ================================================================ */
  const EDITOR_ROW_NATIVE_METHODS = {
    duplicate: [
      '_duplicateAction',
      '_duplicateTrigger',
      '_duplicateCondition',
      'duplicate',
      '_duplicate',
      'duplicateRow',
      '_duplicateRow',
      'onDuplicate',
      '_onDuplicate',
    ],
    copy: [
      '_copyAction',
      '_copyTrigger',
      '_copyCondition',
      'copyRow',
      '_copyRow',
      'onCopy',
      '_onCopy',
      '_copy',
      'handleCopy',
    ],
    cut: [
      '_cutAction',
      '_cutTrigger',
      '_cutCondition',
      'cutRow',
      '_cutRow',
      'onCut',
      '_onCut',
      '_cut',
      'handleCut',
    ],
    paste: [
      '_pasteAction',
      '_pasteTrigger',
      '_pasteCondition',
      'paste',
      '_paste',
      'pasteRow',
      '_pasteRow',
      'onPaste',
      '_onPaste',
      'handlePaste',
    ],
    delete: [
      '_onDelete',
      'deleteRow',
      '_deleteRow',
      'removeRow',
      '_removeRow',
      'onDelete',
      '_delete',
      'handleDelete',
    ],
    yaml: [
      '_toggleYamlMode',
      'toggleYaml',
      '_toggleYaml',
      'toggleYamlMode',
      'switchYamlMode',
      '_switchYamlMode',
      'toggleMode',
    ],
    enabled: [
      '_onDisable',
      'toggleEnabled',
      '_toggleEnabled',
      'toggleDisable',
      '_toggleDisable',
      'onDisable',
      'setEnabled',
    ],
    run: [
      '_runAction',
      'runAction',
      'runSingle',
      '_run',
      'run',
      'onRun',
      '_onRun',
      'execute',
      'executeAction',
    ],
  };

  const EditorRowContextMenuTweak = {
    id: 'editor-row-context-menu',
    name: 'Editor row context menu',
    description:
      'Right-click a trigger, condition, or action row for its own menu.',
    defaultEnabled: true,
    menuItems: [
      { id: 'duplicate', label: 'Duplicate' },
      { id: 'copy', label: 'Copy' },
      { id: 'paste', label: 'Paste' },
      { id: 'cut', label: 'Cut' },
      { id: 'yaml', label: 'YAML toggle' },
      { id: 'enabled', label: 'Enable toggle' },
      { id: 'run', label: 'Run action' },
      { id: 'delete', label: 'Delete' },
    ],

    _onContextMenu: null,
    _onKeyDown: null,
    _onPointerDown: null,
    _onPointerMove: null,
    _onPointerUp: null,
    _onPointerCancel: null,
    _onScrollCapture: null,
    _onTouchEndCapture: null,
    _onPasteCapture: null,
    _lpTimer: null,
    _lpPending: null,
    _lpPointerId: null,
    _suppressContextUntil: 0,
    _menuOpenedAt: 0,
    _swallowNextTouchEnd: false,
    _menuEl: null,
    _backdropEl: null,
    _clipboard: null,
    _copiedCollapseState: null,

    init: function () {
      const self = this;
      this._onContextMenu = function (ev) {
        try {
          self._handleContextMenu(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'editor row contextmenu handler failed', e);
        }
      };
      // capture:true so we see events inside shadow DOM before HA handles them
      window.addEventListener('contextmenu', this._onContextMenu, { capture: true });

      this._onKeyDown = function (ev) {
        try {
          if (ev && ev.key === 'Escape') self.closeAll();
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('keydown', this._onKeyDown, { capture: true });

      // Mobile long-press: same pattern as Tweak 1. Never preventDefault here
      // (would break scroll); the menu opens on timer fire and the synthetic
      // contextmenu iOS fires afterwards is suppressed in _handleContextMenu.
      this._onPointerDown = function (ev) {
        try {
          self._handlePointerDown(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'editor row pointerdown handler failed', e);
        }
      };
      this._onPointerMove = function (ev) {
        try {
          self._handlePointerMove(ev);
        } catch (e) {
          // ignore
        }
      };
      this._onPointerUp = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onPointerCancel = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onScrollCapture = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      if (typeof window.PointerEvent !== 'undefined') {
        window.addEventListener('pointerdown', this._onPointerDown, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointermove', this._onPointerMove, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointerup', this._onPointerUp, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
          passive: true,
        });
        window.addEventListener('scroll', this._onScrollCapture, {
          capture: true,
          passive: true,
        });
      }
      // Swallow exactly one release after a long-press fires, same as Tweak 1.
      // passive:false so preventDefault also kills the synthetic click.
      this._onTouchEndCapture = function (ev) {
        try {
          if (self._swallowNextTouchEnd) {
            self._swallowNextTouchEnd = false;
            if (ev && ev.cancelable) ev.preventDefault();
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('touchend', this._onTouchEndCapture, {
        capture: true,
        passive: false,
      });

      this._onPasteCapture = function (ev) {
        try {
          if (!self._isEditorRoute(window.location.pathname)) return;
          const path =
            typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
          const info = self._resolveRow(path);
          if (!info) return;
          const s = self._snapshotCollapseStates();
          const targetIdx = self._rowSnapshotIndex(info.element, s);
          const colState =
            typeof self._copiedCollapseState === 'boolean'
              ? self._copiedCollapseState
              : null;
          self._scheduleCollapseRestore(s.states, 'paste', targetIdx, colState, s);
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('paste', this._onPasteCapture, { capture: true });
    },

    destroy: function () {
      if (this._onContextMenu) {
        window.removeEventListener('contextmenu', this._onContextMenu, { capture: true });
        this._onContextMenu = null;
      }
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, { capture: true });
        this._onKeyDown = null;
      }
      if (this._onPointerDown) {
        window.removeEventListener('pointerdown', this._onPointerDown, { capture: true });
        this._onPointerDown = null;
      }
      if (this._onPointerMove) {
        window.removeEventListener('pointermove', this._onPointerMove, { capture: true });
        this._onPointerMove = null;
      }
      if (this._onPointerUp) {
        window.removeEventListener('pointerup', this._onPointerUp, { capture: true });
        this._onPointerUp = null;
      }
      if (this._onPointerCancel) {
        window.removeEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
        });
        this._onPointerCancel = null;
      }
      if (this._onScrollCapture) {
        window.removeEventListener('scroll', this._onScrollCapture, { capture: true });
        this._onScrollCapture = null;
      }
      if (this._onTouchEndCapture) {
        window.removeEventListener('touchend', this._onTouchEndCapture, { capture: true });
        this._onTouchEndCapture = null;
      }
      if (this._onPasteCapture) {
        window.removeEventListener('paste', this._onPasteCapture, { capture: true });
        this._onPasteCapture = null;
      }
      this._cancelLongPress();
      this.closeAll();
    },

    onNavigate: function () {
      this._cancelLongPress();
      this.closeAll();
    },

    _isEditorRoute: function (path) {
      return isEditorPath(path);
    },

    _editorDomain: function () {
      const m = (window.location.pathname || '').match(
        /^\/config\/(automation|script)\/edit(\/|$)/
      );
      return m ? m[1] : null;
    },

    _editorId: function () {
      const m = (window.location.pathname || '').match(
        /^\/config\/(?:automation|script)\/edit\/([^/?#]+)/
      );
      if (!m) return null;
      try {
        return decodeURIComponent(m[1]);
      } catch (e) {
        return m[1];
      }
    },

    _handleContextMenu: function (ev) {
      if (!ev) return;
      // No defaultPrevented bail-out here: Tweak 1 may have consumed this same
      // event first (entity inside the row). When a row resolves, the row
      // menu wins and Tweak 1's menu is closed below.
      if (!this._isEditorRoute(window.location.pathname)) return;
      // Suppress the synthetic contextmenu iOS/Android fires after a
      // long-press we already handled (avoids a double menu).
      try {
        if (Date.now() < this._suppressContextUntil) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
      } catch (e) {
        // fall through to normal handling
      }
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const info = this._resolveRow(path);
      if (!info) return; // not a trigger/condition/action row: native menu

      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        try {
          ev.stopImmediatePropagation();
        } catch (e) {
          // ignore
        }
      }
      // Tweak 1 (Edit/Delete) may have run first on this same event when the
      // row references an entity: its menu loses, the row menu wins.
      try {
        if (AutomationContextMenuTweak) AutomationContextMenuTweak.closeAll();
      } catch (e) {
        // ignore
      }
      this.closeAll();
      this._showMenu(ev.clientX, ev.clientY, info);
    },

    _handlePointerDown: function (ev) {
      // Any new press clears a stale release-swallow.
      this._swallowNextTouchEnd = false;
      if (!ev || ev.pointerType !== 'touch') return;
      if (ev.isPrimary === false) return;
      if (!this._isEditorRoute(window.location.pathname)) return;
      // Only arm the timer on an actual editor row; anything else
      // (scrolling, tapping buttons) must not start a timer.
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const info = this._resolveRow(path);
      if (!info) return;
      // A second finger down replaces any pending press.
      this._cancelLongPress();
      const x = typeof ev.clientX === 'number' ? ev.clientX : 0;
      const y = typeof ev.clientY === 'number' ? ev.clientY : 0;
      this._lpPointerId = ev.pointerId !== undefined ? ev.pointerId : null;
      this._lpPending = { x: x, y: y, info: info };
      const self = this;
      this._lpTimer = setTimeout(function () {
        try {
          self._fireLongPress();
        } catch (e) {
          console.warn(LOG_TAG, 'editor row long-press fire failed', e);
        }
      }, LONG_PRESS_MS);
    },

    _handlePointerMove: function (ev) {
      if (!this._lpTimer || !this._lpPending) return;
      if (ev && this._lpPointerId !== null && ev.pointerId !== this._lpPointerId) return;
      const dx = (ev.clientX || 0) - this._lpPending.x;
      const dy = (ev.clientY || 0) - this._lpPending.y;
      const tol = LONG_PRESS_MOVE_TOLERANCE_PX;
      if (dx * dx + dy * dy > tol * tol) this._cancelLongPress();
    },

    _fireLongPress: function () {
      const pending = this._lpPending;
      this._lpTimer = null;
      this._lpPending = null;
      this._lpPointerId = null;
      if (!pending || !pending.info) return;
      if (!this._isEditorRoute(window.location.pathname)) return;
      // Arm suppression BEFORE showing the menu: iOS fires its synthetic
      // contextmenu after this timer fires (finger still down).
      this._suppressContextUntil = Date.now() + LONG_PRESS_SUPPRESS_MS;
      // The coming release targets the original row, not our menu: swallow
      // it so HA does not read the lift as a completed hold/tap.
      this._swallowNextTouchEnd = true;
      try {
        if (AutomationContextMenuTweak) AutomationContextMenuTweak.closeAll();
      } catch (e) {
        // ignore
      }
      this.closeAll();
      this._showMenu(pending.x, pending.y, pending.info);
    },

    _cancelLongPress: function () {
      if (this._lpTimer) {
        clearTimeout(this._lpTimer);
        this._lpTimer = null;
      }
      this._lpPending = null;
      this._lpPointerId = null;
    },

    _isItemEnabled: function (itemId) {
      return isItemEnabled(this.id, itemId);
    },

    // Walk the event path (same style as Tweak 1's _resolveEntityId) and
    // return the innermost trigger/condition/action row element, if any.
    // Shared resolveEditorRow() also skips text nodes and matches variant
    // tag names, data attributes, closest(), and row data properties.
    _resolveRow: function (path) {
      try {
        return resolveEditorRow(path);
      } catch (e) {
        return null;
      }
    },

    _rowIndex: function (rowEl) {
      try {
        if (typeof rowEl.index === 'number' && rowEl.index >= 0) return rowEl.index;
      } catch (e) {
        // ignore
      }
      try {
        if (rowEl.getAttribute) {
          const raw = rowEl.getAttribute('data-index') || rowEl.getAttribute('index');
          const n = parseInt(raw, 10);
          if (!isNaN(n) && n >= 0) return n;
        }
      } catch (e) {
        // ignore
      }
      return -1;
    },

    // Scope-wide row index matching the order in _snapshotCollapseStates.
    // row.index only tracks position within its own list (triggers vs conditions
    // vs actions), whereas snapshot states and panels are ordered across the
    // entire editor scope.
    _rowSnapshotIndex: function (rowEl, snap) {
      try {
        if (snap && Array.isArray(snap.rows) && rowEl) {
          const idx = snap.rows.indexOf(rowEl);
          if (idx >= 0) return idx;
          for (let i = 0; i < snap.rows.length; i++) {
            const r = snap.rows[i];
            if (r === rowEl) return i;
            if (r && typeof r.contains === 'function' && r.contains(rowEl)) return i;
          }
        }
      } catch (e) {
        // ignore
      }
      return this._rowIndex(rowEl);
    },

    _rowData: function (rowEl, kind) {
      try {
        if (kind === 'trigger' && rowEl.trigger && typeof rowEl.trigger === 'object') {
          return rowEl.trigger;
        }
        if (kind === 'condition' && rowEl.condition && typeof rowEl.condition === 'object') {
          return rowEl.condition;
        }
        if (rowEl.action && typeof rowEl.action === 'object') return rowEl.action;
        if (rowEl.step && typeof rowEl.step === 'object') return rowEl.step;
        if (rowEl.trigger && typeof rowEl.trigger === 'object') return rowEl.trigger;
        if (rowEl.condition && typeof rowEl.condition === 'object') return rowEl.condition;
        if (rowEl.config && typeof rowEl.config === 'object') return rowEl.config;
      } catch (e) {
        // ignore
      }
      return null;
    },

    _rowEnabled: function (info) {
      try {
        if (typeof info.element.enabled === 'boolean') return info.element.enabled;
      } catch (e) {
        // ignore
      }
      const data = this._rowData(info.element, info.kind);
      if (data && data.enabled === false) return false;
      return true;
    },

    // True when the row sits directly in a top-level list (not nested
    // inside a Choose/If/Repeat/etc. block). Only top-level rows can use
    // the config fallback, which splices the top-level array.
    _isTopLevelRow: function (rowEl) {
      try {
        let node =
          rowEl.parentNode || (rowEl.getRootNode && rowEl.getRootNode().host) || null;
        let depth = 0;
        while (node && depth < 15) {
          depth++;
          let tag = '';
          try {
            tag = ((node.tagName || '') + '').toUpperCase();
          } catch (e) {
            tag = '';
          }
          if (
            tag === 'HA-AUTOMATION-TRIGGER-ROW' ||
            tag === 'HA-AUTOMATION-CONDITION-ROW' ||
            tag === 'HA-AUTOMATION-ACTION-ROW' ||
            tag === 'HA-SCRIPT-ACTION'
          ) {
            return false; // nested inside another row
          }
          if (
            tag === 'HA-AUTOMATION-TRIGGER' ||
            tag === 'HA-AUTOMATION-CONDITION' ||
            tag === 'HA-AUTOMATION-ACTION' ||
            tag === 'MANUAL-AUTOMATION-EDITOR' ||
            tag === 'MANUAL-SCRIPT-EDITOR'
          ) {
            return true;
          }
          try {
            node = node.parentNode || (node.getRootNode && node.getRootNode().host) || null;
          } catch (e) {
            node = null;
          }
          if (!node || node === document) return false;
        }
      } catch (e) {
        // ignore
      }
      return false;
    },

    _listKeyFor: function (domain, kind, cfg) {
      if (domain === 'script') return 'sequence';
      const singular = kind === 'trigger' ? 'trigger' : kind === 'condition' ? 'condition' : 'action';
      const plural = singular + 's';
      if (cfg && cfg[singular] !== undefined && cfg[plural] === undefined) return singular;
      return plural;
    },

    _manualEditor: function () {
      try {
        return querySelectorDeep('manual-automation-editor, manual-script-editor');
      } catch (e) {
        return null;
      }
    },

    _memoryKeyFor: function (kind, manual) {
      if (kind === 'trigger') return 'triggers';
      if (kind === 'condition') return 'conditions';
      try {
        if (manual && 'sequence' in manual) return 'sequence';
      } catch (e) {
        // ignore
      }
      return 'actions';
    },

    // Best-effort in-memory sync so the open editor shows the change
    // immediately (the POST below persists it). Fault-isolated: if the
    // editor's internals differ, the POST still went through.
    _syncEditorMemory: function (kind, nextList) {
      try {
        const manual = this._manualEditor();
        if (!manual) return;
        const key = this._memoryKeyFor(kind, manual);
        manual[key] = nextList;
        const currentConfig = (manual && manual.config && typeof manual.config === 'object') ? manual.config : {};
        const nextConfig = Object.assign({}, currentConfig);
        nextConfig[key] = nextList;
        manual.config = nextConfig;
        if (typeof manual.requestUpdate === 'function') {
          try {
            manual.requestUpdate();
          } catch (e) {
            // ignore
          }
        }
        manual.dispatchEvent(
          new CustomEvent('value-changed', { bubbles: true, composed: true, detail: { value: nextConfig } })
        );
      } catch (e) {
        console.warn(LOG_TAG, 'editor memory sync failed', e);
      }
    },

    // Collapse-state preservation (Tweak 5 + Tweak 2): a row mutation
    // re-renders the editor with everything expanded by default, losing
    // the user's collapse state. Snapshot the per-row collapsed state
    // before the mutation (same ROW_SELECTOR set Tweak 2 collapses), then
    // re-apply it after Lit settles. New rows (e.g. the duplicate)
    // inherit the source row's state instead of defaulting to expanded.
    // Tri-state collapse reader. Returns { state, signal } where state is
    // true (collapsed), false (confidently expanded), or null (unknown: no
    // signal found — NOT expanded). Priority per row:
    //   a. Tweak 2's own written flags (ground truth from auto-collapse):
    //      row._collapsed, row._selectorRowCollapsed, row.collapsed.
    //   b. The row's DEEP ha-expansion-panel (any shadow depth below the
    //      row; index 0 is the row's own header panel): .expanded, then
    //      .open, then aria-expanded, then expanded/open attributes.
    //      Shallow row.shadowRoot.querySelector() misses panels nested past
    //      the first shadow level, so this must stay deep.
    //   c. A DEEP nested ha-automation-row (same depth rule): .collapsed,
    //      then collapsed attr, then aria-expanded, then expanded/open attrs.
    //   d. Row-level leftovers (collapsed attr, aria-expanded,
    //      .expanded/.open booleans), else null.
    // Unknown MUST stay null: the old default-false made snapshots read
    // all-false, and restore then actively EXPANDED every row.
    _readRowCollapse: function (row) {
      const none = { state: null, signal: null };
      try {
        if (!row) return none;
        let v;
        let panel = null;
        try {
          const panels = deepPanelsIn(row);
          panel = panels && panels.length ? panels[0] : null;
        } catch (e) {
          panel = null;
        }
        // In inline mode (!optionsInSidebar), the panel's expanded state is the
        // ground truth because row-level _collapsed never tracks panel toggles.
        if (panel && !row.optionsInSidebar) {
          try {
            v = panel.expanded;
          } catch (e) {
            v = undefined;
          }
          if (typeof v === 'boolean') return { state: !v, signal: 'panel.expanded' };
          try {
            v = panel.open;
          } catch (e) {
            v = undefined;
          }
          if (typeof v === 'boolean') return { state: !v, signal: 'panel.open' };
          try {
            if (panel.getAttribute) {
              const pae = panel.getAttribute('aria-expanded');
              if (pae === 'false') {
                return { state: true, signal: 'panel[aria-expanded=false]' };
              }
              if (pae === 'true') {
                return { state: false, signal: 'panel[aria-expanded=true]' };
              }
            }
          } catch (e) {
            // ignore
          }
          try {
            if (panel.hasAttribute) {
              if (panel.hasAttribute('expanded')) {
                return { state: false, signal: 'panel[expanded]' };
              }
              if (panel.hasAttribute('open')) {
                return { state: false, signal: 'panel[open]' };
              }
            }
          } catch (e) {
            // ignore
          }
        }
        try {
          v = row._collapsed;
        } catch (e) {
          v = undefined;
        }
        if (typeof v === 'boolean') return { state: !!v, signal: 'row._collapsed' };
        try {
          v = row._selectorRowCollapsed;
        } catch (e) {
          v = undefined;
        }
        if (typeof v === 'boolean') {
          return { state: !!v, signal: 'row._selectorRowCollapsed' };
        }
        try {
          v = row.collapsed;
        } catch (e) {
          v = undefined;
        }
        if (typeof v === 'boolean') return { state: !!v, signal: 'row.collapsed' };
        let haRow = null;
        try {
          const inners = deepHaRowsIn(row);
          haRow = inners && inners.length ? inners[0] : null;
        } catch (e) {
          haRow = null;
        }
        if (haRow) {
          try {
            v = haRow.collapsed;
          } catch (e) {
            v = undefined;
          }
          if (typeof v === 'boolean') {
            return { state: !!v, signal: 'ha-row.collapsed' };
          }
          try {
            if (haRow.hasAttribute && haRow.hasAttribute('collapsed')) {
              return { state: true, signal: 'ha-row[collapsed]' };
            }
          } catch (e) {
            // ignore
          }
          try {
            if (haRow.getAttribute) {
              const hae = haRow.getAttribute('aria-expanded');
              if (hae === 'false') {
                return { state: true, signal: 'ha-row[aria-expanded=false]' };
              }
              if (hae === 'true') {
                return { state: false, signal: 'ha-row[aria-expanded=true]' };
              }
            }
          } catch (e) {
            // ignore
          }
          try {
            if (haRow.hasAttribute) {
              if (haRow.hasAttribute('expanded')) {
                return { state: false, signal: 'ha-row[expanded]' };
              }
              if (haRow.hasAttribute('open')) {
                return { state: false, signal: 'ha-row[open]' };
              }
            }
          } catch (e) {
            // ignore
          }
        }
        if (panel) {
          try {
            v = panel.expanded;
          } catch (e) {
            v = undefined;
          }
          if (typeof v === 'boolean') return { state: !v, signal: 'panel.expanded' };
          try {
            v = panel.open;
          } catch (e) {
            v = undefined;
          }
          if (typeof v === 'boolean') return { state: !v, signal: 'panel.open' };
        }
        try {
          if (row.hasAttribute && row.hasAttribute('collapsed')) {
            return { state: true, signal: 'row[collapsed]' };
          }
        } catch (e) {
          // ignore
        }
        try {
          if (typeof row.getAttribute === 'function') {
            const rae = row.getAttribute('aria-expanded');
            if (rae === 'false') {
              return { state: true, signal: 'row[aria-expanded=false]' };
            }
            if (rae === 'true') {
              return { state: false, signal: 'row[aria-expanded=true]' };
            }
          }
        } catch (e) {
          // ignore
        }
        try {
          v = row.expanded;
        } catch (e) {
          v = undefined;
        }
        if (typeof v === 'boolean') return { state: !v, signal: 'row.expanded' };
        try {
          v = row.open;
        } catch (e) {
          v = undefined;
        }
        if (typeof v === 'boolean') return { state: !v, signal: 'row.open' };
      } catch (e) {
        // ignore
      }
      return none;
    },

    // Normalize any value to the tri-state collapse vocabulary:
    // true = collapsed, false = confidently expanded, null = unknown.
    _triState: function (v) {
      if (v === true) return true;
      if (v === false) return false;
      return null;
    },

    // Tri-state snapshot reader: true = collapsed, false = confidently
    // expanded, null = unknown (restore must leave the row alone).
    _rowCollapseState: function (row) {
      try {
        return this._readRowCollapse(row).state;
      } catch (e) {
        return null;
      }
    },

    // Which signal _rowCollapseState matched (tag + signal are logged by
    // debugLog). Null when the state is unknown.
    _rowCollapseSignal: function (row) {
      try {
        return this._readRowCollapse(row).signal;
      } catch (e) {
        return null;
      }
    },

    // Backwards-compatible boolean wrapper: unknown counts as "not
    // collapsed". Never use this for snapshots — use _rowCollapseState.
    _rowIsCollapsed: function (row) {
      try {
        return this._rowCollapseState(row) === true;
      } catch (e) {
        return false;
      }
    },

    _collapseSelector: function () {
      try {
        if (typeof ROW_SELECTOR === 'string' && ROW_SELECTOR) return ROW_SELECTOR;
      } catch (e) {
        // ignore: fall through to the shared row-tag set
      }
      return 'ha-automation-trigger-row, ha-automation-action-row, ha-automation-condition-row, ha-script-action';
    },

    // Panel-anchored companion to the row snapshot. Panels are the actual
    // collapse UI, so this bypasses row-element identity churn entirely:
    // ordered list of every panel's tri-state (true = collapsed, false =
    // confidently expanded, null = unreadable) plus, per row, the index of
    // the row's OWN header panel (deepPanelsIn(row)[0]) inside that list.
    // Restore maps panels by index with the same duplicate/delete shift
    // discipline as rows, under the same never-expand invariant.
    _panelTriState: function (panel) {
      try {
        if (!panel) return null;
        let v;
        try {
          v = panel.expanded;
        } catch (e) {
          v = undefined;
        }
        if (v === true) return false;
        if (v === false) return true;
      } catch (e) {
        // ignore
      }
      return null;
    },

    _snapshotCollapseStates: function () {
      try {
        const manual = this._manualEditor();
        const scope =
          (manual && (manual.shadowRoot || manual)) ||
          (typeof document !== 'undefined' ? document : null);
        if (!scope) return { rows: [], states: [], panels: [], panelStates: [], rowPanelIdx: [] };
        let rows = [];
        try {
          rows = querySelectorAllDeep(this._collapseSelector(), scope) || [];
        } catch (e) {
          rows = [];
        }
        const states = [];
        for (let i = 0; i < rows.length; i++) {
          try {
            states.push(this._rowCollapseState(rows[i]));
          } catch (e) {
            states.push(null);
          }
        }
        let panels = [];
        try {
          panels = deepPanelsIn(scope) || [];
        } catch (e) {
          panels = [];
        }
        const panelStates = [];
        for (let i = 0; i < panels.length; i++) {
          try {
            panelStates.push(this._panelTriState(panels[i]));
          } catch (e) {
            panelStates.push(null);
          }
        }
        // Row's own header panel -> index in the scope-wide panel list.
        // indexOf on element identity: post-mutation elements differ, but
        // this mapping is only consumed positionally (shift discipline).
        const rowPanelIdx = [];
        for (let i = 0; i < rows.length; i++) {
          try {
            const own = deepPanelsIn(rows[i]);
            const p0 = own && own.length ? own[0] : null;
            rowPanelIdx.push(p0 ? panels.indexOf(p0) : -1);
          } catch (e) {
            rowPanelIdx.push(-1);
          }
        }
        try {
          debugLog('snapshot', {
            count: rows.length,
            states: states.slice(),
            panelCount: panels.length,
            panelStates: panelStates.slice(),
            rows: rows.map((r) => {
              let tag = '?';
              try {
                tag = ((r.tagName || '') + '').toLowerCase() || '?';
              } catch (e) {
                tag = '?';
              }
              let signal = null;
              try {
                signal = this._rowCollapseSignal(r);
              } catch (e) {
                signal = null;
              }
              return tag + ':' + (signal || 'unknown');
            }),
          });
        } catch (e) {
          // ignore
        }
        return { rows: rows, states: states, panels: panels, panelStates: panelStates, rowPanelIdx: rowPanelIdx };
      } catch (e) {
        return { rows: [], states: [], panels: [], panelStates: [], rowPanelIdx: [] };
      }
    },

    // Re-apply a single row's collapsed state using Tweak 2's setter when
    // available so both stay in sync; otherwise mirror its logic.
    _applyRowCollapsed: function (row, collapse) {
      try {
        if (!row) return;
        try {
          if (
            typeof AutoCollapseEditorTweak !== 'undefined' &&
            AutoCollapseEditorTweak &&
            typeof AutoCollapseEditorTweak._setSingleRowCollapsed === 'function'
          ) {
            AutoCollapseEditorTweak._setSingleRowCollapsed(row, collapse, false);
            return;
          }
        } catch (e) {
          // fall through to the local mirror
        }
        try {
          if (collapse) {
            if (typeof row.collapseAll === 'function') row.collapseAll();
            else if (typeof row.collapse === 'function') row.collapse();
            if (typeof row.collapseSelectorRow === 'function') row.collapseSelectorRow();
            if ('_collapsed' in row) row._collapsed = true;
            if ('_selectorRowCollapsed' in row) row._selectorRowCollapsed = true;
            if ('_isNew' in row) row._isNew = false;
          } else {
            if (typeof row.expandAll === 'function') row.expandAll();
            else if (typeof row.expand === 'function') row.expand();
            if (typeof row.expandSelectorRow === 'function') row.expandSelectorRow();
            if ('_collapsed' in row) row._collapsed = false;
            if ('_selectorRowCollapsed' in row) row._selectorRowCollapsed = false;
          }
          if (typeof row.requestUpdate === 'function') {
            try {
              row.requestUpdate();
            } catch (e) {
              // ignore
            }
          }
        } catch (e) {
          // ignore
        }
        try {
          let panel = null;
          try {
            const panels = deepPanelsIn(row);
            panel = panels && panels.length ? panels[0] : null;
          } catch (e) {
            panel = null;
          }
          if (panel && 'expanded' in panel && Boolean(panel.expanded) === !!collapse) {
            try {
              panel.expanded = !collapse;
            } catch (e) {
              // ignore
            }
          }
          let haRow = null;
          try {
            const inners = deepHaRowsIn(row);
            haRow = inners && inners.length ? inners[0] : null;
          } catch (e) {
            haRow = null;
          }
          if (haRow && 'collapsed' in haRow && Boolean(haRow.collapsed) !== !!collapse) {
            try {
              haRow.collapsed = !!collapse;
            } catch (e) {
              // ignore
            }
          }
        } catch (e) {
          // ignore
        }
        try {
          if ('collapsed' in row && typeof row.collapsed === 'boolean') {
            row.collapsed = !!collapse;
          }
        } catch (e) {
          // ignore
        }
        try {
          if ('expanded' in row && typeof row.expanded === 'boolean') {
            row.expanded = !collapse;
          }
        } catch (e) {
          // ignore
        }
      } catch (e) {
        // ignore
      }
    },

    _restoreCollapseStates: function (states, op, sourceIndex, sourceCollapsed) {
      try {
        if (!states || !states.length) return;
        const self = this;
        const manual = this._manualEditor();
        const scope =
          (manual && (manual.shadowRoot || manual)) ||
          (typeof document !== 'undefined' ? document : null);
        if (!scope) return;
        let rows = [];
        try {
          rows = querySelectorAllDeep(this._collapseSelector(), scope) || [];
        } catch (e) {
          rows = [];
        }
        if (!rows.length) return;
        const n0 = states.length;
        const n1 = rows.length;
        const srcIdx =
          typeof sourceIndex === 'number' && sourceIndex >= 0 ? sourceIndex : -1;
        let srcCol = null;
        if (typeof sourceCollapsed === 'boolean') srcCol = sourceCollapsed;
        else if (srcIdx >= 0 && srcIdx < n0) srcCol = self._triState(states[srcIdx]);
        function isCollapsedNow(row) {
          try {
            return self._rowCollapseState(row) === true;
          } catch (e) {
            return false;
          }
        }
        // INVARIANT: restore may only COLLAPSE, never blanket-expand.
        //   true  (was collapsed) -> collapse the row.
        //   false (was confidently expanded) -> expand ONLY if currently collapsed.
        //   null  (unknown) -> do not touch the row, leave whatever HA rendered.
        // New rows (isNew, e.g. the duplicate) inherit the SOURCE row's state:
        // collapsed source -> collapse the new row; expanded/unknown source ->
        // leave the default. Worst case is "nothing changes".
        function applySnapshot(rowIdx, snapVal, isNew) {
          try {
            const row = rows[rowIdx];
            if (!row) return;
            if (snapVal === true) {
              self._applyRowCollapsed(row, true);
            } else if (snapVal === false && !isNew) {
              // Confidently expanded before: expand only if something
              // (e.g. Tweak 2's observer) collapsed it since.
              if (isCollapsedNow(row)) self._applyRowCollapsed(row, false);
            }
            // null/undefined: unknown — never touch. New rows with a
            // false/null source keep HA's default render.
          } catch (e) {
            // ignore
          }
        }
        try {
          debugLog('restore', {
            op: op,
            before: n0,
            after: n1,
            sourceIndex: srcIdx,
            sourceState: srcCol,
            snapshot: states.slice(),
          });
        } catch (e) {
          // ignore
        }
        if (n1 === n0) {
          for (let j = 0; j < n1; j++) applySnapshot(j, self._triState(states[j]), false);
          return;
        }
        if ((op === 'duplicate' || op === 'paste') && n1 === n0 + 1 && srcIdx >= 0) {
          for (let j = 0; j <= srcIdx && j < n1; j++) {
            applySnapshot(j, self._triState(states[j]), false);
          }
          applySnapshot(srcIdx + 1, srcCol, true);
          for (let j = srcIdx + 2; j < n1; j++) {
            applySnapshot(j, self._triState(states[j - 1]), false);
          }
          return;
        }
        if ((op === 'cut' || op === 'delete') && n1 === n0 - 1 && srcIdx >= 0) {
          for (let j = 0; j < srcIdx && j < n1; j++) {
            applySnapshot(j, self._triState(states[j]), false);
          }
          for (let j = srcIdx; j < n1; j++) {
            applySnapshot(j, self._triState(states[j + 1]), false);
          }
          return;
        }
        // Generic fallback: index overlay, extras inherit the source state.
        if (n1 > n0 && srcIdx >= 0) {
          for (let j = 0; j <= srcIdx && j < n1; j++) {
            applySnapshot(j, self._triState(states[j]), j >= n0);
          }
          for (let j = srcIdx + 1; j < n1; j++) {
            if (j === srcIdx + 1) applySnapshot(j, srcCol, j >= n0);
            else if (j - 1 < n0) applySnapshot(j, self._triState(states[j - 1]), j >= n0);
            else applySnapshot(j, srcCol, j >= n0);
          }
          return;
        }
        if (n1 < n0 && srcIdx >= 0) {
          for (let j = 0; j < srcIdx && j < n1; j++) {
            applySnapshot(j, self._triState(states[j]), false);
          }
          for (let j = srcIdx; j < n1; j++) {
            if (j + 1 < n0) applySnapshot(j, self._triState(states[j + 1]), false);
          }
          return;
        }
        const m = Math.min(n0, n1);
        for (let j = 0; j < m; j++) applySnapshot(j, self._triState(states[j]), false);
        for (let j = m; j < n1; j++) applySnapshot(j, srcCol, true);
      } catch (e) {
        // ignore
      }
    },

    // Panel-anchored restore pass. Same shift discipline and never-expand
    // invariant as _restoreCollapseStates, but driven by the scope-wide
    // ordered panel list instead of row elements: true (was collapsed) ->
    // collapse; false (was confidently expanded) -> expand ONLY if
    // currently collapsed; null -> never touch. The duplicated row's panel
    // inherits the SOURCE panel state. Bypasses row-element identity churn
    // (Lit re-renders swap element instances) because it re-queries panels
    // fresh on every attempt.
    _restorePanelStates: function (panelSnap, op, sourceIndex, sourceCollapsed) {
      try {
        if (!panelSnap || !panelSnap.panelStates || !panelSnap.panelStates.length) return;
        const self = this;
        const manual = this._manualEditor();
        const scope =
          (manual && (manual.shadowRoot || manual)) ||
          (typeof document !== 'undefined' ? document : null);
        if (!scope) return;
        let fresh = [];
        try {
          fresh = deepPanelsIn(scope) || [];
        } catch (e) {
          fresh = [];
        }
        if (!fresh.length) return;
        const snapStates = panelSnap.panelStates;
        const n0 = snapStates.length;
        const n1 = fresh.length;
        const srcRowIdx =
          typeof sourceIndex === 'number' && sourceIndex >= 0 ? sourceIndex : -1;
        let srcPanelIdx = -1;
        try {
          if (
            srcRowIdx >= 0 &&
            panelSnap.rowPanelIdx &&
            srcRowIdx < panelSnap.rowPanelIdx.length
          ) {
            const v = panelSnap.rowPanelIdx[srcRowIdx];
            if (typeof v === 'number' && v >= 0) srcPanelIdx = v;
          }
        } catch (e) {
          srcPanelIdx = -1;
        }
        let srcCol = null;
        if (typeof sourceCollapsed === 'boolean') srcCol = sourceCollapsed;
        else if (srcPanelIdx >= 0 && srcPanelIdx < n0) {
          srcCol = self._triState(snapStates[srcPanelIdx]);
        }
        function applyPanel(pIdx, snapVal, isNew) {
          try {
            const p = fresh[pIdx];
            if (!p) return;
            if (snapVal === true) {
              if (p.expanded) {
                try {
                  p.expanded = false;
                } catch (e) {
                  // ignore
                }
              }
            } else if (snapVal === false && !isNew) {
              // Confidently expanded before: expand only if something
              // collapsed it since (same invariant as the row pass).
              if (!p.expanded) {
                try {
                  p.expanded = true;
                } catch (e) {
                  // ignore
                }
              }
            }
            // null/undefined: unknown — never touch.
          } catch (e) {
            // ignore
          }
        }
        try {
          debugLog('restore-panels', {
            op: op,
            before: n0,
            after: n1,
            sourcePanel: srcPanelIdx,
            sourceState: srcCol,
            snapshot: snapStates.slice(),
          });
        } catch (e) {
          // ignore
        }
        if (n1 === n0) {
          for (let j = 0; j < n1; j++) applyPanel(j, self._triState(snapStates[j]), false);
          return;
        }
        if ((op === 'duplicate' || op === 'paste') && srcPanelIdx >= 0 && n1 === n0 + 1) {
          for (let j = 0; j <= srcPanelIdx && j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j]), false);
          }
          applyPanel(srcPanelIdx + 1, srcCol, true);
          for (let j = srcPanelIdx + 2; j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j - 1]), false);
          }
          return;
        }
        if ((op === 'cut' || op === 'delete') && srcPanelIdx >= 0 && n1 === n0 - 1) {
          for (let j = 0; j < srcPanelIdx && j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j]), false);
          }
          for (let j = srcPanelIdx; j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j + 1]), false);
          }
          return;
        }
        // Generic fallback: index overlay, extras inherit the source state.
        if (n1 > n0 && srcPanelIdx >= 0) {
          for (let j = 0; j <= srcPanelIdx && j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j]), j >= n0);
          }
          for (let j = srcPanelIdx + 1; j < n1; j++) {
            if (j === srcPanelIdx + 1) applyPanel(j, srcCol, j >= n0);
            else if (j - 1 < n0) applyPanel(j, self._triState(snapStates[j - 1]), j >= n0);
            else applyPanel(j, srcCol, j >= n0);
          }
          return;
        }
        if (n1 < n0 && srcPanelIdx >= 0) {
          for (let j = 0; j < srcPanelIdx && j < n1; j++) {
            applyPanel(j, self._triState(snapStates[j]), false);
          }
          for (let j = srcPanelIdx; j < n1; j++) {
            if (j + 1 < n0) applyPanel(j, self._triState(snapStates[j + 1]), false);
          }
          return;
        }
        const m = Math.min(n0, n1);
        for (let j = 0; j < m; j++) applyPanel(j, self._triState(snapStates[j]), false);
        for (let j = m; j < n1; j++) applyPanel(j, srcCol, true);
      } catch (e) {
        // ignore
      }
    },

    // Wait for Lit to re-render, then re-apply the snapshot. Retries for
    // ~2s so late-mounted rows (nested Choose/If branches) are covered.
    // panelSnap (optional 5th arg) is the full _snapshotCollapseStates()
    // object: each attempt re-runs BOTH the row pass and the panel pass.
    _scheduleCollapseRestore: function (states, op, sourceIndex, sourceCollapsed, panelSnap) {
      try {
        if (!states || !states.length) return;
        const self = this;
        const snap = states.slice();
        try {
          debugLog('schedule-restore', {
            op: op,
            count: snap.length,
            snapshot: snap.slice(),
            sourceIndex: sourceIndex,
            sourceState:
              typeof sourceCollapsed === 'boolean'
                ? sourceCollapsed
                : self._triState(sourceCollapsed),
          });
        } catch (e) {
          // ignore
        }
        // All-unknown snapshot: restore could never touch anything, so skip
        // the ~20 DOM scans entirely. Panels count too: an all-unknown row
        // snapshot with known-collapsed panels must still restore.
        let known = false;
        for (let k = 0; k < snap.length; k++) {
          if (snap[k] === true || snap[k] === false) {
            known = true;
            break;
          }
        }
        if (!known && panelSnap && panelSnap.panelStates) {
          for (let k = 0; k < panelSnap.panelStates.length; k++) {
            if (panelSnap.panelStates[k] === true || panelSnap.panelStates[k] === false) {
              known = true;
              break;
            }
          }
        }
        if (!known) return;
        const maxAttempts = 20;
        let attempts = 0;
        function attempt() {
          attempts++;
          try {
            self._restoreCollapseStates(snap, op, sourceIndex, sourceCollapsed);
          } catch (e) {
            // ignore
          }
          try {
            self._restorePanelStates(panelSnap, op, sourceIndex, sourceCollapsed);
          } catch (e) {
            // ignore
          }
          if (attempts < maxAttempts) {
            try {
              setTimeout(attempt, 100);
            } catch (e) {
              // ignore
            }
          }
        }
        function kick() {
          try {
            let manual = null;
            try {
              manual = self._manualEditor();
            } catch (e) {
              manual = null;
            }
            if (
              manual &&
              manual.updateComplete &&
              typeof manual.updateComplete.then === 'function'
            ) {
              manual.updateComplete.then(
                function () {
                  try {
                    if (typeof requestAnimationFrame === 'function') {
                      requestAnimationFrame(function () {
                        try {
                          setTimeout(attempt, 0);
                        } catch (e) {
                          // ignore
                        }
                      });
                    } else {
                      setTimeout(attempt, 0);
                    }
                  } catch (e) {
                    setTimeout(attempt, 0);
                  }
                },
                function () {
                  try {
                    setTimeout(attempt, 0);
                  } catch (e) {
                    // ignore
                  }
                }
              );
            } else if (typeof requestAnimationFrame === 'function') {
              requestAnimationFrame(function () {
                try {
                  setTimeout(attempt, 0);
                } catch (e) {
                  // ignore
                }
              });
            } else {
              setTimeout(attempt, 0);
            }
          } catch (e) {
            try {
              setTimeout(attempt, 0);
            } catch (err) {
              // ignore
            }
          }
        }
        kick();
      } catch (e) {
        // ignore
      }
    },

    _writeClipboard: function (data) {
      let text = '';
      try {
        text = JSON.stringify(data === undefined ? null : data, null, 2);
      } catch (e) {
        text = String(data);
      }
      try {
        this._clipboard = JSON.parse(JSON.stringify(data));
      } catch (e) {
        this._clipboard = data;
      }
      try {
        if (
          typeof navigator !== 'undefined' &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function'
        ) {
          navigator.clipboard.writeText(text).catch(function () {
            // toast already shown; ignore async failure
          });
          return true;
        }
      } catch (e) {
        // fall through to legacy path
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        const ok =
          typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        return !!ok;
      } catch (e) {
        return false;
      }
    },

    // Call the row's own method when one exists. Returns true when a
    // matching method was found (even if it threw: the row claimed the
    // op, so the config fallback must NOT also run).
    _tryNative: function (rowEl, op) {
      const names = EDITOR_ROW_NATIVE_METHODS[op] || [];
      for (let i = 0; i < names.length; i++) {
        let fn = null;
        try {
          fn = rowEl[names[i]];
        } catch (e) {
          fn = null;
        }
        if (typeof fn === 'function') {
          try {
            fn.call(rowEl);
          } catch (e) {
            console.warn(LOG_TAG, 'editor row native ' + op + ' failed', e);
          }
          return true;
        }
      }
      if (op === 'duplicate') {
        try {
          rowEl.dispatchEvent(
            new CustomEvent('duplicate', { bubbles: true, composed: true, detail: {} })
          );
          return true;
        } catch (e) {
          // ignore
        }
      }
      if (op === 'paste') {
        try {
          rowEl.dispatchEvent(
            new CustomEvent('paste', { bubbles: true, composed: true, detail: {} })
          );
          return true;
        } catch (e) {
          // ignore
        }
      }
      return false;
    },

    _doOp: function (info, op) {
      try {
        if (op === 'copy' || op === 'cut') {
          try {
            this._copiedCollapseState = this._rowCollapseState(info.element);
          } catch (e) {
            this._copiedCollapseState = null;
          }
        }
        if (op === 'copy') {
          if (this._tryNative(info.element, 'copy')) return;
          const data = this._rowData(info.element, info.kind);
          if (data) {
            this._writeClipboard(data);
            toast('Copied ' + info.kind + ' to clipboard');
          } else {
            toast('Nothing to copy on this row');
          }
          return;
        }
        if (op === 'paste') {
          let pasteSnap = null;
          let pasteFull = null;
          let pasteIdx = -1;
          const pasteCol =
            typeof this._copiedCollapseState === 'boolean'
              ? this._copiedCollapseState
              : null;
          try {
            const s = this._snapshotCollapseStates();
            pasteSnap = s.states;
            pasteFull = s;
            pasteIdx = this._rowSnapshotIndex(info.element, s);
          } catch (e) {
            pasteSnap = null;
          }
          let pasteHandled = false;
          try {
            pasteHandled = this._tryNative(info.element, 'paste');
          } catch (e) {
            pasteHandled = false;
          }
          if (!pasteHandled) {
            try {
              let clipItem = this._clipboard;
              if (!clipItem && typeof sessionStorage !== 'undefined') {
                const raw = sessionStorage.getItem('automationClipboard');
                if (raw) {
                  const parsed = JSON.parse(raw);
                  clipItem = (parsed && parsed[info.kind]) || (parsed && parsed.action) || parsed;
                }
              }
              if (clipItem) {
                info.element.dispatchEvent(
                  new CustomEvent('paste', {
                    bubbles: true,
                    composed: true,
                    detail: { item: clipItem },
                  })
                );
                pasteHandled = true;
              }
            } catch (e) {
              // ignore
            }
          }
          if (pasteHandled) {
            try {
              if (pasteSnap && pasteSnap.length) {
                this._scheduleCollapseRestore(
                  pasteSnap,
                  'paste',
                  pasteIdx,
                  pasteCol,
                  pasteFull
                );
              }
            } catch (e) {
              // ignore
            }
          }
          return;
        }
        if (op === 'yaml') {
          // Match the row's own overflow menu: toggle that row's YAML mode and
          // open its options sidebar. The native handler passes the dropdown
          // item, and the row only opens the sidebar when that argument is
          // truthy, so pass a marker instead of calling with no arguments.
          const rowEl = info.element;
          try {
            if (rowEl && typeof rowEl._toggleYamlMode === 'function') {
              rowEl._toggleYamlMode(true);
              return;
            }
          } catch (e) {
            console.warn(LOG_TAG, 'editor row yaml mode toggle failed', e);
          }

          let yamlSnap = null;
          let yamlFull = null;
          let yamlIdx = -1;
          let yamlCol = null;
          try {
            const s = this._snapshotCollapseStates();
            yamlSnap = s.states;
            yamlFull = s;
            yamlIdx = this._rowSnapshotIndex(info.element, s);
            yamlCol =
              yamlIdx >= 0 && yamlIdx < yamlSnap.length
                ? this._triState(yamlSnap[yamlIdx])
                : this._rowCollapseState(info.element);
          } catch (e) {
            yamlSnap = null;
          }
          let yamlHandled = false;
          try {
            yamlHandled = this._tryNative(info.element, 'yaml');
          } catch (e) {
            yamlHandled = false;
          }
          if (!yamlHandled) this._yamlFallback(info);
          try {
            if (yamlSnap && yamlSnap.length) {
              this._scheduleCollapseRestore(yamlSnap, 'yaml', yamlIdx, yamlCol, yamlFull);
            }
          } catch (e) {
            // ignore
          }
          return;
        }
        if (op === 'run') {
          if (!this._tryNative(info.element, 'run')) this._runFallback(info);
          return;
        }
        let preSnap = null;
        let preFull = null;
        let preIdx = -1;
        let preCol = null;
        try {
          const s2 = this._snapshotCollapseStates();
          preSnap = s2.states;
          preFull = s2;
          preIdx = this._rowSnapshotIndex(info.element, s2);
          preCol =
            preIdx >= 0 && preIdx < preSnap.length
              ? this._triState(preSnap[preIdx])
              : this._rowCollapseState(info.element);
        } catch (e) {
          preSnap = null;
        }
        let nativeHandled = false;
        try {
          nativeHandled = this._tryNative(info.element, op === 'enabled' ? 'enabled' : op);
        } catch (e) {
          nativeHandled = false;
        }
        if (nativeHandled) {
          try {
            if (preSnap && preSnap.length) {
              this._scheduleCollapseRestore(preSnap, op, preIdx, preCol, preFull);
            }
          } catch (e) {
            // ignore
          }
        } else {
          this._configOp(info, op, preSnap, preIdx, preCol, preFull);
        }
      } catch (e) {
        console.warn(LOG_TAG, 'editor row action failed', op, e);
        try {
          toast('HA Tweaks: action failed');
        } catch (err) {
          // ignore
        }
      }
    },

    // Config fallback for duplicate/cut/delete/enable-disable. Same REST
    // config API the table delete uses: GET the config, splice/toggle the
    // top-level list, POST it back. Prefers the live editor array as the
    // base so unsaved edits in the same list are preserved.
    _configOp: function (info, op, preStates, preIndex, preCollapsed, preFull) {
      const self = this;
      const domain = this._editorDomain();
      const editId = this._editorId();
      if (!domain || !editId || editId === 'new') {
        toast('Save this ' + (domain === 'script' ? 'script' : 'automation') + ' first, then try again');
        return;
      }
      const hass = getHass();
      if (!hass) {
        toast('HA Tweaks: still loading, try again in a second');
        return;
      }
      const rowEl = info.element;
      const kind = info.kind;
      const index = this._rowIndex(rowEl);
      if (index < 0) {
        toast('HA Tweaks: could not find this row’s position');
        console.warn(LOG_TAG, 'editor row op: no index for', kind, rowEl);
        return;
      }
      if (!this._isTopLevelRow(rowEl)) {
        toast('Nested rows change from the row’s own menu for now');
        return;
      }
      const kindLabel =
        kind === 'trigger' ? 'Trigger' : kind === 'condition' ? 'Condition' : 'Action';
      let snapStates = Array.isArray(preStates) && preStates.length ? preStates : null;
      let snapFull = preFull && preFull.panelStates ? preFull : null;
      let snapIndex =
        typeof preIndex === 'number' && preIndex >= 0 ? preIndex : self._rowSnapshotIndex(rowEl, snapFull);
      let snapCol = self._triState(preCollapsed);
      if (!snapStates) {
        try {
          const s0 = self._snapshotCollapseStates();
          snapStates = s0.states;
          snapFull = s0;
          snapIndex = self._rowSnapshotIndex(rowEl, s0);
          snapCol =
            snapIndex >= 0 && snapIndex < snapStates.length
              ? self._triState(snapStates[snapIndex])
              : self._rowCollapseState(rowEl);
        } catch (e) {
          snapStates = null;
        }
      }
      Promise.resolve()
        .then(function () {
          return hass.callApi('GET', 'config/' + domain + '/config/' + editId);
        })
        .then(function (cfg) {
          const config = cfg && typeof cfg === 'object' ? cfg : {};
          const key = self._listKeyFor(domain, kind, config);
          let base = null;
          try {
            const manual = self._manualEditor();
            const memKey = self._memoryKeyFor(kind, manual);
            if (manual && manual.config && Array.isArray(manual.config[memKey])) {
              base = manual.config[memKey].slice();
            } else if (manual && Array.isArray(manual[memKey])) {
              base = manual[memKey].slice();
            }
          } catch (e) {
            base = null;
          }
          if (!base) base = Array.isArray(config[key]) ? config[key].slice() : [];
          if (index >= base.length) {
            throw new Error('row ' + index + ' out of range (' + base.length + ')');
          }
          let msg = '';
          if (op === 'duplicate') {
            base.splice(index + 1, 0, JSON.parse(JSON.stringify(base[index])));
            msg = kindLabel + ' duplicated';
          } else if (op === 'delete') {
            base.splice(index, 1);
            msg = kindLabel + ' deleted';
          } else if (op === 'cut') {
            self._writeClipboard(base[index]);
            base.splice(index, 1);
            msg = kindLabel + ' cut to clipboard';
          } else if (op === 'enabled') {
            const item =
              base[index] && typeof base[index] === 'object' ? base[index] : {};
            if (item.enabled === false) {
              try {
                delete item.enabled;
              } catch (e) {
                item.enabled = true;
              }
              msg = kindLabel + ' enabled';
            } else {
              item.enabled = false;
              msg = kindLabel + ' disabled';
            }
            base[index] = item;
          } else {
            throw new Error('unknown op ' + op);
          }
          self._syncEditorMemory(kind, base);
          const next = {};
          try {
            const keys = Object.keys(config);
            for (let i = 0; i < keys.length; i++) next[keys[i]] = config[keys[i]];
          } catch (e) {
            // ignore
          }
          next[key] = base;
          return hass
            .callApi('POST', 'config/' + domain + '/config/' + editId, next)
            .then(function () {
              return msg;
            });
        })
        .then(function (msg) {
          if (msg) toast(msg);
          try {
            if (snapStates && snapStates.length) {
              self._scheduleCollapseRestore(snapStates, op, snapIndex, snapCol, snapFull);
            }
          } catch (e) {
            // ignore
          }
        })
        .catch(function (err) {
          const msg = (err && err.message) || err || 'unknown error';
          toast('Action failed: ' + msg);
          console.warn(LOG_TAG, 'editor row op failed', op, err);
        });
    },

    _yamlFallback: function (info) {
      const el = info.element;
      try {
        if ('yamlMode' in el) {
          el.yamlMode = !el.yamlMode;
          if (typeof el.requestUpdate === 'function') {
            try {
              el.requestUpdate();
            } catch (e) {
              // ignore
            }
          }
          return;
        }
      } catch (e) {
        // ignore
      }
      try {
        el.dispatchEvent(new CustomEvent('toggle-yaml', { bubbles: true, composed: true, detail: {} }));
      } catch (e) {
        console.warn(LOG_TAG, 'yaml toggle failed', e);
      }
    },

    _runFallback: function (info) {
      const data = this._rowData(info.element, info.kind) || {};
      const svc = data.action || data.service;
      if (typeof svc === 'string' && svc.indexOf('.') > 0) {
        const dot = svc.indexOf('.');
        const svcDomain = svc.slice(0, dot);
        const svcName = svc.slice(dot + 1);
        const hass = getHass();
        if (!hass) {
          toast('HA Tweaks: still loading, try again in a second');
          return;
        }
        let params = {};
        try {
          if (data.data && typeof data.data === 'object') params = data.data;
          else if (data.service_data && typeof data.service_data === 'object') {
            params = data.service_data;
          }
        } catch (e) {
          params = {};
        }
        try {
          if (data.target !== undefined) {
            hass.callService(svcDomain, svcName, params, data.target);
          } else {
            hass.callService(svcDomain, svcName, params);
          }
          toast('Ran action');
        } catch (e) {
          toast('Run failed: ' + ((e && e.message) || e || 'unknown error'));
          console.warn(LOG_TAG, 'run action failed', e);
        }
        return;
      }
      toast('This block can’t run alone — use its own menu');
    },

    _makeSeparator: function () {
      // Inset separator: 90% width, centered, never touches the edges.
      const sep = document.createElement('div');
      sep.setAttribute('data-ha-tweaks', 'menu-separator');
      sep.style.cssText =
        'height:1px;width:100%;margin:4px 0;padding:0;border:0;background:var(--divider-color,#e0e0e0);';
      return sep;
    },

    _canPaste: function (info) {
      try {
        if (this._clipboard) return true;
        if (typeof sessionStorage !== 'undefined') {
          const raw = sessionStorage.getItem('automationClipboard');
          if (raw) {
            const parsed = JSON.parse(raw);
            if (
              parsed &&
              (parsed[info.kind] ||
                parsed.action ||
                parsed.trigger ||
                parsed.condition)
            ) {
              return true;
            }
          }
        }
        if (info && info.element) {
          if (typeof info.element._pasteAvailable === 'function') {
            return !!info.element._pasteAvailable();
          }
        }
      } catch (e) {
        // ignore
      }
      return false;
    },

    _showMenu: function (x, y, info) {
      const self = this;
      this._menuOpenedAt = Date.now();

      // backdrop
      const backdrop = document.createElement('div');
      backdrop.setAttribute('data-ha-tweaks', 'menu-backdrop');
      backdrop.style.cssText =
        'position:fixed;inset:0;z-index:999998;background:transparent;margin:0;padding:0;border:0;';
      backdrop.addEventListener('click', function () {
        // The finger lifting right after a long-press lands on the backdrop.
        // That click is the end of the press, not a dismissal: ignore it or
        // the menu would close the instant it opens on touch.
        try {
          if (Date.now() - self._menuOpenedAt < LIFT_CLICK_IGNORE_MS) return;
        } catch (e) {
          // fall through to close
        }
        self.closeAll();
      });
      backdrop.addEventListener(
        'contextmenu',
        function (e) {
          e.preventDefault();
          self.closeAll();
        },
        { capture: true }
      );
      document.body.appendChild(backdrop);
      this._backdropEl = backdrop;

      // menu
      const menu = document.createElement('div');
      menu.setAttribute('data-ha-tweaks', 'editor-row-menu');
      menu.setAttribute('role', 'group');
      menu.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'min-width:230px',
        'max-width:300px',
        'box-sizing:border-box',
        'padding:4px',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:8px',
        'box-shadow:var(--ha-box-shadow-l,0 8px 28px rgba(0,0,0,0.28))',
        'font-family:inherit',
        'font-size:14px',
        'line-height:1.4',
        'overflow:hidden',
      ].join(';');

      let yamlMode = false;
      try {
        yamlMode =
          info.element._yamlMode === true || info.element.yamlMode === true;
      } catch (e) {
        yamlMode = false;
      }
      const rowEnabled = this._rowEnabled(info);
      const isAction = info.kind === 'action';
      const built = [];
      function makeItem(iconName, label, color, hint) {
        const btn = document.createElement('button');
        // Pointer-only menu: not reachable from the keyboard tab order.
        btn.setAttribute('tabindex', '-1');
        btn.type = 'button';
        btn.style.cssText = [
          'display:flex',
          'align-items:center',
          'gap:10px',
          'width:100%',
          'box-sizing:border-box',
          'min-height:40px',

          'line-height:1.2',
          'text-align:left',
          'padding:7px 14px',
          'margin:0',
          'border:0',
          'border-radius:4px',
          'background:transparent',
          'color:' + color,
          'font-size:14px',
          'font-family:inherit',
          'cursor:pointer',
          'opacity:1',
        ].join(';');
        const icon = document.createElement('ha-icon');
        icon.setAttribute('icon', iconName);
        icon.style.cssText = 'flex:0 0 auto;color:inherit;--mdc-icon-size:24px;';
        const span = document.createElement('span');
        span.textContent = label;
        span.style.cssText =
          'flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        btn.appendChild(icon);
        btn.appendChild(span);
        if (hint) {
          const k = document.createElement('span');
          k.textContent = hint;
          k.style.cssText =
            'flex:0 0 auto;margin-left:28px;font-size:12px;color:var(--secondary-text-color,#727272);';
          btn.appendChild(k);
        }
        btn.addEventListener('mouseenter', function () {
          btn.style.background =
            'var(--ha-color-fill-neutral-normal-resting,var(--secondary-background-color,#eeeeee))';
        });
        btn.addEventListener('mouseleave', function () {
          btn.style.background = 'transparent';
        });
        return btn;
      }
      function addItem(id, iconName, label, color, hint) {
        const btn = makeItem(iconName, label, color, hint);
        btn.addEventListener('click', function () {
          self.closeAll();
          self._doOp(info, id);
        });
        built.push({ id: id, el: btn });
      }

      const fg = 'var(--primary-text-color,#212121)';
      addItem('duplicate', 'mdi:content-duplicate', 'Duplicate', fg, null);
      addItem('copy', 'mdi:content-copy', 'Copy', fg, null);
      if (this._canPaste(info)) {
        addItem('paste', 'mdi:content-paste', 'Paste', fg, null);
      }
      addItem('cut', 'mdi:content-cut', 'Cut', fg, null);
      if (yamlMode) {
        addItem('yaml', 'mdi:format-list-bulleted', 'Edit in visual editor', fg, null);
      } else {
        addItem('yaml', 'mdi:code-braces', 'Edit in YAML', fg, null);
      }
      if (rowEnabled) {
        addItem('enabled', 'mdi:eye-off', 'Disable', fg, null);
      } else {
        addItem('enabled', 'mdi:eye', 'Enable', fg, null);
      }
      if (isAction) {
        addItem('run', 'mdi:play', 'Run action', fg, null);
      }
      addItem('delete', 'mdi:delete', 'Delete', 'var(--error-color,#db4437)', null);

      // Only enabled items reach the menu, separators between them.
      const visible = built.filter(function (it) {
        return self._isItemEnabled(it.id);
      });
      if (!visible.length) {
        self.closeAll();
        toast('All menu items are off. Press T to choose what shows.');
        return;
      }
      visible.forEach(function (it, i) {
        menu.appendChild(it.el);
        if (i < visible.length - 1) menu.appendChild(self._makeSeparator());
      });

      document.body.appendChild(menu);
      this._menuEl = menu;

      // viewport edge collision
      try {
        menu.style.left = '0px';
        menu.style.top = '0px';
        const rect = menu.getBoundingClientRect();
        let left = x;
        let top = y;
        const margin = 8;
        if (left + rect.width > window.innerWidth - margin) {
          left = window.innerWidth - rect.width - margin;
        }
        if (top + rect.height > window.innerHeight - margin) {
          top = window.innerHeight - rect.height - margin;
        }
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
      } catch (e) {
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
      }
    },

    _removeMenuOnly: function () {
      if (this._menuEl && this._menuEl.parentNode) {
        this._menuEl.parentNode.removeChild(this._menuEl);
      }
      this._menuEl = null;
      if (this._backdropEl && this._backdropEl.parentNode) {
        this._backdropEl.parentNode.removeChild(this._backdropEl);
      }
      this._backdropEl = null;
    },

    closeAll: function () {
      this._removeMenuOnly();
    },
  };

  /* ================================================================
   * Tweak 3: Dashboard empty-space right-click / long-press -> New Automation/Script
   * - Same touch handling as Tweak 1: 550ms press, move cancels
   *   (so scroll never triggers), lift-click ignored, release
   *   swallowed, synthetic iOS contextmenu suppressed
   * - Only fires on empty Lovelace space: inside a Lovelace view, but
   *   not on cards, entity rows, buttons, inputs, dialogs, or our own UI
   * - Entity rows belong to Tweak 1 and are left alone
   * ================================================================ */
  const DashboardEmptyMenuTweak = {
    id: 'dashboard-empty-menu',
    name: 'Dashboard empty-space menu',
    description:
      'Right-click empty dashboard space for New Automation or New Script.',
    defaultEnabled: true,
    menuItems: [
      { id: 'new-automation', label: 'New Automation' },
      { id: 'new-script', label: 'New Script' },
    ],

    _onContextMenu: null,
    _onKeyDown: null,
    _onPointerDown: null,
    _onPointerMove: null,
    _onPointerUp: null,
    _onPointerCancel: null,
    _onScrollCapture: null,
    _lpTimer: null,
    _lpPending: null,
    _lpPointerId: null,
    _suppressContextUntil: 0,
    _menuOpenedAt: 0,
    _swallowNextTouchEnd: false,
    _onTouchEndCapture: null,
    _menuEl: null,
    _backdropEl: null,

    init: function () {
      const self = this;
      this._onContextMenu = function (ev) {
        try {
          self._handleContextMenu(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'empty-space menu handler failed', e);
        }
      };
      window.addEventListener('contextmenu', this._onContextMenu, { capture: true });

      this._onKeyDown = function (ev) {
        try {
          if (!ev || ev.key !== 'Escape') return;
          if (self._menuEl || self._backdropEl) {
            // Escape belongs to the open menu: keep it from also leaving
            // dashboard edit mode behind it.
            if (ev.cancelable) ev.preventDefault();
          }
          self.closeAll();
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('keydown', this._onKeyDown, { capture: true });

      // Mobile long-press: same pattern as Tweak 1. Never preventDefault
      // here (would break scroll); the menu opens on timer fire and the
      // synthetic contextmenu iOS fires afterwards is suppressed.
      this._onPointerDown = function (ev) {
        try {
          self._handlePointerDown(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'empty-space pointerdown failed', e);
        }
      };
      this._onPointerMove = function (ev) {
        try {
          self._handlePointerMove(ev);
        } catch (e) {
          // ignore
        }
      };
      this._onPointerUp = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onPointerCancel = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      this._onScrollCapture = function () {
        try {
          self._cancelLongPress();
        } catch (e) {
          // ignore
        }
      };
      if (typeof window.PointerEvent !== 'undefined') {
        window.addEventListener('pointerdown', this._onPointerDown, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointermove', this._onPointerMove, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointerup', this._onPointerUp, {
          capture: true,
          passive: true,
        });
        window.addEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
          passive: true,
        });
        window.addEventListener('scroll', this._onScrollCapture, {
          capture: true,
          passive: true,
        });
      }
      // Swallow exactly one release after a long-press fires: the lift
      // targets the dashboard background, and without this HA can read it
      // as a tap/hold. passive:false so preventDefault also kills click.
      this._onTouchEndCapture = function (ev) {
        try {
          if (self._swallowNextTouchEnd) {
            self._swallowNextTouchEnd = false;
            if (ev && ev.cancelable) ev.preventDefault();
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('touchend', this._onTouchEndCapture, {
        capture: true,
        passive: false,
      });
    },

    destroy: function () {
      if (this._onContextMenu) {
        window.removeEventListener('contextmenu', this._onContextMenu, { capture: true });
        this._onContextMenu = null;
      }
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, { capture: true });
        this._onKeyDown = null;
      }
      if (this._onPointerDown) {
        window.removeEventListener('pointerdown', this._onPointerDown, { capture: true });
        this._onPointerDown = null;
      }
      if (this._onPointerMove) {
        window.removeEventListener('pointermove', this._onPointerMove, { capture: true });
        this._onPointerMove = null;
      }
      if (this._onPointerUp) {
        window.removeEventListener('pointerup', this._onPointerUp, { capture: true });
        this._onPointerUp = null;
      }
      if (this._onPointerCancel) {
        window.removeEventListener('pointercancel', this._onPointerCancel, {
          capture: true,
        });
        this._onPointerCancel = null;
      }
      if (this._onScrollCapture) {
        window.removeEventListener('scroll', this._onScrollCapture, { capture: true });
        this._onScrollCapture = null;
      }
      if (this._onTouchEndCapture) {
        window.removeEventListener('touchend', this._onTouchEndCapture, { capture: true });
        this._onTouchEndCapture = null;
      }
      this._cancelLongPress();
      this.closeAll();
    },

    onNavigate: function () {
      this._cancelLongPress();
      this.closeAll();
    },

    _handleContextMenu: function (ev) {
      // Suppress the synthetic contextmenu iOS fires after a long-press
      // we already handled (avoids a double menu).
      try {
        if (Date.now() < this._suppressContextUntil) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
      } catch (e) {
        // fall through to normal handling
      }
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      // Entity rows belong to the automation context menu: never double-handle.
      if (this._resolveAutomationEntity(path)) return;
      if (!this._isEmptyDashboardSpace(path, ev.target)) return;

      ev.preventDefault();
      ev.stopPropagation();
      this.closeAll();
      this._showMenu(ev.clientX, ev.clientY);
    },

    _handlePointerDown: function (ev) {
      // Any new press clears a stale release-swallow.
      this._swallowNextTouchEnd = false;
      if (!ev || ev.pointerType !== 'touch') return;
      if (ev.isPrimary === false) return;
      // Only arm the timer on empty dashboard space; entity rows belong
      // to Tweak 1, and scrolling/buttons must never start a timer.
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      if (this._resolveAutomationEntity(path)) return;
      if (!this._isEmptyDashboardSpace(path, ev.target)) return;
      // A second finger down replaces any pending press.
      this._cancelLongPress();
      const x = typeof ev.clientX === 'number' ? ev.clientX : 0;
      const y = typeof ev.clientY === 'number' ? ev.clientY : 0;
      this._lpPointerId = ev.pointerId !== undefined ? ev.pointerId : null;
      this._lpPending = { x: x, y: y };
      const self = this;
      this._lpTimer = setTimeout(function () {
        try {
          self._fireLongPress();
        } catch (e) {
          console.warn(LOG_TAG, 'empty-space long-press fire failed', e);
        }
      }, LONG_PRESS_MS);
    },

    _handlePointerMove: function (ev) {
      if (!this._lpTimer || !this._lpPending) return;
      if (ev && this._lpPointerId !== null && ev.pointerId !== this._lpPointerId) return;
      const dx = (ev.clientX || 0) - this._lpPending.x;
      const dy = (ev.clientY || 0) - this._lpPending.y;
      const tol = LONG_PRESS_MOVE_TOLERANCE_PX;
      if (dx * dx + dy * dy > tol * tol) this._cancelLongPress();
    },

    _fireLongPress: function () {
      const pending = this._lpPending;
      this._lpTimer = null;
      this._lpPending = null;
      this._lpPointerId = null;
      if (!pending) return;
      // Arm suppression BEFORE showing the menu: iOS fires its synthetic
      // contextmenu after this timer fires (finger still down).
      this._suppressContextUntil = Date.now() + LONG_PRESS_SUPPRESS_MS;
      this._swallowNextTouchEnd = true;
      this.closeAll();
      this._showMenu(pending.x, pending.y);
    },

    _cancelLongPress: function () {
      if (this._lpTimer) {
        clearTimeout(this._lpTimer);
        this._lpTimer = null;
      }
      this._lpPending = null;
      this._lpPointerId = null;
    },


    _resolveAutomationEntity: function (path) {
      try {
        if (
          typeof AutomationContextMenuTweak !== 'undefined' &&
          typeof AutomationContextMenuTweak._resolveEntityId === 'function'
        ) {
          return AutomationContextMenuTweak._resolveEntityId(path);
        }
      } catch (e) {
        // ignore
      }
      return null;
    },

    _isEmptyDashboardSpace: function (path, target) {
      try {
        if (target) {
          try {
            const tn = ((target.tagName || '') + '').toUpperCase();
            if (tn === 'INPUT' || tn === 'TEXTAREA' || tn === 'SELECT' || tn === 'OPTION') {
              return false;
            }
            if (target.isContentEditable) return false;
          } catch (e) {
            // ignore
          }
        }
        let inLovelace = false;
        for (let i = 0; i < (path || []).length; i++) {
          const el = path[i];
          if (!el || typeof el !== 'object') continue;
          try {
            if (el.getAttribute && typeof el.getAttribute === 'function') {
              if (el.getAttribute('data-ha-tweaks')) return false;
            }
          } catch (e) {
            // ignore
          }
          let tag = '';
          try {
            tag = ((el.tagName || '') + '').toUpperCase();
          } catch (e) {
            tag = '';
          }
          if (!tag) continue;
          if (
            tag.indexOf('DIALOG') >= 0 ||
            tag === 'MORE-INFO-CONTENT' ||
            tag === 'HA-MORE-INFO' ||
            tag.indexOf('MENU') >= 0 ||
            tag.indexOf('POPUP') >= 0
          ) {
            return false;
          }
          if (tag === 'BUTTON' || tag === 'A' || tag.indexOf('BUTTON') >= 0) {
            return false;
          }
          // Cards and rows are not empty space.
          if (tag.indexOf('CARD') >= 0) return false;
          if (tag.indexOf('HUI-ENTITY') === 0) return false;
          if (tag === 'STATE-BADGE') return false;
          if (tag === 'HA-BADGE' || tag.indexOf('BADGE') >= 0) return false;
          if (tag.indexOf('HUI-') === 0 && tag.indexOf('ROW') >= 0) return false;
          if (
            tag === 'HUI-VIEW' ||
            tag === 'HUI-MASONRY-VIEW' ||
            tag === 'HUI-PANEL-VIEW' ||
            tag === 'HA-PANEL-LOVELACE' ||
            tag.indexOf('LOVELACE') >= 0
          ) {
            inLovelace = true;
          }
        }
        return inLovelace;
      } catch (e) {
        return false;
      }
    },

    _isItemEnabled: function (itemId) {
      return isItemEnabled(this.id, itemId);
    },

    _navInPlace: function (path) {
      try {
        history.pushState(null, '', path);
        window.dispatchEvent(
          new CustomEvent('location-changed', { bubbles: true, composed: true })
        );
      } catch (e) {
        window.location.assign(path);
      }
    },

    _makeSeparator: function () {
      const sep = document.createElement('div');
      sep.setAttribute('data-ha-tweaks', 'menu-separator');
      sep.style.cssText =
        'height:1px;width:100%;margin:4px 0;padding:0;border:0;background:var(--divider-color,#e0e0e0);';
      return sep;
    },

    _makeItem: function (iconName, label) {
      const btn = document.createElement('button');
      // Pointer-only menu: not reachable from the keyboard tab order.
      btn.setAttribute('tabindex', '-1');
      btn.type = 'button';
      btn.style.cssText = [
        'display:flex',
        'align-items:center',
        'gap:10px',
        'width:100%',
        'box-sizing:border-box',
        'min-height:40px',

        'line-height:1.2',
        'text-align:left',
        'padding:7px 14px',
        'margin:0',
        'border:0',
        'border-radius:4px',
        'background:transparent',
        'color:var(--primary-text-color,#212121)',
        'font-size:14px',
        'font-family:inherit',
        'cursor:pointer',
        'opacity:1',
      ].join(';');
      const icon = document.createElement('ha-icon');
      icon.setAttribute('icon', iconName);
      icon.style.cssText = 'flex:0 0 auto;color:inherit;--mdc-icon-size:24px;';
      const span = document.createElement('span');
      span.textContent = label;
      span.style.cssText =
        'flex:1 1 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      btn.appendChild(icon);
      btn.appendChild(span);
      btn.addEventListener('mouseenter', function () {
        btn.style.background =
          'var(--ha-color-fill-neutral-normal-resting,var(--secondary-background-color,#eeeeee))';
      });
      btn.addEventListener('mouseleave', function () {
        btn.style.background = 'transparent';
      });
      return btn;
    },

    _showMenu: function (x, y) {
      const self = this;
      this._menuOpenedAt = Date.now();

      const backdrop = document.createElement('div');
      backdrop.setAttribute('data-ha-tweaks', 'menu-backdrop');
      backdrop.style.cssText =
        'position:fixed;inset:0;z-index:999998;background:transparent;margin:0;padding:0;border:0;';
      backdrop.addEventListener('click', function () {
        // The lifting finger after a long-press lands on the backdrop.
        // That click is the end of the press, not a dismissal.
        try {
          if (Date.now() - self._menuOpenedAt < LIFT_CLICK_IGNORE_MS) return;
        } catch (e) {
          // fall through to close
        }
        self.closeAll();
      });
      backdrop.addEventListener(
        'contextmenu',
        function (e) {
          e.preventDefault();
          self.closeAll();
        },
        { capture: true }
      );
      document.body.appendChild(backdrop);
      this._backdropEl = backdrop;

      const menu = document.createElement('div');
      menu.setAttribute('data-ha-tweaks', 'dashboard-empty-menu');
      menu.setAttribute('role', 'group');
      menu.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'min-width:230px',
        'max-width:300px',
        'box-sizing:border-box',
        'padding:4px',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:8px',
        'box-shadow:var(--ha-box-shadow-l,0 8px 28px rgba(0,0,0,0.28))',
        'font-family:inherit',
        'font-size:14px',
        'line-height:1.4',
        'overflow:hidden',
      ].join(';');

      const built = [];
      const autoBtn = this._makeItem('mdi:robot', 'New Automation');
      autoBtn.addEventListener('click', function () {
        self.closeAll();
        self._navInPlace('/config/automation/edit/new');
      });
      built.push({ id: 'new-automation', el: autoBtn });

      const scriptBtn = this._makeItem('mdi:script-text', 'New Script');
      scriptBtn.addEventListener('click', function () {
        self.closeAll();
        self._navInPlace('/config/script/edit/new');
      });
      built.push({ id: 'new-script', el: scriptBtn });

      const visible = built.filter(function (it) {
        return self._isItemEnabled(it.id);
      });
      if (!visible.length) {
        self.closeAll();
        toast('All menu items are off. Press T to choose what shows.');
        return;
      }
      visible.forEach(function (it, i) {
        menu.appendChild(it.el);
        if (i < visible.length - 1) menu.appendChild(self._makeSeparator());
      });

      document.body.appendChild(menu);
      this._menuEl = menu;

      try {
        menu.style.left = '0px';
        menu.style.top = '0px';
        const rect = menu.getBoundingClientRect();
        let left = x;
        let top = y;
        const margin = 8;
        if (left + rect.width > window.innerWidth - margin) {
          left = window.innerWidth - rect.width - margin;
        }
        if (top + rect.height > window.innerHeight - margin) {
          top = window.innerHeight - rect.height - margin;
        }
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        menu.style.left = left + 'px';
        menu.style.top = top + 'px';
      } catch (e) {
        menu.style.left = x + 'px';
        menu.style.top = y + 'px';
      }
    },

    _removeMenuOnly: function () {
      if (this._menuEl && this._menuEl.parentNode) {
        this._menuEl.parentNode.removeChild(this._menuEl);
      }
      this._menuEl = null;
      if (this._backdropEl && this._backdropEl.parentNode) {
        this._backdropEl.parentNode.removeChild(this._backdropEl);
      }
      this._backdropEl = null;
    },

    closeAll: function () {
      this._removeMenuOnly();
    },
  };

  /* ================================================================
   * Tweak 2: Auto-collapse automation & script editor
   * - Instant, zero-flash collapse on editor open & YAML->UI mode switch
   * - Newly added blocks stay open (_isNew / post-initial pass)
   * - Collapses & expands all levels (top-level + nested Choose/If/Repeat/Fields)
   * - Native Collapse All / Expand All button in hass-subpage toolbar
   * ================================================================ */
  const MDI_COLLAPSE_ALL =
    'M16.59,5.41L15.17,4L12,7.17L8.83,4L7.41,5.41L12,10M7.41,18.59L8.83,20L12,16.83L15.17,20L16.59,18.59L12,14L7.41,18.59Z';
  const MDI_EXPAND_ALL =
    'M12,18.17L8.83,15L7.42,16.41L12,21L16.59,16.41L15.17,15M12,5.83L15.17,9L16.58,7.59L12,3L7.41,7.59L8.83,9L12,5.83Z';
  // Row tags collapsed by the initial pass and setAllCollapsed. Mirrors the
  // shared EDITOR_ROW_TAGS contract (Tweak 5): trigger rows expose no
  // collapse()/collapseAll() upstream, so they collapse via their
  // ha-expansion-panel through _setSingleRowCollapsed + the panels loop.
  const ROW_SELECTOR =
    'ha-automation-trigger-row, ha-automation-action-row, ha-automation-condition-row, ha-automation-option-row, ha-script-action, ha-script-action-row, ha-script-field-row';

  const AutoCollapseEditorTweak = {
    id: 'auto-collapse-editor',
    name: 'Auto-collapse editor',
    description:
      'Open editors with every block collapsed, plus a Collapse All button.',
    defaultEnabled: true,

    _activePath: null,
    _lastManualEditor: null,
    _initialWindowUntil: 0,
    _collapsedInPass: null,
    _observers: [],
    _observedRoots: null,
    _watchTimer: null,
    _settleTimer: null,
    _syncTimer: null,
    _toolbarBtn: null,
    _toolbarTooltip: null,
    _onEditorEvent: null,

    init: function () {
      const self = this;
      this._observedRoots = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      this._collapsedInPass = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      this._onEditorEvent = function () {
        if (!self._isEditorRoute(window.location.pathname)) return;
        self._scheduleSyncToolbar();
      };
      ['toggle-collapsed', 'expanded-changed', 'open-sidebar', 'close-sidebar', 'value-changed'].forEach(
        function (evtName) {
          window.addEventListener(evtName, self._onEditorEvent, {
            capture: true,
            passive: true,
          });
        }
      );
      this.onNavigate(window.location.pathname);
    },

    destroy: function () {
      const self = this;
      if (this._onEditorEvent) {
        ['toggle-collapsed', 'expanded-changed', 'open-sidebar', 'close-sidebar', 'value-changed'].forEach(
          function (evtName) {
            window.removeEventListener(evtName, self._onEditorEvent, { capture: true });
          }
        );
        this._onEditorEvent = null;
      }
      this._cleanupEditor();
      this._activePath = null;
    },

    onNavigate: function (path) {
      const currentPath = typeof path === 'string' ? path : window.location.pathname;
      if (!this._isEditorRoute(currentPath)) {
        this._cleanupEditor();
        this._activePath = null;
        return;
      }
      if (this._activePath !== currentPath) {
        this._activePath = currentPath;
        this._resetInitialPass();
      }
      this._startEditorWatch();
    },

    _isEditorRoute: function (path) {
      return /^\/config\/(automation|script)\/(edit|show)(\/|$)/.test(path || '');
    },

    _resetInitialPass: function () {
      if (this._lastManualEditor) {
        try {
          delete this._lastManualEditor._haTweaksInitialDone;
        } catch (e) {
          this._lastManualEditor._haTweaksInitialDone = false;
        }
      }
      this._lastManualEditor = null;
      this._initialWindowUntil = 0;
      this._collapsedInPass = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      if (this._settleTimer) {
        clearTimeout(this._settleTimer);
        this._settleTimer = null;
      }
    },

    _cleanupEditor: function () {
      if (this._watchTimer) {
        clearInterval(this._watchTimer);
        this._watchTimer = null;
      }
      if (this._settleTimer) {
        clearTimeout(this._settleTimer);
        this._settleTimer = null;
      }
      if (this._syncTimer) {
        clearTimeout(this._syncTimer);
        this._syncTimer = null;
      }
      if (this._observers && this._observers.length) {
        this._observers.forEach(function (obs) {
          try {
            obs.disconnect();
          } catch (e) {
            // ignore
          }
        });
      }
      this._observers = [];
      this._observedRoots = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      this._removeToolbarButton();
      this._lastManualEditor = null;
      this._initialWindowUntil = 0;
    },

    _startEditorWatch: function () {
      const self = this;
      this._tickEditor();
      if (this._watchTimer) clearInterval(this._watchTimer);
      const started = Date.now();
      this._watchTimer = setInterval(function () {
        if (!self._isEditorRoute(window.location.pathname)) {
          self._cleanupEditor();
          return;
        }
        self._tickEditor();
        // Once the manual editor has settled its initial pass, mutations handle
        // the rest; stop the fast bootstrap poll after 15s max.
        if (
          (self._lastManualEditor && self._lastManualEditor._haTweaksInitialDone) ||
          Date.now() - started > 15000
        ) {
          clearInterval(self._watchTimer);
          self._watchTimer = null;
        }
      }, 60);
    },

    _observeRoot: function (root) {
      if (!root || typeof MutationObserver === 'undefined') return;
      if (this._observedRoots && this._observedRoots.has(root)) return;
      if (this._observedRoots) this._observedRoots.add(root);
      const self = this;
      try {
        const obs = new MutationObserver(function () {
          try {
            self._tickEditor();
          } catch (e) {
            // ignore
          }
        });
        obs.observe(root, { childList: true, subtree: true });
        this._observers.push(obs);
      } catch (e) {
        // ignore
      }
    },

    _findOuterEditor: function () {
      return querySelectorDeep('ha-automation-editor, ha-script-editor');
    },

    _findManualEditor: function (outer) {
      const scope = (outer && outer.shadowRoot) || outer || document;
      return querySelectorDeep(
        'manual-automation-editor, manual-script-editor, blueprint-automation-editor, blueprint-script-editor',
        scope
      );
    },

    _isYamlMode: function (outer, manual) {
      if (!outer) return false;
      try {
        if (outer.mode === 'yaml') return true;
      } catch (e) {
        // ignore
      }
      const scope = outer.shadowRoot || outer;
      if (!manual && querySelectorDeep('ha-yaml-editor', scope)) return true;
      return false;
    },

    _tickEditor: function () {
      const outer = this._findOuterEditor();
      if (!outer || !outer.shadowRoot) return;
      this._observeRoot(outer.shadowRoot);

      const subpage = outer.shadowRoot.querySelector('hass-subpage');
      const manual = this._findManualEditor(outer);
      const isYaml = this._isYamlMode(outer, manual);

      this._ensureToolbarButton(subpage, isYaml);

      if (isYaml || !manual) {
        // If user switched to YAML mode, clear _lastManualEditor so switching
        // back to UI mode triggers a fresh auto-collapse pass on the new tree.
        if (isYaml) {
          this._lastManualEditor = null;
          this._initialWindowUntil = 0;
        }
        return;
      }

      if (manual.shadowRoot) this._observeRoot(manual.shadowRoot);

      // Observe top-level section containers so row mounts fire immediately
      const containers = querySelectorAllDeep(
        'ha-automation-action, ha-automation-condition, ha-script-fields, ha-automation-option',
        manual.shadowRoot || manual
      );
      for (let i = 0; i < containers.length; i++) {
        if (containers[i] && containers[i].shadowRoot) {
          this._observeRoot(containers[i].shadowRoot);
        }
      }

      // Detect fresh manual-editor instance (initial open or YAML -> UI switch)
      if (manual !== this._lastManualEditor) {
        this._lastManualEditor = manual;
        this._initialWindowUntil = 0;
        this._collapsedInPass = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
        try {
          delete manual._haTweaksInitialDone;
        } catch (e) {
          manual._haTweaksInitialDone = false;
        }
      }

      if (!manual._haTweaksInitialDone) {
        this._runInitialCollapsePass(manual);
      }

      this._scheduleSyncToolbar();
    },

    _runInitialCollapsePass: function (manual) {
      const self = this;
      const scope = manual.shadowRoot || manual;
      const rows = querySelectorAllDeep(ROW_SELECTOR, scope);
      const panels = querySelectorAllDeep('ha-expansion-panel', scope);
      if (!rows.length && !panels.length) return;

      const now = Date.now();
      if (!this._initialWindowUntil) {
        // Give nested Lit components 350ms from the first rendered row to finish
        // mounting their initial subtree, then lock initialPassDone so any blocks
        // the user adds afterward stay open.
        this._initialWindowUntil = now + 350;
        if (this._settleTimer) clearTimeout(this._settleTimer);
        this._settleTimer = setTimeout(function () {
          self._settleTimer = null;
          if (self._lastManualEditor === manual) {
            self._runInitialCollapsePass(manual);
            manual._haTweaksInitialDone = true;
            self._syncToolbarButton();
          }
        }, 360);
      }

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row || row._isNew) continue;
        if (this._collapsedInPass && this._collapsedInPass.has(row)) continue;
        if (this._collapsedInPass) this._collapsedInPass.add(row);
        this._setSingleRowCollapsed(row, true, true);
      }

      for (let j = 0; j < panels.length; j++) {
        const panel = panels[j];
        if (!panel) continue;
        if (this._collapsedInPass && this._collapsedInPass.has(panel)) continue;
        if (this._collapsedInPass) this._collapsedInPass.add(panel);
        try {
          if (panel.expanded) panel.expanded = false;
        } catch (e) {
          // ignore
        }
      }

      if (now >= this._initialWindowUntil) {
        manual._haTweaksInitialDone = true;
      }
    },

    // Sets a single row collapsed or expanded, chaining onto Lit's updateComplete
    // so ha-automation-action-row / ha-automation-condition-row firstUpdated()
    // (`if (this.root) this._collapsed = false`) is overridden in the microtask
    // before the browser paints a single expanded frame.
    _setSingleRowCollapsed: function (row, collapse, skipIfNew) {
      if (!row) return;
      const apply = function () {
        if (skipIfNew && row._isNew) return;
        try {
          if (collapse) {
            if (typeof row.collapseAll === 'function') row.collapseAll();
            else if (typeof row.collapse === 'function') row.collapse();
            if (typeof row.collapseSelectorRow === 'function') row.collapseSelectorRow();
            if ('_collapsed' in row) row._collapsed = true;
            if ('_selectorRowCollapsed' in row) row._selectorRowCollapsed = true;
            if ('_isNew' in row) row._isNew = false;
          } else {
            if (typeof row.expandAll === 'function') row.expandAll();
            else if (typeof row.expand === 'function') row.expand();
            if (typeof row.expandSelectorRow === 'function') row.expandSelectorRow();
            if ('_collapsed' in row) row._collapsed = false;
            if ('_selectorRowCollapsed' in row) row._selectorRowCollapsed = false;
          }
          if (typeof row.requestUpdate === 'function') {
            try {
              row.requestUpdate();
            } catch (e) {
              // ignore
            }
          }
        } catch (e) {
          // ignore
        }
        try {
          let haRow = null;
          try {
            const inners = deepHaRowsIn(row);
            haRow = inners && inners.length ? inners[0] : null;
          } catch (e) {
            haRow = null;
          }
          if (haRow && 'collapsed' in haRow && Boolean(haRow.collapsed) !== !!collapse) {
            try {
              haRow.collapsed = !!collapse;
            } catch (e) {
              // ignore
            }
          }
          // Deep: the row's own header panel is index 0 (document order), so
          // nested rows' panels below are never touched by a single-row op.
          let panel = null;
          try {
            const panels = deepPanelsIn(row);
            panel = panels && panels.length ? panels[0] : null;
          } catch (e) {
            panel = null;
          }
          if (panel && Boolean(panel.expanded) === collapse) {
            panel.expanded = !collapse;
          }
        } catch (e) {
          // ignore
        }
      };

      apply();
      try {
        if (row.updateComplete && typeof row.updateComplete.then === 'function') {
          row.updateComplete
            .then(function () {
              apply();
              return row.updateComplete;
            })
            .then(function () {
              apply();
            })
            .catch(function () {
              // ignore
            });
        }
      } catch (e) {
        // ignore
      }
    },

    // Public/toolbar action: collapse or expand every level (top-level building
    // blocks + nested Choose options, If-Then-Else branches, Repeat, Parallel,
    // Sequence, And/Or/Not conditions, and Script fields).
    setAllCollapsed: function (collapse) {
      const self = this;
      const outer = this._findOuterEditor();
      const manual = this._findManualEditor(outer);
      if (!manual) return;
      manual._haTweaksInitialDone = true;

      const pass = function () {
        try {
          if (collapse && typeof manual.collapseAll === 'function') {
            manual.collapseAll();
          } else if (!collapse && typeof manual.expandAll === 'function') {
            manual.expandAll();
          }
        } catch (e) {
          // ignore
        }
        const scope = manual.shadowRoot || manual;
        const rows = querySelectorAllDeep(ROW_SELECTOR, scope);
        for (let i = 0; i < rows.length; i++) {
          self._setSingleRowCollapsed(rows[i], collapse, false);
        }
        const panels = querySelectorAllDeep('ha-expansion-panel', scope);
        for (let j = 0; j < panels.length; j++) {
          try {
            panels[j].expanded = !collapse;
          } catch (e) {
            // ignore
          }
        }
      };

      pass();
      // Second pass after Lit microtasks settle so newly-revealed nested Choose
      // options or If-Then branches also expand/collapse completely.
      setTimeout(function () {
        pass();
        self._syncToolbarButton();
      }, 45);
      this._scheduleSyncToolbar();
    },

    _getCollapsibleStats: function (manual) {
      const stats = { total: 0, expanded: 0 };
      if (!manual) return stats;
      const scope = manual.shadowRoot || manual;
      const haRows = querySelectorAllDeep('ha-automation-row', scope);
      for (let i = 0; i < haRows.length; i++) {
        const r = haRows[i];
        if (!r) continue;
        const isCollapsible = Boolean(
          r.leftChevron ||
            r.buildingBlock ||
            r.hasAttribute('left-chevron') ||
            r.hasAttribute('building-block')
        );
        if (!isCollapsible) continue;
        stats.total++;
        const isCollapsed = Boolean(r.collapsed || r.hasAttribute('collapsed'));
        if (!isCollapsed) stats.expanded++;
      }
      const panels = querySelectorAllDeep('ha-expansion-panel', scope);
      for (let j = 0; j < panels.length; j++) {
        const p = panels[j];
        if (!p) continue;
        stats.total++;
        if (p.expanded) stats.expanded++;
      }
      return stats;
    },

    _ensureToolbarButton: function (subpage, isYaml) {
      if (!subpage) return;
      if (this._toolbarBtn && this._toolbarBtn.parentNode !== subpage) {
        this._removeToolbarButton();
      }
      if (!this._toolbarBtn) {
        const self = this;
        const btn = document.createElement('ha-icon-button');
        btn.id = 'ha-tweaks-button-collapse';
        btn.setAttribute('slot', 'toolbar-icon');
        btn.setAttribute('data-ha-tweaks', 'collapse-toggle');
        btn.path = MDI_EXPAND_ALL;
        btn.label = 'Expand all';
        // Keep the label for ARIA, but suppress the native title tooltip so
        // only the larger ha-tooltip below appears on hover.
        btn.hideTitle = true;
        btn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          const outer = self._findOuterEditor();
          const manual = self._findManualEditor(outer);
          const stats = self._getCollapsibleStats(manual);
          if (stats.total === 0) {
            toast('No collapsible building blocks in this editor');
            return;
          }
          const shouldCollapse = stats.expanded > 0;
          self.setAllCollapsed(shouldCollapse);
        });

        const tooltip = document.createElement('ha-tooltip');
        tooltip.setAttribute('placement', 'bottom');
        tooltip.setAttribute('for', 'ha-tweaks-button-collapse');
        tooltip.setAttribute('data-ha-tweaks', 'collapse-tooltip');
        tooltip.textContent = 'Expand all';

        // Insert right before the 3-dot dropdown (or Traces button) so it sits
        // alongside Undo/Redo in the native hass-subpage toolbar.
        const anchor =
          subpage.querySelector('ha-button[slot="toolbar-icon"]') ||
          subpage.querySelector('ha-dropdown[slot="toolbar-icon"]');
        if (anchor) {
          subpage.insertBefore(btn, anchor);
          subpage.insertBefore(tooltip, anchor);
        } else {
          subpage.appendChild(btn);
          subpage.appendChild(tooltip);
        }
        this._toolbarBtn = btn;
        this._toolbarTooltip = tooltip;
      }

      this._toolbarBtn.style.display = isYaml ? 'none' : '';
    },

    _scheduleSyncToolbar: function () {
      const self = this;
      if (this._syncTimer) clearTimeout(this._syncTimer);
      this._syncTimer = setTimeout(function () {
        self._syncTimer = null;
        self._syncToolbarButton();
      }, 30);
    },

    _syncToolbarButton: function () {
      if (!this._toolbarBtn) return;
      const outer = this._findOuterEditor();
      const manual = this._findManualEditor(outer);
      if (!manual || this._isYamlMode(outer, manual)) {
        this._toolbarBtn.style.display = 'none';
        return;
      }
      const stats = this._getCollapsibleStats(manual);
      // Hide button if there are no collapsible building blocks at all, or keep
      // it visible and updated when blocks exist.
      this._toolbarBtn.style.display = '';
      const hasExpanded = stats.expanded > 0;
      const nextLabel = hasExpanded ? 'Collapse all' : 'Expand all';
      const nextPath = hasExpanded ? MDI_COLLAPSE_ALL : MDI_EXPAND_ALL;
      if (this._toolbarBtn.path !== nextPath) {
        this._toolbarBtn.path = nextPath;
      }
      if (this._toolbarBtn.label !== nextLabel) {
        this._toolbarBtn.label = nextLabel;
      }
      if (this._toolbarTooltip && this._toolbarTooltip.textContent !== nextLabel) {
        this._toolbarTooltip.textContent = nextLabel;
      }
    },

    _removeToolbarButton: function () {
      if (this._toolbarBtn && this._toolbarBtn.parentNode) {
        try {
          this._toolbarBtn.parentNode.removeChild(this._toolbarBtn);
        } catch (e) {
          // ignore
        }
      }
      this._toolbarBtn = null;
      if (this._toolbarTooltip && this._toolbarTooltip.parentNode) {
        try {
          this._toolbarTooltip.parentNode.removeChild(this._toolbarTooltip);
        } catch (e) {
          // ignore
        }
      }
      this._toolbarTooltip = null;
    },
  };

  /* ================================================================
   * Tweak: Open automations at "Then do"
   * - An existing automation's edit page lands on its actions instead of
   *   the When / And if blocks at the top.
   * - The scroll is retried briefly while the editor finishes mounting, and
   *   a wheel or touch scroll in that window cancels the rest.
   * ================================================================ */
  const ScrollToActionsTweak = {
    id: 'scroll-to-actions',
    name: 'Open at Then do',
    description: 'Opening an automation scrolls to its Then do actions.',
    newIn: '1.22.28',
    defaultEnabled: true,

    _activePath: null,
    _pollTimer: null,
    _retryTimers: [],
    _cancelled: false,
    _done: false,
    _onUserScroll: null,

    init: function () {
      this._retryTimers = [];
      this._onUserScroll = null;
      this._cancelled = false;
      this._done = false;
      this._activePath = null;
      this.onNavigate(window.location.pathname);
    },

    destroy: function () {
      this._stop();
      this._activePath = null;
    },

    onNavigate: function (path) {
      const currentPath =
        typeof path === 'string' ? path : window.location.pathname;
      if (currentPath !== this._activePath) {
        this._activePath = currentPath;
        this._cancelled = false;
        this._done = false;
        this._stop();
      }
      if (!this._isEditRoute(currentPath)) {
        this._stop();
        return;
      }
      this._startWatch();
    },

    // /config/automation/edit/<id> only: a new automation still opens at
    // When, where the trigger picker is the point of the page.
    _isEditRoute: function (path) {
      let p = String(path || '');
      try {
        const q = p.indexOf('?');
        if (q >= 0) p = p.slice(0, q);
        const h = p.indexOf('#');
        if (h >= 0) p = p.slice(0, h);
        p = p.replace(/\/+$/, '');
      } catch (e) {
        // use the raw path
      }
      if (!/^\/config\/automation\/edit\/[^/]+$/.test(p)) return false;
      return !/\/new$/.test(p);
    },

    _startWatch: function () {
      // One jump per editor: a repeat location-changed for the same path
      // (a query change, for example) must not pull the page back down.
      if (this._pollTimer || this._done) return;
      const self = this;
      // The editor mounts asynchronously, so keep trying until the actions
      // section is there and scrolled to. 6s covers a slow Companion App
      // start without scanning the tree any longer than needed.
      const started = Date.now();
      // Watch for a wheel or touch scroll from the start: if the user is
      // already scrolling while the editor mounts, the jump is dropped.
      this._listenForUserScroll();
      this._pollTimer = setInterval(function () {
        try {
          self._tick();
        } catch (e) {
          // ignore
        }
        if (Date.now() - started > 6000) self._clearPoll();
      }, 150);
      this._tick();
    },

    _clearPoll: function () {
      if (this._pollTimer) {
        clearInterval(this._pollTimer);
        this._pollTimer = null;
      }
      if (!this._retryTimers.length) this._removeUserScrollListener();
    },

    _tick: function () {
      if (this._cancelled) {
        this._clearPoll();
        return;
      }
      if (!this._scrollToActions()) return;
      this._done = true;
      this._clearPoll();
      this._scheduleScroll();
    },

    _findManualEditor: function (outer) {
      const scope = (outer && outer.shadowRoot) || outer || document;
      return querySelectorDeep(
        'manual-automation-editor, blueprint-automation-editor',
        scope
      );
    },

    _isYamlMode: function (outer, manual) {
      try {
        if (outer && outer.mode === 'yaml') return true;
      } catch (e) {
        // ignore
      }
      if (!manual) {
        const scope = (outer && outer.shadowRoot) || outer || document;
        return !!querySelectorDeep('ha-yaml-editor', scope);
      }
      return false;
    },

    _scheduleScroll: function () {
      const self = this;
      this._listenForUserScroll();
      [150, 400, 800].forEach(function (delay) {
        const timer = setTimeout(function () {
          try {
            if (!self._cancelled) self._scrollToActions();
          } catch (e) {
            // ignore
          }
          self._forgetTimer(timer);
        }, delay);
        self._retryTimers.push(timer);
      });
    },

    _forgetTimer: function (timer) {
      const idx = this._retryTimers.indexOf(timer);
      if (idx >= 0) this._retryTimers.splice(idx, 1);
      if (!this._retryTimers.length) this._removeUserScrollListener();
    },

    _listenForUserScroll: function () {
      if (this._onUserScroll) return;
      const self = this;
      this._onUserScroll = function () {
        self._abort();
      };
      try {
        window.addEventListener('wheel', this._onUserScroll, {
          capture: true,
          passive: true,
        });
        window.addEventListener('touchmove', this._onUserScroll, {
          capture: true,
          passive: true,
        });
      } catch (e) {
        // ignore
      }
    },

    _removeUserScrollListener: function () {
      if (!this._onUserScroll) return;
      try {
        window.removeEventListener('wheel', this._onUserScroll, {
          capture: true,
        });
        window.removeEventListener('touchmove', this._onUserScroll, {
          capture: true,
        });
      } catch (e) {
        // ignore
      }
      this._onUserScroll = null;
    },

    _cancelRetries: function () {
      this._retryTimers.forEach(function (timer) {
        clearTimeout(timer);
      });
      this._retryTimers = [];
      this._removeUserScrollListener();
    },

    _scrollToActions: function () {
      const outer = querySelectorDeep('ha-automation-editor');
      const manual = this._findManualEditor(outer);
      if (!manual || this._isYamlMode(outer, manual)) return false;
      const target = this._findActionsSection(manual);
      if (!target) return false;
      const container = this._scrollContainerFor(target);
      if (!container) {
        try {
          target.scrollIntoView({ block: 'start', inline: 'nearest' });
          return true;
        } catch (e) {
          return false;
        }
      }
      let delta = 0;
      try {
        delta =
          target.getBoundingClientRect().top -
          container.getBoundingClientRect().top;
      } catch (e) {
        return false;
      }
      const next = Math.max(0, container.scrollTop + delta);
      if (Math.abs(next - container.scrollTop) >= 2) {
        try {
          container.scrollTop = next;
        } catch (e) {
          return false;
        }
      }
      return true;
    },

    // The editor renders a "Then do" header above the action list and links
    // the two with aria-labelledby, so target the header: scrolling the list
    // itself would leave the title just above the visible area. Nested
    // Choose / If branches render their own action lists inside the first
    // one, always later in document order.
    _findActionsSection: function (manual) {
      const scope = manual.shadowRoot || manual;
      const lists = querySelectorAllDeep('ha-automation-action', scope);
      const list = lists && lists.length ? lists[0] : null;
      if (list) return this._headerFor(list) || list;
      const rows = querySelectorAllDeep('ha-automation-action-row', scope);
      if (rows && rows.length) return rows[0];
      return null;
    },

    _headerFor: function (list) {
      try {
        const id = list.getAttribute
          ? list.getAttribute('aria-labelledby')
          : null;
        if (!id) return null;
        const root = list.getRootNode ? list.getRootNode() : null;
        const heading =
          root && root.getElementById ? root.getElementById(id) : null;
        if (!heading) return null;
        // The header row, so its spacing comes along with the title.
        return (heading.closest && heading.closest('.header')) || heading;
      } catch (e) {
        return null;
      }
    },

    // Nearest scrolling ancestor, crossing shadow boundaries. Walking
    // outward keeps the scroll on the editor's own pane instead of the
    // page, and getBoundingClientRect pairs up across shadow roots.
    _scrollContainerFor: function (target) {
      let node = this._parentOf(target);
      while (node && node !== document.body && node !== document.documentElement) {
        let style = null;
        try {
          style = window.getComputedStyle(node);
        } catch (e) {
          style = null;
        }
        const overflowY = style ? style.overflowY : '';
        const scrolls =
          overflowY === 'auto' ||
          overflowY === 'scroll' ||
          overflowY === 'overlay';
        if (scrolls && node.scrollHeight > node.clientHeight + 4) return node;
        node = this._parentOf(node);
      }
      return null;
    },

    _parentOf: function (node) {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      try {
        const root = node.getRootNode ? node.getRootNode() : null;
        return root && root.host ? root.host : null;
      } catch (e) {
        return null;
      }
    },

    _abort: function () {
      this._cancelled = true;
      this._stop();
    },

    _stop: function () {
      this._clearPoll();
      this._cancelRetries();
    },
  };

  /* ================================================================
   * Tweak: Inline editor title rename
   * - Click the automation/script name in the editor header and edit it
   *   in place, like a normal text field. Enter or blur commits, Escape
   *   cancels.
   * - Updates config.alias and marks the editor dirty, matching the
   *   native Rename menu item. The normal Save action persists it.
   * ================================================================ */
  const InlineTitleRenameTweak = {
    id: 'inline-title-rename',
    name: 'Rename by clicking the title',
    description:
      'Click the editor title to rename in place. Enter saves, Escape cancels.',
    defaultEnabled: true,

    _onClick: null,
    _active: null,

    init: function () {
      const self = this;
      this._onClick = function (ev) {
        try {
          self._handleClick(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'inline-title-rename click failed', e);
        }
      };
      window.addEventListener('click', this._onClick, { capture: true });
    },

    destroy: function () {
      if (this._onClick) {
        window.removeEventListener('click', this._onClick, { capture: true });
        this._onClick = null;
      }
      const active = this._active;
      if (active) this._finish(active, false);
    },

    _handleClick: function (ev) {
      if (!ev || ev.defaultPrevented) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
      if (this._active) return;
      if (!isEditorPath(window.location.pathname)) return;

      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const hit = this._findTitle(path);
      if (!hit) return;

      const editor = hit.editor;
      try {
        if (!editor.config) return;
        if (editor.readOnly) return;
        if (editor.mode && editor.mode !== 'gui') return;
        if (!editor.automationId && !editor.scriptId) return;
      } catch (e) {
        return;
      }

      const alias =
        typeof editor.config.alias === 'string' ? editor.config.alias : '';

      // Do not hijack the header if another component is already supplying
      // slotted content for it.
      const slot = hit.title.querySelector
        ? hit.title.querySelector('slot[name="header"]')
        : null;
      if (slot && typeof slot.assignedNodes === 'function') {
        try {
          if (slot.assignedNodes().length) return;
        } catch (e) {
          // ignore
        }
      }

      let caret = null;
      if (
        typeof ev.clientX === 'number' &&
        typeof ev.clientY === 'number' &&
        (ev.clientX > 0 || ev.clientY > 0)
      ) {
        caret = this._caretOffsetFromPoint(
          hit.title,
          slot,
          ev.clientX,
          ev.clientY,
          alias
        );
      }

      const doc = hit.subpage.ownerDocument || document;
      const input = doc.createElement('input');
      input.type = 'text';
      input.value = alias;
      input.setAttribute('data-ha-tweaks', 'inline-title-input');
      input.setAttribute(
        'aria-label',
        editor.tagName === 'HA-SCRIPT-EDITOR' ? 'Script name' : 'Automation name'
      );
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('enterkeyhint', 'done');
      input.style.cssText = [
        'font:inherit',
        'color:inherit',
        'background:transparent',
        'border:0',
        'border-bottom:1px solid var(--primary-color,#03a9f4)',
        'border-radius:0',
        'appearance:none',
        'padding:0',
        'margin:0',
        'height:100%',
        'box-sizing:border-box',
        'outline:none',
        'display:inline-block',
        'field-sizing:content',
        'width:auto',
        'min-width:1ch',
        'max-width:100%',
      ].join(';');

      if (slot) slot.style.display = 'none';
      hit.title.appendChild(input);

      const state = {
        input: input,
        slot: slot,
        subpage: hit.subpage,
        editor: editor,
        originalAlias: editor.config.alias,
        originalHadAlias: Object.prototype.hasOwnProperty.call(
          editor.config,
          'alias'
        ),
        originalHeader: hit.subpage.header,
        previewed: false,
        done: false,
      };
      this._active = state;

      const self = this;
      input.addEventListener('keydown', function (event) {
        try {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            self._finish(state, true);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            self._finish(state, false);
          }
        } catch (e) {
          // ignore
        }
      });
      input.addEventListener('blur', function () {
        try {
          self._finish(state, true);
        } catch (e) {
          // ignore
        }
      });
      input.addEventListener('input', function () {
        try {
          self._preview(state);
        } catch (e) {
          // ignore
        }
      });

      if (ev.cancelable) ev.preventDefault();
      if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        try {
          ev.stopImmediatePropagation();
        } catch (e) {
          // ignore
        }
      }

      try {
        input.focus();
        const max = input.value.length;
        const pos = caret === null ? max : Math.max(0, Math.min(max, caret));
        input.setSelectionRange(pos, pos);
      } catch (e) {
        // ignore
      }
    },

    // Map the click point to a caret offset in the title text. The native
    // caret APIs do not see into shadow roots, so measure each character's
    // client rect with a Range and pick the nearest boundary.
    _caretOffsetFromPoint: function (title, slot, clientX, clientY, value) {
      try {
        if (!title || typeof clientX !== 'number' || typeof clientY !== 'number') {
          return null;
        }
        const root = slot || title;
        const doc = title.ownerDocument || document;
        let textNode = null;
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.textContent && node.textContent.trim()) {
            textNode = node;
            break;
          }
        }
        if (!textNode) return null;

        const text = textNode.textContent;
        if (text !== value) return null;
        if (!text) return 0;

        const range = doc.createRange();
        let best = null;
        for (let i = 0; i < text.length; i++) {
          try {
            range.setStart(textNode, i);
            range.setEnd(textNode, i + 1);
            const rect = range.getBoundingClientRect();
            if (!rect || (!rect.width && !rect.height)) continue;
            const dx =
              clientX < rect.left
                ? rect.left - clientX
                : clientX > rect.right
                  ? clientX - rect.right
                  : 0;
            const dy =
              clientY < rect.top
                ? rect.top - clientY
                : clientY > rect.bottom
                  ? clientY - rect.bottom
                  : 0;
            const distance = dx * dx + dy * dy;
            if (!best || distance < best.distance) {
              best = { distance: distance, rect: rect, index: i };
            }
          } catch (e) {
            // ignore
          }
        }
        if (!best) return null;

        const center = (best.rect.left + best.rect.right) / 2;
        return clientX < center ? best.index : best.index + 1;
      } catch (e) {
        return null;
      }
    },

    // Keep the editor's dirty state live while typing, so the Save button
    // slides up immediately instead of waiting for blur.
    _preview: function (state) {
      if (!state || state.done) return;
      const value = String(state.input.value || '');
      state.previewed = true;
      this._setAlias(state, value, value || null);
    },

    _setAlias: function (state, value, headerValue) {
      const editor = state.editor;
      try {
        const config = Object.assign({}, editor.config, { alias: value });
        editor.config = config;
        if (typeof editor._updateDirtyState === 'function') {
          editor._updateDirtyState({
            config: config,
            entityRegistryUpdate: editor.entityRegistryUpdate,
          });
        }
        if (typeof editor.requestUpdate === 'function') editor.requestUpdate();
        if (typeof headerValue === 'string') state.subpage.header = headerValue;
      } catch (e) {
        console.warn(LOG_TAG, 'inline-title-rename update failed', e);
      }
    },

    _restoreAlias: function (state) {
      const editor = state.editor;
      try {
        const config = Object.assign({}, editor.config);
        if (state.originalHadAlias) config.alias = state.originalAlias;
        else delete config.alias;
        editor.config = config;
        if (typeof editor._updateDirtyState === 'function') {
          editor._updateDirtyState({
            config: config,
            entityRegistryUpdate: editor.entityRegistryUpdate,
          });
        }
        if (typeof editor.requestUpdate === 'function') editor.requestUpdate();
        if (typeof state.originalHeader === 'string') {
          state.subpage.header = state.originalHeader;
        }
      } catch (e) {
        console.warn(LOG_TAG, 'inline-title-rename restore failed', e);
      }
    },

    _finish: function (state, commit) {
      if (!state || state.done) return;
      state.done = true;
      if (this._active === state) this._active = null;

      let value = '';
      try {
        value = String(state.input.value || '').trim();
      } catch (e) {
        value = '';
      }

      try {
        if (state.input.parentNode) {
          state.input.parentNode.removeChild(state.input);
        }
      } catch (e) {
        // ignore
      }
      try {
        if (state.slot) state.slot.style.display = '';
      } catch (e) {
        // ignore
      }

      if (!commit || !value) {
        if (state.previewed) this._restoreAlias(state);
        return;
      }

      if (value === state.originalAlias) {
        if (state.previewed) this._restoreAlias(state);
        return;
      }

      this._setAlias(state, value, value);
    },

    _findTitle: function (path) {
      let subpage = null;
      let editor = null;
      let title = null;
      let headerSlot = null;

      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        const tag = el.tagName ? String(el.tagName).toUpperCase() : '';
        if (tag === 'HASS-SUBPAGE') subpage = el;
        if (tag === 'HA-AUTOMATION-EDITOR' || tag === 'HA-SCRIPT-EDITOR') {
          editor = el;
        }
        if (el.classList && el.classList.contains('main-title')) title = el;
        if (
          tag === 'SLOT' &&
          el.getAttribute &&
          el.getAttribute('name') === 'header'
        ) {
          headerSlot = el;
        }
      }

      if (!title && headerSlot && headerSlot.parentElement) {
        title = headerSlot.parentElement;
      }
      if (!subpage || !editor || !title) return null;
      if (subpage.shadowRoot && !subpage.shadowRoot.contains(title)) return null;

      // The header belongs to the editor page itself. Nested editors (for
      // example a script field editor) may also render hass-subpage, so only
      // take titles whose root host is the automation/script editor.
      try {
        const root = subpage.getRootNode && subpage.getRootNode();
        if (root && root.host && root.host !== editor) return null;
      } catch (e) {
        // ignore
      }

      let inTitle = false;
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        if (el === title) {
          inTitle = true;
          break;
        }
        if (
          el.tagName &&
          String(el.tagName).toUpperCase() === 'SLOT' &&
          title.contains &&
          title.contains(el)
        ) {
          inTitle = true;
          break;
        }
      }
      if (!inTitle) return null;

      return { subpage: subpage, editor: editor, title: title };
    },
  };

  /* ================================================================
   * Tweak 4: Right-click = long press (Lovelace)
   * - A mouse right-click on a card, entity row, tile, badge, or picture
   *   element triggers the same hold action a long press would: the
   *   card's own hold_action when configured, otherwise more-info.
   * - Fires HA's native `action` event on the action-handler HA already
   *   bound to the pressed element, so there is no synthetic pointer
   *   sequence and no waiting for a timer.
   * - Cards that bind a delegated (resolve) handler, like picture
   *   elements, are resolved at the cursor the same way HA does.
   * - Falls back to hass-more-info when a row knows its entity but has
   *   no hold handler bound (plain entities-card rows).
   * - Touch is untouched; right-clicks outside Lovelace, in dialogs,
   *   menus, editors, and text fields are left to the browser.
   * ================================================================ */
  const RightClickHoldTweak = {
    id: 'right-click-hold',
    name: 'Right-click = long press',
    description:
      'Right-click a card, row, tile, or badge to run its hold action.',
    defaultEnabled: true,

    _onContextMenu: null,
    _onPointerDown: null,
    _lastTouchAt: 0,

    init: function () {
      const self = this;
      this._lastTouchAt = 0;
      this._onPointerDown = function (ev) {
        try {
          if (ev && ev.pointerType === 'touch') self._lastTouchAt = Date.now();
        } catch (e) {
          // ignore
        }
      };
      this._onContextMenu = function (ev) {
        try {
          self._handleContextMenu(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'right-click hold failed', e);
        }
      };
      // Capture, like the other tweaks: action-handler binds its own
      // contextmenu listener on the target and stops propagation, so a
      // bubble-phase listener would never see events on entity rows.
      window.addEventListener('pointerdown', this._onPointerDown, {
        capture: true,
        passive: true,
      });
      window.addEventListener('contextmenu', this._onContextMenu, {
        capture: true,
      });
    },

    destroy: function () {
      if (this._onContextMenu) {
        window.removeEventListener('contextmenu', this._onContextMenu, {
          capture: true,
        });
        this._onContextMenu = null;
      }
      if (this._onPointerDown) {
        window.removeEventListener('pointerdown', this._onPointerDown, {
          capture: true,
        });
        this._onPointerDown = null;
      }
      this._lastTouchAt = 0;
    },

    onNavigate: function () {
      this._lastTouchAt = 0;
    },

    _handleContextMenu: function (ev) {
      if (!ev || ev.defaultPrevented) return;
      // Real right-click / ctrl-click only. Keyboard contextmenu (Shift+F10)
      // and assistive tech stay native.
      if (ev.button !== 2 && !ev.ctrlKey) return;
      // iOS fires a synthetic contextmenu after a long press; that gesture
      // already did whatever it was going to do.
      if (Date.now() - this._lastTouchAt < 1500) return;
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      if (!path || !path.length) return;
      // At window capture, ev.target is retargeted to the outermost shadow
      // host. path[0] is the element actually under the cursor.
      const targetEl = path[0] || ev.target;
      if (!this._isLovelace(path)) return;
      if (this._isExcluded(path, targetEl)) return;
      // Earlier tweaks own these targets. Checking the target itself instead
      // of only ev.defaultPrevented keeps us correct when a tweak is toggled
      // off and on again (which re-orders the window listeners).
      try {
        if (
          TweakRegistry.enabled['automation-context-menu'] &&
          AutomationContextMenuTweak._resolveEntityId(path)
        ) {
          return;
        }
      } catch (e) {
        // ignore
      }
      try {
        if (
          TweakRegistry.enabled['dashboard-empty-menu'] &&
          DashboardEmptyMenuTweak._isEmptyDashboardSpace(path, ev.target)
        ) {
          return;
        }
      } catch (e) {
        // ignore
      }

      const entityId = this._resolveEntityId(path);
      const handlers = this._findActionHandlers(path);
      if (!handlers.length) {
        if (!entityId) return; // nothing to act on: keep the browser menu
        ev.preventDefault();
        ev.stopPropagation();
        this._fireMoreInfo(targetEl, entityId);
        return;
      }

      // Prefer a handler that actually has a hold action, resolving
      // delegated containers (picture elements) at the cursor. Nested
      // controls (a tile icon inside its tile) then behave like their own
      // hold instead of the outer card's.
      let holdTarget = null;
      for (let i = 0; i < handlers.length; i++) {
        const el = handlers[i];
        const opts = el.actionHandler.options || {};
        if (opts.disabled) continue;
        if (opts.hasHold) {
          holdTarget = el;
          break;
        }
        if (typeof opts.resolve === 'function') {
          try {
            const resolved = opts.resolve(ev.clientX, ev.clientY, ev);
            if (
              resolved &&
              resolved.target &&
              resolved.options &&
              resolved.options.hasHold &&
              !resolved.options.disabled
            ) {
              holdTarget = resolved.target;
              break;
            }
          } catch (e) {
            // resolver failed: fall through to the other handlers
          }
        }
      }
      if (holdTarget) {
        ev.preventDefault();
        ev.stopPropagation();
        this._fireHold(holdTarget);
        return;
      }

      // No hold handler bound. Plain entities-card rows still know their
      // entity, so right-click opens more-info as a long press should.
      if (!entityId) return;
      const firstOpts = handlers[0].actionHandler.options || {};
      if (firstOpts.disabled) return;
      if (this._isHoldDisabled(path)) return;
      ev.preventDefault();
      ev.stopPropagation();
      this._fireMoreInfo(handlers[0], entityId);
    },

    _isLovelace: function (path) {
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (
          tag === 'HA-PANEL-LOVELACE' ||
          tag === 'HUI-ROOT' ||
          tag === 'HUI-VIEW' ||
          tag === 'HUI-MASONRY-VIEW' ||
          tag === 'HUI-PANEL-VIEW' ||
          tag === 'HUI-SECTIONS-VIEW' ||
          tag === 'HUI-SIDEBAR-VIEW'
        ) {
          return true;
        }
      }
      return false;
    },

    _isExcluded: function (path, target) {
      try {
        if (target) {
          const tn = ((target.tagName || '') + '').toUpperCase();
          if (
            tn === 'INPUT' ||
            tn === 'TEXTAREA' ||
            tn === 'SELECT' ||
            tn === 'OPTION'
          ) {
            return true;
          }
          if (target.isContentEditable) return true;
        }
      } catch (e) {
        // ignore
      }
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        try {
          if (el.getAttribute && typeof el.getAttribute === 'function') {
            if (el.getAttribute('data-ha-tweaks')) return true;
            if (el.getAttribute('contenteditable') === 'true') return true;
          }
        } catch (e) {
          // ignore
        }
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (!tag) continue;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'OPTION' ||
          tag.indexOf('DIALOG') >= 0 ||
          tag === 'HA-MORE-INFO' ||
          tag === 'MORE-INFO-CONTENT' ||
          tag.indexOf('MENU') >= 0 ||
          tag.indexOf('POPUP') >= 0 ||
          tag === 'HA-CODE-EDITOR' ||
          tag.indexOf('CODE-MIRROR') >= 0
        ) {
          return true;
        }
      }
      return false;
    },

    _findActionHandlers: function (path) {
      const out = [];
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        try {
          if (el.actionHandler && typeof el.actionHandler === 'object') {
            out.push(el);
          }
        } catch (e) {
          // ignore
        }
      }
      return out;
    },

    _resolveEntityId: function (path) {
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        const ids = [];
        try {
          if (el.stateObj && typeof el.stateObj.entity_id === 'string') {
            ids.push(el.stateObj.entity_id);
          }
        } catch (e) {
          // ignore
        }
        try {
          if (typeof el.entityId === 'string') ids.push(el.entityId);
        } catch (e) {
          // ignore
        }
        try {
          if (typeof el.entity === 'string') ids.push(el.entity);
        } catch (e) {
          // ignore
        }
        try {
          if (el._config && typeof el._config.entity === 'string') {
            ids.push(el._config.entity);
          }
        } catch (e) {
          // ignore
        }
        try {
          if (el._config && typeof el._config.image_entity === 'string') {
            ids.push(el._config.image_entity);
          }
          if (el._config && typeof el._config.camera_image === 'string') {
            ids.push(el._config.camera_image);
          }
        } catch (e) {
          // ignore
        }
        try {
          if (el.config && typeof el.config.entity === 'string') {
            ids.push(el.config.entity);
          }
          if (el.config && typeof el.config.image_entity === 'string') {
            ids.push(el.config.image_entity);
          }
          if (el.config && typeof el.config.camera_image === 'string') {
            ids.push(el.config.camera_image);
          }
        } catch (e) {
          // ignore
        }
        try {
          if (el.getAttribute && typeof el.getAttribute === 'function') {
            const attr =
              el.getAttribute('data-entity-id') || el.getAttribute('data-entity');
            if (typeof attr === 'string') ids.push(attr);
          }
        } catch (e) {
          // ignore
        }
        for (let j = 0; j < ids.length; j++) {
          if (this._looksLikeEntityId(ids[j])) return ids[j];
        }
      }
      return null;
    },

    _looksLikeEntityId: function (id) {
      return (
        typeof id === 'string' && id.indexOf('.') > 0 && id.indexOf(' ') < 0
      );
    },

    _isHoldDisabled: function (path) {
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        let cfg = null;
        try {
          cfg = el._config || el.config || null;
        } catch (e) {
          cfg = null;
        }
        if (!cfg || typeof cfg !== 'object') continue;
        const hold = cfg.hold_action;
        if (!hold) continue;
        if (hold === 'none') return true;
        if (typeof hold === 'object' && hold.action === 'none') return true;
      }
      return false;
    },

    _fireHold: function (el) {
      el.dispatchEvent(
        new CustomEvent('action', {
          detail: { action: 'hold' },
          bubbles: true,
          composed: true,
        })
      );
    },

    _fireMoreInfo: function (el, entityId) {
      el.dispatchEvent(
        new CustomEvent('hass-more-info', {
          detail: { entityId: entityId },
          bubbles: true,
          composed: true,
        })
      );
    },
  };

  /* ================================================================
   * Tweak 6: chips show after active for (Mushroom chips-card `for:` gating)
   * ================================================================
   * Hides a Mushroom chip until its entity has held a target state for a
   * duration. Plain chips read `entity` + `state` (default 'on') + a
   * duration key (`for:` / `active_for:` / `show_for:` / `duration:`) from
   * the chip's own `_config`, falling back to the parent
   * `mushroom-chips-card`'s `_config.chips[index]` matched by sibling index
   * inside `.chip-container`. Conditional chips evaluate every entry in
   * `_config.conditions` (entries without `for:` are plain state checks);
   * ALL must pass. Chips with no parseable duration are never touched, so
   * the tweak is zero-impact until a `for:` key appears.
   *
   * Hiding is `style.display = 'none'` re-applied on every scan because
   * Mushroom re-creates chip elements on re-render. Re-renders surface as
   * childList mutations (debounced rescan); a single global one-shot timer
   * wakes the earliest pending chip; a 10s backstop covers the rest but
   * stays idle when no ruled chip was seen last pass. */

  // Duration parser: number (seconds), numeric string, "HH:MM:SS" /
  // "MM:SS", or {hours,minutes,seconds} (singular keys accepted too).
  // Returns seconds, or null when unparseable (caller treats as no-rule).
  function parseForDuration(v) {
    try {
      if (typeof v === 'number') {
        if (!isFinite(v) || v < 0) return null;
        return v;
      }
      if (typeof v === 'string') {
        const s = v.trim();
        if (!s) return null;
        if (s.indexOf(':') >= 0) {
          const parts = s.split(':');
          if (parts.length !== 2 && parts.length !== 3) return null;
          const nums = [];
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i].trim();
            if (!p) return null;
            const n = Number(p);
            if (!isFinite(n) || n < 0) return null;
            nums.push(n);
          }
          const total =
            nums.length === 2
              ? nums[0] * 60 + nums[1]
              : nums[0] * 3600 + nums[1] * 60 + nums[2];
          if (!isFinite(total) || total < 0) return null;
          return total;
        }
        const asNum = Number(s);
        if (!isFinite(asNum) || asNum < 0) return null;
        return asNum;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const h = v.hours !== undefined ? v.hours : v.hour;
        const m = v.minutes !== undefined ? v.minutes : v.minute;
        const sec = v.seconds !== undefined ? v.seconds : v.second;
        if (h === undefined && m === undefined && sec === undefined) return null;
        const hn = h === undefined ? 0 : Number(h);
        const mn = m === undefined ? 0 : Number(m);
        const sn = sec === undefined ? 0 : Number(sec);
        if (!isFinite(hn) || !isFinite(mn) || !isFinite(sn)) return null;
        if (hn < 0 || mn < 0 || sn < 0) return null;
        return hn * 3600 + mn * 60 + sn;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  // Single timed-state check. `rule` = {state, state_not, forSeconds}.
  // `state` matches by === or inclusion; `state_not` by !== / exclusion;
  // neither present defaults to 'on'. Missing/unavailable/unknown states
  // never count. Returns {met, waitMs} where waitMs is the remaining ms
  // until the threshold when the state matches but the time does not.
  function isRuleMet(stateObj, rule, nowMs) {
    try {
      const r = rule || {};
      if (!stateObj || typeof stateObj.state !== 'string') {
        return { met: false, waitMs: 0 };
      }
      const cur = stateObj.state;
      if (cur === 'unavailable' || cur === 'unknown') {
        return { met: false, waitMs: 0 };
      }
      const hasState = r.state !== undefined && r.state !== null;
      const hasNot = r.state_not !== undefined && r.state_not !== null;
      const want = hasState ? r.state : 'on';
      let ok = true;
      if (hasState || !hasNot) {
        if (Array.isArray(want)) ok = want.indexOf(cur) >= 0;
        else ok = cur === '' + want;
      }
      if (ok && hasNot) {
        const not = r.state_not;
        if (Array.isArray(not)) ok = not.indexOf(cur) < 0;
        else ok = cur !== '' + not;
      }
      if (!ok) return { met: false, waitMs: 0 };
      if (r.forSeconds === undefined || r.forSeconds === null) {
        return { met: true, waitMs: 0 };
      }
      const need = Number(r.forSeconds);
      if (!isFinite(need) || need <= 0) return { met: true, waitMs: 0 };
      const now =
        typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
      const changed = Date.parse(stateObj.last_changed);
      let elapsed = isFinite(changed) ? now - changed : 0;
      if (!isFinite(elapsed) || elapsed < 0) elapsed = 0;
      const threshold = need * 1000;
      if (elapsed >= threshold) return { met: true, waitMs: 0 };
      return { met: false, waitMs: threshold - elapsed };
    } catch (e) {
      return { met: false, waitMs: 0 };
    }
  }

  const ChipActiveForTweak = {
    id: 'chip-active-for',
    name: 'Chips: show after active for',
    description:
      'Hide Mushroom chips until their entity has held a state long enough.',
    defaultEnabled: true,

    _chipSelector:
      'mushroom-entity-chip,mushroom-template-chip,mushroom-conditional-chip,' +
      'mushroom-light-chip,mushroom-weather-chip,mushroom-action-chip,' +
      'mushroom-alarm-control-panel-chip,mushroom-back-chip,mushroom-menu-chip,' +
      'mushroom-quickbar-chip,mushroom-spacer-chip',

    _observer: null,
    _interval: null,
    _debounceTimer: null,
    _wakeTimer: null,
    _onMutate: null,
    _hasRuled: false,
    _applied: null,
    _polling: false,
    _fastTimer: null,

    init: function () {
      const self = this;
      try {
        this._applied = new WeakMap();
      } catch (e) {
        this._applied = null;
      }
      this._hasRuled = false;
      this._onMutate = function () {
        try {
          if (self._debounceTimer) clearTimeout(self._debounceTimer);
        } catch (e) {
          // ignore
        }
        self._debounceTimer = setTimeout(function () {
          self._debounceTimer = null;
          try {
            self.scan();
          } catch (e) {
            // never break the frontend for a chip scan
          }
        }, 150);
      };
      try {
        this._observer = new MutationObserver(this._onMutate);
        this._observer.observe(document, { childList: true, subtree: true });
      } catch (e) {
        this._observer = null;
        console.warn(LOG_TAG, 'chip-active-for observer failed', e);
      }
      try {
        this._interval = setInterval(function () {
          try {
            if (self._hasRuled) self.scan();
          } catch (e) {
            // ignore
          }
        }, 10000);
      } catch (e) {
        this._interval = null;
      }
      // A chip that is currently hidden is waiting for a state change we
      // cannot observe (the entity lives in a shadow root). Poll only while
      // something is hidden so the `for:` countdown starts on time instead
      // of waiting for the 10s backstop.
      try {
        this._fastTimer = setInterval(function () {
          try {
            if (self._polling) self.scan();
          } catch (e) {
            // ignore
          }
        }, 1000);
      } catch (e) {
        this._fastTimer = null;
      }
      try {
        this.scan();
      } catch (e) {
        // ignore
      }
    },

    destroy: function () {
      try {
        if (this._observer) this._observer.disconnect();
      } catch (e) {
        // ignore
      }
      this._observer = null;
      try {
        if (this._interval) clearInterval(this._interval);
      } catch (e) {
        // ignore
      }
      this._interval = null;
      try {
        if (this._fastTimer) clearInterval(this._fastTimer);
      } catch (e) {
        // ignore
      }
      this._fastTimer = null;
      this._polling = false;
      try {
        if (this._debounceTimer) clearTimeout(this._debounceTimer);
      } catch (e) {
        // ignore
      }
      this._debounceTimer = null;
      try {
        if (this._wakeTimer) clearTimeout(this._wakeTimer);
      } catch (e) {
        // ignore
      }
      this._wakeTimer = null;
      this._onMutate = null;
      // Restore every chip we hid.
      try {
        const hidden = querySelectorAllDeep('[data-ha-tweaks-chip-hidden]');
        for (let i = 0; i < hidden.length; i++) {
          try {
            hidden[i].style.display = '';
            hidden[i].removeAttribute('data-ha-tweaks-chip-hidden');
          } catch (e) {
            // ignore
          }
        }
      } catch (e) {
        // ignore
      }
      try {
        this._applied = new WeakMap();
      } catch (e) {
        this._applied = null;
      }
      this._hasRuled = false;
    },

    onNavigate: function () {
      try {
        this.scan();
      } catch (e) {
        // ignore
      }
    },

    scan: function () {
      const self = this;
      const nowMs = Date.now();
      let earliest = 0;
      let ruled = 0;
      let hidden = 0;
      try {
        let hass = null;
        try {
          hass = getHass();
        } catch (e) {
          hass = null;
        }
        let hosts = [];
        try {
          hosts = querySelectorAllDeep(self._chipSelector);
        } catch (e) {
          hosts = [];
        }
        for (let i = 0; i < hosts.length; i++) {
          const host = hosts[i];
          try {
            const cfg = self._resolveConfig(host);
            const rule = self._ruleFromConfig(cfg);
            let states = null;
            try {
              states =
                (host.hass && host.hass.states) || (hass && hass.states) || null;
            } catch (e) {
              states = null;
            }
            if (!rule || !states) {
              // No rule (or no states yet): un-hide if we hid it before,
              // otherwise leave the chip exactly as Mushroom rendered it.
              try {
                if (self._applied && self._applied.get(host) === 'none') {
                  host.style.display = '';
                  self._applied.set(host, '');
                  try {
                    host.removeAttribute('data-ha-tweaks-chip-hidden');
                  } catch (e) {
                    // ignore
                  }
                }
              } catch (e) {
                // ignore
              }
              continue;
            }
            ruled++;
            const res = self._evaluateRule(rule, states, nowMs);
            const desired = res.met ? '' : 'none';
            if (desired === 'none') hidden++;
            let prev;
            try {
              prev = self._applied ? self._applied.get(host) : undefined;
            } catch (e) {
              prev = undefined;
            }
            if (prev !== desired) {
              try {
                host.style.display = desired;
                if (self._applied) self._applied.set(host, desired);
                if (desired === 'none') {
                  host.setAttribute('data-ha-tweaks-chip-hidden', '1');
                } else {
                  host.removeAttribute('data-ha-tweaks-chip-hidden');
                }
              } catch (e) {
                // ignore
              }
            }
            if (!res.met && res.waitMs > 0) {
              if (!(earliest > 0) || res.waitMs < earliest) earliest = res.waitMs;
            }
          } catch (e) {
            console.warn(LOG_TAG, 'chip-active-for chip failed', e);
          }
        }
        self._hasRuled = ruled > 0;
        self._polling = hidden > 0;
      } catch (e) {
        console.warn(LOG_TAG, 'chip-active-for scan failed', e);
      }
      // One global one-shot wake-up for the earliest pending chip.
      try {
        if (self._wakeTimer) {
          clearTimeout(self._wakeTimer);
          self._wakeTimer = null;
        }
        if (earliest > 0 && isFinite(earliest) && earliest < 2147483647) {
          self._wakeTimer = setTimeout(function () {
            self._wakeTimer = null;
            try {
              self.scan();
            } catch (e) {
              // ignore
            }
          }, earliest + 300);
        }
      } catch (e) {
        // ignore
      }
    },

    // Host `_config` first; only when absent, the parent
    // mushroom-chips-card `_config.chips[index]` by sibling index.
    _resolveConfig: function (host) {
      try {
        let cfg = null;
        try {
          cfg = host._config || null;
        } catch (e) {
          cfg = null;
        }
        if (cfg && typeof cfg === 'object') return cfg;
        try {
          return this._fallbackChipConfig(host);
        } catch (e) {
          return null;
        }
      } catch (e) {
        return null;
      }
    },

    // Climb getRootNode().host until the owning mushroom-chips-card, then
    // map the host to its sibling index inside .chip-container.
    _fallbackChipConfig: function (host) {
      try {
        let cur = null;
        try {
          const root = host.getRootNode ? host.getRootNode() : null;
          cur = (root && root.host) || host.parentNode || null;
        } catch (e) {
          cur = null;
        }
        let card = null;
        for (let hops = 0; cur && hops < 6; hops++) {
          let tag = '';
          try {
            tag = ((cur.tagName || '') + '').toUpperCase();
          } catch (e) {
            tag = '';
          }
          if (tag === 'MUSHROOM-CHIPS-CARD') {
            card = cur;
            break;
          }
          let next = null;
          try {
            const r = cur.getRootNode ? cur.getRootNode() : null;
            next = (r && r.host) || cur.parentNode || null;
          } catch (e) {
            next = null;
          }
          if (!next || next === cur) break;
          cur = next;
        }
        if (!card) return null;
        let cardCfg = null;
        try {
          cardCfg = card._config || null;
        } catch (e) {
          cardCfg = null;
        }
        if (!cardCfg || !Array.isArray(cardCfg.chips)) return null;
        let container = null;
        try {
          container = card.shadowRoot
            ? card.shadowRoot.querySelector('.chip-container')
            : null;
        } catch (e) {
          container = null;
        }
        if (!container) return null;
        let el = host;
        for (let guard = 0; el && el.parentNode !== container && guard < 6; guard++) {
          el = el.parentNode;
        }
        if (!el || el.parentNode !== container) return null;
        const idx = Array.prototype.indexOf.call(container.children, el);
        if (idx < 0 || idx >= cardCfg.chips.length) return null;
        const chipCfg = cardCfg.chips[idx];
        return chipCfg && typeof chipCfg === 'object' ? chipCfg : null;
      } catch (e) {
        return null;
      }
    },

    _durationRaw: function (obj) {
      try {
        if (!obj || typeof obj !== 'object') return undefined;
        if (obj.for !== undefined && obj.for !== null) return obj.for;
        if (obj.active_for !== undefined && obj.active_for !== null) {
          return obj.active_for;
        }
        if (obj.show_for !== undefined && obj.show_for !== null) return obj.show_for;
        if (obj.duration !== undefined && obj.duration !== null) return obj.duration;
      } catch (e) {
        // ignore
      }
      return undefined;
    },

    // Config -> rule ({kind:'single',...} | {kind:'all',...}) or null for
    // "no parseable duration: leave to Mushroom".
    _ruleFromConfig: function (cfg) {
      try {
        if (!cfg || typeof cfg !== 'object') return null;
        if (cfg.type === 'conditional' && Array.isArray(cfg.conditions)) {
          const conds = [];
          let hasTimed = false;
          for (let i = 0; i < cfg.conditions.length; i++) {
            const c = cfg.conditions[i];
            if (!c || typeof c !== 'object') return null;
            if (typeof c.entity !== 'string' || !c.entity) return null;
            let secs = null;
            const raw = this._durationRaw(c);
            if (raw !== undefined) {
              const parsed = parseForDuration(raw);
              if (parsed !== null) {
                secs = parsed;
                hasTimed = true;
              }
              // Unparseable `for:` degrades to a plain state check.
            }
            conds.push({
              entity: c.entity,
              state: c.state,
              state_not: c.state_not,
              forSeconds: secs,
            });
          }
          if (!conds.length || !hasTimed) return null;
          return { kind: 'all', conditions: conds };
        }
        if (typeof cfg.entity !== 'string' || !cfg.entity) return null;
        const praw = this._durationRaw(cfg);
        if (praw === undefined) return null;
        const psecs = parseForDuration(praw);
        if (psecs === null) return null;
        let st =
          cfg.state !== undefined && cfg.state !== null
            ? cfg.state
            : cfg.active_state;
        if (st === undefined || st === null) st = 'on';
        const rule = { kind: 'single', entity: cfg.entity, state: st, forSeconds: psecs };
        if (cfg.state_not !== undefined && cfg.state_not !== null) {
          rule.state_not = cfg.state_not;
        }
        return rule;
      } catch (e) {
        return null;
      }
    },

    _evaluateRule: function (rule, states, nowMs) {
      try {
        if (!rule || !states) return { met: false, waitMs: 0 };
        if (rule.kind === 'all') {
          let allMet = true;
          let earliest = 0;
          for (let i = 0; i < rule.conditions.length; i++) {
            const c = rule.conditions[i];
            const r = isRuleMet(states[c.entity], c, nowMs);
            if (!r.met) {
              allMet = false;
              if (r.waitMs > 0 && (!(earliest > 0) || r.waitMs < earliest)) {
                earliest = r.waitMs;
              }
            }
          }
          return { met: allMet, waitMs: allMet ? 0 : earliest };
        }
        return isRuleMet(states[rule.entity], rule, nowMs);
      } catch (e) {
        return { met: false, waitMs: 0 };
      }
    },
  };

  /* ================================================================
   * Tweak: disable a chip from its "..." menu
   * ================================================================
   * Adds "Disable chip" to the menu behind a chip's "..." button in
   * dashboard edit mode. A disabled chip is hidden on the dashboard
   * itself (as if its badge were deleted) and ignores taps, holds and
   * hover, while its dashboard config (YAML) is left alone. Edit mode
   * still shows it greyed out, and the same entry ("Enable chip") can
   * bring it back.
   *
   * The menu belongs to Home Assistant's hui-badge-edit-mode and its
   * items sit in that element's shadow root. The entry is added on the
   * capture-phase click on the "..." trigger, just before HA opens the
   * menu, and re-added every time the menu opens.
   *
   * Disabled chips are remembered per dashboard view by the chip's own
   * config, so a reload, a reshuffle, or a changing state keeps the
   * state on the right chip. Chips without one fall back to their label
   * or the elements they render.
   * ================================================================ */
  const ChipDisableMenuTweak = {
    id: 'chip-disable-menu',
    name: 'Chips: disable from the ... menu',
    newIn: '1.23.0',
    description:
      "Adds Disable chip to a chip's ... menu. It hides the chip and stops it responding; its code stays.",
    defaultEnabled: true,

    _configKey: 'chip-disable-menu.map',
    _itemAttr: 'data-ha-tweaks-chip-disable',
    _disabledAttr: 'data-ha-tweaks-chip-disabled',
    _onClick: null,
    _onMutate: null,
    _observer: null,
    _debounceTimer: null,
    _retryTimer: null,
    _retryDelays: [250, 750, 1500, 3000, 6000],
    _styles: null,
    _observedRoots: null,

    init: function () {
      const self = this;
      try {
        this._styles = new WeakMap();
      } catch (e) {
        this._styles = null;
      }
      this._observedRoots = [];
      this._onClick = function (ev) {
        try {
          self._handleClick(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'chip disable menu failed', e);
        }
      };
      window.addEventListener('click', this._onClick, { capture: true });

      // Chips are rebuilt on dashboard edits and navigation, so saved
      // states are re-applied after DOM changes, like the chip tweak.
      this._onMutate = function () {
        try {
          if (self._debounceTimer) clearTimeout(self._debounceTimer);
        } catch (e) {
          // ignore
        }
        self._debounceTimer = setTimeout(function () {
          self._debounceTimer = null;
          try {
            self.applyAll();
          } catch (e) {
            // never break the frontend for a chip scan
          }
        }, 150);
      };
      try {
        this._observer = new MutationObserver(this._onMutate);
        this._observer.observe(document, { childList: true, subtree: true });
      } catch (e) {
        this._observer = null;
      }
      this.applyAll();
      this._scheduleRetries();
    },

    destroy: function () {
      if (this._onClick) {
        window.removeEventListener('click', this._onClick, { capture: true });
        this._onClick = null;
      }
      if (this._observer) {
        try {
          this._observer.disconnect();
        } catch (e) {
          // ignore
        }
        this._observer = null;
      }
      if (this._debounceTimer) {
        clearTimeout(this._debounceTimer);
        this._debounceTimer = null;
      }
      this._onMutate = null;
      this._cancelRetries();
      this._removeItems();
      this._restoreAll();
      this._observedRoots = null;
    },

    onNavigate: function () {
      this.applyAll();
      this._scheduleRetries();
    },

    // Chips are rendered after the first scan on a page load, and their
    // shadow root changes are invisible to the document observer. A short
    // burst of retries applies the saved states as soon as they show up.
    _scheduleRetries: function () {
      const self = this;
      this._cancelRetries();
      let step = 0;
      const tick = function () {
        self._retryTimer = null;
        try {
          self.applyAll();
        } catch (e) {
          // ignore
        }
        step++;
        if (step < self._retryDelays.length) {
          self._retryTimer = setTimeout(tick, self._retryDelays[step]);
        }
      };
      this._retryTimer = setTimeout(tick, this._retryDelays[0]);
    },

    _cancelRetries: function () {
      if (this._retryTimer) {
        clearTimeout(this._retryTimer);
        this._retryTimer = null;
      }
    },

    _viewKey: function () {
      try {
        const path = String(window.location.pathname || '/');
        return path.replace(/\/+$/, '') || '/';
      } catch (e) {
        return '/';
      }
    },

    _readMap: function () {
      try {
        const cfg = loadConfig();
        const map = cfg ? cfg[this._configKey] : null;
        if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
        return map;
      } catch (e) {
        return {};
      }
    },

    _entries: function () {
      const out = [];
      try {
        const raw = this._readMap()[this._viewKey()];
        if (!Array.isArray(raw)) return out;
        for (let i = 0; i < raw.length; i++) {
          const v = raw[i];
          if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
          const n = Number(v.i);
          out.push({
            i: isFinite(n) && n >= 0 ? n : -1,
            k: typeof v.k === 'string' ? v.k : '',
          });
        }
      } catch (e) {
        // ignore
      }
      return out;
    },

    // What a chip is remembered by, most stable first: the chip's own
    // YAML config (it does not change when the state does), the label
    // Home Assistant gives it, the elements inside it, and finally the
    // text it rendered before 1.24.2. Every saved form still matches, so
    // older entries keep working until the chip is toggled again.
    _badgeKeys: function (badge) {
      const keys = [];
      const add = function (key) {
        if (key && keys.indexOf(key) < 0) keys.push(key);
      };
      const configured = this._configKeyOf(badge);
      if (configured) add('c:' + configured);
      try {
        const labelled = querySelectorAllDeep('[aria-label]', badge);
        for (let i = 0; i < labelled.length; i++) {
          const el = labelled[i];
          const label = el && el.getAttribute ? el.getAttribute('aria-label') : '';
          if (label && label.trim()) {
            add('a:' + label.trim());
            break;
          }
        }
      } catch (e) {
        // ignore
      }
      try {
        const names = [];
        const all = querySelectorAllDeep('*', badge);
        for (let i = 0; i < all.length; i++) {
          names.push(String(all[i].tagName || '').toLowerCase());
        }
        const joined = names.join('>').slice(0, 200);
        add(joined ? 'n:' + joined : '');
      } catch (e) {
        // ignore
      }
      try {
        let text = '';
        const collect = function (root) {
          let kids = [];
          try {
            kids = root.querySelectorAll ? root.querySelectorAll('*') : [];
          } catch (e) {
            kids = [];
          }
          for (let i = 0; i < kids.length; i++) {
            if (kids[i].shadowRoot) collect(kids[i].shadowRoot);
          }
          try {
            if (root.textContent) text += ' ' + root.textContent;
          } catch (e) {
            // ignore
          }
        };
        collect(badge);
        text = text.replace(/\s+/g, ' ').trim().slice(0, 80);
        add(text ? 't:' + text : '');
      } catch (e) {
        // ignore
      }
      return keys;
    },

    _badgeKey: function (badge) {
      const keys = this._badgeKeys(badge);
      return keys.length ? keys[0] : '';
    },

    // The chip's own config (set on it or on an element inside it), as a
    // string, or '' when none is found.
    _configKeyOf: function (badge) {
      try {
        const nodes = [badge].concat(querySelectorAllDeep('*', badge));
        for (let i = 0; i < nodes.length; i++) {
          const cfg = nodes[i] ? nodes[i]._config : null;
          if (cfg && typeof cfg === 'object') return JSON.stringify(cfg);
        }
      } catch (e) {
        // ignore
      }
      return '';
    },

    // Which chips on screen are off: saved chips are matched by key
    // first, and by position only when the key has no match.
    _disabledFlags: function (list) {
      const flags = [];
      for (let i = 0; i < list.length; i++) flags.push(false);
      const entries = this._entries();
      if (!entries.length) return flags;
      const keys = [];
      for (let i = 0; i < list.length; i++) keys.push(this._badgeKeys(list[i]));
      const used = [];
      for (let i = 0; i < list.length; i++) used.push(false);
      for (let e = 0; e < entries.length; e++) {
        const entry = entries[e];
        let match = -1;
        if (entry.k) {
          for (let i = 0; i < keys.length; i++) {
            if (!used[i] && keys[i].indexOf(entry.k) >= 0) {
              match = i;
              break;
            }
          }
        }
        if (
          match < 0 &&
          !entry.k &&
          entry.i >= 0 &&
          entry.i < list.length &&
          !used[entry.i]
        ) {
          match = entry.i;
        }
        if (match >= 0) {
          flags[match] = true;
          used[match] = true;
        }
      }
      return flags;
    },

    _setDisabledEntry: function (badge, off) {
      try {
        const list = this._visibleBadges();
        const index = list.indexOf(badge);
        if (index < 0) return;
        const keys = this._badgeKeys(badge);
        const key = keys[0] || '';
        const map = this._readMap();
        const view = this._viewKey();
        // Keyed entries belong to their chip, so only that chip's keys are
        // dropped. Position is used only for entries saved without a key.
        const entries = this._entries().filter(function (entry) {
          if (entry.k && keys.indexOf(entry.k) >= 0) return false;
          return entry.k ? true : entry.i !== index;
        });
        if (off) entries.push({ i: index, k: key });
        entries.sort(function (a, b) {
          return a.i - b.i;
        });
        if (entries.length) map[view] = entries;
        else delete map[view];
        const cfg = loadConfig();
        cfg[this._configKey] = map;
        saveConfig(cfg);
      } catch (e) {
        console.warn(LOG_TAG, 'chip disable save failed', e);
      }
    },

    // The chips of the view on screen, in the order they show.
    _visibleBadges: function () {
      try {
        const found = querySelectorAllDeep('hui-badge');
        for (let i = 0; i < found.length; i++) {
          const el = found[i];
          const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!rect || (rect.width <= 0 && rect.height <= 0)) continue;
          const container = el.closest ? el.closest('.badges') : null;
          if (!container) continue;
          // Home Assistant rebuilds the row inside hui-view-badges' shadow
          // root, where the document observer cannot see it. Watch that
          // root too so leaving edit mode (Done) re-applies right away.
          this._watchRoot(
            container.getRootNode ? container.getRootNode() : null
          );
          const all = Array.prototype.slice.call(
            container.querySelectorAll('hui-badge')
          );
          return all.filter(function (badge) {
            const r = badge.getBoundingClientRect
              ? badge.getBoundingClientRect()
              : null;
            return !!r && (r.width > 0 || r.height > 0);
          });
        }
      } catch (e) {
        // ignore
      }
      return [];
    },

    _watchRoot: function (root) {
      if (!root || !this._observer || root.nodeType !== 11) return;
      try {
        if (!this._observedRoots) this._observedRoots = [];
        if (this._observedRoots.indexOf(root) >= 0) return;
        this._observedRoots.push(root);
        this._observer.observe(root, { childList: true, subtree: true });
      } catch (e) {
        // ignore
      }
    },

    _handleClick: function (ev) {
      if (!ev || !ev.composedPath) return;
      const path = ev.composedPath();
      if (!path || !path.length) return;
      let dd = null;
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object' || !el.tagName) continue;
        if (String(el.tagName).toUpperCase() === 'HA-DROPDOWN') {
          dd = el;
          break;
        }
      }
      if (!dd) return;
      let overlay = null;
      try {
        overlay = dd.closest('.badge-overlay');
      } catch (e) {
        overlay = null;
      }
      if (!overlay) return;
      const wrapper = overlay.getRootNode ? overlay.getRootNode().host : null;
      if (
        !wrapper ||
        String(wrapper.tagName || '').toUpperCase() !== 'HUI-BADGE-EDIT-MODE'
      ) {
        return;
      }
      const badge = wrapper.querySelector('hui-badge') || wrapper.firstElementChild;
      if (!badge) return;
      this._ensureItem(dd, badge);
    },

    _ensureItem: function (dd, badge) {
      let item = null;
      try {
        item = dd.querySelector('[' + this._itemAttr + ']');
      } catch (e) {
        item = null;
      }
      const list = this._visibleBadges();
      const index = list.indexOf(badge);
      const off = index >= 0 && this._disabledFlags(list)[index];
      if (!item) {
        item = document.createElement('ha-dropdown-item');
        item.setAttribute(this._itemAttr, '1');
        item.setAttribute('value', 'ha-tweaks-chip-disable');
        item.setAttribute('variant', 'default');
        item.setAttribute('size', 'm');
        item.setAttribute('role', 'menuitem');
        item.setAttribute('tabindex', '-1');
        const icon = document.createElement('ha-icon');
        icon.setAttribute('slot', 'icon');
        icon.style.cssText = '--mdc-icon-size:24px;color:inherit;';
        const label = document.createElement('span');
        label.setAttribute('data-ha-tweaks-chip-disable-label', '1');
        item.appendChild(icon);
        item.appendChild(label);
        const self = this;
        item.addEventListener('click', function (ev) {
          try {
            ev.preventDefault();
            ev.stopPropagation();
          } catch (e) {
            // ignore
          }
          try {
            self._toggle(badge);
          } catch (e) {
            console.warn(LOG_TAG, 'chip disable toggle failed', e);
          }
          try {
            dd.open = false;
            dd.removeAttribute('open');
          } catch (e) {
            // ignore
          }
        });
        let anchor = null;
        try {
          const kids = Array.prototype.slice.call(dd.children);
          for (let i = 0; i < kids.length; i++) {
            const tag = String(kids[i].tagName || '').toUpperCase();
            if (tag === 'WA-DIVIDER') {
              anchor = kids[i];
              break;
            }
          }
          if (!anchor) {
            for (let i = 0; i < kids.length; i++) {
              if (
                kids[i].getAttribute &&
                kids[i].getAttribute('value') === 'delete'
              ) {
                anchor = kids[i];
                break;
              }
            }
          }
        } catch (e) {
          anchor = null;
        }
        try {
          dd.insertBefore(item, anchor || null);
        } catch (e) {
          return;
        }
      }
      try {
        const label = item.querySelector('[data-ha-tweaks-chip-disable-label]');
        if (label) label.textContent = off ? 'Enable chip' : 'Disable chip';
        const icon = item.querySelector('ha-icon');
        if (icon) icon.setAttribute('icon', off ? 'mdi:eye' : 'mdi:eye-off');
      } catch (e) {
        // ignore
      }
    },

    _toggle: function (badge) {
      const list = this._visibleBadges();
      const index = list.indexOf(badge);
      if (index < 0) return;
      const off = this._disabledFlags(list)[index];
      this._setDisabledEntry(badge, !off);
      this.applyAll();
    },

    applyAll: function () {
      const list = this._visibleBadges();
      if (!list.length) return;
      const flags = this._disabledFlags(list);
      for (let i = 0; i < list.length; i++) {
        this._setDisabled(list[i], flags[i]);
      }
    },

    _setDisabled: function (badge, on) {
      try {
        const target = (badge.closest && badge.closest('hui-badge')) || badge;
        if (!target) return;
        if (on) {
          let prev = null;
          if (this._styles) prev = this._styles.get(target);
          if (!target.hasAttribute(this._disabledAttr) && this._styles) {
            prev = {
              filter: target.style.filter,
              opacity: target.style.opacity,
              pointerEvents: target.style.pointerEvents,
              display: target.style.display,
            };
            this._styles.set(target, prev);
          }
          target.setAttribute(this._disabledAttr, '1');
          target.setAttribute('aria-disabled', 'true');
          target.style.filter = 'grayscale(1)';
          target.style.opacity = '0.4';
          target.style.pointerEvents = 'none';
          // Edit mode keeps the chip in place (greyed) so the menu can
          // bring it back. On the dashboard itself it is gone.
          const editing = !!(
            target.closest && target.closest('hui-badge-edit-mode')
          );
          target.style.display = editing ? (prev ? prev.display : '') : 'none';
          return;
        }
        if (target.hasAttribute(this._disabledAttr)) this._restoreTarget(target);
      } catch (e) {
        // ignore
      }
    },

    _restoreTarget: function (target) {
      try {
        let prev = null;
        if (this._styles) prev = this._styles.get(target);
        target.removeAttribute(this._disabledAttr);
        target.removeAttribute('aria-disabled');
        target.style.filter = prev ? prev.filter : '';
        target.style.opacity = prev ? prev.opacity : '';
        target.style.pointerEvents = prev ? prev.pointerEvents : '';
        target.style.display = prev ? prev.display : '';
        if (this._styles && prev) this._styles.delete(target);
      } catch (e) {
        // ignore
      }
    },

    _restoreAll: function () {
      try {
        const targets = querySelectorAllDeep('[' + this._disabledAttr + ']');
        for (let i = 0; i < targets.length; i++) this._restoreTarget(targets[i]);
      } catch (e) {
        // ignore
      }
    },

    _removeItems: function () {
      try {
        const items = querySelectorAllDeep('[' + this._itemAttr + ']');
        for (let i = 0; i < items.length; i++) {
          if (items[i].parentNode) items[i].parentNode.removeChild(items[i]);
        }
      } catch (e) {
        // ignore
      }
    },
  };

  /* ================================================================
   * Tweak: use the entity name you set on cards
   * - Home Assistant 2026.11 builds card titles from parts: the device
   *   name in front of the entity name. So renaming an entity to
   *   "Desk Speaker" on the device "Extra Speaker" shows
   *   "Extra Speaker Desk Speaker" on its card.
   * - Every card that follows the new naming (built-in tile and media
   *   cards, Mushroom cards) calls hass.formatEntityName for its title,
   *   so that one function is the whole surface to patch. When the card
   *   has no name of its own and the entity has a name you typed, return
   *   that name on its own. Cards with their own name are untouched.
   * - hass is rebuilt as a new object on every state update
   *   ({ ...this.hass, ...obj }), so arming one object does not last.
   *   The home-assistant element's `hass` setter is wrapped once instead,
   *   and arms each new hass object as it arrives. No observers, no DOM
   *   rewriting, and nothing runs per render beyond two lookups.
   * ================================================================ */
  const CARD_ENTITY_NAME_ID = 'entity-name-on-cards';

  // The name to show instead of HA's composed one, or null to let HA
  // handle it. Only entities that already have a name the user typed.
  function preferredEntityName(hass, stateObj, name) {
    try {
      // A card with a name of its own (typed, or picked parts) keeps it.
      if (name !== undefined && name !== null) return null;
      const entityId = stateObj && (stateObj.entity_id || stateObj.entityId);
      if (!entityId) return null;
      const entities = hass && hass.entities;
      const entry = entities && entities[entityId];
      if (!entry) return null;
      const custom = typeof entry.name === 'string' ? entry.name.trim() : '';
      return custom || null;
    } catch (e) {
      return null;
    }
  }

  const CardEntityNameTweak = {
    id: CARD_ENTITY_NAME_ID,
    name: 'Card names: use the name you set',
    newIn: '1.22.0',
    description:
      'Shows the name you typed, without the device name in front of it.',
    defaultEnabled: true,

    _el: null,
    _proto: null,
    _descriptor: null,
    _origGet: null,
    _origSet: null,
    _timer: null,

    init: function () {
      this._patchElement();
      this._armCurrent();
      const self = this;
      try {
        this._timer = setInterval(function () {
          try {
            self._patchElement();
            self._armCurrent();
          } catch (e) {
            // ignore
          }
        }, 2000);
      } catch (e) {
        this._timer = null;
      }
    },

    destroy: function () {
      try {
        if (this._timer) clearInterval(this._timer);
      } catch (e) {
        // ignore
      }
      this._timer = null;
      try {
        if (this._proto && this._origGet && this._origSet) {
          Object.defineProperty(this._proto, 'hass', {
            configurable: true,
            enumerable: this._descriptor ? this._descriptor.enumerable : true,
            get: this._origGet,
            set: this._origSet,
          });
        }
      } catch (e) {
        // ignore
      }
      this._el = null;
      this._proto = null;
      this._descriptor = null;
      this._origGet = null;
      this._origSet = null;
      // Put the normal function back on the live hass object.
      try {
        const hass = getHass();
        const fn = hass && hass.formatEntityName;
        if (fn && fn.__haTweaksCardName) hass.formatEntityName = fn.__haTweaksCardNameRaw;
      } catch (e) {
        // ignore
      }
    },

    // Wrap the element's `hass` setter so every hass object HA builds is
    // armed before any card sees it. The accessor lives on a superclass
    // prototype (Lit's @property), so walk up until it is found.
    _patchElement: function () {
      const el = getHomeAssistant();
      if (!el) return;
      if (el === this._el && this._proto) return;
      let proto = Object.getPrototypeOf(el);
      let descriptor = null;
      while (proto) {
        descriptor = Object.getOwnPropertyDescriptor(proto, 'hass');
        if (descriptor) break;
        proto = Object.getPrototypeOf(proto);
      }
      if (
        !descriptor ||
        typeof descriptor.get !== 'function' ||
        typeof descriptor.set !== 'function'
      ) {
        return;
      }
      const self = this;
      const origGet = descriptor.get;
      const origSet = descriptor.set;
      try {
        Object.defineProperty(proto, 'hass', {
          configurable: true,
          enumerable: descriptor.enumerable,
          get: function () {
            return origGet.call(this);
          },
          set: function (value) {
            // Only the root element creates hass objects; leave any other
            // element's hass alone.
            const isRoot = this && this.tagName === 'HOME-ASSISTANT';
            origSet.call(this, isRoot ? self._arm(value) : value);
          },
        });
      } catch (e) {
        return;
      }
      this._el = el;
      this._proto = proto;
      this._descriptor = descriptor;
      this._origGet = origGet;
      this._origSet = origSet;
    },

    _armCurrent: function () {
      this._arm(getHass());
    },

    _arm: function (hass) {
      try {
        if (!hass || typeof hass !== 'object') return hass;
        const fn = hass.formatEntityName;
        if (typeof fn !== 'function') return hass;
        const ours = !!fn.__haTweaksCardName;
        // Already armed for this exact object: nothing to do. That keeps the
        // 2s safety tick from churning the function every time.
        if (ours && fn.__haTweaksCardNameHass === hass) return hass;
        // Spread carried the previous wrapper into the new hass object;
        // rebuild around the real function so it reads the new registries.
        const raw = ours ? fn.__haTweaksCardNameRaw : fn;
        hass.formatEntityName = this._wrap(raw, hass);
      } catch (e) {
        // never break hass
      }
      return hass;
    },

    _wrap: function (raw, hass) {
      function wrapped(stateObj, name, options) {
        try {
          const short = preferredEntityName(hass, stateObj, name);
          if (short) return short;
        } catch (e) {
          // fall through to Home Assistant
        }
        return raw.apply(this, arguments);
      }
      wrapped.__haTweaksCardName = true;
      wrapped.__haTweaksCardNameRaw = raw;
      wrapped.__haTweaksCardNameHass = hass;
      return wrapped;
    },
  };

  /* ================================================================
   * Tweak 7: Drag sidebar items to reorder them
   * - Delegated pointer handlers only: no observers, no timers, no work
   *   unless a pointer is actually down on a sidebar panel item.
   * - Persists through HA's own sidebar user data (frontend/set_user_data,
   *   key "sidebar"), the same store Edit sidebar writes. So the order
   *   syncs per user across devices and both UIs stay consistent.
   * - Lit owns the list, so the drag never moves real nodes: the rows
   *   between the old and the new slot slide by one pitch to open a gap,
   *   a lifted copy follows the pointer, and HA re-renders from the new
   *   order once it is saved (no snap-back, no broken click handlers).
   * - The lifted row is drawn from measured geometry and the icon's
   *   already-rendered path. Cloning Home Assistant's row element drops
   *   the icon, because the icon is bound as a JS property.
   * ================================================================ */
  const SIDEBAR_ITEM_PREFIX = 'sidebar-panel-';
  const SIDEBAR_HOLD_MS = 320;
  const SIDEBAR_MOUSE_THRESHOLD_PX = 5;
  const SIDEBAR_TOUCH_CANCEL_PX = 10;
  const SIDEBAR_AUTOSCROLL_EDGE_PX = 48;
  const SIDEBAR_AUTOSCROLL_MIN_PX = 4;
  const SIDEBAR_AUTOSCROLL_MAX_PX = 24;
  const SIDEBAR_SHIFT_MS = 170;
  const SIDEBAR_RETURN_MS = 140;
  const SIDEBAR_SETTLE_MS = 700;
  const SIDEBAR_SVG_NS = 'http://www.w3.org/2000/svg';

  const SidebarDragTweak = {
    id: 'sidebar-drag',
    name: 'Drag to reorder sidebar',
    description: 'Hold and drag sidebar items to reorder them.',
    defaultEnabled: true,

    _onPointerDown: null,
    _onPointerMove: null,
    _onPointerUp: null,
    _onClickCapture: null,
    _onTouchMove: null,
    _onKeyDown: null,
    _onDragStart: null,
    _drag: null,
    _pendingDrop: null,
    _holdTimer: null,
    _scrollFrame: null,
    _swallowClickUntil: 0,
    _prevUserSelect: '',

    init: function () {
      const self = this;
      this._onPointerDown = function (ev) {
        try {
          self._handlePointerDown(ev);
        } catch (e) {
          console.warn(LOG_TAG, 'sidebar-drag pointerdown failed', e);
        }
      };
      this._onPointerMove = function (ev) {
        try {
          self._handlePointerMove(ev);
        } catch (e) {
          // ignore
        }
      };
      this._onPointerUp = function (ev) {
        try {
          self._handlePointerUp(ev);
        } catch (e) {
          self._cancelDrag();
        }
      };
      this._onClickCapture = function (ev) {
        try {
          if (Date.now() < self._swallowClickUntil) {
            if (ev.cancelable) ev.preventDefault();
            if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
          }
        } catch (e) {
          // ignore
        }
      };
      // Non-passive: once a drag is active we must stop the list from scrolling.
      this._onTouchMove = function (ev) {
        try {
          if (self._drag && self._drag.active && ev.cancelable) ev.preventDefault();
        } catch (e) {
          // ignore
        }
      };
      this._onKeyDown = function (ev) {
        try {
          if (ev && ev.key === 'Escape' && self._drag) {
            // Escape belongs to the drag: keep it from also leaving
            // dashboard edit mode behind it.
            if (ev.cancelable) ev.preventDefault();
            self._cancelDrag();
          }
        } catch (e) {
          // ignore
        }
      };
      // Sidebar items are links, so a normal drag starts Chrome's native
      // link drag. That fires pointerup and kills our pointer-driven drag,
      // which is the whole feature. Cancel it while a press is in progress.
      this._onDragStart = function (ev) {
        try {
          if (!self._drag) return;
          if (ev && ev.cancelable) ev.preventDefault();
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('dragstart', this._onDragStart, {
        capture: true,
      });
      window.addEventListener('pointerdown', this._onPointerDown, {
        capture: true,
        passive: true,
      });
      window.addEventListener('pointermove', this._onPointerMove, {
        capture: true,
        passive: true,
      });
      window.addEventListener('pointerup', this._onPointerUp, {
        capture: true,
        passive: true,
      });
      window.addEventListener('pointercancel', this._onPointerUp, {
        capture: true,
        passive: true,
      });
      window.addEventListener('click', this._onClickCapture, { capture: true });
      window.addEventListener('touchmove', this._onTouchMove, {
        capture: true,
        passive: false,
      });
      window.addEventListener('keydown', this._onKeyDown, { capture: true });
    },

    destroy: function () {
      if (this._onDragStart) {
        window.removeEventListener('dragstart', this._onDragStart, { capture: true });
        this._onDragStart = null;
      }
      if (this._onPointerDown) {
        window.removeEventListener('pointerdown', this._onPointerDown, { capture: true });
        this._onPointerDown = null;
      }
      if (this._onPointerMove) {
        window.removeEventListener('pointermove', this._onPointerMove, { capture: true });
        this._onPointerMove = null;
      }
      if (this._onPointerUp) {
        window.removeEventListener('pointerup', this._onPointerUp, { capture: true });
        window.removeEventListener('pointercancel', this._onPointerUp, { capture: true });
        this._onPointerUp = null;
      }
      if (this._onClickCapture) {
        window.removeEventListener('click', this._onClickCapture, { capture: true });
        this._onClickCapture = null;
      }
      if (this._onTouchMove) {
        window.removeEventListener('touchmove', this._onTouchMove, { capture: true });
        this._onTouchMove = null;
      }
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, { capture: true });
        this._onKeyDown = null;
      }
      this._flushPendingDrop();
      this._cancelDrag();
    },

    onNavigate: function () {
      // A route change can re-render the sidebar; drop any stale drag state.
      this._cancelDrag();
    },

    /* ---------- discovery ---------- */

    _sidebar: function () {
      try {
        return querySelectorDeep('ha-sidebar');
      } catch (e) {
        return null;
      }
    },

    _root: function () {
      const sidebar = this._sidebar();
      try {
        return (sidebar && (sidebar.shadowRoot || sidebar)) || null;
      } catch (e) {
        return sidebar || null;
      }
    },

    _list: function () {
      const root = this._root();
      if (!root || typeof root.querySelector !== 'function') return null;
      try {
        return (
          root.querySelector('ha-list-nav.before-spacer') ||
          root.querySelector('.before-spacer') ||
          null
        );
      } catch (e) {
        return null;
      }
    },

    _items: function () {
      const out = [];
      const list = this._list();
      if (!list || typeof list.querySelectorAll !== 'function') return out;
      try {
        const nodes = list.querySelectorAll(
          'ha-list-item-button[id^="' + SIDEBAR_ITEM_PREFIX + '"],a[id^="' + SIDEBAR_ITEM_PREFIX + '"]'
        );
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i] && nodes[i].parentNode) out.push(nodes[i]);
        }
      } catch (e) {
        // ignore
      }
      return out;
    },

    _itemFromPath: function (path) {
      if (!path || !path.length) return null;
      for (let i = 0; i < path.length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object' || el.nodeType !== 1) continue;
        let tag = '';
        try {
          tag = ((el.tagName || '') + '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (tag !== 'HA-LIST-ITEM-BUTTON' && tag !== 'A') continue;
        const id = (el.id || '') + '';
        if (id.indexOf(SIDEBAR_ITEM_PREFIX) !== 0) continue;
        // Only the main (scrollable) nav is reorderable; the fixed block
        // (Settings / notifications / profile) is intentionally not.
        try {
          if (typeof el.closest === 'function' && !el.closest('.before-spacer')) {
            continue;
          }
        } catch (e) {
          // keep it
        }
        return el;
      }
      return null;
    },

    _urlPath: function (el) {
      try {
        return ((el && el.id) || '').slice(SIDEBAR_ITEM_PREFIX.length);
      } catch (e) {
        return '';
      }
    },

    /* ---------- gesture ---------- */

    _handlePointerDown: function (ev) {
      if (!ev || ev.isPrimary === false) return;
      if (this._drag) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      const item = this._itemFromPath(path);
      if (!item) return;
      if (this._items().length < 2) return;
      const self = this;
      this._drag = {
        item: item,
        pointerId: ev.pointerId,
        pointerType: ev.pointerType || 'mouse',
        startX: typeof ev.clientX === 'number' ? ev.clientX : 0,
        startY: typeof ev.clientY === 'number' ? ev.clientY : 0,
        lastX: 0,
        lastY: 0,
        active: false,
        rows: null,
        dragIndex: -1,
        slotPx: 0,
        scrollTop: 0,
        dropIndex: 0,
        ghost: null,
        ghostX: 0,
        ghostY: 0,
        grabOffsetX: 0,
        grabOffsetY: 0,
        originRect: null,
        scrollDir: 0,
        scrollStrength: 0,
        reconcileFrame: null,
        ghostTimer: null,
      };
      // Touch has no hover cue, so a short hold lifts the item before dragging.
      // Mouse/pen lift as soon as the pointer actually moves.
      if (this._drag.pointerType === 'touch') {
        this._holdTimer = setTimeout(function () {
          self._holdTimer = null;
          try {
            if (self._drag && !self._drag.active) self._beginDrag(self._drag.startX, self._drag.startY);
          } catch (e) {
            self._cancelDrag();
          }
        }, SIDEBAR_HOLD_MS);
      }
    },

    _handlePointerMove: function (ev) {
      const drag = this._drag;
      if (!drag) return;
      if (drag.pointerId !== undefined && ev.pointerId !== drag.pointerId) return;
      const x = typeof ev.clientX === 'number' ? ev.clientX : 0;
      const y = typeof ev.clientY === 'number' ? ev.clientY : 0;
      if (!drag.active) {
        const dx = x - drag.startX;
        const dy = y - drag.startY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (drag.pointerType === 'touch') {
          // Moving before the hold fires means the user is scrolling.
          if (dist > SIDEBAR_TOUCH_CANCEL_PX) this._cancelDrag();
          return;
        }
        if (dist > SIDEBAR_MOUSE_THRESHOLD_PX) this._beginDrag(x, y);
        return;
      }
      this._moveDrag(x, y);
    },

    _handlePointerUp: function () {
      if (!this._drag) return;
      if (this._drag.active) this._finishDrag();
      else this._cancelDrag();
    },

    _beginDrag: function (x, y) {
      const drag = this._drag;
      if (!drag) return;
      const item = drag.item;
      this._clearHoldTimer();
      // A previous drop may still be holding inline styles until Home
      // Assistant re-renders. Clear them before measuring, or this drag
      // starts from a slot that is still visually shifted.
      this._flushPendingDrop();
      let rect = null;
      try {
        rect = item.getBoundingClientRect();
      } catch (e) {
        rect = null;
      }
      if (!rect || !rect.height || !item.isConnected) {
        this._cancelDrag();
        return;
      }

      const measured = this._measureRows(item);
      if (!measured) {
        this._cancelDrag();
        return;
      }
      drag.rows = measured.rows;
      drag.dragIndex = measured.dragIndex;
      drag.slotPx = measured.slotPx;
      drag.scrollTop = measured.scrollTop;
      drag.originRect = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
      drag.grabOffsetX = Math.max(0, Math.min(rect.width, x - rect.left));
      drag.grabOffsetY = Math.max(0, Math.min(rect.height, y - rect.top));

      const ghost = this._buildGhost(item, rect);
      if (!ghost) {
        this._cancelDrag();
        return;
      }
      drag.ghost = ghost;
      drag.ghostX = rect.left;
      drag.ghostY = rect.top;

      drag.active = true;
      drag.dropIndex = drag.dragIndex;
      drag.lastX = x;
      drag.lastY = y;

      // Hide the row itself so the gap preview has empty space to open into.
      try {
        item.style.opacity = '0';
      } catch (e) {
        // ignore
      }
      const transition = this._rowTransition();
      for (let i = 0; i < drag.rows.length; i++) {
        try {
          drag.rows[i].el.style.transition = transition;
        } catch (e) {
          // ignore
        }
      }
      this._setPointerStyle(true);
      if (drag.pointerType === 'touch') this._haptic(10);
      // Any click that lands at the end of the drag is the drag, not a nav.
      this._swallowClickUntil = Date.now() + 600;
      this._moveDrag(x, y);
    },

    // Geometry is captured once, in viewport space. Rows are never measured
    // again mid-drag: the gap transforms above would corrupt their rects, and
    // a cached snapshot keeps hit-testing stable while the list scrolls.
    _measureRows: function (item) {
      const list = this._list();
      if (!list) return null;
      const items = this._items();
      const rows = [];
      let dragIndex = -1;
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        let rect = null;
        try {
          rect = el.getBoundingClientRect();
        } catch (e) {
          rect = null;
        }
        if (!rect || !rect.height) continue;
        if (el === item) dragIndex = rows.length;
        rows.push({
          el: el,
          path: this._urlPath(el),
          top: rect.top,
          height: rect.height,
          shift: 0,
        });
      }
      if (dragIndex < 0 || rows.length < 2) return null;

      // Sidebar rows sit 40px tall with a 4px bottom margin, so the step
      // between rows is their pitch, not their height.
      const gaps = [];
      for (let i = 1; i < rows.length; i++) {
        const gap = rows[i].top - rows[i - 1].top;
        if (gap > 0) gaps.push(gap);
      }
      gaps.sort(function (a, b) {
        return a - b;
      });
      let slotPx = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
      if (!(slotPx > 8)) slotPx = rows[dragIndex].height + 4;
      return {
        rows: rows,
        dragIndex: dragIndex,
        slotPx: slotPx,
        scrollTop: typeof list.scrollTop === 'number' ? list.scrollTop : 0,
      };
    },

    /* ---------- lifted row ---------- */

    // Home Assistant binds the row icon as a JS property (.icon / .path), so a
    // cloneNode copy renders an empty icon. The icon is already painted, so
    // read the path it uses and draw that; the clone is only the fallback.
    _iconNode: function (iconEl, size) {
      let tag = '';
      try {
        tag = ((iconEl.tagName || '') + '').toUpperCase();
      } catch (e) {
        tag = '';
      }
      try {
        let svg = null;
        if (tag === 'HA-ICON') {
          const scope = iconEl.shadowRoot || iconEl;
          svg = scope && typeof scope.querySelector === 'function'
            ? scope.querySelector('ha-svg-icon')
            : null;
        } else if (tag === 'HA-SVG-ICON') {
          svg = iconEl;
        }
        const path = svg ? svg.path : null;
        if (path) {
          const node = document.createElementNS(SIDEBAR_SVG_NS, 'svg');
          node.setAttribute('viewBox', svg.viewBox || '0 0 24 24');
          node.setAttribute('width', size);
          node.setAttribute('height', size);
          node.style.display = 'block';
          const shape = document.createElementNS(SIDEBAR_SVG_NS, 'path');
          shape.setAttribute('d', path);
          shape.setAttribute('fill', 'currentColor');
          node.appendChild(shape);
          if (svg.secondaryPath) {
            const secondary = document.createElementNS(SIDEBAR_SVG_NS, 'path');
            secondary.setAttribute('d', svg.secondaryPath);
            secondary.setAttribute('fill', 'currentColor');
            secondary.setAttribute('opacity', '0.5');
            node.appendChild(secondary);
          }
          return node;
        }
      } catch (e) {
        // fall through to the clone
      }

      let clone = null;
      try {
        clone = iconEl.cloneNode(true);
      } catch (e) {
        clone = null;
      }
      if (!clone) return null;
      try {
        if (tag === 'HA-ICON') {
          if ('icon' in clone) clone.icon = iconEl.icon;
          if ('iconPath' in clone && iconEl.iconPath) clone.iconPath = iconEl.iconPath;
        } else if (tag === 'HA-SVG-ICON') {
          if ('path' in clone) clone.path = iconEl.path;
          if ('viewBox' in clone) clone.viewBox = iconEl.viewBox;
          if ('secondaryPath' in clone) clone.secondaryPath = iconEl.secondaryPath;
        }
        clone.style.width = size + 'px';
        clone.style.height = size + 'px';
        clone.style.setProperty('--mdc-icon-size', size + 'px');
        clone.style.color = 'inherit';
        clone.removeAttribute('slot');
      } catch (e) {
        // ignore
      }
      return clone;
    },

    _buildGhost: function (item, rect) {
      let ghost = null;
      try {
        ghost = document.createElement('div');
      } catch (e) {
        return null;
      }
      ghost.setAttribute('data-ha-tweaks', 'sidebar-drag-ghost');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.cssText = [
        'position:fixed',
        'left:0',
        'top:0',
        'width:' + rect.width + 'px',
        'height:' + rect.height + 'px',
        'box-sizing:border-box',
        'margin:0',
        'padding:0',
        'border:0',
        'border-radius:var(--ha-border-radius-sm,8px)',
        'background-color:' + this._surfaceColor(),
        'box-shadow:0 8px 20px rgba(0,0,0,0.28),0 2px 6px rgba(0,0,0,0.18)',
        'pointer-events:none',
        'overflow:hidden',
        'z-index:2147483000',
        'will-change:transform',
        'transform:translate3d(' + rect.left + 'px,' + rect.top + 'px,0)',
      ].join(';');

      const iconEl = item.querySelector('[slot="start"]');
      let iconRect = null;
      if (iconEl) {
        try {
          iconRect = iconEl.getBoundingClientRect();
        } catch (e) {
          iconRect = null;
        }
      }
      if (iconRect && iconRect.width > 1) {
        const holder = document.createElement('span');
        holder.style.cssText = [
          'position:absolute',
          'left:' + (iconRect.left - rect.left) + 'px',
          'top:' + (iconRect.top - rect.top) + 'px',
          'width:' + iconRect.width + 'px',
          'height:' + iconRect.height + 'px',
          'display:flex',
          'align-items:center',
          'justify-content:center',
          'color:' + this._computed(iconEl, 'color'),
          'pointer-events:none',
        ].join(';');
        const iconNode = this._iconNode(iconEl, Math.round(iconRect.width));
        if (iconNode) holder.appendChild(iconNode);
        ghost.appendChild(holder);
      }

      const textEl =
        item.querySelector('.item-text') || item.querySelector('[slot="headline"]');
      let textRect = null;
      if (textEl) {
        try {
          textRect = textEl.getBoundingClientRect();
        } catch (e) {
          textRect = null;
        }
      }
      // The sidebar hides labels in the collapsed rail; the ghost must not
      // invent one the real row does not show.
      const textVisible =
        textRect &&
        textRect.width > 4 &&
        parseFloat(this._computed(textEl, 'opacity') || '1') > 0.05;
      if (textVisible) {
        const label = document.createElement('span');
        const textLeft = textRect.left - rect.left;
        const textRight = Math.max(
          6,
          rect.left + rect.width - (textRect.left + textRect.width)
        );
        label.style.cssText = [
          'position:absolute',
          'left:' + textLeft + 'px',
          'right:' + textRight + 'px',
          'top:0',
          'bottom:0',
          'display:flex',
          'align-items:center',
          'margin:0',
          'overflow:hidden',
          'white-space:nowrap',
          'text-overflow:ellipsis',
          'color:' + this._computed(textEl, 'color'),
          'font-family:' + this._computed(textEl, 'fontFamily'),
          'font-size:' + this._computed(textEl, 'fontSize'),
          'font-weight:' + this._computed(textEl, 'fontWeight'),
          'letter-spacing:' + this._computed(textEl, 'letterSpacing'),
          'line-height:' + this._computed(textEl, 'lineHeight'),
        ].join(';');
        label.textContent = (textEl.textContent || '').trim();
        ghost.appendChild(label);
      }

      try {
        document.body.appendChild(ghost);
      } catch (e) {
        return null;
      }
      return ghost;
    },

    // Step out from the sidebar until a real painted background is found, so
    // the lifted row matches the theme instead of a hardcoded dark colour.
    _surfaceColor: function () {
      let el = this._sidebar();
      for (let i = 0; el && i < 8; i++) {
        const color = this._computed(el, 'backgroundColor');
        if (this._isPainted(color)) return color;
        let parent = el.parentElement;
        if (!parent && typeof el.getRootNode === 'function') {
          const rootNode = el.getRootNode();
          parent = rootNode && rootNode.host ? rootNode.host : null;
        }
        el = parent;
      }
      const fallback = this._resolveColor('var(--card-background-color, #1c1c1c)');
      return this._isPainted(fallback) ? fallback : '#1c1c1c';
    },

    _isPainted: function (color) {
      if (!color) return false;
      const value = String(color).replace(/\s+/g, '');
      if (!value || value === 'transparent') return false;
      if (value.indexOf('rgba(') === 0 && /,0\)$/.test(value)) return false;
      return true;
    },

    _computed: function (el, prop) {
      try {
        if (!el || !window.getComputedStyle) return '';
        return window.getComputedStyle(el)[prop] || '';
      } catch (e) {
        return '';
      }
    },

    _resolveColor: function (value) {
      let probe = null;
      try {
        probe = document.createElement('span');
        probe.style.cssText =
          'position:absolute;left:-10000px;top:0;visibility:hidden;color:' + value;
        document.body.appendChild(probe);
        return window.getComputedStyle(probe).color || '';
      } catch (e) {
        return '';
      } finally {
        try {
          if (probe && probe.parentNode) probe.parentNode.removeChild(probe);
        } catch (e) {
          // ignore
        }
      }
    },

    /* ---------- movement ---------- */

    _moveDrag: function (x, y) {
      const drag = this._drag;
      if (!drag || !drag.active) return;
      drag.lastX = x;
      drag.lastY = y;
      this._syncVisuals(drag);
      this._autoScroll(y);
    },

    _syncVisuals: function (drag) {
      if (!drag || !drag.active) return;
      if (drag.ghost) {
        const left = this._clampGhostX(drag.lastX || 0, drag);
        const top = (drag.lastY || 0) - drag.grabOffsetY;
        drag.ghostX = left;
        drag.ghostY = top;
        try {
          drag.ghost.style.transform =
            'translate3d(' + left + 'px,' + top + 'px,0)';
        } catch (e) {
          // ignore
        }
      }
      const next = this._insertionIndex(drag.lastY || 0);
      if (next !== drag.dropIndex) {
        drag.dropIndex = next;
        this._applyGap(next);
      }
    },

    _clampGhostX: function (x, drag) {
      let left = x - drag.grabOffsetX;
      try {
        const sidebar = this._sidebar();
        if (sidebar) {
          const rect = sidebar.getBoundingClientRect();
          const min = rect.left - 4;
          const max = rect.right - drag.originRect.width + 4;
          if (left < min) left = min;
          if (left > max) left = max;
        }
      } catch (e) {
        // ignore
      }
      return left;
    },

    // Index in the list WITHOUT the dragged row, i.e. where it would be
    // inserted right now.
    _insertionIndex: function (y) {
      const drag = this._drag;
      if (!drag || !drag.rows) return 0;
      const delta = this._scrollDelta(drag);
      let index = 0;
      for (let i = 0; i < drag.rows.length; i++) {
        if (i === drag.dragIndex) continue;
        const row = drag.rows[i];
        const top = row.top - delta;
        if (y < top + row.height / 2) return index;
        index++;
      }
      return index;
    },

    _scrollDelta: function (drag) {
      const list = this._list();
      if (!list || !drag) return 0;
      const now = typeof list.scrollTop === 'number' ? list.scrollTop : 0;
      const then = typeof drag.scrollTop === 'number' ? drag.scrollTop : 0;
      return now - then;
    },

    // The rows between the old and the new slot slide by one pitch, which
    // opens a real hole where the item will land.
    _applyGap: function (dropIndex) {
      const drag = this._drag;
      if (!drag || !drag.rows) return;
      const from = drag.dragIndex;
      const slot = drag.slotPx;
      for (let i = 0; i < drag.rows.length; i++) {
        const row = drag.rows[i];
        let shift = 0;
        if (i < from) shift = i < dropIndex ? 0 : slot;
        else if (i > from) shift = i - 1 < dropIndex ? -slot : 0;
        if (row.shift === shift) continue;
        row.shift = shift;
        try {
          row.el.style.transform = shift
            ? 'translate3d(0,' + shift + 'px,0)'
            : '';
        } catch (e) {
          // ignore
        }
      }
    },

    _autoScroll: function (y) {
      const drag = this._drag;
      if (!drag || !drag.active) return;
      const list = this._list();
      if (!list) return;
      let rect = null;
      try {
        rect = list.getBoundingClientRect();
      } catch (e) {
        return;
      }
      let dir = 0;
      let strength = 0;
      if (rect.height > 0 && list.scrollHeight > list.clientHeight + 4) {
        const edge = SIDEBAR_AUTOSCROLL_EDGE_PX;
        if (y < rect.top + edge) {
          dir = -1;
          strength = (rect.top + edge - y) / edge;
        } else if (y > rect.bottom - edge) {
          dir = 1;
          strength = (y - (rect.bottom - edge)) / edge;
        }
      }
      if (!dir) {
        drag.scrollDir = 0;
        this._stopAutoScroll();
        return;
      }
      drag.scrollDir = dir;
      drag.scrollStrength = Math.max(0, Math.min(1, strength));
      if (this._scrollFrame !== null) return;
      const self = this;
      const step = function () {
        self._scrollFrame = null;
        const active = self._drag;
        if (!active || !active.active || !active.scrollDir) return;
        const el = self._list();
        if (!el) return;
        const amount =
          SIDEBAR_AUTOSCROLL_MIN_PX +
          Math.round(
            active.scrollStrength *
              (SIDEBAR_AUTOSCROLL_MAX_PX - SIDEBAR_AUTOSCROLL_MIN_PX)
          );
        const before = el.scrollTop;
        el.scrollTop = before + active.scrollDir * amount;
        if (el.scrollTop !== before) self._syncVisuals(active);
        self._scrollFrame = requestAnimationFrame(step);
      };
      this._scrollFrame = requestAnimationFrame(step);
    },

    _stopAutoScroll: function () {
      if (this._scrollFrame !== null) {
        try {
          cancelAnimationFrame(this._scrollFrame);
        } catch (e) {
          // ignore
        }
        this._scrollFrame = null;
      }
    },

    /* ---------- drop ---------- */

    _finishDrag: function () {
      const drag = this._drag;
      if (!drag) return;
      if (!drag.active || !drag.rows) {
        this._cancelDrag();
        return;
      }
      this._stopAutoScroll();
      this._clearHoldTimer();
      this._setPointerStyle(false);

      const rows = drag.rows;
      const from = drag.dragIndex;
      const to = Math.max(0, Math.min(rows.length - 1, drag.dropIndex));
      let draggedPath = '';
      const order = [];
      for (let i = 0; i < rows.length; i++) {
        if (i === from) {
          draggedPath = rows[i].path;
          continue;
        }
        if (rows[i].path) order.push(rows[i].path);
      }
      // From here on the drag is no longer cancellable.
      this._drag = null;
      if (!draggedPath || !order.length) {
        this._releaseRows(drag);
        this._returnGhost(drag);
        return;
      }

      const changed = to !== from;
      const at = Math.max(0, Math.min(order.length, to));
      order.splice(at, 0, draggedPath);

      const delta = this._scrollDelta(drag);
      let gapTop = drag.originRect.top;
      if (rows[at]) gapTop = rows[at].top - delta;
      else if (rows.length) gapTop = rows[rows.length - 1].top + drag.slotPx - delta;

      this._settleGhost(drag, drag.originRect.left, gapTop);
      if (!changed) {
        // Nothing to save and no re-render coming: put the rows back now.
        this._cleanupRows(drag);
        return;
      }
      this._saveOrder(order);
      this._pendingDrop = drag;
      this._reconcileAfterDrop(drag, order);
    },

    _settleGhost: function (drag, left, top) {
      const ghost = drag.ghost;
      if (!ghost) return;
      try {
        ghost.style.transition = this._motionOff()
          ? 'opacity 1ms linear'
          : 'transform ' + SIDEBAR_RETURN_MS +
            'ms cubic-bezier(0.2,0.7,0.3,1),opacity ' + SIDEBAR_RETURN_MS +
            'ms linear';
        ghost.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0)';
        ghost.style.opacity = '0';
      } catch (e) {
        // ignore
      }
      const delay = SIDEBAR_RETURN_MS + 60;
      drag.ghostTimer = setTimeout(function () {
        try {
          if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        } catch (e) {
          // ignore
        }
      }, delay);
    },

    // Keep the committed layout on screen until Home Assistant has rendered
    // the saved order, then release the inline styles. Without this the list
    // flashes the old order between the drop and the re-render.
    _reconcileAfterDrop: function (drag, order) {
      const self = this;
      const started = Date.now();
      const finish = function () {
        if (drag.reconcileFrame !== null) {
          try {
            cancelAnimationFrame(drag.reconcileFrame);
          } catch (e) {
            // ignore
          }
          drag.reconcileFrame = null;
        }
        if (self._pendingDrop === drag) self._pendingDrop = null;
        self._cleanupRows(drag);
      };
      const tick = function () {
        drag.reconcileFrame = null;
        const live = [];
        const items = self._items();
        for (let i = 0; i < items.length; i++) {
          const path = self._urlPath(items[i]);
          if (path) live.push(path);
        }
        if (live.join('\u0000') === order.join('\u0000')) {
          finish();
          return;
        }
        if (Date.now() - started > SIDEBAR_SETTLE_MS) {
          finish();
          return;
        }
        drag.reconcileFrame = requestAnimationFrame(tick);
      };
      drag.reconcileFrame = requestAnimationFrame(tick);
    },

    _cleanupRows: function (drag) {
      if (!drag || !drag.rows) return;
      for (let i = 0; i < drag.rows.length; i++) {
        const el = drag.rows[i].el;
        if (!el || !el.style) continue;
        try {
          el.style.transform = '';
          el.style.transition = '';
          el.style.opacity = '';
        } catch (e) {
          // ignore
        }
      }
      // After a re-render Lit may have reused this node for another panel.
      if (drag.item && drag.item.style) {
        try {
          drag.item.style.opacity = '';
          drag.item.style.transform = '';
          drag.item.style.transition = '';
        } catch (e) {
          // ignore
        }
      }
    },

    _flushPendingDrop: function () {
      const drag = this._pendingDrop;
      if (!drag) return;
      this._pendingDrop = null;
      if (drag.reconcileFrame !== null) {
        try {
          cancelAnimationFrame(drag.reconcileFrame);
        } catch (e) {
          // ignore
        }
        drag.reconcileFrame = null;
      }
      this._cleanupRows(drag);
    },

    /* ---------- cancel ---------- */

    _cancelDrag: function () {
      const drag = this._drag;
      this._drag = null;
      this._clearHoldTimer();
      this._stopAutoScroll();
      this._setPointerStyle(false);
      if (!drag) return;
      if (drag.active && drag.rows) {
        this._releaseRows(drag);
      } else {
        this._cleanupRows(drag);
      }
      this._returnGhost(drag);
    },

    _releaseRows: function (drag) {
      if (!drag || !drag.rows) return;
      const motion = !this._motionOff();
      const transition = motion
        ? 'transform ' + SIDEBAR_RETURN_MS + 'ms cubic-bezier(0.2,0.7,0.3,1)'
        : 'none';
      for (let i = 0; i < drag.rows.length; i++) {
        const el = drag.rows[i].el;
        if (!el || !el.style) continue;
        try {
          el.style.transition = transition;
          el.style.transform = '';
          el.style.opacity = '';
        } catch (e) {
          // ignore
        }
      }
      if (drag.item && drag.item.style) {
        try {
          drag.item.style.opacity = '';
        } catch (e) {
          // ignore
        }
      }
      setTimeout(function () {
        for (let i = 0; i < drag.rows.length; i++) {
          const el = drag.rows[i].el;
          if (!el || !el.style) continue;
          try {
            el.style.transition = '';
            el.style.transform = '';
          } catch (e) {
            // ignore
          }
        }
      }, SIDEBAR_RETURN_MS + 80);
    },

    _returnGhost: function (drag) {
      const ghost = drag && drag.ghost;
      if (!ghost) return;
      const rect = drag.originRect;
      try {
        if (rect) {
          ghost.style.transition = this._motionOff()
            ? 'opacity 1ms linear'
            : 'transform ' + SIDEBAR_RETURN_MS +
              'ms cubic-bezier(0.2,0.7,0.3,1),opacity ' + SIDEBAR_RETURN_MS +
              'ms linear';
          ghost.style.transform =
            'translate3d(' + rect.left + 'px,' + rect.top + 'px,0)';
        }
        ghost.style.opacity = '0';
      } catch (e) {
        // ignore
      }
      setTimeout(function () {
        try {
          if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
        } catch (e) {
          // ignore
        }
      }, rect ? SIDEBAR_RETURN_MS + 60 : 0);
    },

    /* ---------- helpers ---------- */

    _clearHoldTimer: function () {
      if (this._holdTimer) {
        try {
          clearTimeout(this._holdTimer);
        } catch (e) {
          // ignore
        }
        this._holdTimer = null;
      }
    },

    _motionOff: function () {
      try {
        return !!(
          window.matchMedia &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
      } catch (e) {
        return false;
      }
    },

    _rowTransition: function () {
      if (this._motionOff()) return 'none';
      return (
        'transform ' +
        SIDEBAR_SHIFT_MS +
        'ms cubic-bezier(0.22,0.61,0.36,1)'
      );
    },

    // Sidebar rows are links, so they carry their own pointer cursor. A class
    // plus one rule is the only way the whole drag reads as "grabbing".
    _setPointerStyle: function (on) {
      try {
        const root = document.documentElement;
        const body = document.body;
        if (on) {
          this._prevUserSelect = (body && body.style.userSelect) || '';
          if (body) body.style.userSelect = 'none';
          if (!document.getElementById('ha-tweaks-drag-cursor')) {
            const style = document.createElement('style');
            style.id = 'ha-tweaks-drag-cursor';
            style.textContent =
              'html.ha-tweaks-dragging,html.ha-tweaks-dragging *{cursor:grabbing !important;}';
            (document.head || root).appendChild(style);
          }
          root.classList.add('ha-tweaks-dragging');
        } else {
          root.classList.remove('ha-tweaks-dragging');
          if (body) body.style.userSelect = this._prevUserSelect || '';
        }
      } catch (e) {
        // ignore
      }
    },

    _haptic: function (ms) {
      try {
        if (navigator && typeof navigator.vibrate === 'function') {
          navigator.vibrate(ms);
        }
      } catch (e) {
        // ignore
      }
    },

    /* ---------- persistence ---------- */

    // Writes the same payload Edit sidebar writes. Panels that are currently
    // hidden or not visible keep their existing slot at the end, so dragging
    // never silently unhides anything.
    _saveOrder: function (visibleOrder) {
      const hass = getHass();
      if (!hass || typeof hass.callWS !== 'function') {
        toast('HA Tweaks: lost connection to Home Assistant');
        return;
      }
      const sidebar = this._sidebar();
      let hidden = [];
      let previous = [];
      try {
        if (sidebar && Array.isArray(sidebar._hiddenPanels)) {
          hidden = sidebar._hiddenPanels.slice();
        } else if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem('sidebarHiddenPanels');
          const parsed = raw ? JSON.parse(raw) : null;
          if (Array.isArray(parsed)) hidden = parsed;
        }
      } catch (e) {
        hidden = [];
      }
      try {
        if (sidebar && Array.isArray(sidebar._panelOrder)) {
          previous = sidebar._panelOrder.slice();
        } else if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem('sidebarPanelOrder');
          const parsed = raw ? JSON.parse(raw) : null;
          if (Array.isArray(parsed)) previous = parsed;
        }
      } catch (e) {
        previous = [];
      }
      const merged = visibleOrder.slice();
      for (let i = 0; i < previous.length; i++) {
        const p = previous[i];
        if (typeof p === 'string' && p && merged.indexOf(p) < 0) merged.push(p);
      }
      hass
        .callWS({
          type: 'frontend/set_user_data',
          key: 'sidebar',
          value: { panelOrder: merged, hiddenPanels: hidden },
        })
        .catch(function (err) {
          console.warn(LOG_TAG, 'sidebar-drag save failed', err);
          toast('Could not save the sidebar order');
        });
    },
  };

  /* ================================================================
   * Settings page: HA quick-bar inspired, pointer/touch-driven.
   * Search field + filter chips + flat rows with icon, headline,
   * supporting text and a trailing switch. Applies immediately.
   * ================================================================ */
  const SETTINGS_ICONS = {
    'automation-context-menu': 'mdi:robot',
    'editor-row-context-menu': 'mdi:form-select',
    'dashboard-empty-menu': 'mdi:view-dashboard',
    'auto-collapse-editor': 'mdi:arrow-collapse-all',
    'scroll-to-actions': 'mdi:arrow-down-bold',
    'editor-version-history': 'mdi:history',
    'inline-title-rename': 'mdi:rename-box',
    'right-click-hold': 'mdi:mouse-right-click',
    'chip-active-for': 'mdi:mushroom',
    'chip-disable-menu': 'mdi:eye-off-outline',
    'entity-name-on-cards': 'mdi:card-text-outline',
    'sidebar-drag': 'mdi:drag',
    'marketplace-sidebar': 'mdi:store',
    'arrow-keys': 'mdi:keyboard-outline',
    'escape-exits-edit-mode': 'mdi:keyboard-esc',
    'copy-entity-id': 'mdi:content-copy',
  };

  const MENU_ITEM_ICONS = {
    edit: 'mdi:pencil',
    delete: 'mdi:delete-outline',
    duplicate: 'mdi:content-duplicate',
    copy: 'mdi:content-copy',
    paste: 'mdi:content-paste',
    cut: 'mdi:content-cut',
    yaml: 'mdi:file-code-outline',
    enabled: 'mdi:toggle-switch-outline',
    run: 'mdi:play',
    'new-automation': 'mdi:robot',
    'new-script': 'mdi:script-text',
  };

  const VC_ADDON_REPO_URL =
    'https://github.com/saihgupr/HomeAssistantVersionControl';

  // "1.22.0" -> 122 (major * 100 + minor). Unreadable values return null so
  // markers fail closed instead of starring everything.
  function versionOrdinal(value) {
    try {
      const match = /^\s*(\d+)\.(\d+)/.exec(String(value || ''));
      if (!match) return null;
      return parseInt(match[1], 10) * 100 + parseInt(match[2], 10);
    } catch (e) {
      return null;
    }
  }

  // "1.22.0" -> "1.22", for the tooltip and screen reader label.
  function versionLabel(value) {
    try {
      const match = /^\s*(\d+)\.(\d+)/.exec(String(value || ''));
      return match ? match[1] + '.' + match[2] : '';
    } catch (e) {
      return '';
    }
  }

  // A marked row stays starred for the release it shipped in and the one
  // after it, so "what's new" covers the last two minor versions and then
  // fades away on its own.
  function isNewInLatest(newIn) {
    try {
      const marker = versionOrdinal(newIn);
      const current = versionOrdinal(HA_TWEAKS_VERSION);
      if (marker === null || current === null) return false;
      const delta = current - marker;
      return delta === 0 || delta === 1;
    } catch (e) {
      return false;
    }
  }

  const SettingsModal = {
    _open: false,
    _dialogEl: null,
    _backdropEl: null,
    _listEl: null,
    _searchEl: null,
    _chipsEl: null,
    _onKeyDown: null,
    _query: '',
    _section: 'all',
    _expanded: {},
    _vcInstalled: null,
    _vcCheckInFlight: false,

    toggle: function () {
      if (this._open) this.close();
      else this.open();
    },

    open: function () {
      if (this._open) return;
      this._open = true;
      this._query = '';
      this._section = 'all';
      this._expanded = {};
      const self = this;

      const backdrop = document.createElement('div');
      backdrop.setAttribute('data-ha-tweaks', 'settings-backdrop');
      backdrop.style.cssText =
        'position:fixed;inset:0;z-index:999998;' +
        'background:transparent;' +
        'backdrop-filter:var(--ha-dialog-scrim-backdrop-filter,brightness(68%));' +
        '-webkit-backdrop-filter:var(--ha-dialog-scrim-backdrop-filter,brightness(68%));' +
        'margin:0;padding:0;border:0;';
      backdrop.addEventListener('click', function () {
        self.close();
      });
      document.body.appendChild(backdrop);
      this._backdropEl = backdrop;

      const dialog = document.createElement('div');
      dialog.setAttribute('data-ha-tweaks', 'settings-dialog');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'ha-tweaks-title');
      // Height follows the filtered content with no floor: a two-card or an
      // empty result closes up to just its rows, and the cap keeps 40px above
      // and below the dialog while the list does any scrolling.
      dialog.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'left:50%',
        'top:max(40px,env(safe-area-inset-top,0px))',
        'transform:translateX(-50%)',
        'width:min(580px,95vw)',
        'height:auto',
        'min-height:0',
        'max-height:calc(100dvh - 80px)',
        'display:flex',
        'flex-direction:column',
        'padding:0',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:0',
        'border-radius:var(--ha-border-radius-3xl,24px)',
        'box-shadow:var(--wa-shadow-l,0 12px 40px rgba(0,0,0,0.35))',
        'font-family:inherit',
        'overflow:hidden',
        'outline:none',
      ].join(';');

      const title = document.createElement('div');
      title.setAttribute('id', 'ha-tweaks-title');
      title.textContent = 'Home Assistant Tweaks v' + HA_TWEAKS_VERSION;
      title.style.cssText =
        'position:absolute;width:1px;height:1px;padding:0;margin:-1px;' +
        'overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;';
      dialog.appendChild(title);

      const searchWrap = document.createElement('div');
      searchWrap.style.cssText =
        'position:relative;display:flex;align-items:center;' +
        'padding:16px 16px 12px 16px;flex:0 0 auto;';
      const searchIcon = document.createElement('ha-icon');
      searchIcon.setAttribute('icon', 'mdi:magnify');
      searchIcon.style.cssText =
        'position:absolute;left:28px;top:24px;--mdc-icon-size:24px;' +
        'color:var(--primary-text-color,#212121);pointer-events:none;';
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('data-ha-tweaks', 'settings-search');
      input.setAttribute('tabindex', '-1');
      input.setAttribute('aria-label', 'Search Home Assistant Tweaks v' + HA_TWEAKS_VERSION);
      input.setAttribute('enterkeyhint', 'search');
      input.placeholder = 'Search Home Assistant Tweaks v' + HA_TWEAKS_VERSION;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.style.cssText = [
        'width:100%',
        'height:40px',
        'padding:0 40px 0 48px',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:var(--ha-border-radius-md,8px)',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'font-family:inherit',
        'font-size:14px',
        'font-weight:400',
        'line-height:20px',
        'text-align:left',
        'outline:none',
      ].join(';');
      function paintSearchBorder() {
        input.style.borderColor = document.activeElement === input
          ? 'var(--primary-color,#03a9f4)'
          : 'var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))';
      }
      input.addEventListener('focus', paintSearchBorder);
      input.addEventListener('blur', paintSearchBorder);
      const clearButton = document.createElement('button');
      clearButton.type = 'button';
      clearButton.setAttribute('data-ha-tweaks', 'settings-search-clear');
      clearButton.setAttribute('tabindex', '-1');
      clearButton.setAttribute('aria-label', 'Clear search');
      clearButton.style.cssText = [
        'position:absolute',
        'right:20px',
        'top:20px',
        'display:none',
        'align-items:center',
        'justify-content:center',
        'width:32px',
        'height:32px',
        'padding:0',
        'border:0',
        'border-radius:var(--ha-border-radius-md,8px)',
        'background:transparent',
        'color:var(--secondary-text-color,#727272)',
        'cursor:pointer',
        'outline:none',
      ].join(';');
      const clearIcon = document.createElement('ha-icon');
      clearIcon.setAttribute('icon', 'mdi:close');
      clearIcon.style.cssText = '--mdc-icon-size:18px;color:inherit;pointer-events:none;';
      clearButton.appendChild(clearIcon);
      function syncClearButton() {
        clearButton.style.display = input.value ? 'flex' : 'none';
      }
      input.addEventListener('input', function (ev) {
        try {
          self._query = String((ev.target && ev.target.value) || '');
          syncClearButton();
          self._renderList();
        } catch (e) {
          // keep typing usable even if rendering fails once
        }
      });
      clearButton.addEventListener('click', function () {
        input.value = '';
        self._query = '';
        syncClearButton();
        self._renderList();
        try {
          input.focus({ preventScroll: true });
        } catch (e) {
          try { input.focus(); } catch (ignore) { /* ignore */ }
        }
      });
      syncClearButton();
      paintSearchBorder();
      searchWrap.appendChild(searchIcon);
      searchWrap.appendChild(input);
      searchWrap.appendChild(clearButton);
      dialog.appendChild(searchWrap);
      this._searchEl = input;

      const chips = document.createElement('div');
      chips.setAttribute('data-ha-tweaks', 'settings-chips');
      chips.setAttribute('tabindex', '-1');
      chips.style.cssText = [
        'display:flex',
        'align-items:center',
        'flex-wrap:nowrap',
        'gap:8px',
        'padding:0 16px 12px 16px',
        'overflow-x:auto',
        'overflow-y:hidden',
        'flex:0 0 auto',
      ].join(';');
      [
        { id: 'all', label: 'All' },
        { id: 'tweak', label: 'Tweaks' },
        { id: 'new', label: 'New' },
        { id: 'on', label: 'On' },
        { id: 'off', label: 'Off' },
      ].forEach(function (def) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.setAttribute('tabindex', '-1');
        chip.setAttribute('data-ha-tweaks-section', def.id);
        chip.setAttribute('aria-pressed', def.id === self._section ? 'true' : 'false');
        chip.style.cssText = [
          'flex:0 0 auto',
          'display:inline-flex',
          'align-items:center',
          'justify-content:center',
          'gap:8px',
          'height:32px',
          'padding:0 12px',
          'border:1px solid var(--outline-color,rgba(225,225,225,0.12))',
          'border-radius:var(--ha-border-radius-md,8px)',
          'background:transparent',
          'color:var(--primary-color,#03a9f4)',
          'font-family:inherit',
          'font-size:14px',
          'font-weight:500',
          'line-height:20px',
          'cursor:pointer',
          'outline:none',
          'white-space:nowrap',
        ].join(';');
        const check = document.createElement('ha-icon');
        check.setAttribute('icon', 'mdi:check');
        check.style.cssText =
          '--mdc-icon-size:18px;color:inherit;display:none;flex:0 0 auto;';
        const label = document.createElement('span');
        label.textContent = def.label;
        chip.appendChild(check);
        chip.appendChild(label);
        chip.addEventListener('click', function () {
          self._section = def.id;
          self._render();
        });
        chip._haTweaksCheck = check;
        chips.appendChild(chip);
      });
      dialog.appendChild(chips);
      this._chipsEl = chips;

      const list = document.createElement('div');
      list.setAttribute('data-ha-tweaks', 'settings-list');
      list.setAttribute('tabindex', '-1');
      list.style.cssText = [
        'flex:1 1 auto',
        'min-height:0',
        'overflow-y:auto',
        'overflow-x:hidden',
        'padding:0',
        'border-top:1px solid transparent',
      ].join(';');
      list.addEventListener('scroll', function () {
        list.style.borderTop = list.scrollTop > 0
          ? '1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))'
          : '1px solid transparent';
      }, { passive: true });
      dialog.appendChild(list);
      this._listEl = list;

      const footer = document.createElement('div');
      footer.setAttribute('data-ha-tweaks', 'settings-footer-links');
      footer.style.cssText = [
        'display:flex',
        'justify-content:flex-end',
        'align-items:center',
        'gap:16px',
        'padding:12px 16px 16px 16px',
      ].join(';');
      const makeFooterLink = function (href, label, iconName) {
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = label;
        link.setAttribute('data-ha-tweaks', 'settings-footer-link');
        link.style.cssText = [
          'display:inline-flex',
          'align-items:center',
          'gap:6px',
          'color:var(--secondary-text-color,#727272)',
          'font-size:12px',
          'line-height:1',
          'text-decoration:none',
          'transition:color 120ms ease',
        ].join(';');
        const icon = document.createElement('ha-icon');
        icon.setAttribute('icon', iconName);
        icon.style.cssText = '--mdc-icon-size:16px;color:inherit;flex:0 0 auto;';
        const text = document.createElement('span');
        text.textContent = label;
        link.appendChild(icon);
        link.appendChild(text);
        link.addEventListener('mouseenter', function () {
          link.style.color = 'var(--primary-text-color,#212121)';
          link.style.textDecoration = 'underline';
        });
        link.addEventListener('mouseleave', function () {
          link.style.color = 'var(--secondary-text-color,#727272)';
          link.style.textDecoration = 'none';
        });
        return link;
      };
      footer.appendChild(
        makeFooterLink(
          'https://github.com/saihgupr/HomeAssistantTweaks',
          'GitHub',
          'mdi:github'
        )
      );
      footer.appendChild(
        makeFooterLink('https://ko-fi.com/saihgupr', 'Donate', 'mdi:heart-outline')
      );
      this._footerEl = footer;

      document.body.appendChild(dialog);
      this._dialogEl = dialog;

      this._onKeyDown = function (ev) {
        try {
          if (ev && ev.key === 'Escape') {
            // Escape belongs to the panel: keep it from also leaving
            // dashboard edit mode behind it.
            if (ev.cancelable) ev.preventDefault();
            self.close();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('keydown', this._onKeyDown, { capture: true });

      this._render();
      this._checkVcAvailability();
    },

    _makeItemEntry: function (tweak, item) {
      return {
        key: 'item:' + tweak.id + '.' + item.id,
        type: 'item',
        group: 'item',
        id: tweak.id + '.' + item.id,
        title: item.label,
        subtitle: 'Menu item in ' + tweak.name,
        parentTitle: tweak.name,
        icon: MENU_ITEM_ICONS[item.id] || SETTINGS_ICONS[tweak.id] || 'mdi:circle-medium',
        enabled: isItemEnabled(tweak.id, item.id),
        newIn: item.newIn || null,
        isNew: isNewInLatest(item.newIn),
        tweak: tweak,
        item: item,
      };
    },

    _getGroups: function () {
      return TweakRegistry.tweaks.map((tweak) => {
        const parent = {
          key: 'tweak:' + tweak.id,
          type: 'tweak',
          group: 'tweak',
          id: tweak.id,
          title: tweak.name,
          subtitle: tweak.description || 'Tweak',
          parentTitle: tweak.name,
          icon: SETTINGS_ICONS[tweak.id] || 'mdi:tune',
          enabled: !!TweakRegistry.enabled[tweak.id],
          newIn: tweak.newIn || null,
          isNew: isNewInLatest(tweak.newIn),
          tweak: tweak,
          item: null,
        };
        const children = (tweak.menuItems || []).map((item) =>
          this._makeItemEntry(tweak, item)
        );
        return { parent, children };
      });
    },

    _terms: function () {
      return String(this._query || '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    },

    _matchesEntry: function (entry, terms) {
      if (!terms.length) return true;
      const haystack = [
        entry.title,
        entry.subtitle,
        entry.id,
        entry.parentTitle,
        entry.type,
        entry.group,
      ].join(' ').toLowerCase();
      return terms.every(function (term) {
        return haystack.indexOf(term) !== -1;
      });
    },

    _filteredGroups: function () {
      const section = this._section;
      const terms = this._terms();
      const matches = (entry) => this._matchesEntry(entry, terms);
      return this._getGroups()
        .map((group) => {
          const parent = group.parent;
          const parentMatches = matches(parent);
          const children = group.children;

          if (section === 'tweak') {
            // Every tweak is listed, and the sub-items stay attached so the
            // group can be opened from here too. They start folded, like the
            // All view, so this reads as "tweaks only".
            return parentMatches ? { parent, children } : null;
          }

          // New: only starred rows. A new parent stands on its own; an older
          // parent appears only as the heading for its new sub-items.
          if (section === 'new') {
            if (parent.isNew) {
              return parentMatches ? { parent, children: [] } : null;
            }
            const newChildren = children.filter(
              (child) => child.isNew && matches(child)
            );
            return newChildren.length ? { parent, children: newChildren } : null;
          }

          if (section === 'on' || section === 'off') {
            const wantOn = section === 'on';
            // A parent that is off is listed on its own; its sub-items have
            // no effect until the parent is back on.
            if (!parent.enabled) {
              return !wantOn && parentMatches
                ? { parent, children: [] }
                : null;
            }
            // An on parent is only listed as the heading for the sub-items
            // on the side being filtered when it is off itself.
            if (!wantOn) {
              const offChildren = children.filter(
                (child) => !child.enabled && matches(child)
              );
              return offChildren.length
                ? { parent, children: offChildren }
                : null;
            }
            if (!parentMatches) {
              const onChildren = children.filter(
                (child) => child.enabled && matches(child)
              );
              return onChildren.length
                ? { parent, children: onChildren }
                : null;
            }
            return {
              parent,
              children: children.filter(
                (child) => child.enabled && matches(child)
              ),
            };
          }

          if (!parent.enabled) {
            // Parent off: the whole nested group is collapsed, even for search.
            return parentMatches ? { parent, children: [] } : null;
          }

          if (parentMatches) {
            return { parent, children };
          }

          const matchingChildren = children.filter(matches);
          return matchingChildren.length ? { parent, children: matchingChildren } : null;
        })
        .filter(Boolean);
    },

    _render: function () {
      this._renderChips();
      this._renderList();
    },

    // Parent rows with child toggles start collapsed. A search always shows
    // the rows that matched, so groups open while a query is typed.
    _isGroupExpanded: function (entry, childCount) {
      if (!childCount) return false;
      if (this._terms().length) return true;
      return !!this._expanded[entry.id];
    },

    _renderChips: function () {
      const chips = this._chipsEl;
      if (!chips) return;
      const selected = this._section;
      chips.querySelectorAll('[data-ha-tweaks-section]').forEach((chip) => {
        const isSelected = chip.getAttribute('data-ha-tweaks-section') === selected;
        chip.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        chip.style.background = isSelected
          ? 'var(--ha-color-fill-primary-normal-hover,#004156)'
          : 'transparent';
        chip.style.borderColor = isSelected
          ? 'transparent'
          : 'var(--outline-color,rgba(225,225,225,0.12))';
        chip.style.paddingInlineStart = isSelected ? '8px' : '12px';
        chip.style.color = isSelected
          ? 'var(--white-color,#ffffff)'
          : 'var(--primary-color,#03a9f4)';
        chip.style.fontWeight = '500';
        if (chip._haTweaksCheck) {
          chip._haTweaksCheck.style.display = isSelected ? 'block' : 'none';
        }
      });
    },

    _renderList: function () {
      const list = this._listEl;
      if (!list) return;
      const self = this;
      while (list.firstChild) {
        try {
          list.removeChild(list.firstChild);
        } catch (e) {
          break;
        }
      }
      const groups = this._filteredGroups();
      if (!groups.length) {
        list.appendChild(this._makeEmptyState());
        if (this._footerEl) list.appendChild(this._footerEl);
        return;
      }
      // One rounded card per group. The inset and gap let the list
      // background show between cards instead of one continuous slab.
      const cards = document.createElement('div');
      cards.setAttribute('data-ha-tweaks-cards', '');
      cards.style.cssText = [
        'display:flex',
        'flex-direction:column',
        'gap:8px',
        'padding:0 10px 10px 10px',
        'box-sizing:border-box',
      ].join(';');
      groups.forEach(function (group) {
        const parent = group.parent;
        // Every section uses one expansion model: a group with child rows
        // shows an arrow and starts folded, and the same folded state is
        // shared across All, Tweaks, New, On and Off.
        const hasKids = group.children.length > 0;
        const expanded = self._isGroupExpanded(parent, group.children.length);
        parent.hasChildren = hasKids;
        parent.expanded = expanded;
        const card = document.createElement('div');
        card.setAttribute('data-ha-tweaks-card', parent.id);
        // Light: lighten(max) picks the near-white app background over the
        // mid-grey fill. Dark: the same blend picks the existing #282828
        // fill over the darker #111 background, so dark is unchanged.
        card.style.cssText = [
          'background:linear-gradient(var(--primary-background-color,var(--ha-color-fill-neutral-quiet-resting,#fafafa)),var(--primary-background-color,var(--ha-color-fill-neutral-quiet-resting,#fafafa))),var(--ha-color-fill-neutral-normal-resting,var(--secondary-background-color,#f5f5f5))',
          'background-blend-mode:lighten',
          'border-radius:var(--ha-border-radius-lg,14px)',
          'overflow:hidden',
          'box-sizing:border-box',
          'width:100%',
        ].join(';');
        card.appendChild(self._makeRow(parent));
        if (expanded && group.children.length) {
          const children = document.createElement('div');
          children.setAttribute('data-ha-tweaks-children', group.parent.id);
          children.style.cssText = 'padding:0';
          // Soft inset rule instead of a border on the card: it starts under
          // the parent title and stops at the switch column.
          const divider = document.createElement('div');
          divider.style.cssText = [
            'height:1px',
            'margin:0 14px 0 48px',
            'background:var(--ha-color-border-neutral-quiet,var(--divider-color,rgba(225,225,225,0.12)))',
            'opacity:0.6',
          ].join(';');
          children.appendChild(divider);
          group.children.forEach(function (child) {
            children.appendChild(self._makeRow(child));
          });
          card.appendChild(children);
        }
        cards.appendChild(card);
      });
      list.appendChild(cards);
      if (self._footerEl) list.appendChild(self._footerEl);
    },

    _checkVcAvailability: function () {
      const self = this;
      if (self._vcCheckInFlight) return;
      let hass = null;
      try {
        hass = getHass();
      } catch (e) {
        hass = null;
      }
      if (!hass || typeof hass.callWS !== 'function') return;
      self._vcCheckInFlight = true;
      let probe = null;
      try {
        probe = VcClient.discoverSlug();
      } catch (e) {
        probe = Promise.resolve(null);
      }
      Promise.resolve(probe)
        .then(function (slug) {
          self._vcCheckInFlight = false;
          self._vcInstalled = !!slug;
          if (self._open) self._renderList();
        })
        .catch(function () {
          self._vcCheckInFlight = false;
          self._vcInstalled = false;
          if (self._open) self._renderList();
        });
    },

    _showVcNote: function (entry) {
      if (VcClient.directUrl()) return false;
      return (
        this._vcInstalled === false &&
        entry &&
        entry.group === 'tweak' &&
        entry.id === 'editor-version-history'
      );
    },

    _makeVcNote: function () {
      const wrap = document.createElement('div');
      wrap.setAttribute('data-ha-tweaks', 'settings-vc-required');
      wrap.style.cssText =
        'margin-top:2px;font-size:12px;line-height:1.35;' +
        'color:var(--secondary-text-color,#727272);';
      const link = document.createElement('a');
      link.href = VC_ADDON_REPO_URL;
      link.textContent = 'Home Assistant Version Control';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.cssText =
        'color:inherit;font-weight:700;text-decoration:underline;';
      link.addEventListener('click', function (ev) {
        ev.stopPropagation();
      });
      wrap.appendChild(document.createTextNode('Requires '));
      wrap.appendChild(link);
      wrap.appendChild(document.createTextNode(' to work.'));
      return wrap;
    },

    // Docker installs reach Version Control directly instead of through
    // Supervisor ingress. That is the minority case, so the description keeps
    // a small "Docker users" link and the URL field only appears when it is
    // asked for. Enter or leaving the field saves.
    _makeVcUrlField: function (supporting) {
      const self = this;
      const wrap = document.createElement('div');
      wrap.setAttribute('data-ha-tweaks', 'settings-vc-url');
      wrap.style.cssText = 'display:none;margin-top:6px;';

      const line = document.createElement('div');
      line.style.cssText = 'display:flex;align-items:center;gap:6px;';

      const input = document.createElement('input');
      input.type = 'url';
      input.value = VcClient.directUrl();
      input.placeholder = 'http://192.168.1.5:8099';
      input.setAttribute('aria-label', 'Version Control URL');
      input.style.cssText = [
        'flex:1 1 auto',
        'min-width:0',
        'max-width:280px',
        'height:30px',
        'padding:0 8px',
        'box-sizing:border-box',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:6px',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'font-family:inherit',
        'font-size:12px',
        'outline:none',
      ].join(';');

      const status = document.createElement('span');
      status.setAttribute('aria-live', 'polite');
      status.style.cssText =
        'flex:0 0 auto;font-size:11px;' +
        'color:var(--secondary-text-color,#727272);';

      const hint = document.createElement('div');
      hint.style.cssText =
        'margin-top:4px;font-size:11px;line-height:1.35;' +
        'color:var(--secondary-text-color,#727272);';
      hint.textContent =
        'Add this origin to HAVC_ALLOWED_ORIGINS; use HTTPS if HA does.';

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.setAttribute('data-ha-tweaks', 'settings-vc-docker-toggle');
      toggle.textContent = 'Docker users';
      toggle.style.cssText = [
        'display:inline-flex',
        'align-items:center',
        'gap:1px',
        'margin:0 0 0 4px',
        'padding:0',
        'border:0',
        'background:none',
        'color:var(--primary-color,#03a9f4)',
        'font-family:inherit',
        'font-size:12px',
        'line-height:16px',
        'font-weight:500',
        'vertical-align:baseline',
        'cursor:pointer',
        'outline:none',
      ].join(';');

      const chevron = document.createElement('ha-icon');
      chevron.setAttribute('icon', 'mdi:chevron-down');
      chevron.setAttribute('aria-hidden', 'true');
      // The glyph reads low inside its inline box, so nudge it up to sit
      // level with the label.
      chevron.style.cssText =
        'position:relative;top:-2px;' +
        '--mdc-icon-size:14px;width:14px;height:14px;' +
        'transition:transform 120ms ease-in-out;';
      toggle.appendChild(chevron);

      let statusTimer = null;
      function flashSaved() {
        status.textContent = 'Saved';
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = setTimeout(function () {
          status.textContent = '';
        }, 1500);
      }

      function commit() {
        const typed = input.value.trim();
        if (typed === VcClient.directUrl()) return;
        VcClient.setDirectUrl(typed);
        input.value = VcClient.directUrl();
        flashSaved();
      }

      function setOpen(open, focus) {
        self._vcDockerOpen = !!open;
        wrap.style.display = open ? 'block' : 'none';
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.title = open ? 'Hide Docker settings' : 'Set a Docker URL';
        chevron.style.transform = open ? 'rotate(180deg)' : '';
        // Flipped, the same nudge reads too high, so it drops back to the
        // text line while the field is open.
        chevron.style.top = open ? '0px' : '-2px';
        if (open && focus) {
          try {
            input.focus();
          } catch (e) {
            // focus is a nicety, not a requirement
          }
        }
      }

      toggle.addEventListener('click', function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
        setOpen(wrap.style.display === 'none', true);
      });
      toggle.addEventListener('mousedown', function (ev) {
        ev.stopPropagation();
      });

      input.addEventListener('keydown', function (ev) {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit();
        }
      });
      input.addEventListener('blur', commit);

      line.appendChild(input);
      line.appendChild(status);
      wrap.appendChild(line);
      wrap.appendChild(hint);
      wrap.addEventListener('click', function (ev) {
        ev.stopPropagation();
      });
      wrap.addEventListener('mousedown', function (ev) {
        ev.stopPropagation();
      });

      if (supporting) {
        // The link finishes the description sentence and has to wrap with it,
        // so this row gives up the two-line clamp.
        supporting.style.display = 'block';
        supporting.style.overflow = 'visible';
        supporting.style.webkitLineClamp = 'unset';
        supporting.appendChild(document.createTextNode(' '));
        supporting.appendChild(toggle);
      }

      setOpen(!!input.value || !!self._vcDockerOpen, false);
      return wrap;
    },

    _makeEmptyState: function () {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;align-items:center;gap:16px;width:100%;' +
        'box-sizing:border-box;' +
        'padding:20px;color:var(--secondary-text-color,#727272);';
      const icon = document.createElement('ha-icon');
      icon.setAttribute('icon', 'mdi:magnify');
      icon.style.cssText = '--mdc-icon-size:24px;color:inherit;flex:0 0 auto;';
      const text = document.createElement('div');
      text.style.cssText = 'min-width:0;';
      const headline = document.createElement('div');
      headline.textContent = 'Nothing found';
      headline.style.cssText =
        'font-size:14px;font-weight:400;color:var(--primary-text-color,#212121);';
      const supporting = document.createElement('div');
      supporting.textContent = 'Try a different search or filter.';
      supporting.style.cssText = 'margin-top:2px;font-size:12px;color:inherit;';
      text.appendChild(headline);
      text.appendChild(supporting);
      row.appendChild(icon);
      row.appendChild(text);
      return row;
    },

    _makeRow: function (entry) {
      const self = this;
      const enabled = !!entry.enabled;
      const isChild = entry.group === 'item';
      const row = document.createElement('div');
      const setAttr = row.setAttribute.bind(row);
      setAttr('data-ha-tweaks-setting-row', entry.key);
      setAttr('data-ha-tweaks-group', entry.group);
      if (isChild && entry.tweak) {
        setAttr('data-ha-tweaks-parent', entry.tweak.id);
      }
      // The row itself no longer toggles anything: the switch below owns the
      // role, the keyboard handling and the click, so a stray tap on the
      // title or description does nothing.
      // Rows sit inside a rounded card and size to their own content. The
      // icon, title, star, chevron and switch all ride the 18px title line,
      // so every switch lines up across cards whatever the description does.
      row.style.cssText = [
        'display:flex',
        'align-items:flex-start',
        'gap:10px',
        'width:100%',
        'box-sizing:border-box',
        isChild ? 'padding:12px 14px 12px 48px' : 'padding:12px 14px',
        'border:0',
        'background:transparent',
        'color:var(--primary-text-color,#212121)',
        'text-align:left',
        'font-family:inherit',
        'outline:none',
        'transition:background-color 120ms ease-in-out',
      ].join(';');
      row.addEventListener('mousedown', function (ev) {
        // Keep the quick-bar search field focused, like HA's virtual list.
        let target = ev && ev.target;
        try {
          if (target && typeof target.closest === 'function') {
            // The switch, links and the URL field keep their own focus behaviour.
            if (
              target.closest('a, input, button, textarea, select') ||
              target.closest('[role="switch"]')
            ) {
              return;
            }
          }
        } catch (e) {
          // fall through
        }
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
      });
      // No row-level hover fill either: nothing happens when the row is
      // clicked, so it should not look like a button.

      // The icon box is one title line tall, so the icon centres on the
      // title instead of on the whole two-line text block.
      const iconBox = document.createElement('div');
      iconBox.style.cssText =
        'flex:0 0 auto;display:flex;align-items:center;justify-content:center;' +
        'width:24px;height:18px;';
      const icon = document.createElement('ha-icon');
      icon.setAttribute('icon', entry.icon);
      icon.style.cssText =
        'flex:0 0 auto;--mdc-icon-size:' + (isChild ? 20 : 24) + 'px;' +
        'color:var(--secondary-text-color,#727272);';
      iconBox.appendChild(icon);
      row.appendChild(iconBox);

      const text = document.createElement('div');
      text.style.cssText = 'flex:1 1 auto;min-width:0;';
      const heading = document.createElement('div');
      heading.style.cssText =
        'display:flex;align-items:center;gap:6px;min-width:0;';
      const headline = document.createElement('div');
      headline.textContent = entry.title;
      // Medium weight makes the title the scan anchor; the description below
      // stays regular and quiet so long rows read as one line plus a note.
      headline.style.cssText =
        'flex:0 1 auto;min-width:0;font-size:14px;font-weight:500;line-height:18px;' +
        'color:var(--primary-text-color,#212121);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      heading.appendChild(headline);
      if (entry.isNew) {
        const star = document.createElement('ha-icon');
        star.setAttribute('icon', 'mdi:star');
        star.setAttribute('role', 'img');
        star.setAttribute('aria-label', 'New in ' + versionLabel(entry.newIn));
        star.title = 'New in ' + versionLabel(entry.newIn);
        // Sits after the title, so a starred row never shifts the title
        // column, and rides the title line with the small upward nudge the
        // glyph needs to read level with the text.
        star.style.cssText =
          'flex:0 0 auto;display:flex;align-items:center;justify-content:center;' +
          'position:relative;top:-1px;' +
          '--mdc-icon-size:14px;width:14px;height:14px;color:var(--warning-color,#ffb300);';
        heading.appendChild(star);
      }
      if (entry.group === 'tweak' && entry.hasChildren) {
        // An 18px flex block owns the control and the click; the icon is
        // centred inside it, not laid out inline with the title.
        const chevronBox = document.createElement('div');
        chevronBox.setAttribute('role', 'button');
        chevronBox.setAttribute('tabindex', '0');
        chevronBox.setAttribute('aria-expanded', entry.expanded ? 'true' : 'false');
        chevronBox.setAttribute(
          'aria-label',
          (entry.expanded ? 'Collapse ' : 'Expand ') + entry.title
        );
        chevronBox.setAttribute('data-ha-tweaks-chevron', entry.id);
        chevronBox.style.cssText =
          'flex:0 0 auto;display:flex;align-items:center;justify-content:center;' +
          'box-sizing:border-box;width:18px;height:18px;' +
          'color:var(--secondary-text-color,#727272);cursor:pointer;';
        chevronBox.title = (entry.expanded ? 'Collapse ' : 'Expand ') + entry.title;
        const chevron = document.createElement('ha-icon');
        chevron.setAttribute('icon', entry.expanded ? 'mdi:chevron-down' : 'mdi:chevron-right');
        // The chevron glyph reads low inside its box even when the boxes are
        // centred, so nudge the glyph itself up a couple of pixels.
        chevron.style.cssText =
          'flex:0 0 auto;pointer-events:none;position:relative;top:-2px;' +
          '--mdc-icon-size:16px;width:16px;height:16px;';
        chevronBox.appendChild(chevron);
        chevronBox.addEventListener('click', function (ev) {
          if (ev) {
            ev.stopPropagation();
            ev.preventDefault();
          }
          self._expanded[entry.id] = !entry.expanded;
          self._renderList();
        });
        chevronBox.addEventListener('keydown', function (ev) {
          if (!ev || (ev.key !== 'Enter' && ev.key !== ' ')) return;
          ev.preventDefault();
          chevronBox.click();
        });
        heading.appendChild(chevronBox);
      }
      text.appendChild(heading);

      const supporting = document.createElement('div');
      supporting.textContent = entry.subtitle;
      supporting.style.cssText = [
        'margin-top:2px',
        'font-size:12px',
        'line-height:16px',
        'color:var(--secondary-text-color,#727272)',
        'display:-webkit-box',
        '-webkit-line-clamp:2',
        '-webkit-box-orient:vertical',
        'overflow:hidden',
      ].join(';');
      text.appendChild(supporting);
      if (self._showVcNote(entry)) {
        text.appendChild(self._makeVcNote());
      }
      if (entry.group === 'tweak' && entry.id === 'editor-version-history') {
        text.appendChild(self._makeVcUrlField(supporting));
      }
      row.appendChild(text);

      // The switch box is one title line tall and is the only part of the
      // row that toggles. The 20px switch overflows it by a pixel top and
      // bottom, which centres it on the title line on every row, whatever
      // the description does. The padding plus matching negative margin
      // enlarges the hit area without moving the switch by so much as a
      // pixel.
      const controls = document.createElement('div');
      controls.setAttribute('role', 'switch');
      controls.setAttribute('tabindex', '0');
      controls.setAttribute('aria-checked', enabled ? 'true' : 'false');
      controls.setAttribute('aria-label', entry.title);
      controls.title = (enabled ? 'Disable ' : 'Enable ') + entry.title;
      controls.style.cssText =
        'flex:0 0 auto;align-self:flex-start;display:flex;align-items:center;' +
        'justify-content:flex-end;height:18px;box-sizing:content-box;' +
        'padding:10px;margin:-10px;border-radius:12px;cursor:pointer;' +
        'outline:none;';
      const switchVisual = document.createElement('div');
      switchVisual.setAttribute('aria-hidden', 'true');
      switchVisual.style.cssText = [
        'position:relative',
        'flex:0 0 auto',
        'width:36px',
        'height:20px',
        'border-radius:10px',
        'background:var(--disabled-text-color,#bdbdbd)',
        'transition:background 120ms ease-in-out',
      ].join(';');
      const knob = document.createElement('div');
      knob.style.cssText = [
        'position:absolute',
        'top:3px',
        'left:3px',
        'width:14px',
        'height:14px',
        'border-radius:50%',
        'background:#ffffff',
        'box-shadow:0 1px 3px rgba(0,0,0,0.3)',
        'transition:left 120ms ease-in-out',
      ].join(';');
      switchVisual.appendChild(knob);
      controls.appendChild(switchVisual);
      row.appendChild(controls);

      function paint() {
        const on = controls.getAttribute('aria-checked') === 'true';
        switchVisual.style.background = on
          ? 'var(--primary-color,#03a9f4)'
          : 'var(--disabled-text-color,#bdbdbd)';
        knob.style.left = on ? '19px' : '3px';
        controls.title = (on ? 'Disable ' : 'Enable ') + entry.title;
      }
      paint();

      // Focus ring on the switch only, since it is the only control here.
      controls.addEventListener('focus', function () {
        controls.style.boxShadow =
          '0 0 0 2px var(--primary-color,#03a9f4)';
      });
      controls.addEventListener('blur', function () {
        controls.style.boxShadow = 'none';
      });

      controls.addEventListener('keydown', function (ev) {
        if (!ev || (ev.key !== 'Enter' && ev.key !== ' ')) return;
        ev.preventDefault();
        controls.click();
      });

      controls.addEventListener('click', function (ev) {
        let target = ev && ev.target;
        try {
          if (target && typeof target.closest === 'function' && target.closest('a')) {
            return;
          }
        } catch (e) {
          // fall through to the toggle
        }
        const next = controls.getAttribute('aria-checked') !== 'true';
        controls.setAttribute('aria-checked', next ? 'true' : 'false');
        paint();
        try {
          if (entry.group === 'tweak') {
            setTweakEnabled(entry.tweak.id, next);
            TweakRegistry.setEnabled(entry.tweak, next);
          } else if (entry.item) {
            setItemEnabled(entry.tweak.id, entry.item.id, next);
          }
        } catch (e) {
          console.warn(LOG_TAG, 'settings toggle failed', e);
        }
        // Keep data in sync with what is painted; no focus is moved.
        entry.enabled = next;
        if (entry.group === 'tweak') {
          // Toggling a parent shows what it turned on or off, so open its
          // group; then rebuild the list from the new state.
          self._expanded[entry.tweak.id] = true;
          self._renderList();
        } else if (entry.tweak) {
          self._renderList();
        }
      });

      return row;
    },

    close: function () {
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, { capture: true });
        this._onKeyDown = null;
      }
      if (this._dialogEl && this._dialogEl.parentNode) {
        this._dialogEl.parentNode.removeChild(this._dialogEl);
      }
      this._dialogEl = null;
      this._listEl = null;
      this._searchEl = null;
      this._chipsEl = null;
      this._footerEl = null;
      if (this._backdropEl && this._backdropEl.parentNode) {
        this._backdropEl.parentNode.removeChild(this._backdropEl);
      }
      this._backdropEl = null;
      this._open = false;
      this._query = '';
      this._section = 'all';
    },
  };

  /* ================================================================
   * Version Control ingress client (zero-dependency, same-origin)
   * - Admin-gated via hass.user.is_admin: supervisor WS calls reject
   *   non-admins, so the probe stops before any WS traffic for them.
   * - Addon discovery mirrors the native Editor lookup: the first
   *   addon whose slug contains 'version-control'.
   * - Ingress sessions are short-lived: the token is cached per slug
   *   and re-minted exactly once on 401/403.
   * - The native UI edits automations.yaml / scripts.yaml, so vc ids
   *   are `automations:automations.yaml:<routeId>` and
   *   `scripts:scripts.yaml:<routeId>` (VC parseId shape
   *   type:filePath:identifier; the identifier may itself contain ':'
   *   so routeId is never split, only encoded as a whole).
   * ================================================================ */
  const VcClient = {
    _slug: null,
    _baseUrl: null,
    _baseUrlSlug: null,
    _session: null,
    _sessionSlug: null,
    _token: null,
    _tokenSlug: null,
    _lastProbeResult: null,
    _lastProbeTime: 0,

    directUrl: function () {
      return getVcDirectUrl();
    },

    setDirectUrl: function (url) {
      const clean = String(url || '').trim().replace(/\/+$/, '');
      const cfg = loadConfig();
      if (clean) cfg.vcDirectUrl = clean;
      else delete cfg.vcDirectUrl;
      saveConfig(cfg);

      // Drop every cached ingress lookup so the next request uses the new URL.
      this._slug = clean ? '__direct__' : null;
      this._baseUrl = clean || null;
      this._baseUrlSlug = clean ? '__direct__' : null;
      this._session = null;
      this._sessionSlug = null;
      this._lastProbeResult = null;
      this._lastProbeTime = 0;
    },

    isAdmin: function () {
      try {
        const hass = getHass();
        return !!(hass && hass.user && hass.user.is_admin);
      } catch (e) {
        return false;
      }
    },

    vcIdFor: function (domain, routeId) {
      const file = domain === 'script' ? 'scripts.yaml' : 'automations.yaml';
      const type = domain === 'script' ? 'scripts' : 'automations';
      return type + ':' + file + ':' + routeId;
    },

    kindFor: function (domain) {
      return domain === 'script' ? 'script' : 'automation';
    },

    discoverSlug: function () {
      const self = this;
      const direct = self.directUrl();
      if (direct) {
        self._slug = '__direct__';
        return Promise.resolve('__direct__');
      }
      if (self._slug) return Promise.resolve(self._slug);
      let hass = null;
      try {
        hass = getHass();
      } catch (e) {
        hass = null;
      }
      if (!hass || typeof hass.callWS !== 'function') return Promise.resolve(null);
      return hass
        .callWS({ type: 'supervisor/api', endpoint: '/addons', method: 'get' })
        .then(function (res) {
          const addons =
            (res && res.data && res.data.addons) || (res && res.addons) || [];
          let found = null;
          for (let i = 0; i < addons.length; i++) {
            const slug = addons[i] && addons[i].slug;
            if (slug && String(slug).indexOf('version-control') >= 0) {
              found = slug;
              break;
            }
          }
          if (found) self._slug = found;
          return found;
        })
        .catch(function () {
          return null;
        });
    },

    getIngressUrl: function (slug) {
      const self = this;
      if (slug === '__direct__') {
        const direct = self.directUrl();
        if (!direct) return Promise.reject(new Error('no direct url'));
        self._baseUrl = direct;
        self._baseUrlSlug = slug;
        return Promise.resolve(direct);
      }
      if (self._baseUrl && self._baseUrlSlug === slug) {
        return Promise.resolve(self._baseUrl);
      }
      let hass = null;
      try {
        hass = getHass();
      } catch (e) {
        hass = null;
      }
      if (!hass || typeof hass.callWS !== 'function') {
        return Promise.reject(new Error('no callWS'));
      }
      // Primary: supervisor/ingress/info (standard HA frontend call)
      return hass
        .callWS({ type: 'supervisor/ingress/info', slug: slug })
        .then(function (res) {
          if (res && res.state && res.state !== 'started') {
            throw new Error('addon not running (' + res.state + ')');
          }
          const url = (res && res.ingress_url) || null;
          if (!url) throw new Error('no ingress_url in ingress info');
          const clean = url.replace(/\/+$/, '');
          self._baseUrl = clean;
          self._baseUrlSlug = slug;
          return clean;
        })
        .catch(function () {
          // Fallback: supervisor/api endpoint /addons/{slug}/info
          return hass
            .callWS({
              type: 'supervisor/api',
              endpoint: '/addons/' + slug + '/info',
              method: 'get',
            })
            .then(function (res) {
              const data = (res && res.data) || res || {};
              if (data.state && data.state !== 'started') {
                throw new Error('addon not running (' + data.state + ')');
              }
              const url = data.ingress_url || null;
              if (!url) throw new Error('no ingress_url in addon info');
              const clean = url.replace(/\/+$/, '');
              self._baseUrl = clean;
              self._baseUrlSlug = slug;
              return clean;
            });
        });
    },

    _setIngressCookie: function (session) {
      try {
        const isHttps =
          typeof location !== 'undefined' && location.protocol === 'https:';
        document.cookie =
          'ingress_session=' +
          session +
          ';path=/api/hassio_ingress/;SameSite=Strict' +
          (isHttps ? ';Secure' : '');
      } catch (e) {
        // ignore in non-browser environments
      }
    },

    ensureSession: function (slug, force) {
      const self = this;
      // A direct Docker URL has no Supervisor ingress session; the browser
      // handles HAVC's own basic auth (with credentials included below).
      if (slug === '__direct__') return Promise.resolve(null);
      if (!force && self._session && self._sessionSlug === slug) {
        return Promise.resolve(self._session);
      }
      let hass = null;
      try {
        hass = getHass();
      } catch (e) {
        hass = null;
      }
      if (!hass || typeof hass.callWS !== 'function') {
        return Promise.reject(new Error('no callWS'));
      }
      const extractSession = function (res) {
        return (
          (res && res.session) ||
          (res && res.data && res.data.session) ||
          (res && res.data && res.data.data && res.data.data.session) ||
          null
        );
      };
      const storeSession = function (session) {
        if (!session) throw new Error('no ingress session token');
        self._setIngressCookie(session);
        self._session = session;
        self._sessionSlug = slug;
        self._token = session;
        self._tokenSlug = slug;
        return session;
      };
      // Primary: dedicated supervisor/ingress/session websocket command (used by HA frontend)
      return hass
        .callWS({
          type: 'supervisor/ingress/session',
          slug: slug,
        })
        .then(extractSession)
        .then(storeSession)
        .catch(function () {
          // Fallback: supervisor/api endpoint /ingress/session without payload
          return hass
            .callWS({
              type: 'supervisor/api',
              endpoint: '/ingress/session',
              method: 'post',
            })
            .then(extractSession)
            .then(storeSession);
        });
    },

    vcFetch: function (vcPath, opts) {
      const self = this;
      const method = (opts && opts.method) || 'GET';
      const body = opts && opts.body !== undefined ? opts.body : null;
      return self.discoverSlug().then(function (slug) {
        if (!slug) throw new Error('version control addon not found');
        return self.getIngressUrl(slug).then(function (baseUrl) {
          const doFetch = function () {
            const init = {
              method: method,
              credentials: self.directUrl() ? 'include' : 'same-origin',
            };
            if (body !== null && body !== undefined) {
              init.headers = { 'Content-Type': 'application/json' };
              try {
                init.body = JSON.stringify(body);
              } catch (e) {
                init.body = '{}';
              }
            }
            const path =
              vcPath.charAt(0) === '/' ? vcPath : '/' + vcPath;
            return fetch(baseUrl + path, init);
          };
          return self.ensureSession(slug, false).then(function () {
            return doFetch().then(function (res) {
              if (res && (res.status === 401 || res.status === 403)) {
                return self.ensureSession(slug, true).then(function () {
                  return doFetch();
                });
              }
              return res;
            });
          });
        });
      });
    },

    // Probe reachability of the Version Control addon.
    // Caches positive result for 60s, negative for 15s (self-healing after startup).
    // Set force=true to bypass cache.
    probeAvailable: function (domain, routeId, force) {
      const self = this;
      if (!self.isAdmin() && !self.directUrl()) return Promise.resolve(false);
      const now = Date.now();
      if (!force && self._lastProbeResult !== null && self._lastProbeResult !== undefined) {
        const ttl = self._lastProbeResult ? 60000 : 15000;
        if (now - self._lastProbeTime < ttl) {
          return Promise.resolve(self._lastProbeResult);
        }
      }
      return self
        .vcFetch('/api/health', { method: 'GET' })
        .then(function (res) {
          const ok = !!(res && res.ok);
          self._lastProbeResult = ok;
          self._lastProbeTime = Date.now();
          return ok;
        })
        .catch(function () {
          self._lastProbeResult = false;
          self._lastProbeTime = Date.now();
          return false;
        });
    },
  };

  const MDI_HISTORY =
    'M13.5,8H12V13L16.28,15.54L17,14.33L13.5,12.25V8M13,3A9,9 0 0,0 4,12H1L4.96,16.03L9,12H6A7,7 0 0,1 13,5A7,7 0 0,1 20,12A7,7 0 0,1 13,19C11.07,19 9.32,18.21 8.06,16.94L6.64,18.36C8.27,20 10.5,21 13,21A9,9 0 0,0 22,12A9,9 0 0,0 13,3Z';

  /* ================================================================
   * Tweak: Version history in editors (Version Control ingress)
   * - Opt-in (defaultEnabled false): a history toolbar button in the
   *   native automation/script editor. Hidden for non-admins unless a
   *   direct Version Control URL is set (Docker installs, where there
   *   is no Supervisor to ask), outside editor routes, in YAML mode,
   *   for unsaved (`new`) editors, and until VC probes reachable.
   * - One history-metadata payload per open; rows show the message
   *   headline plus date, author and short hash. Restore is offered
   *   on edit routes for admins only.
   * - Restore POSTs {commitHash} once per click with a per-row
   *   Restoring state. Success toasts, closes, and refreshes the
   *   editor (location.reload fallback); failure keeps the modal open
   *   with an inline error and Retry.
   * ================================================================ */
  const VERSION_NAV_STYLE_ID = 'ha-tweaks-version-nav-style';
  function ensureVersionNavStyles(root) {
    if (typeof document === 'undefined') return;
    // The nav lives in the editor's shadow root, where document.head styles
    // never apply. Mount the stylesheet in the nav's own root instead.
    const target =
      root && typeof root.appendChild === 'function'
        ? root.nodeType === 9
          ? root.head || root.documentElement
          : root
        : document.head || document.documentElement;
    if (!target) return;
    let existing = null;
    try {
      existing = target.querySelector
        ? target.querySelector('#' + VERSION_NAV_STYLE_ID)
        : null;
    } catch (e) {
      existing = null;
    }
    if (existing) return;
    const doc = target.ownerDocument || document;
    const style = doc.createElement('style');
    style.id = VERSION_NAV_STYLE_ID;
    style.textContent = [
      '.version-nav[data-ha-tweaks="version-nav"] {',
      '  display: inline-flex;',
      '  align-items: center;',
      '  gap: 0;',
      '  background: var(--secondary-background-color, #242424);',
      '  border: 1px solid transparent;',
      '  border-radius: 12px;',
      '  padding: 0;',
      '  height: 32px;',
      '  color: var(--primary-text-color, #ffffff);',
      '  box-sizing: border-box;',
      '  user-select: none;',
      '  margin: 0 4px;',
      '  font-family: inherit;',
      '  opacity: 0.9;',
      '  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;',
      '  vertical-align: middle;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"] .version-nav-btn {',
      '  width: 32px;',
      '  height: 30px;',
      '  background: transparent;',
      '  border: none;',
      '  color: inherit;',
      '  border-radius: 12px;',
      '  appearance: none;',
      '  -webkit-appearance: none;',
      '  font: inherit;',
      '  transition: background 0.15s ease, color 0.15s ease, opacity 0.15s ease;',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: center;',
      '  cursor: pointer;',
      '  padding: 0;',
      '  outline: none;',
      '  flex: 0 0 auto;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"] .version-nav-btn:hover:not(:disabled) {',
      '  color: var(--primary-text-color, #ffffff);',
      '  background: var(--ha-color-fill-neutral-quiet-hover, rgba(127, 127, 127, 0.15));',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"] .version-nav-btn:disabled {',
      '  opacity: 0.3;',
      '  cursor: not-allowed;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"] .version-badge {',
      '  padding: 0 12px;',
      '  height: 30px;',
      '  width: 140px;',
      '  min-width: 100px;',
      '  background: transparent;',
      '  border: none;',
      '  border-radius: 0;',
      '  font-size: 13px;',
      '  font-weight: 500;',
      '  color: var(--primary-text-color, #ffffff);',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: center;',
      '  text-align: center;',
      '  white-space: nowrap;',
      '  cursor: pointer;',
      '  transition: color 0.15s ease, opacity 0.2s ease;',
      '  box-sizing: border-box;',
      '  flex: 0 0 auto;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"].is-historical-mode {',
      '  background: rgba(251, 191, 36, 0.08);',
      '  border-color: rgba(245, 158, 11, 0.6);',
      '  color: #fbbf24 !important;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"].is-historical-mode .version-nav-btn {',
      '  color: #fbbf24 !important;',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"].is-historical-mode .version-nav-btn:hover:not(:disabled) {',
      '  color: #fbbf24 !important;',
      '  background: rgba(251, 191, 36, 0.12);',
      '}',
      '.version-nav[data-ha-tweaks="version-nav"].is-historical-mode .version-badge {',
      '  color: #fbbf24 !important;',
      '  font-weight: 500;',
      '}',
    ].join('\n');
    target.appendChild(style);
  }

  // Version lists are expensive to rebuild (one YAML parse per commit on the
  // addon side), so keep them per file state in memory. Keyed by vc id plus
  // HEAD hash so a new save invalidates naturally. A reload starts clean.
  const VERSION_LIST_CACHE = {};
  const VERSION_LIST_CACHE_TTL = 30 * 60 * 1000;
  const VERSION_LIST_CACHE_MAX = 12;

  function versionListCacheKey(vcId, commits) {
    return vcId + '@' + (commits && commits[0] ? commits[0].hash : 'none');
  }

  function readVersionListCache(key) {
    const entry = VERSION_LIST_CACHE[key];
    if (!entry) return null;
    if (Date.now() - entry.time > VERSION_LIST_CACHE_TTL) {
      delete VERSION_LIST_CACHE[key];
      return null;
    }
    return entry;
  }

  function writeVersionListCache(key, entry) {
    if (!key) return;
    entry.time = Date.now();
    VERSION_LIST_CACHE[key] = entry;
    const keys = Object.keys(VERSION_LIST_CACHE);
    if (keys.length > VERSION_LIST_CACHE_MAX) {
      let oldest = null;
      for (let i = 0; i < keys.length; i++) {
        const candidate = VERSION_LIST_CACHE[keys[i]];
        if (!oldest || !candidate || candidate.time < VERSION_LIST_CACHE[oldest].time) {
          oldest = keys[i];
        }
      }
      if (oldest) delete VERSION_LIST_CACHE[oldest];
    }
  }

  function clearVersionListCacheFor(vcId) {
    const prefix = vcId + '@';
    Object.keys(VERSION_LIST_CACHE).forEach(function (key) {
      if (key.indexOf(prefix) === 0) delete VERSION_LIST_CACHE[key];
    });
  }

  // The Version Control UI counts a new version when the automation's parsed
  // YAML differs, preserving key order and including ids. Mirror that here so
  // the toolbar shows the same number of versions as the addon's own panel.
  function serializeVersionContent(obj) {
    try {
      return JSON.stringify(obj);
    } catch (e) {
      return '';
    }
  }

  function formatVersionBadge(commitDate) {
    if (!commitDate) return 'Past version';
    try {
      const d = new Date(commitDate);
      if (isNaN(d.getTime())) return String(commitDate);
      const now = new Date();
      const isToday = d.toDateString() === now.toDateString();
      const time = d.toLocaleString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      });
      if (isToday) {
        return 'Today ' + time;
      }
      const month = d.toLocaleString(undefined, { month: 'short' });
      const day = d.toLocaleString(undefined, { day: 'numeric' });
      return month + ' ' + day + ' ' + time;
    } catch (e) {
      return 'Past version';
    }
  }

  /* ================================================================
   * Tweak 10: Marketplace shortcut in the sidebar
   * - Opt-in toggle. Injects one native-looking sidebar row that opens
   *   /marketplace. It is a shortcut, not a backend panel, so it does
   *   not appear in Edit sidebar. State syncs like every other tweak.
   * - Re-inserts itself after HA re-renders the sidebar. Admins only.
   * ================================================================ */
  const MarketplaceSidebarTweak = {
    id: 'marketplace-sidebar',
    name: 'Marketplace in sidebar',
    description:
      'Adds a Marketplace shortcut to the sidebar. Admins only.',
    defaultEnabled: false,

    _item: null,
    _observer: null,
    _observedRoot: null,
    _timer: null,
    _ensureTimer: null,
    _onClick: null,
    _onKeyDown: null,

    init: function () {
      const self = this;
      this._onClick = function (ev) {
        try {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (ev && ev.stopPropagation) ev.stopPropagation();
          self._go();
        } catch (e) {
          // ignore
        }
      };
      this._onKeyDown = function (ev) {
        try {
          if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
            if (ev.preventDefault) ev.preventDefault();
            self._go();
          }
        } catch (e) {
          // ignore
        }
      };
      this._ensure();
      this._timer = setInterval(function () {
        try {
          self._ensure();
        } catch (e) {
          // ignore
        }
      }, 1500);
      try {
        this._observer = new MutationObserver(function () {
          if (self._ensureTimer) return;
          self._ensureTimer = setTimeout(function () {
            self._ensureTimer = null;
            try {
              self._ensure();
            } catch (e) {
              // ignore
            }
          }, 80);
        });
      } catch (e) {
        this._observer = null;
      }
      this._observe();
    },

    destroy: function () {
      try {
        if (this._observer) this._observer.disconnect();
      } catch (e) {
        // ignore
      }
      this._observer = null;
      this._observedRoot = null;
      try {
        if (this._timer) clearInterval(this._timer);
      } catch (e) {
        // ignore
      }
      this._timer = null;
      try {
        if (this._ensureTimer) clearTimeout(this._ensureTimer);
      } catch (e) {
        // ignore
      }
      this._ensureTimer = null;
      this._remove();
    },

    onNavigate: function () {
      this._ensure();
    },

    _hass: function () {
      try {
        return window.HATweaks && typeof window.HATweaks.getHass === 'function'
          ? window.HATweaks.getHass()
          : null;
      } catch (e) {
        return null;
      }
    },

    _isAdmin: function () {
      const hass = this._hass();
      return !!(hass && hass.user && hass.user.is_admin);
    },

    _sidebar: function () {
      try {
        return querySelectorDeep('ha-sidebar');
      } catch (e) {
        return null;
      }
    },

    _root: function () {
      const sidebar = this._sidebar();
      try {
        return (sidebar && (sidebar.shadowRoot || sidebar)) || null;
      } catch (e) {
        return sidebar || null;
      }
    },

    _list: function () {
      const root = this._root();
      if (!root || typeof root.querySelector !== 'function') return null;
      try {
        return (
          root.querySelector('ha-list-nav.before-spacer') ||
          root.querySelector('.before-spacer') ||
          null
        );
      } catch (e) {
        return null;
      }
    },

    _savedOrder: function () {
      const sidebar = this._sidebar();
      try {
        if (sidebar && Array.isArray(sidebar._panelOrder)) {
          return sidebar._panelOrder;
        }
      } catch (e) {
        // fall through to localStorage
      }
      try {
        const raw = localStorage.getItem('sidebarPanelOrder');
        const parsed = raw ? JSON.parse(raw) : null;
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return [];
      }
    },

    // Place the shortcut where the saved sidebar order puts it. The drag
    // tweak saves the injected path alongside the real panels; HA ignores
    // the unknown path when it renders, so we re-create the gap here.
    _place: function (list, item) {
      const order = this._savedOrder();
      const idx = order.indexOf('marketplace');
      if (idx >= 0) {
        for (let i = idx + 1; i < order.length; i++) {
          const path = order[i];
          if (!path || path === 'marketplace') continue;
          const root = this._root();
          const el = root && typeof root.getElementById === 'function'
            ? root.getElementById('sidebar-panel-' + path)
            : null;
          if (el) {
            el.before(item);
            return;
          }
        }
        const items = list.querySelectorAll('ha-list-item-button[id^="sidebar-panel-"]');
        if (items.length) {
          items[items.length - 1].after(item);
          return;
        }
      }
      const first = list.querySelector('ha-list-item-button,a');
      if (first && typeof first.after === 'function') first.after(item);
      else list.appendChild(item);
    },

    // Move the shortcut into the slot the saved order gives it, but only
    // when it is actually in the wrong place. The sidebar renders its real
    // items after our first pass, and reordering happens after a drag save.
    _placeIfNeeded: function (list, item) {
      const order = this._savedOrder();
      const idx = order.indexOf('marketplace');
      if (idx < 0) {
        const first = list.querySelector('ha-list-item-button,a');
        if (!first || first === item) return;
        if (first.nextElementSibling !== item) {
          first.after(item);
        }
        return;
      }
      let anchor = null;
      for (let i = idx + 1; i < order.length; i++) {
        const path = order[i];
        if (!path || path === 'marketplace') continue;
        const root = this._root();
        const el = root && typeof root.getElementById === 'function'
          ? root.getElementById('sidebar-panel-' + path)
          : null;
        if (el) {
          anchor = el;
          break;
        }
      }
      if (anchor) {
        if (item.nextElementSibling !== anchor) anchor.before(item);
        return;
      }
      const items = list.querySelectorAll('ha-list-item-button[id^="sidebar-panel-"]');
      if (items.length && items[items.length - 1] !== item) {
        items[items.length - 1].after(item);
      }
    },

    _observe: function () {
      const root = this._root();
      if (!root || !this._observer || root === this._observedRoot) return;
      try {
        this._observer.disconnect();
        this._observer.observe(root, { childList: true, subtree: true });
        this._observedRoot = root;
      } catch (e) {
        // ignore
      }
    },

    _ensure: function () {
      if (!this._isAdmin()) {
        this._remove();
        return;
      }
      const list = this._list();
      if (!list) return;
      this._observe();
      let item = this._item;
      if (!item || !item.isConnected || item.parentNode !== list) {
        item = list.querySelector('#sidebar-panel-marketplace');
      }
      if (!item) {
        item = this._build();
        this._place(list, item);
      }
      this._item = item;
      this._placeIfNeeded(list, item);
      this._markSelected(item);
    },

    _build: function () {
      const item = document.createElement('ha-list-item-button');
      item.id = 'sidebar-panel-marketplace';
      item.setAttribute('ha-list-item', '');
      item.setAttribute('role', 'listitem');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-label', 'Marketplace');
      const icon = document.createElement('ha-icon');
      icon.setAttribute('slot', 'start');
      icon.setAttribute('icon', 'mdi:store');
      const label = document.createElement('span');
      label.className = 'item-text';
      label.setAttribute('slot', 'headline');
      label.textContent = 'Marketplace';
      item.appendChild(icon);
      item.appendChild(label);
      if (this._onClick) item.addEventListener('click', this._onClick);
      if (this._onKeyDown) item.addEventListener('keydown', this._onKeyDown);
      return item;
    },

    _markSelected: function (item) {
      if (!item) return;
      try {
        const on = window.location.pathname.indexOf('/marketplace') === 0;
        item.classList.toggle('selected', on);
      } catch (e) {
        // ignore
      }
    },

    _remove: function () {
      try {
        if (this._item && this._item.parentNode) {
          this._item.parentNode.removeChild(this._item);
        }
      } catch (e) {
        // ignore
      }
      this._item = null;
    },

    _go: function () {
      try {
        if (window.location.pathname.indexOf('/marketplace') === 0) return;
        history.pushState(null, '', '/marketplace');
        window.dispatchEvent(
          new CustomEvent('location-changed', { bubbles: true, composed: true })
        );
      } catch (e) {
        try {
          window.location.assign('/marketplace');
        } catch (err) {
          // ignore
        }
      }
    },
  };

  const EditorVersionHistoryTweak = {
    id: 'editor-version-history',
    name: 'Version history in editors',
    description:
      'Browse and restore Version Control history inside the editor.',
    defaultEnabled: false,

    _activePath: null,
    _outer: null,
    _probeKey: null,
    _probeInFlight: false,
    _available: false,
    _watchTimer: null,
    _lastTick: 0,
    _observers: [],
    _observedRoots: null,

    _versionNavEl: null,
    _versionTooltips: [],
    _expansionRestoreId: 0,
    _navCommits: [],
    _currentIndex: -1,
    _previewMode: false,
    _previewData: null,
    _liveConfig: null,
    _versionContentCache: {},
    _isScanningCommits: false,
    _isFetchingVersion: false,
    _scanId: 0,
    _lastHistoryScan: 0,
    _historyScan: null,
    _historyScanDone: false,
    _pendingNav: null,
    _historyRescanTimer: null,

    _modalOpen: false,
    _backdropEl: null,
    _dialogEl: null,
    _listEl: null,
    _searchEl: null,
    _searchWrapEl: null,
    _onKeyDown: null,
    _lastFocused: null,
    _commits: [],
    _rendered: 0,
    _filter: '',
    _sentinel: null,
    _moreObserver: null,
    _progressEl: null,
    _historyScanError: false,

    init: function () {
      try {
        this._observedRoots =
          typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      } catch (e) {
        this._observedRoots = null;
      }
      this._probeKey = null;
      this._available = false;
      this._probeInFlight = false;
      this._versionContentCache = {};
      this._navCommits = [];
      this._currentIndex = -1;
      this._previewMode = false;
      this._previewData = null;
      this._liveConfig = null;
      this._lastHistoryScan = 0;
      this._historyScan = null;
      this._historyScanDone = false;
      this._historyScanError = false;
      this._pendingNav = null;
      this.onNavigate(window.location.pathname);
    },

    destroy: function () {
      this._cleanupEditor();
      this._closeModal();
      this._activePath = null;
    },

    onNavigate: function (path) {
      const currentPath =
        typeof path === 'string' ? path : window.location.pathname;
      if (!this._isEditorRoute(currentPath)) {
        this._cleanupEditor();
        this._closeModal();
        this._activePath = null;
        return;
      }
      if (this._activePath !== currentPath) {
        this._activePath = currentPath;
        this._cleanupEditor();
        this._closeModal();
      }
      this._startEditorWatch();
    },

    _isEditorRoute: function (path) {
      return /^\/config\/(automation|script)\/(edit|show)(\/|$)/.test(path || '');
    },

    _isShowRoute: function (path) {
      return /^\/config\/(automation|script)\/show(\/|$)/.test(
        path || window.location.pathname || ''
      );
    },

    _editorDomain: function () {
      const m = (window.location.pathname || '').match(
        /^\/config\/(automation|script)\/(?:edit|show)(\/|$)/
      );
      return m ? m[1] : null;
    },

    _editorId: function () {
      try {
        const outer = this._getOuter();
        if (outer) {
          const id = outer.automationId || outer.scriptId;
          if (typeof id === 'string' && id) return id;
        }
      } catch (e) {
        // ignore
      }
      const m = (window.location.pathname || '').match(
        /^\/config\/(?:automation|script)\/(?:edit|show)\/([^/?#]+)/
      );
      if (!m) return null;
      try {
        return decodeURIComponent(m[1]);
      } catch (e) {
        return m[1];
      }
    },

    _findOuterEditor: function () {
      return querySelectorDeep('ha-automation-editor, ha-script-editor');
    },

    _findManualEditor: function (outer) {
      const scope = (outer && outer.shadowRoot) || outer || document;
      return querySelectorDeep(
        'manual-automation-editor, manual-script-editor, blueprint-automation-editor, blueprint-script-editor',
        scope
      );
    },

    _isYamlMode: function (outer, manual) {
      if (!outer) return false;
      try {
        if (outer.mode === 'yaml') return true;
      } catch (e) {
        // ignore
      }
      const scope = outer.shadowRoot || outer;
      if (!manual && querySelectorDeep('ha-yaml-editor', scope)) return true;
      return false;
    },

    _getOuter: function () {
      try {
        if (this._outer && this._outer.isConnected) return this._outer;
      } catch (e) {
        // fall through to a fresh lookup
      }
      let found = null;
      try {
        found = this._findOuterEditor();
      } catch (e) {
        found = null;
      }
      this._outer = found;
      return found;
    },

    _observeRoot: function (root) {
      if (!root || typeof MutationObserver === 'undefined') return;
      if (this._observedRoots && this._observedRoots.has(root)) return;
      if (this._observedRoots) this._observedRoots.add(root);
      const self = this;
      try {
        const obs = new MutationObserver(function () {
          try {
            self._tickEditor();
          } catch (e) {
            // ignore
          }
        });
        obs.observe(root, { childList: true, subtree: true });
        this._observers.push(obs);
      } catch (e) {
        // ignore
      }
    },

    _cleanupEditor: function () {
      if (this._previewMode) {
        this._exitVersionPreview();
      }
      this._expansionRestoreId++;
      this._scanId++;
      this._isScanningCommits = false;
      this._isFetchingVersion = false;
      this._navCommits = [];
      this._currentIndex = -1;
      this._previewMode = false;
      this._previewData = null;
      this._liveConfig = null;
      this._versionContentCache = {};
      this._probeKey = null;
      this._available = false;
      this._probeInFlight = false;
      this._lastHistoryScan = 0;
      this._historyScan = null;
      this._historyScanDone = false;
      this._historyScanError = false;
      this._pendingNav = null;

      if (this._historyRescanTimer) {
        clearTimeout(this._historyRescanTimer);
        this._historyRescanTimer = null;
      }
      if (this._watchTimer) {
        clearInterval(this._watchTimer);
        this._watchTimer = null;
      }
      if (this._observers && this._observers.length) {
        this._observers.forEach(function (obs) {
          try {
            obs.disconnect();
          } catch (e) {
            // ignore
          }
        });
      }
      this._observers = [];
      try {
        this._observedRoots =
          typeof WeakSet !== 'undefined' ? new WeakSet() : null;
      } catch (e) {
        this._observedRoots = null;
      }
      this._removeVersionNav();
      this._outer = null;
    },

    _startEditorWatch: function () {
      const self = this;
      try {
        this._tickEditor();
      } catch (e) {
        // ignore
      }
      if (this._watchTimer) clearInterval(this._watchTimer);
      this._watchTimer = setInterval(function () {
        if (!self._isEditorRoute(window.location.pathname)) {
          self._cleanupEditor();
          return;
        }
        try {
          self._tickEditor();
        } catch (e) {
          // ignore
        }
      }, 1000);
    },

    _tickEditor: function () {
      const now = Date.now();
      if (now - this._lastTick < 200) return;
      this._lastTick = now;
      const outer = this._getOuter();
      if (!outer || !outer.shadowRoot) return;
      this._observeRoot(outer.shadowRoot);
      let subpage = null;
      try {
        subpage = outer.shadowRoot.querySelector('hass-subpage');
      } catch (e) {
        subpage = null;
      }
      let manual = null;
      try {
        manual = this._findManualEditor(outer);
      } catch (e) {
        manual = null;
      }
      let isYaml = false;
      try {
        isYaml = this._isYamlMode(outer, manual);
      } catch (e) {
        isYaml = false;
      }
      try {
        this._ensureVersionNav(subpage);
      } catch (e) {
        // ignore
      }
      if (!isYaml && !manual) return;
      try {
        if (manual.shadowRoot) this._observeRoot(manual.shadowRoot);
      } catch (e) {
        // ignore
      }
      try {
        this._probeThenSync();
      } catch (e) {
        // ignore
      }

      // Check if user saved while in preview mode!
      if (this._previewMode && this._currentIndex !== -1) {
        const dirty = this._isEditorDirty();
        if (!dirty) {
          // Editor is no longer dirty -> the save was persisted to disk!
          this._liveConfig = JSON.parse(JSON.stringify(outer.config || {}));
          this._previewMode = false;
          this._previewData = null;
          this._currentIndex = -1;
          // The saved version is the new live version, so discard the old
          // version list before rescanning. Appending to it would duplicate
          // entries and make the arrows walk the same version twice.
          this._navCommits = [];
          this._versionContentCache = {};
          this._scanId++;
          this._isScanningCommits = false;
          this._historyScan = null;
          this._historyScanDone = false;
          this._pendingNav = null;
          this._updateNavUI();
          toast('Version restored and saved');
          const domain = this._editorDomain();
          const routeId = this._editorId();
          if (domain && routeId) {
            this._scheduleHistoryRescan(domain, routeId);
          }
        }
      }
    },

    // The addon commits its own change about a second after the file lands,
    // so fetching the commit list immediately can return the pre-save HEAD and
    // leave a stale list. Drop the cached list and rescan after the debounce.
    _scheduleHistoryRescan: function (domain, routeId) {
      const self = this;
      clearVersionListCacheFor(VcClient.vcIdFor(domain, routeId));
      if (this._historyRescanTimer) clearTimeout(this._historyRescanTimer);
      this._historyRescanTimer = setTimeout(function () {
        self._historyRescanTimer = null;
        if (self._isScanningCommits) return;
        if (self._editorDomain() !== domain) return;
        if (self._editorId() !== routeId) return;
        self._historyScanDone = false;
        self._historyScan = null;
        self._historyScanError = false;
        self._pendingNav = null;
        self._startHistoryScan(domain, routeId);
      }, 1600);
    },

    // Availability probe; the nav bar shows/hides on the cached result.
    _probeThenSync: function () {
      const self = this;
      let domain = null;
      let routeId = null;
      try {
        domain = this._editorDomain();
        routeId = this._editorId();
      } catch (e) {
        domain = null;
        routeId = null;
      }
      if (!domain || !routeId || routeId === 'new') {
        this._available = false;
        this._syncVersionNav();
        return;
      }
      const key = domain + ':' + routeId;
      if (this._probeKey !== key) {
        this._probeKey = key;
        this._scanId++;
        this._navCommits = [];
        this._currentIndex = -1;
        this._previewMode = false;
        this._previewData = null;
        this._liveConfig = null;
        this._versionContentCache = {};
        this._isScanningCommits = false;
        this._isFetchingVersion = false;
        this._lastHistoryScan = 0;
        this._historyScan = null;
        this._historyScanDone = false;
        this._historyScanError = false;
        this._pendingNav = null;
      }
      if (this._available) {
        // One scan per file state. Retry only after a failed metadata call
        // (self-healing when the addon is still starting).
        if (!this._isScanningCommits && !this._navCommits.length && !this._historyScanDone) {
          const now = Date.now();
          if (!this._lastHistoryScan || now - this._lastHistoryScan > 15000) {
            this._startHistoryScan(domain, routeId);
          }
        }
        return;
      }
      if (this._probeInFlight) return;
      // Non-admins never see the button; skip supervisor traffic entirely.
      // A direct Docker URL needs no supervisor access, so allow it for them.
      if (!VcClient.isAdmin() && !VcClient.directUrl()) return;
      this._probeInFlight = true;
      VcClient.probeAvailable(domain, routeId)
        .then(function (ok) {
          self._probeInFlight = false;
          try {
            self._available = !!ok;
            self._syncVersionNav();
            if (ok) {
              self._startHistoryScan(domain, routeId);
            }
          } catch (e) {
            // ignore
          }
        })
        .catch(function () {
          self._probeInFlight = false;
        });
    },

    _startHistoryScan: function (domain, routeId) {
      const self = this;
      const kind = VcClient.kindFor(domain);
      const vcId = VcClient.vcIdFor(domain, routeId);
      if (this._isScanningCommits) {
        const current = this._historyScan;
        if (current && current.vcId === vcId) return;
        // The editor moved to another file while a scan was still running.
        // Bump the id so the old window results are ignored.
        this._scanId++;
        this._isScanningCommits = false;
      }
      this._isScanningCommits = true;
      this._historyScanError = false;
      this._lastHistoryScan = Date.now();
      try {
        this._updateNavUI();
      } catch (e) {
        // ignore
      }
      const currentScanId = ++this._scanId;
      const cacheKeyBase = vcId;
      const path =
        '/api/' +
        kind +
        '/' +
        encodeURIComponent(vcId) +
        '/history-metadata';

      VcClient.vcFetch(path, { method: 'GET' })
        .then(function (res) {
          if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 0));
          return res.json();
        })
        .then(function (json) {
          if (self._scanId !== currentScanId) return;
          self._historyScanDone = true;
          const commits = (json && json.commits) || [];
          if (!commits.length) {
            self._isScanningCommits = false;
            self._historyScan = {
              list: [],
              index: 0,
              vcId: vcId,
              kind: kind,
              scanId: currentScanId,
              complete: true,
            };
            self._updateNavUI();
            if (self._modalOpen) self._syncHistoryRows();
            return;
          }
          const cacheKey = versionListCacheKey(cacheKeyBase, commits);
          const cached = readVersionListCache(cacheKey);
          const outer = self._getOuter();
          if (outer && outer.config && !self._liveConfig) {
            self._liveConfig = JSON.parse(JSON.stringify(outer.config));
          }
          const currentStr = self._liveConfig
            ? serializeVersionContent(self._liveConfig)
            : '';

          if (cached) {
            self._versionContentCache = {};
            self._navCommits = [];
            (cached.versions || []).forEach(function (entry) {
              if (!entry || !entry.commit) return;
              self._versionContentCache[entry.commit.hash] = entry.content;
              self._navCommits.push(entry.commit);
            });
            self._historyScan = {
              list: commits,
              index: cached.index || 0,
              lastKept: cached.lastKept || null,
              currentStr: cached.baselineStr || currentStr,
              baselineStr: cached.baselineStr || null,
              vcId: vcId,
              kind: kind,
              scanId: currentScanId,
              cacheKey: cacheKey,
              complete: !!cached.complete,
            };
            self._isScanningCommits = false;
            self._updateNavUI();
            if (self._modalOpen) self._syncHistoryRows();
            return;
          }

          self._historyScan = {
            list: commits,
            index: 0,
            lastKept: null,
            currentStr: currentStr,
            baselineStr: null,
            vcId: vcId,
            kind: kind,
            scanId: currentScanId,
            cacheKey: cacheKey,
            complete: false,
          };
          self._scanHistoryWindow();
        })
        .catch(function () {
          if (self._scanId === currentScanId) {
            self._isScanningCommits = false;
            self._historyScanError = true;
            try {
              self._updateNavUI();
            } catch (e) {
              // ignore
            }
            if (self._modalOpen) {
              if (!self._rendered) {
                self._renderError(
                  "Couldn't load version history",
                  domain,
                  routeId,
                  true
                );
              }
              self._updateScanProgress();
            }
          }
        });
    },

    // Version Control parses the whole YAML file for each commit, so deep
    // scans cost real CPU. Walk the commit list in small windows and keep
    // every distinct version, so the bar knows the same set the addon's own
    // history panel shows. Results appear as they are found and the list is
    // cached per file state.
    _fetchVersionAt: function (state, commit) {
      const path =
        '/api/' +
        state.kind +
        '/' +
        encodeURIComponent(state.vcId) +
        '/at-commit?commitHash=' +
        encodeURIComponent(commit.hash);
      return VcClient.vcFetch(path, { method: 'GET' })
        .then(function (res) {
          if (!res || !res.ok) return null;
          return res.json();
        })
        .then(function (data) {
          if (!data || !data.success) return null;
          return state.kind === 'automation' ? data.automation : data.script;
        })
        .catch(function () {
          return null;
        });
    },

    _historyScanMax: function (state) {
      return Math.min(state.list.length, 500);
    },

    _scanHistoryWindow: function () {
      const self = this;
      const st = this._historyScan;
      if (!st || st.scanId !== this._scanId) return;
      if (st.index >= this._historyScanMax(st)) {
        this._finishHistoryScan();
        return;
      }
      const window = st.list.slice(st.index, st.index + 10);
      const isFirstWindow = st.index === 0;
      st.index += window.length;
      Promise.all(
        window.map(function (commit) {
          return self._fetchVersionAt(st, commit).then(function (content) {
            return { commit: commit, content: content };
          });
        })
      )
        .then(function (results) {
          if (st.scanId !== self._scanId) return;
          let added = 0;
          // Use the HEAD commit's own content as the baseline so the
          // comparison never depends on how Home Assistant normalizes the
          // live editor config. Fall back to the live config when HEAD has
          // no content for this automation.
          if (isFirstWindow && st.baselineStr === null) {
            const head = results.length ? results[0].content : null;
            if (head) {
              st.baselineStr = serializeVersionContent(head);
              st.currentStr = st.baselineStr;
            }
          }
          for (let i = 0; i < results.length; i++) {
            const content = results[i].content;
            if (!content) continue;
            const contentStr = serializeVersionContent(content);
            if (st.currentStr && contentStr === st.currentStr) continue;
            if (st.lastKept !== null && contentStr === st.lastKept) continue;

            self._versionContentCache[results[i].commit.hash] = content;
            self._navCommits.push(results[i].commit);
            st.lastKept = contentStr;
            added++;
          }
          if (added) {
            try {
              self._updateNavUI();
            } catch (e) {
              // ignore
            }
          }
          if (added && self._pendingNav) {
            const dir = self._pendingNav;
            self._pendingNav = null;
            self._navigateVersion(dir);
          }
          if (self._modalOpen) {
            if (added) self._syncHistoryRows();
            else self._updateScanProgress();
          }
          // Keep scanning to the end of the metadata window so the bar knows
          // every version the addon's own history panel shows.
          self._scanHistoryWindow();
        })
        .catch(function () {
          self._finishHistoryScan();
        });
    },

    _finishHistoryScan: function () {
      const self = this;
      const st = this._historyScan;
      this._isScanningCommits = false;
      this._pendingNav = null;
      if (st) {
        st.complete = st.index >= this._historyScanMax(st);
        const versions = [];
        this._navCommits.forEach(function (commit) {
          versions.push({
            commit: commit,
            content: self._versionContentCache[commit.hash],
          });
        });
        writeVersionListCache(st.cacheKey, {
          versions: versions,
          index: st.index,
          lastKept: st.lastKept,
          baselineStr: st.baselineStr,
          complete: st.complete,
        });
      }
      try {
        this._updateNavUI();
      } catch (e) {
        // ignore
      }
      if (this._modalOpen) this._syncHistoryRows();
    },

    _navigateVersion: function (direction) {
      const commits = this._navCommits || [];
      if (!commits.length) return;

      const currentIndex = this._currentIndex;
      let newIndex;

      if (direction === 'back') {
        if (currentIndex === -1) {
          const outer = this._getOuter();
          if (outer && outer.config) {
            this._liveConfig = JSON.parse(JSON.stringify(outer.config));
          }
          newIndex = 0;
        } else if (currentIndex < commits.length - 1) {
          newIndex = currentIndex + 1;
        } else {
          // The background scan may still be finding older versions. Queue
          // the step so it lands as soon as the next one appears.
          const st = this._historyScan;
          if (st && st.scanId === this._scanId && !st.complete) {
            this._pendingNav = 'back';
          }
          return;
        }
      } else {
        if (currentIndex === 0) {
          newIndex = -1;
        } else if (currentIndex > 0) {
          newIndex = currentIndex - 1;
        } else {
          return;
        }
      }

      this._currentIndex = newIndex;

      if (newIndex === -1) {
        this._exitVersionPreview();
      } else {
        const commit = commits[newIndex];
        this._loadVersionAtCommit(commit);
      }
    },

    _loadVersionAtCommit: function (commit) {
      const self = this;
      const domain = this._editorDomain();
      const routeId = this._editorId();
      if (!domain || !routeId) return;

      const kind = VcClient.kindFor(domain);
      const vcId = VcClient.vcIdFor(domain, routeId);

      if (this._versionContentCache[commit.hash]) {
        this._applyContent(this._versionContentCache[commit.hash]);
        this._updateNavUI();
        return;
      }

      const path =
        '/api/' +
        kind +
        '/' +
        encodeURIComponent(vcId) +
        '/at-commit?commitHash=' +
        encodeURIComponent(commit.hash);

      this._isFetchingVersion = true;
      this._updateNavUI();

      VcClient.vcFetch(path, { method: 'GET' })
        .then(function (res) {
          if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 0));
          return res.json();
        })
        .then(function (data) {
          self._isFetchingVersion = false;
          if (data && data.success) {
            const content = kind === 'automation' ? data.automation : data.script;
            if (content) {
              self._versionContentCache[commit.hash] = content;
              self._applyContent(content);
            }
          }
          self._updateNavUI();
        })
        .catch(function (err) {
          self._isFetchingVersion = false;
          console.warn(LOG_TAG, 'failed to load version at commit', err);
          toast('Failed to load version at ' + (commit.hash ? commit.hash.slice(0, 7) : ''));
          self._updateNavUI();
        });
    },

    _captureExpansionState: function () {
      try {
        const outer = this._getOuter();
        if (!this._findManualEditor(outer)) return null;
        return EditorRowContextMenuTweak._snapshotCollapseStates();
      } catch (e) {
        return null;
      }
    },

    _restoreExpansionState: function (snapshot) {
      if (!snapshot) return;
      const hasRows = snapshot.states && snapshot.states.length;
      const hasPanels = snapshot.panelStates && snapshot.panelStates.length;
      if (!hasRows && !hasPanels) return;
      const self = this;
      const token = ++this._expansionRestoreId;
      let attempts = 0;
      let observer = null;
      let timer = null;
      let scheduled = false;
      const cleanup = function () {
        if (observer) {
          try {
            observer.disconnect();
          } catch (e) {
            // ignore
          }
          observer = null;
        }
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const attempt = function () {
        if (token !== self._expansionRestoreId) {
          cleanup();
          return;
        }
        try {
          EditorRowContextMenuTweak._restoreCollapseStates(
            snapshot.states || [],
            'version',
            -1,
            null
          );
        } catch (e) {
          // ignore
        }
        try {
          EditorRowContextMenuTweak._restorePanelStates(
            snapshot,
            'version',
            -1,
            null
          );
        } catch (e) {
          // ignore
        }
      };
      // Coalesce render mutations into one microtask restore, before paint.
      const schedule = function () {
        if (token !== self._expansionRestoreId) {
          cleanup();
          return;
        }
        if (scheduled) return;
        scheduled = true;
        const run = function () {
          scheduled = false;
          attempt();
        };
        if (typeof queueMicrotask === 'function') {
          queueMicrotask(run);
        } else {
          Promise.resolve().then(run);
        }
      };
      attempt();
      try {
        const manual = self._findManualEditor(self._getOuter());
        const root = manual && manual.shadowRoot;
        if (root && typeof MutationObserver !== 'undefined') {
          observer = new MutationObserver(schedule);
          observer.observe(root, { childList: true, subtree: true });
        }
        if (manual && manual.updateComplete && typeof manual.updateComplete.then === 'function') {
          manual.updateComplete.then(schedule).catch(function () {});
        }
      } catch (e) {
        // ignore
      }
      const tick = function () {
        if (token !== self._expansionRestoreId) {
          cleanup();
          return;
        }
        attempt();
        attempts++;
        if (attempts < 10) {
          timer = setTimeout(tick, 100);
        } else {
          cleanup();
        }
      };
      timer = setTimeout(tick, 100);
      setTimeout(cleanup, 1600);
    },

    _applyContent: function (content) {
      if (!content) return;
      const outer = this._getOuter();
      if (!outer) return;
      const expansionState = this._captureExpansionState();
      const manual = this._findManualEditor(outer);

      const newConfig = JSON.parse(JSON.stringify(content));
      const domain = this._editorDomain();
      const isScript =
        domain === 'script' ||
        (!domain && outer.scriptId && !outer.automationId);
      if (isScript) {
        // A script's id is its key in scripts.yaml, not a config option.
        // Leaving it in makes the native Save fail with "not a valid option
        // at 'id'".
        delete newConfig.id;
      } else if (this._liveConfig && this._liveConfig.id) {
        newConfig.id = this._liveConfig.id;
      } else if (outer.automationId) {
        newConfig.id = outer.automationId;
      }

      this._previewMode = true;
      this._previewData = newConfig;

      // 1. Update manual editor if present and dispatch value-changed
      if (manual) {
        try {
          manual.config = newConfig;
          manual.dispatchEvent(
            new CustomEvent('value-changed', {
              detail: { value: newConfig },
              bubbles: true,
              composed: true,
            })
          );
        } catch (e) {
          // ignore
        }
      }

      // 2. Update outer editor
      try {
        if (typeof outer._updateConfig === 'function') {
          outer._updateConfig(newConfig);
        } else {
          outer.config = newConfig;
          if (typeof outer._updateDirtyState === 'function') {
            outer._updateDirtyState({
              config: newConfig,
              entityRegistryUpdate: outer.entityRegistryUpdate,
            });
          }
        }
      } catch (e) {
        outer.config = newConfig;
      }

      // 3. Request update on outer
      try {
        if (typeof outer.requestUpdate === 'function') outer.requestUpdate();
      } catch (e) {}

      // 4. Update header title if alias changed
      try {
        const subpage =
          outer.shadowRoot && outer.shadowRoot.querySelector('hass-subpage');
        if (subpage && newConfig.alias) {
          subpage.header = newConfig.alias;
        }
      } catch (e) {}

      // 5. If in YAML mode, update yaml editor. ha-yaml-editor only redraws
      // from setValue(); assigning .value does not update the visible code.
      try {
        const yamlEditor = querySelectorDeep(
          'ha-yaml-editor',
          outer.shadowRoot || outer
        );
        if (yamlEditor) {
          if (typeof yamlEditor.setValue === 'function') {
            yamlEditor.setValue(newConfig);
          } else {
            yamlEditor.value = newConfig;
            yamlEditor.dispatchEvent(
              new CustomEvent('value-changed', {
                detail: { value: newConfig },
                bubbles: true,
                composed: true,
              })
            );
          }
        }
      } catch (e) {}

      // 6. Explicitly set dirty flags if exposed
      try {
        if (typeof outer.isDirtyState === 'boolean') outer.isDirtyState = true;
        if (typeof outer._dirty === 'boolean') outer._dirty = true;
      } catch (e) {}

      this._restoreExpansionState(expansionState);
    },

    _exitVersionPreview: function () {
      const expansionState = this._captureExpansionState();
      this._previewMode = false;
      this._previewData = null;
      this._currentIndex = -1;

      if (this._liveConfig) {
        const outer = this._getOuter();
        if (outer) {
          const manual = this._findManualEditor(outer);
          const original = JSON.parse(JSON.stringify(this._liveConfig));
          if (manual) {
            try {
              manual.config = original;
              manual.dispatchEvent(
                new CustomEvent('value-changed', {
                  detail: { value: original },
                  bubbles: true,
                  composed: true,
                })
              );
            } catch (e) {}
          }
          try {
            if (typeof outer._updateConfig === 'function') {
              outer._updateConfig(original);
            } else {
              outer.config = original;
              if (typeof outer._updateDirtyState === 'function') {
                outer._updateDirtyState({
                  config: original,
                  entityRegistryUpdate: outer.entityRegistryUpdate,
                });
              }
            }
          } catch (e) {
            outer.config = original;
          }
          try {
            if (typeof outer.requestUpdate === 'function') outer.requestUpdate();
          } catch (e) {}
          try {
            const subpage =
              outer.shadowRoot && outer.shadowRoot.querySelector('hass-subpage');
            if (subpage && original.alias) {
              subpage.header = original.alias;
            }
          } catch (e) {}
          try {
            const yamlEditor = querySelectorDeep(
              'ha-yaml-editor',
              outer.shadowRoot || outer
            );
            if (yamlEditor) {
              if (typeof yamlEditor.setValue === 'function') {
                yamlEditor.setValue(original);
              } else {
                yamlEditor.value = original;
                yamlEditor.dispatchEvent(
                  new CustomEvent('value-changed', {
                    detail: { value: original },
                    bubbles: true,
                    composed: true,
                  })
                );
              }
            }
          } catch (e) {}
          try {
            if (typeof outer.isDirtyState === 'boolean') outer.isDirtyState = false;
            if (typeof outer._dirty === 'boolean') outer._dirty = false;
          } catch (e) {}
        }
      }

      this._restoreExpansionState(expansionState);
      this._updateNavUI();
    },

    _updateNavUI: function () {
      const nav = this._versionNavEl;
      if (!nav) return;

      const available = this._available;
      if (!available) {
        nav.style.display = 'none';
        return;
      }
      nav.style.display = 'inline-flex';

      const btnBack = nav.querySelector('.version-nav-back');
      const btnForward = nav.querySelector('.version-nav-forward');
      const badge = nav.querySelector('.version-badge');

      const commits = this._navCommits || [];
      const currentIndex = this._currentIndex;
      // Keep the arrows inert while a version's content loads, but let them
      // work during a background history scan since the known list is valid.
      const busy = this._isFetchingVersion;

      if (btnBack) {
        btnBack.disabled =
          busy || commits.length === 0 || currentIndex >= commits.length - 1;
      }
      if (btnForward) {
        btnForward.disabled = busy || currentIndex === -1;
      }

      if (badge) {
        if (currentIndex === -1) {
          badge.textContent = 'Current';
          badge.classList.remove('is-historical');
          nav.classList.remove('is-historical-mode');
        } else {
          const commit = commits[currentIndex];
          badge.textContent = formatVersionBadge(commit && commit.date);
          badge.classList.add('is-historical');
          nav.classList.add('is-historical-mode');
        }
      }
    },

    _ensureVersionNav: function (subpage) {
      if (!subpage) return;
      if (this._versionNavEl && this._versionNavEl.parentNode !== subpage) {
        this._removeVersionNav();
      }
      if (!this._versionNavEl) {
        let styleRoot = null;
        try {
          styleRoot =
            typeof subpage.getRootNode === 'function'
              ? subpage.getRootNode()
              : null;
        } catch (e) {
          styleRoot = null;
        }
        ensureVersionNavStyles(styleRoot);
        const self = this;
        const nav = document.createElement('div');
        nav.id = 'ha-tweaks-version-nav';
        nav.className = 'version-nav';
        nav.setAttribute('slot', 'toolbar-icon');
        nav.setAttribute('data-ha-tweaks', 'version-nav');
        nav.setAttribute('data-style', '1');

        const btnBack = document.createElement('button');
        btnBack.type = 'button';
        btnBack.id = 'ha-tweaks-version-nav-back';
        btnBack.className = 'version-nav-btn version-nav-back';
        btnBack.setAttribute('aria-label', 'Previous version');
        btnBack.disabled = true;
        btnBack.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">' +
          '<polyline points="15 18 9 12 15 6"></polyline></svg>';
        btnBack.addEventListener('click', function (ev) {
          ev.stopPropagation();
          self._navigateVersion('back');
        });

        const badge = document.createElement('span');
        badge.id = 'ha-tweaks-version-nav-badge';
        badge.className = 'version-badge';
        badge.textContent = 'Current';
        badge.addEventListener('click', function (ev) {
          ev.stopPropagation();
          self.openHistory();
        });

        const btnForward = document.createElement('button');
        btnForward.type = 'button';
        btnForward.id = 'ha-tweaks-version-nav-forward';
        btnForward.className = 'version-nav-btn version-nav-forward';
        btnForward.setAttribute('aria-label', 'Next version');
        btnForward.disabled = true;
        btnForward.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">' +
          '<polyline points="9 18 15 12 9 6"></polyline></svg>';
        btnForward.addEventListener('click', function (ev) {
          ev.stopPropagation();
          self._navigateVersion('forward');
        });

        nav.appendChild(btnBack);
        nav.appendChild(badge);
        nav.appendChild(btnForward);

        const makeTip = function (targetId, text) {
          const tip = document.createElement('ha-tooltip');
          tip.setAttribute('placement', 'bottom');
          tip.setAttribute('for', targetId);
          tip.setAttribute('data-ha-tweaks', 'version-nav-tooltip');
          tip.textContent = text;
          return tip;
        };
        const tips = [
          makeTip('ha-tweaks-version-nav-back', 'Previous version'),
          makeTip('ha-tweaks-version-nav-badge', 'Click to browse all versions'),
          makeTip('ha-tweaks-version-nav-forward', 'Next version'),
        ];

        // Insert before Traces or the 3-dot dropdown in hass-subpage toolbar.
        const anchor =
          subpage.querySelector('ha-button[slot="toolbar-icon"]') ||
          subpage.querySelector('ha-dropdown[slot="toolbar-icon"]') ||
          subpage.querySelector('ha-button-menu[slot="toolbar-icon"]');
        if (anchor) {
          subpage.insertBefore(nav, anchor);
          tips.forEach(function (tip) {
            subpage.insertBefore(tip, anchor);
          });
        } else {
          subpage.appendChild(nav);
          tips.forEach(function (tip) {
            subpage.appendChild(tip);
          });
        }
        this._versionNavEl = nav;
        this._versionTooltips = tips;
      }
      this._syncVersionNav();
    },

    _syncVersionNav: function () {
      if (!this._versionNavEl) return;
      const show = !!this._available;
      this._versionNavEl.style.display = show ? 'inline-flex' : 'none';
      if (show) {
        this._updateNavUI();
      }
    },

    _removeVersionNav: function () {
      if (this._versionNavEl && this._versionNavEl.parentNode) {
        try {
          this._versionNavEl.parentNode.removeChild(this._versionNavEl);
        } catch (e) {
          // ignore
        }
      }
      this._versionNavEl = null;
      if (this._versionTooltips && this._versionTooltips.length) {
        this._versionTooltips.forEach(function (tip) {
          if (tip && tip.parentNode) {
            try {
              tip.parentNode.removeChild(tip);
            } catch (e) {
              // ignore
            }
          }
        });
      }
      this._versionTooltips = [];
    },

    _editorDisplayName: function (domain, routeId) {
      const kind = domain === 'script' ? 'Script' : 'Automation';
      try {
        const outer = this._getOuter();
        const alias = outer && outer.config && outer.config.alias;
        if (typeof alias === 'string' && alias) return kind + ' \u00b7 ' + alias;
      } catch (e) {
        // ignore
      }
      return kind + ' \u00b7 ' + routeId;
    },

    // Best-effort dirty check: when the editor exposes no dirty flag at
    // all the banner is omitted and the restore confirm strip still
    // carries the 'Unsaved changes will be lost' copy.
    _isEditorDirty: function () {
      let outer = null;
      let manual = null;
      try {
        outer = this._getOuter();
      } catch (e) {
        outer = null;
      }
      try {
        manual = this._findManualEditor(outer);
      } catch (e) {
        manual = null;
      }
      const cands = [outer, manual];
      for (let i = 0; i < cands.length; i++) {
        const ed = cands[i];
        if (!ed) continue;
        try {
          if (typeof ed.isDirty === 'function') {
            if (ed.isDirty()) return true;
          } else if (typeof ed.isDirty === 'boolean') {
            if (ed.isDirty) return true;
          } else if (typeof ed._dirty === 'boolean') {
            if (ed._dirty) return true;
          } else if (typeof ed.isDirtyState === 'boolean') {
            if (ed.isDirtyState) return true;
          }
        } catch (e) {
          // ignore
        }
      }
      return false;
    },

    openHistory: function () {
      if (this._modalOpen) return;
      let domain = null;
      let routeId = null;
      try {
        domain = this._editorDomain();
        routeId = this._editorId();
      } catch (e) {
        domain = null;
        routeId = null;
      }
      if (!domain || !routeId || routeId === 'new') return;
      const self = this;
      this._modalOpen = true;
      this._commits = [];
      this._rendered = 0;
      this._filter = '';
      try {
        this._lastFocused = document.activeElement;
      } catch (e) {
        this._lastFocused = null;
      }

      const backdrop = document.createElement('div');
      backdrop.setAttribute('data-ha-tweaks', 'version-history-backdrop');
      backdrop.style.cssText =
        'position:fixed;inset:0;z-index:999998;' +
        'background:transparent;' +
        'backdrop-filter:var(--ha-dialog-scrim-backdrop-filter,brightness(68%));' +
        '-webkit-backdrop-filter:var(--ha-dialog-scrim-backdrop-filter,brightness(68%));' +
        'margin:0;padding:0;border:0;';
      backdrop.addEventListener('click', function () {
        self._closeModal();
      });
      document.body.appendChild(backdrop);
      this._backdropEl = backdrop;

      const dialog = document.createElement('div');
      dialog.setAttribute('data-ha-tweaks', 'version-history-dialog');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', 'Version history');
      dialog.setAttribute('tabindex', '-1');
      dialog.style.cssText = [
        'position:fixed',
        'z-index:999999',
        'left:50%',
        'top:max(40px,env(safe-area-inset-top,0px))',
        'transform:translateX(-50%)',
        'width:min(580px,95vw)',
        'height:auto',
        'min-height:min(360px,calc(100dvh - 48px))',
        'max-height:calc(100dvh - 48px)',
        'display:flex',
        'flex-direction:column',
        'padding:0',
        'margin:0',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'border:0',
        'border-radius:var(--ha-border-radius-3xl,24px)',
        'box-shadow:var(--wa-shadow-l,0 12px 40px rgba(0,0,0,0.35))',
        'font-family:inherit',
        'overflow:hidden',
        'outline:none',
      ].join(';');

      const head = document.createElement('div');
      head.style.cssText = 'padding:20px 16px 4px 16px;flex:0 0 auto;';
      const title = document.createElement('div');
      title.textContent = 'Version history';
      title.style.cssText =
        'font-size:16px;font-weight:500;' +
        'color:var(--primary-text-color,#212121);';
      const sub = document.createElement('div');
      sub.textContent = this._editorDisplayName(domain, routeId);
      sub.style.cssText =
        'margin-top:2px;font-size:12px;' +
        'color:var(--secondary-text-color,#727272);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      head.appendChild(title);
      head.appendChild(sub);
      dialog.appendChild(head);

      let dirty = false;
      try {
        dirty = this._isEditorDirty();
      } catch (e) {
        dirty = false;
      }
      if (dirty) {
        const banner = document.createElement('div');
        banner.setAttribute('data-ha-tweaks', 'version-history-dirty');
        banner.textContent =
          'You have unsaved changes. Restoring a version will discard them.';
        banner.style.cssText =
          'margin:12px 16px 0 16px;padding:8px 12px;border-radius:8px;' +
          'font-size:12px;color:var(--warning-color,#ff9800);' +
          'background:rgba(255,152,0,0.12);';
        dialog.appendChild(banner);
      }

      const searchWrap = document.createElement('div');
      searchWrap.setAttribute('data-ha-tweaks', 'version-history-search-wrap');
      searchWrap.style.cssText =
        'display:none;padding:12px 16px 0 16px;flex:0 0 auto;';
      const search = document.createElement('input');
      search.type = 'text';
      search.setAttribute('data-ha-tweaks', 'version-history-search');
      search.setAttribute('aria-label', 'Search versions');
      search.placeholder = 'Search versions';
      search.autocomplete = 'off';
      search.spellcheck = false;
      search.style.cssText = [
        'width:100%',
        'height:40px',
        'padding:0 12px',
        'border:1px solid var(--ha-color-border-neutral-quiet,var(--divider-color,#e0e0e0))',
        'border-radius:var(--ha-border-radius-md,8px)',
        'background:var(--card-background-color,#ffffff)',
        'color:var(--primary-text-color,#212121)',
        'font-family:inherit',
        'font-size:14px',
        'outline:none',
      ].join(';');
      search.addEventListener('input', function (ev) {
        try {
          self._filter = String((ev.target && ev.target.value) || '');
          self._repaintList(domain, routeId);
        } catch (e) {
          // keep typing usable even if rendering fails once
        }
      });
      searchWrap.appendChild(search);
      dialog.appendChild(searchWrap);
      this._searchWrapEl = searchWrap;
      this._searchEl = search;

      const list = document.createElement('div');
      list.setAttribute('data-ha-tweaks', 'version-history-list');
      list.style.cssText =
        'flex:1 1 auto;overflow-y:auto;padding:8px 0 12px 0;min-height:120px;';
      dialog.appendChild(list);
      this._listEl = list;

      const progress = document.createElement('div');
      progress.setAttribute('data-ha-tweaks', 'version-history-progress');
      progress.style.cssText =
        'display:none;padding:0 16px 12px 16px;font-size:12px;' +
        'color:var(--secondary-text-color,#727272);flex:0 0 auto;';
      dialog.appendChild(progress);
      this._progressEl = progress;

      document.body.appendChild(dialog);
      this._dialogEl = dialog;

      this._onKeyDown = function (ev) {
        try {
          if (ev && (ev.key === 'Escape' || ev.key === 'Esc')) {
            ev.stopPropagation();
            self._closeModal();
          }
        } catch (e) {
          // ignore
        }
      };
      window.addEventListener('keydown', this._onKeyDown, { capture: true });

      this._renderSkeleton();
      try {
        dialog.focus({ preventScroll: true });
      } catch (e) {
        try {
          dialog.focus();
        } catch (ignore) {
          // Focus is best-effort; the modal stays pointer-usable.
        }
      }
      this._fetchHistory(domain, routeId);
    },

    _closeModal: function () {
      if (this._onKeyDown) {
        try {
          window.removeEventListener('keydown', this._onKeyDown, {
            capture: true,
          });
        } catch (e) {
          // ignore
        }
        this._onKeyDown = null;
      }
      if (this._moreObserver) {
        try {
          this._moreObserver.disconnect();
        } catch (e) {
          // ignore
        }
        this._moreObserver = null;
      }
      this._sentinel = null;
      if (this._dialogEl && this._dialogEl.parentNode) {
        try {
          this._dialogEl.parentNode.removeChild(this._dialogEl);
        } catch (e) {
          // ignore
        }
      }
      this._dialogEl = null;
      this._listEl = null;
      this._searchEl = null;
      this._searchWrapEl = null;
      this._progressEl = null;
      if (this._backdropEl && this._backdropEl.parentNode) {
        try {
          this._backdropEl.parentNode.removeChild(this._backdropEl);
        } catch (e) {
          // ignore
        }
      }
      this._backdropEl = null;
      this._commits = [];
      this._rendered = 0;
      this._filter = '';
      this._modalOpen = false;
      const last = this._lastFocused;
      this._lastFocused = null;
      try {
        if (last && last.isConnected && typeof last.focus === 'function') {
          last.focus({ preventScroll: true });
        }
      } catch (e) {
        try {
          if (last && typeof last.focus === 'function') last.focus();
        } catch (ignore) {
          // ignore
        }
      }
    },

    _clearList: function () {
      this._clearSentinel();
      if (!this._listEl) return;
      while (this._listEl.firstChild) {
        try {
          this._listEl.removeChild(this._listEl.firstChild);
        } catch (e) {
          break;
        }
      }
      this._rendered = 0;
    },

    _clearSentinel: function () {
      if (this._moreObserver) {
        try {
          this._moreObserver.disconnect();
        } catch (e) {
          // ignore
        }
        this._moreObserver = null;
      }
      if (this._sentinel && this._sentinel.parentNode) {
        try {
          this._sentinel.parentNode.removeChild(this._sentinel);
        } catch (e) {
          // ignore
        }
      }
      this._sentinel = null;
    },

    // Single skeleton row while the one history-metadata payload loads.
    _renderSkeleton: function () {
      if (!this._listEl) return;
      this._clearList();
      const row = document.createElement('div');
      row.setAttribute('data-ha-tweaks', 'version-history-loading');
      row.style.cssText =
        'display:flex;align-items:center;gap:16px;width:100%;' +
        'box-sizing:border-box;' +
        'padding:12px 16px;';
      const text = document.createElement('div');
      text.style.cssText = 'flex:1 1 auto;min-width:0;';
      const headline = document.createElement('div');
      headline.textContent = 'Loading history\u2026';
      headline.style.cssText =
        'font-size:14px;color:var(--primary-text-color,#212121);';
      const supporting = document.createElement('div');
      supporting.textContent = 'Fetching commits from Version Control\u2026';
      supporting.style.cssText =
        'margin-top:2px;font-size:12px;' +
        'color:var(--secondary-text-color,#727272);';
      text.appendChild(headline);
      text.appendChild(supporting);
      row.appendChild(text);
      this._listEl.appendChild(row);
    },

    _renderEmpty: function () {
      if (!this._listEl) return;
      this._clearList();
      if (this._searchWrapEl) this._searchWrapEl.style.display = 'none';
      const row = document.createElement('div');
      row.setAttribute('data-ha-tweaks', 'version-history-empty');
      row.style.cssText =
        'display:flex;align-items:center;gap:16px;width:100%;' +
        'box-sizing:border-box;' +
        'padding:20px 16px;color:var(--secondary-text-color,#727272);';
      const text = document.createElement('div');
      text.style.cssText = 'min-width:0;';
      const headline = document.createElement('div');
      headline.textContent = 'No saved versions yet';
      headline.style.cssText =
        'font-size:14px;color:var(--primary-text-color,#212121);';
      const supporting = document.createElement('div');
      supporting.textContent =
        'Changes to this automation or script will appear here once they are saved.';
      supporting.style.cssText = 'margin-top:2px;font-size:12px;color:inherit;';
      text.appendChild(headline);
      text.appendChild(supporting);
      row.appendChild(text);
      this._listEl.appendChild(row);
    },

    _renderError: function (message, domain, routeId, showRetry) {
      const self = this;
      if (!this._listEl) return;
      this._clearList();
      if (this._searchWrapEl) this._searchWrapEl.style.display = 'none';
      const row = document.createElement('div');
      row.setAttribute('data-ha-tweaks', 'version-history-error');
      row.style.cssText =
        'display:flex;align-items:center;gap:16px;width:100%;' +
        'box-sizing:border-box;' +
        'padding:20px 16px;';
      const text = document.createElement('div');
      text.style.cssText = 'flex:1 1 auto;min-width:0;';
      const headline = document.createElement('div');
      headline.textContent = message || "Couldn't load history";
      headline.style.cssText =
        'font-size:14px;color:var(--primary-text-color,#212121);';
      text.appendChild(headline);
      row.appendChild(text);
      if (showRetry !== false) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Retry';
        retry.setAttribute('data-ha-tweaks', 'version-history-retry');
        retry.style.cssText =
          'flex:0 0 auto;border:0;background:transparent;cursor:pointer;' +
          'font-family:inherit;font-size:13px;font-weight:500;' +
          'color:var(--primary-color,#03a9f4);padding:8px;';
        retry.addEventListener('click', function () {
          try {
            self._renderSkeleton();
            self._fetchHistory(domain, routeId);
          } catch (e) {
            // ignore
          }
        });
        row.appendChild(retry);
      }
      this._listEl.appendChild(row);
    },

    // The Version Control addon keeps every automation and script in the
    // same YAML file, so /history-metadata returns commits for the whole
    // file. The background scan already filters those down to the commits
    // that changed this automation (the same list the nav bar steps
    // through), so the popup reuses it instead of showing unrelated edits.
    _fetchHistory: function (domain, routeId) {
      const vcId = VcClient.vcIdFor(domain, routeId);
      const scan = this._historyScan;
      const restart = !scan || scan.vcId !== vcId;
      const resume = !restart && !scan.complete && !this._isScanningCommits;
      this._historyScanError = false;
      if (restart) {
        this._navCommits = [];
        this._versionContentCache = {};
        this._commits = [];
        this._renderSkeleton();
        this._startHistoryScan(domain, routeId);
      } else {
        this._commits = (this._navCommits || []).slice();
        if (this._commits.length) {
          this._repaintList(domain, routeId);
        } else if (scan.complete) {
          this._renderEmpty();
        } else {
          this._renderSkeleton();
        }
        if (resume) {
          this._isScanningCommits = true;
          this._scanHistoryWindow();
        }
      }
      this._updateScanProgress();
      // Hand focus to search once it appears and the user has not moved
      // focus elsewhere meanwhile.
      try {
        if (
          this._commits.length > 8 &&
          this._searchEl &&
          this._dialogEl &&
          (document.activeElement === this._dialogEl ||
            document.activeElement === document.body)
        ) {
          this._searchEl.focus({ preventScroll: true });
        }
      } catch (e) {
        // ignore
      }
    },

    // Append versions the background scan found after the popup opened.
    // Repaint only when the filter changes or nothing is on screen yet, so
    // the user's scroll position survives.
    _syncHistoryRows: function () {
      if (!this._modalOpen) return;
      const domain = this._editorDomain();
      const routeId = this._editorId();
      if (!domain || !routeId) return;
      const all = (this._navCommits || []).slice();
      const hasFilter = !!String(this._filter || '').trim();
      if (this._searchWrapEl) {
        this._searchWrapEl.style.display = all.length > 8 ? '' : 'none';
      }
      if (!all.length) {
        if (this._historyScan && this._historyScan.complete && !hasFilter) {
          this._renderEmpty();
        }
        this._updateScanProgress();
        return;
      }
      if (hasFilter || this._rendered === 0 || this._rendered > all.length) {
        this._commits = all;
        this._repaintList(domain, routeId);
        this._updateScanProgress();
        return;
      }
      this._commits = all;
      const list = this._listEl;
      if (!list) {
        this._updateScanProgress();
        return;
      }
      const wasAtBottom =
        list &&
        list.scrollHeight > list.clientHeight + 1 &&
        list.scrollHeight - list.scrollTop - list.clientHeight < 48;
      if (this._sentinel && this._sentinel.parentNode) {
        try {
          this._sentinel.parentNode.removeChild(this._sentinel);
        } catch (e) {
          // ignore
        }
        this._sentinel = null;
      }
      const canRestore = !this._isShowRoute() && VcClient.isAdmin();
      for (let i = this._rendered; i < all.length; i++) {
        try {
          list.appendChild(
            this._makeCommitRow(all[i], domain, routeId, canRestore)
          );
        } catch (e) {
          // one bad row must not block the rest
        }
      }
      this._rendered = all.length;
      this._clearSentinel();
      if (list && wasAtBottom) list.scrollTop = list.scrollHeight;
      this._updateScanProgress();
    },

    _updateScanProgress: function () {
      const el = this._progressEl;
      if (!el) return;
      if (!this._modalOpen || this._historyScanError || !this._isScanningCommits) {
        el.style.display = 'none';
        return;
      }
      el.style.display = '';
      const scan = this._historyScan;
      if (!scan || !scan.list || !scan.list.length) {
        el.textContent = 'Loading versions...';
      } else {
        el.textContent =
          'Scanning ' + scan.index + ' of ' + scan.list.length + ' commits...';
      }
    },

    _filteredCommits: function () {
      const q = String(this._filter || '')
        .trim()
        .toLowerCase();
      if (!q) return this._commits;
      return this._commits.filter(function (c) {
        const hay = [c && c.message, c && c.author, c && c.hash]
          .join(' ')
          .toLowerCase();
        return hay.indexOf(q) >= 0;
      });
    },

    _repaintList: function (domain, routeId) {
      if (!this._listEl) return;
      this._clearList();
      if (this._searchWrapEl) {
        this._searchWrapEl.style.display =
          this._commits.length > 8 ? '' : 'none';
      }
      const filtered = this._filteredCommits();
      if (!filtered.length) {
        if (String(this._filter || '').trim()) {
          this._renderError('No versions match this search.', domain, routeId, false);
        } else {
          this._renderEmpty();
        }
        return;
      }
      let canRestore = false;
      try {
        canRestore = !this._isShowRoute() && VcClient.isAdmin();
      } catch (e) {
        canRestore = false;
      }
      this._appendRows(domain, routeId, canRestore, filtered);
      this._setupSentinel(domain, routeId, canRestore, filtered);
    },

    _formatWhen: function (commit) {
      try {
        const raw = commit && commit.date;
        if (!raw) return '';
        const d = new Date(raw);
        if (isNaN(d.getTime())) return String(raw);
        return d.toLocaleString();
      } catch (e) {
        try {
          return String((commit && commit.date) || '');
        } catch (ignore) {
          return '';
        }
      }
    },

    _makeCommitRow: function (commit, domain, routeId, canRestore) {
      const self = this;
      const row = document.createElement('div');
      row.setAttribute('data-ha-tweaks', 'version-history-row');
      row.style.cssText =
        'display:flex;align-items:center;gap:16px;width:100%;' +
        'box-sizing:border-box;' +
        'padding:12px 16px;';

      const text = document.createElement('div');
      text.style.cssText = 'flex:1 1 auto;min-width:0;';
      const headline = document.createElement('div');
      let message = 'No message';
      try {
        const raw = commit && commit.message ? String(commit.message) : '';
        message = (raw.split('\n')[0] || 'No message').trim() || 'No message';
      } catch (e) {
        message = 'No message';
      }
      headline.textContent = message;
      headline.style.cssText =
        'font-size:14px;line-height:1.35;' +
        'color:var(--primary-text-color,#212121);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      headline.title = message;
      const supporting = document.createElement('div');
      let shortHash = '';
      try {
        shortHash = commit && commit.hash ? String(commit.hash).slice(0, 7) : '';
      } catch (e) {
        shortHash = '';
      }
      const author =
        commit && commit.author ? String(commit.author) : 'Unknown';
      const when = this._formatWhen(commit);
      supporting.textContent = [when, author, shortHash]
        .filter(Boolean)
        .join(' \u00b7 ');
      supporting.style.cssText =
        'margin-top:2px;font-size:12px;' +
        'color:var(--secondary-text-color,#727272);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      text.appendChild(headline);
      text.appendChild(supporting);
      row.appendChild(text);

      if (canRestore) {
        const actions = document.createElement('div');
        actions.setAttribute('data-ha-tweaks', 'version-history-actions');
        actions.style.cssText =
          'flex:0 0 auto;display:flex;align-items:center;gap:4px;';
        row.appendChild(actions);

        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.textContent = 'Preview';
        previewBtn.setAttribute('data-ha-tweaks', 'version-history-preview');
        previewBtn.style.cssText =
          'border:0;background:transparent;cursor:pointer;' +
          'font-family:inherit;font-size:13px;font-weight:500;' +
          'color:var(--primary-color,#03a9f4);padding:8px;';
        previewBtn.addEventListener('click', function (ev) {
          try {
            ev.stopPropagation();
          } catch (e) {}
          self._previewCommitFromModal(commit);
        });
        actions.appendChild(previewBtn);

        const restoreWrap = document.createElement('div');
        restoreWrap.setAttribute('data-ha-tweaks', 'version-history-restore-wrap');
        restoreWrap.style.cssText = 'display:flex;align-items:center;';
        actions.appendChild(restoreWrap);
        this._paintRestoreButton(restoreWrap, row, commit, domain, routeId);
      }
      return row;
    },

    _previewCommitFromModal: function (commit) {
      if (!commit) return;
      this._closeModal();
      let idx = -1;
      for (let i = 0; i < this._navCommits.length; i++) {
        if (this._navCommits[i].hash === commit.hash) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        this._navCommits.push(commit);
        idx = this._navCommits.length - 1;
      }
      this._currentIndex = idx;
      this._loadVersionAtCommit(commit);
    },

    _paintRestoreButton: function (actions, row, commit, domain, routeId) {
      const self = this;
      while (actions.firstChild) {
        try {
          actions.removeChild(actions.firstChild);
        } catch (e) {
          break;
        }
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Restore';
      btn.setAttribute('data-ha-tweaks', 'version-history-restore');
      try {
        const short =
          commit && commit.hash ? String(commit.hash).slice(0, 7) : '';
        if (short) btn.setAttribute('aria-label', 'Restore version ' + short);
      } catch (e) {
        // ignore
      }
      btn.style.cssText =
        'border:0;background:transparent;cursor:pointer;' +
        'font-family:inherit;font-size:13px;font-weight:500;' +
        'color:var(--primary-color,#03a9f4);padding:8px;';
      btn.addEventListener('click', function () {
        try {
          self._paintRestoreConfirm(actions, row, commit, domain, routeId);
        } catch (e) {
          // ignore
        }
      });
      actions.appendChild(btn);
    },

    _paintRestoreConfirm: function (actions, row, commit, domain, routeId) {
      const self = this;
      while (actions.firstChild) {
        try {
          actions.removeChild(actions.firstChild);
        } catch (e) {
          break;
        }
      }
      const strip = document.createElement('div');
      strip.setAttribute('data-ha-tweaks', 'version-history-confirm');
      strip.style.cssText = 'display:flex;align-items:center;gap:4px;';
      const copy = document.createElement('span');
      copy.textContent = 'Unsaved changes will be lost.';
      copy.style.cssText =
        'font-size:12px;color:var(--secondary-text-color,#727272);' +
        'margin-right:4px;white-space:nowrap;';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      cancel.style.cssText =
        'border:0;background:transparent;cursor:pointer;' +
        'font-family:inherit;font-size:13px;font-weight:500;' +
        'color:var(--secondary-text-color,#727272);padding:8px;';
      cancel.addEventListener('click', function () {
        try {
          self._paintRestoreButton(actions, row, commit, domain, routeId);
        } catch (e) {
          // ignore
        }
      });
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.textContent = 'Restore version';
      confirm.setAttribute('data-ha-tweaks', 'version-history-confirm-go');
      confirm.style.cssText =
        'border:0;background:transparent;cursor:pointer;' +
        'font-family:inherit;font-size:13px;font-weight:500;' +
        'color:var(--error-color,#db4437);padding:8px;';
      confirm.addEventListener('click', function () {
        try {
          confirm.disabled = true;
          cancel.disabled = true;
          confirm.textContent = 'Restoring\u2026';
          self._doRestore(actions, row, commit, domain, routeId);
        } catch (e) {
          // ignore
        }
      });
      strip.appendChild(copy);
      strip.appendChild(cancel);
      strip.appendChild(confirm);
      actions.appendChild(strip);
    },

    _doRestore: function (actions, row, commit, domain, routeId) {
      const self = this;
      const kind = VcClient.kindFor(domain);
      const vcId = VcClient.vcIdFor(domain, routeId);
      const path =
        '/api/' + kind + '/' + encodeURIComponent(vcId) + '/restore';
      VcClient.vcFetch(path, {
        method: 'POST',
        body: { commitHash: commit && commit.hash },
      })
        .then(function (res) {
          if (!res) throw new Error('empty response');
          if (!res.ok) throw new Error('http ' + res.status);
          return res.json();
        })
        .then(function (json) {
          if (!json || json.success === false) {
            throw new Error(
              (json && (json.error || json.message)) || 'restore failed'
            );
          }
          let msg = 'Version restored';
          try {
            if (json && json.message) msg = String(json.message);
          } catch (e) {
            // keep default
          }
          toast(msg);
          self._closeModal();
          self._refreshAfterRestore();
        })
        .catch(function (err) {
          // Keep the modal open with an inline error + Retry.
          try {
            while (actions.firstChild) {
              actions.removeChild(actions.firstChild);
            }
          } catch (e) {
            // ignore
          }
          const wrap = document.createElement('div');
          wrap.setAttribute('data-ha-tweaks', 'version-history-restore-error');
          wrap.style.cssText = 'display:flex;align-items:center;gap:4px;';
          const copy = document.createElement('span');
          let msg = 'Restore failed';
          try {
            if (err && err.message) msg = 'Restore failed: ' + err.message;
          } catch (e) {
            // keep default
          }
          copy.textContent = msg;
          copy.style.cssText =
            'font-size:12px;color:var(--error-color,#db4437);' +
            'margin-right:4px;white-space:nowrap;';
          const retry = document.createElement('button');
          retry.type = 'button';
          retry.textContent = 'Retry';
          retry.style.cssText =
            'border:0;background:transparent;cursor:pointer;' +
            'font-family:inherit;font-size:13px;font-weight:500;' +
            'color:var(--error-color,#db4437);padding:8px;';
          retry.addEventListener('click', function () {
            try {
              self._paintRestoreConfirm(actions, row, commit, domain, routeId);
            } catch (e) {
              // ignore
            }
          });
          wrap.appendChild(copy);
          wrap.appendChild(retry);
          actions.appendChild(wrap);
        });
    },

    _appendRows: function (domain, routeId, canRestore, filtered) {
      if (!this._listEl) return;
      const PAGE = 25;
      const target = Math.min(
        filtered.length,
        this._rendered === 0 ? 50 : this._rendered + PAGE
      );
      // Drop the sentinel while appending so rows stay in order.
      if (this._sentinel && this._sentinel.parentNode) {
        try {
          this._sentinel.parentNode.removeChild(this._sentinel);
        } catch (e) {
          // ignore
        }
        this._sentinel = null;
      }
      for (let i = this._rendered; i < target; i++) {
        try {
          this._listEl.appendChild(
            this._makeCommitRow(filtered[i], domain, routeId, canRestore)
          );
        } catch (e) {
          // one bad commit must not block the rest
        }
      }
      this._rendered = target;
    },

    _setupSentinel: function (domain, routeId, canRestore, filtered) {
      this._clearSentinel();
      if (!this._listEl || this._rendered >= filtered.length) return;
      if (typeof IntersectionObserver === 'undefined') {
        // No observer support: render everything (bounded, fault-isolated).
        this._appendRows(domain, routeId, canRestore, filtered);
        return;
      }
      const self = this;
      const sentinel = document.createElement('div');
      sentinel.setAttribute('data-ha-tweaks', 'version-history-sentinel');
      sentinel.style.cssText = 'height:1px;';
      this._listEl.appendChild(sentinel);
      this._sentinel = sentinel;
      try {
        const obs = new IntersectionObserver(
          function (entries) {
            try {
              for (let i = 0; i < entries.length; i++) {
                if (entries[i].isIntersecting) {
                  self._appendRows(domain, routeId, canRestore, filtered);
                  if (self._rendered >= filtered.length) {
                    self._clearSentinel();
                  } else {
                    // _appendRows removes the old sentinel, so arm a fresh
                    // one. Without this the list stopped after one extra
                    // page (75 rows) no matter how many commits existed.
                    self._setupSentinel(
                      domain,
                      routeId,
                      canRestore,
                      filtered
                    );
                  }
                  break;
                }
              }
            } catch (e) {
              // ignore
            }
          },
          { root: this._listEl, rootMargin: '200px' }
        );
        obs.observe(sentinel);
        this._moreObserver = obs;
      } catch (e) {
        this._moreObserver = null;
      }
    },

    _refreshAfterRestore: function () {
      let done = false;
      try {
        const outer = this._getOuter();
        const cands = ['loadAutomation', 'loadScript', 'refresh'];
        for (let i = 0; i < cands.length; i++) {
          try {
            if (outer && typeof outer[cands[i]] === 'function') {
              outer[cands[i]]();
              done = true;
              break;
            }
          } catch (e) {
            // try the next candidate
          }
        }
      } catch (e) {
        // fall through to reload
      }
      if (!done) {
        try {
          window.location.reload();
        } catch (e) {
          // ignore
        }
      }
    },
  };

  /* ================================================================
   * Esc leaves Lovelace edit mode
   * - While a dashboard is in edit mode, Escape does what the Done
   *   button does: it leaves edit mode and drops the undo history.
   * - Only when nothing else owns the key. Open dialogs (card editor,
   *   more-info, quick bar, confirmations), dropdown menus, our own
   *   menus and settings panel, an active sidebar drag, and text fields
   *   keep Escape for themselves, so closing one of them never leaves
   *   edit mode as well.
   * - Exits through Home Assistant's own exit-edit-mode button (the Done
   *   button), and falls back to lovelace.setEditMode(false) when a build
   *   renders edit mode without it.
   * ================================================================ */
  const EscapeExitsEditModeTweak = {
    id: 'escape-exits-edit-mode',
    name: 'Esc leaves dashboard edit mode',
    description: 'Press Escape while editing a dashboard instead of Done.',
    newIn: '1.22.34',
    defaultEnabled: true,

    _onKeyDown: null,
    _ownOverlays:
      '[data-ha-tweaks="settings-dialog"],[data-ha-tweaks="automation-menu"],' +
      '[data-ha-tweaks="editor-row-menu"],[data-ha-tweaks="dashboard-empty-menu"],' +
      '[data-ha-tweaks="delete-dialog"]',
    _overlayTags:
      'ha-dialog,ha-adaptive-dialog,ha-more-info-dialog,ha-quick-bar,' +
      'ha-dropdown,ha-menu,mwc-menu',

    init: function () {
      const self = this;
      this._onKeyDown = function (ev) {
        try {
          self._handleKeyDown(ev);
        } catch (e) {
          // never take Escape away from the rest of the page
        }
      };
      // Capture: this runs before Home Assistant's own dialogs and menus
      // handle the key, so the checks below still see them open.
      window.addEventListener('keydown', this._onKeyDown, { capture: true });
    },

    destroy: function () {
      if (this._onKeyDown) {
        window.removeEventListener('keydown', this._onKeyDown, {
          capture: true,
        });
        this._onKeyDown = null;
      }
    },

    _handleKeyDown: function (ev) {
      if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing) return;
      if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
      if (ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;

      const root = this._findEditingRoot();
      if (!root) return;

      const path =
        typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
      if (this._keepsEscape(path, path[0] || ev.target)) return;
      if (this._keyBelongsToOverlay()) return;

      if (!this._exitEditMode(root)) return;

      try {
        if (ev.cancelable) ev.preventDefault();
      } catch (e) {
        // ignore
      }
    },

    // Anything already using Escape keeps it: open dialogs and menus, the
    // settings panel, our own menus, and the sidebar drag. Tweak 1 marks the
    // key handled itself; the rest are caught here while they are still open
    // (window capture runs first) or through their own preventDefault.
    _keyBelongsToOverlay: function () {
      try {
        if (SettingsModal._open) return true;
      } catch (e) {
        // ignore
      }
      try {
        if (SidebarDragTweak._drag) return true;
      } catch (e) {
        // ignore
      }
      try {
        if (document.querySelector(this._ownOverlays)) return true;
      } catch (e) {
        // ignore
      }
      const overlayTags = this._overlayTags;
      let found = [];
      try {
        found = querySelectorAllDeep(overlayTags) || [];
      } catch (e) {
        found = [];
      }
      for (let j = 0; j < found.length; j++) {
        try {
          if (found[j].open === true) return true;
        } catch (e) {
          // next element
        }
      }
      return false;
    },

    _keepsEscape: function (path, target) {
      try {
        if (target && target.isContentEditable) return true;
      } catch (e) {
        // ignore
      }
      for (let i = 0; i < (path || []).length; i++) {
        const el = path[i];
        if (!el || typeof el !== 'object') continue;
        let tag = '';
        try {
          tag = String(el.tagName || '').toUpperCase();
        } catch (e) {
          tag = '';
        }
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'OPTION' ||
          tag.indexOf('DIALOG') >= 0 ||
          tag.indexOf('MENU') >= 0 ||
          tag.indexOf('DROPDOWN') >= 0 ||
          tag.indexOf('POPUP') >= 0 ||
          tag === 'HA-QUICK-BAR' ||
          tag === 'HA-MORE-INFO' ||
          tag === 'MORE-INFO-CONTENT'
        ) {
          return true;
        }
        try {
          if (el.getAttribute && el.getAttribute('data-ha-tweaks')) return true;
        } catch (e) {
          // ignore
        }
        try {
          if (el.isContentEditable) return true;
        } catch (e) {
          // ignore
        }
      }
      return false;
    },

    _isEditing: function (root) {
      try {
        if (root.lovelace && root.lovelace.editMode === true) return true;
      } catch (e) {
        // ignore
      }
      // Older/newer builds may keep edit mode elsewhere; the Done button is
      // the one thing edit mode always renders.
      try {
        return !!(
          root.shadowRoot && root.shadowRoot.querySelector('.exit-edit-mode')
        );
      } catch (e) {
        return false;
      }
    },

    _findEditingRoot: function () {
      try {
        const direct = document.querySelector('hui-root');
        if (direct && this._isEditing(direct)) return direct;
      } catch (e) {
        // ignore
      }
      let roots = [];
      try {
        roots = querySelectorAllDeep('hui-root') || [];
      } catch (e) {
        roots = [];
      }
      for (let i = 0; i < roots.length; i++) {
        if (this._isEditing(roots[i])) return roots[i];
      }
      return null;
    },

    _exitEditMode: function (root) {
      // The Done button is Home Assistant's own exit: it leaves edit mode and
      // clears the undo history, and it has kept this class across releases.
      try {
        const button =
          root.shadowRoot && root.shadowRoot.querySelector('.exit-edit-mode');
        if (button && typeof button.click === 'function') {
          button.click();
          return true;
        }
      } catch (e) {
        // fall through to the API
      }
      try {
        const lovelace = root.lovelace;
        if (lovelace && typeof lovelace.setEditMode === 'function') {
          lovelace.setEditMode(false);
          return true;
        }
      } catch (e) {
        // ignore
      }
      return false;
    },
  };

  /* ================================================================
   * Copy entity ID in the entity popup
   * - One icon button in the popup header, immediately left of the
   *   settings gear. Clicking it copies the entity id, for example
   *   sensor.hallway_sensor_colors, to the clipboard.
   * - Home Assistant re-renders the header whenever the popup changes
   *   page, which takes the button with it, so the observer puts it
   *   back. Only the popup's first page shows it.
   * ================================================================ */
  const MDI_CONTENT_COPY =
    'M19,21H8V7H19M19,5H8A2,2 0 0,0 6,7V21A2,2 0 0,0 8,23H19A2,2 0 0,0 21,21V7A2,2 0 0,0 19,5M16,1H4A2,2 0 0,0 2,3V17H4V3H16V1Z';

  // Home Assistant on a plain HTTP address (for example
  // http://192.168.1.4:8123) is not a secure context, so navigator.clipboard
  // is missing there and a copy has to go through the browser's old copy
  // command.
  //
  // The entity popup is a modal dialog in the top layer, and everything
  // outside it is inert, so a text field down in the page cannot take the
  // selection. Home Assistant had the same bug in its own dialogs and fixed
  // it by putting the field inside the dialog, so that is the first thing
  // tried here.
  function deepActiveElement() {
    let el = document.activeElement;
    let guard = 0;
    while (el && el.shadowRoot && el.shadowRoot.activeElement && guard++ < 10) {
      el = el.shadowRoot.activeElement;
    }
    return el;
  }

  // Walk the open shadow roots under the popup and return its native
  // <dialog open> element. That element is the one tree the browser keeps
  // interactive while the popup is open.
  function findNativeDialog(start) {
    if (!start) return null;
    const queue = [];
    try {
      if (start.shadowRoot) queue.push(start.shadowRoot);
    } catch (e) {
      return null;
    }
    let guard = 0;
    while (queue.length && guard++ < 600) {
      const root = queue.shift();
      let found = null;
      try {
        found = root.querySelector('dialog[open]');
      } catch (e) {
        found = null;
      }
      if (found) return found;
      let nodes = [];
      try {
        nodes = root.querySelectorAll('*');
      } catch (e) {
        nodes = [];
      }
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].shadowRoot) queue.push(nodes[i].shadowRoot);
      }
    }
    return null;
  }

  // Select the text in a field inside the open dialog and copy it. Returns
  // true only when the field really took focus and the copy command reported
  // success.
  function copyThroughField(text, container) {
    if (!container || typeof container.appendChild !== 'function') return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    // Safari will not copy from a field it considers not drawn, so no
    // opacity 0 here: a 1px transparent field for a moment instead.
    ta.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;margin:0;' +
      'font-size:16px;color:transparent;background:transparent;caret-color:transparent;' +
      'resize:none;overflow:hidden;';
    try {
      container.appendChild(ta);
      ta.focus();
      const focused = deepActiveElement() === ta;
      try {
        const range = document.createRange();
        range.selectNodeContents(ta);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } catch (e) {
        // the field's own select below still covers most browsers
      }
      ta.select();
      try {
        ta.setSelectionRange(0, String(text).length);
      } catch (e) {
        // ignore
      }
      const ok =
        typeof document.execCommand === 'function'
          ? document.execCommand('copy')
          : false;
      if (focused && ok) return true;
    } catch (e) {
      // try the next container
    } finally {
      try {
        if (ta.parentNode) ta.parentNode.removeChild(ta);
      } catch (e) {
        // ignore
      }
    }
    return false;
  }

  async function copyTextToClipboard(text, host, dialogEl) {
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        try {
          await navigator.clipboard.writeText(text);
          return true;
        } catch (e) {
          // fall through to the browser's old copy command
        }
      }
    } catch (e) {
      // fall through to the browser's old copy command
    }

    // Inside the popup first, then the popup's native dialog, then whatever
    // holds focus. All three sit outside the inert part of the page.
    const containers = [];
    if (host) containers.push(host);
    try {
      const native = findNativeDialog(dialogEl);
      if (native) containers.push(native);
    } catch (e) {
      // keep the list as it is
    }
    try {
      const active = deepActiveElement();
      const root = active && active.getRootNode ? active.getRootNode() : null;
      if (root && root.nodeType !== 9) containers.push(root);
    } catch (e) {
      // keep the list as it is
    }
    for (let i = 0; i < containers.length; i++) {
      if (copyThroughField(text, containers[i])) return true;
    }

    // Older builds without a native dialog: select the text inside the popup
    // instead, where a selection still works.
    try {
      if (host && host.parentNode) {
        const span = document.createElement('span');
        span.textContent = text;
        span.style.cssText =
          'position:fixed;top:0;left:0;font-size:16px;color:transparent;';
        host.appendChild(span);
        const range = document.createRange();
        range.selectNodeContents(span);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const copied =
          typeof document.execCommand === 'function'
            ? document.execCommand('copy')
            : false;
        selection.removeAllRanges();
        span.remove();
        if (copied) return true;
      }
    } catch (e) {
      // fall through to the textarea
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok =
        typeof document.execCommand === 'function'
          ? document.execCommand('copy')
          : false;
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  // The entity popup is modal, and Home Assistant's notification manager
  // renders underneath it, so a hass-notification never shows while the
  // popup is open. A toast of our own opens in the top layer above it, and
  // it is the same component the app uses, so it looks and times out the
  // same way.
  function showPopupToast(host, message) {
    try {
      const toast = document.createElement('ha-toast');
      if (typeof toast.show === 'function') {
        toast.labelText = message;
        toast.timeoutMs = 2500;
        toast.addEventListener('toast-closed', function () {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        });
        (host || document.body).appendChild(toast);
        toast.show();
        return true;
      }
    } catch (e) {
      // fall through to the app's notification event
    }
    try {
      const app = document.querySelector('home-assistant') || document.body;
      app.dispatchEvent(
        new CustomEvent('hass-notification', {
          detail: { message: message },
          bubbles: true,
          composed: true,
        })
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  const CopyEntityIdTweak = {
    id: 'copy-entity-id',
    name: 'Copy entity ID in the popup',
    description: 'A copy button in the entity popup header, left of the gear.',
    newIn: '1.25.0',
    defaultEnabled: true,

    _btn: null,
    _dialog: null,
    _observer: null,
    _onOpen: null,
    _retryTimer: null,
    _ensureTimer: null,

    init: function () {
      const self = this;
      this._onOpen = function () {
        try {
          self._scheduleEnsure();
        } catch (e) {
          // ignore
        }
      };
      // Capture: any card or row that opens the popup fires this on its way
      // up to the app.
      window.addEventListener('hass-more-info', this._onOpen, {
        capture: true,
      });
      this._scheduleEnsure();
    },

    destroy: function () {
      if (this._onOpen) {
        window.removeEventListener('hass-more-info', this._onOpen, {
          capture: true,
        });
        this._onOpen = null;
      }
      if (this._retryTimer) clearTimeout(this._retryTimer);
      this._retryTimer = null;
      if (this._ensureTimer) clearTimeout(this._ensureTimer);
      this._ensureTimer = null;
      this._disconnect();
      this._removeButton();
      this._dialog = null;
    },

    onNavigate: function () {
      this._scheduleEnsure();
    },

    // The popup is often still being created when hass-more-info fires, so
    // try once now and a few more times over the next second.
    _scheduleEnsure: function () {
      const self = this;
      try {
        this._ensure();
      } catch (e) {
        // ignore
      }
      let tries = 0;
      if (this._retryTimer) clearTimeout(this._retryTimer);
      const tick = function () {
        tries++;
        try {
          self._ensure();
        } catch (e) {
          // ignore
        }
        if (tries < 10 && !self._btn) {
          self._retryTimer = setTimeout(tick, 100);
        } else {
          self._retryTimer = null;
        }
      };
      this._retryTimer = setTimeout(tick, 100);
    },

    _ensure: function () {
      const dialog = this._findDialog();
      if (!dialog) {
        this._dialog = null;
        this._disconnect();
        this._removeButton();
        return;
      }
      if (dialog !== this._dialog) {
        this._dialog = dialog;
        this._observe(dialog);
      }
      if (!this._onFirstPage(dialog)) {
        this._removeButton();
        return;
      }
      const host = this._headerHost(dialog);
      try {
        if (this._btn && host && this._btn.parentNode === host && this._btn.isConnected) {
          return;
        }
      } catch (e) {
        // fall through and put it back
      }
      this._insert(host);
    },

    // ha-more-info-dialog lives inside one of the app's shadow roots, so a
    // plain document lookup misses it. Walk open roots until it shows up.
    _findDialog: function () {
      try {
        if (this._dialog && this._dialog.isConnected) return this._dialog;
      } catch (e) {
        // walk below
      }
      const hits = [];
      function collect(root) {
        if (!root) return;
        let direct = [];
        try {
          direct = root.querySelectorAll('ha-more-info-dialog');
        } catch (e) {
          direct = [];
        }
        for (let i = 0; i < direct.length; i++) hits.push(direct[i]);
        let nodes = [];
        try {
          nodes = root.querySelectorAll('*');
        } catch (e) {
          nodes = [];
        }
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (node && node.shadowRoot) collect(node.shadowRoot);
        }
      }
      try {
        collect(document);
      } catch (e) {
        return null;
      }
      // During a close/open swap two can exist for a moment; the open one wins.
      for (let i = 0; i < hits.length; i++) {
        try {
          if (hits[i]._open) return hits[i];
        } catch (e) {
          // keep looking
        }
      }
      return hits[0] || null;
    },

    // Same rule as the popup's arrow shortcuts: the first page is the entity
    // itself. Settings, History, Details and Related keep their own headers.
    _onFirstPage: function (dialog) {
      try {
        const view = new URLSearchParams(window.location.search).get(
          'more-info-view'
        );
        if (view && view !== 'info') return false;
      } catch (e) {
        // fall through to the dialog
      }
      try {
        if (typeof dialog._currView === 'string' && dialog._currView !== 'info') {
          return false;
        }
        if (Array.isArray(dialog._childViewStack) && dialog._childViewStack.length) {
          return false;
        }
      } catch (e) {
        // ignore
      }
      return true;
    },

    // The header actions are light-DOM children of the dialog inside the
    // more-info dialog's shadow root: ha-adaptive-dialog on current builds,
    // ha-dialog on older ones.
    _headerHost: function (dialog) {
      try {
        const root = dialog && dialog.shadowRoot;
        if (root) {
          const adaptive = root.querySelector('ha-adaptive-dialog');
          if (adaptive) return adaptive;
          const plain = root.querySelector('ha-dialog');
          if (plain) return plain;
        }
      } catch (e) {
        // fall through to the dialog itself
      }
      return dialog;
    },

    _insert: function (host) {
      if (!host) return;
      const self = this;
      if (!this._btn) {
        const btn = document.createElement('ha-icon-button');
        btn.setAttribute('data-ha-tweaks', 'copy-entity-id');
        btn.path = MDI_CONTENT_COPY;
        btn.label = 'Copy entity ID';
        // A touch smaller than the header's other icons (20px against 24px),
        // so it reads as a light extra beside the gear.
        btn.style.setProperty('--mdc-icon-size', '20px');
        btn.addEventListener('click', function (ev) {
          try {
            if (ev.preventDefault) ev.preventDefault();
            if (ev.stopPropagation) ev.stopPropagation();
          } catch (e) {
            // ignore
          }
          self._copy();
        });
        this._btn = btn;
      }
      let slotName = 'headerActionItems';
      let gear = null;
      try {
        const overflow = this._findOverflow(host);
        gear = this._findSettingsButton(overflow);
        const anchor = gear || overflow;
        const attr = anchor && anchor.getAttribute('slot');
        if (attr) slotName = attr;
      } catch (e) {
        // keep the default
      }
      // Take the gear's slot name: "headerActionItems" on current builds,
      // "actionItems" on older headers, so the button never lands at the
      // bottom of the dialog.
      this._btn.setAttribute('slot', slotName);
      try {
        if (gear && gear.parentNode === host) {
          host.insertBefore(this._btn, gear);
        } else {
          host.appendChild(this._btn);
        }
      } catch (e) {
        // ignore
      }
    },

    // The header actions are light-DOM children of ha-adaptive-dialog. The
    // overflow (three dots) is its ha-dropdown.
    _findOverflow: function (dialog) {
      try {
        const children = dialog.children || [];
        for (let i = 0; i < children.length; i++) {
          const el = children[i];
          if (!el || el === this._btn) continue;
          if (((el.tagName || '') + '').toUpperCase() !== 'HA-DROPDOWN') continue;
          const slot = el.getAttribute('slot') || '';
          if (slot.indexOf('ctionItem') === -1) continue;
          return el;
        }
      } catch (e) {
        // ignore
      }
      return null;
    },

    // The gear sits right before the overflow, so this stays correct whatever
    // icon a build uses for it.
    _findSettingsButton: function (overflow) {
      if (!overflow) return null;
      try {
        let prev = overflow.previousElementSibling;
        if (prev === this._btn) prev = prev.previousElementSibling;
        if (prev && ((prev.tagName || '') + '').toUpperCase() === 'HA-ICON-BUTTON') {
          return prev;
        }
      } catch (e) {
        // ignore
      }
      return null;
    },

    _observe: function (dialog) {
      const self = this;
      this._disconnect();
      if (typeof MutationObserver === 'undefined') return;
      try {
        this._observer = new MutationObserver(function () {
          // Home Assistant can swap the whole dialog out between opens. Drop
          // the stale reference so the next pass finds the new one.
          try {
            if (self._dialog && !self._dialog.isConnected) self._dialog = null;
          } catch (e) {
            self._dialog = null;
          }
          // Lit rebuilds the header actions on page changes and takes the
          // button with it. One debounced pass puts it back.
          if (self._ensureTimer) return;
          self._ensureTimer = setTimeout(function () {
            self._ensureTimer = null;
            try {
              self._ensure();
            } catch (e) {
              // ignore
            }
          }, 50);
        });
        const root = dialog && dialog.shadowRoot;
        if (root) this._observer.observe(root, { childList: true, subtree: true });
        // Watching where the dialog sits catches it being replaced, which
        // its own shadow root cannot show.
        const parent = dialog && dialog.parentNode;
        if (parent) this._observer.observe(parent, { childList: true });
        if (!root && !parent) this._observer = null;
      } catch (e) {
        this._observer = null;
      }
    },

    _disconnect: function () {
      try {
        if (this._observer) this._observer.disconnect();
      } catch (e) {
        // ignore
      }
      this._observer = null;
    },

    _removeButton: function () {
      try {
        if (this._btn && this._btn.parentNode) {
          this._btn.parentNode.removeChild(this._btn);
        }
      } catch (e) {
        // ignore
      }
      this._btn = null;
    },

    _entityId: function () {
      try {
        if (this._dialog && typeof this._dialog._entityId === 'string') {
          return this._dialog._entityId;
        }
      } catch (e) {
        // fall through to the URL
      }
      try {
        const id = new URLSearchParams(window.location.search).get(
          'more-info-entity-id'
        );
        return typeof id === 'string' && id ? id : null;
      } catch (e) {
        return null;
      }
    },

    // Where the copy text can be selected: inside the modal popup, not in
    // the inert page behind it.
    _copyHost: function () {
      try {
        const dialog = this._dialog;
        const host =
          dialog &&
          dialog.shadowRoot &&
          dialog.shadowRoot.querySelector('ha-adaptive-dialog');
        if (host) {
          return (
            host.querySelector('.content') || host.querySelector('.content-wrapper') || host
          );
        }
      } catch (e) {
        // fall through
      }
      return null;
    },

    _copy: function () {
      const entityId = this._entityId();
      if (!entityId) {
        toast('No entity ID to copy');
        return;
      }
      const host = this._copyHost();
      const dialog = this._dialog;
      copyTextToClipboard(entityId, host, dialog)
        .then(function (copied) {
          showPopupToast(
            host,
            copied
              ? 'Copied ' + entityId + ' to clipboard'
              : 'Copy failed for ' + entityId
          );
        })
        .catch(function () {
          showPopupToast(host, 'Copy failed for ' + entityId);
        });
    },
  };

  /* ---------- boot ---------- */
  TweakRegistry.register(AutomationContextMenuTweak);
  TweakRegistry.register(ArrowKeysTweak);
  TweakRegistry.register(EditorRowContextMenuTweak);
  TweakRegistry.register(AutoCollapseEditorTweak);
  TweakRegistry.register(ScrollToActionsTweak);
  TweakRegistry.register(InlineTitleRenameTweak);
  TweakRegistry.register(DashboardEmptyMenuTweak);
  TweakRegistry.register(RightClickHoldTweak);
  TweakRegistry.register(ChipActiveForTweak);
  TweakRegistry.register(ChipDisableMenuTweak);
  TweakRegistry.register(CardEntityNameTweak);
  TweakRegistry.register(SidebarDragTweak);
  TweakRegistry.register(MarketplaceSidebarTweak);
  TweakRegistry.register(EditorVersionHistoryTweak);
  TweakRegistry.register(EscapeExitsEditModeTweak);
  TweakRegistry.register(CopyEntityIdTweak);

  window.addEventListener('location-changed', handleRouteChange);
  window.addEventListener('popstate', handleRouteChange);

  // Settings hotkey: plain T toggles the flags page. Registered once at
  // boot, independent of any single tweak. It follows Home Assistant's
  // c/e shortcut guard: disabled when HA shortcuts are disabled, ignored
  // for selected text, IME composition, auto-repeat and editable targets.
  function isShortcutIgnoredTarget(target) {
    try {
      return !!(
        target &&
        target !== window &&
        typeof target.matches === 'function' &&
        target.matches('[contenteditable],input,select,textarea')
      );
    } catch (e) {
      return false;
    }
  }

  function canOverrideAlphanumericInput(path) {
    if (!Array.isArray(path)) return true;

    for (let i = 0; i < path.length; i++) {
      const el = path[i];
      if (!el || typeof el !== 'object' || !('tagName' in el)) continue;
      const tag = String(el.tagName || '').toUpperCase();
      if (tag === 'HA-MENU' || tag === 'HA-CODE-EDITOR') return false;
    }

    const el = path[0];
    if (!el || typeof el !== 'object') return true;

    const tag = String(el.tagName || '').toUpperCase();
    const parentTag = el.parentElement && el.parentElement.tagName
      ? String(el.parentElement.tagName).toUpperCase()
      : '';

    if (
      tag === 'TEXTAREA' ||
      el.isContentEditable ||
      parentTag === 'HA-SELECT' ||
      parentTag === 'HA-DROPDOWN'
    ) {
      return false;
    }

    if (tag !== 'INPUT') return true;

    switch (String(el.type || 'text').toLowerCase()) {
      case 'button':
      case 'checkbox':
      case 'hidden':
      case 'radio':
      case 'range':
        return true;
      default:
        return false;
    }
  }

  function hasSelectedText() {
    try {
      const selection = window.getSelection && window.getSelection();
      return !!(selection && selection.toString());
    } catch (e) {
      return false;
    }
  }

  window.addEventListener('keydown', function (ev) {
    try {
      if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing) return;
      if (ev.shiftKey || ev.metaKey || ev.altKey || ev.ctrlKey) return;

      const key = String(ev.key || '').toLowerCase();
      const code = String(ev.code || '').toLowerCase();
      if (key !== 't' && code !== 'keyt') return;

      if (isShortcutIgnoredTarget(ev.target)) return;

      const hass = getHass();
      if (!hass || hass.enableShortcuts === false) return;

      const path = typeof ev.composedPath === 'function'
        ? ev.composedPath()
        : [ev.target];
      if (!canOverrideAlphanumericInput(path)) return;
      if (hasSelectedText()) return;

      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      SettingsModal.toggle();
    } catch (e) {
      // ignore
    }
  });

  // Debug handle for future AI/sessions: window.HATweaks
  // window.HAMods is a deprecated alias kept so older console snippets keep working.
  try {
    window.HATweaks = window.HATweaks || {};
    window.HATweaks.version = HA_TWEAKS_VERSION;
    window.HATweaks.registry = TweakRegistry;
    window.HATweaks.getHass = getHass;
    window.HATweaks.querySelectorDeep = querySelectorDeep;
    window.HATweaks.querySelectorAllDeep = querySelectorAllDeep;
    window.HATweaks.vcClient = VcClient;
    window.HATweaks.editorVersionHistory = EditorVersionHistoryTweak;
    window.HATweaks.openSettings = function () {
      SettingsModal.toggle();
    };
    window.HATweaks.syncNow = function () {
      const hass = getHass();
      pushToServerDirect(hass);
      return pullFromServer(hass);
    };
    window.HATweaks.syncStatus = function () {
      return { pulled: _pulled, pendingPush: _pendingPush, config: loadConfig() };
    };
    try {
      window.HATweaks.chipActiveFor = {
        parseForDuration: parseForDuration,
        isRuleMet: isRuleMet,
      };
    } catch (e) {
      // ignore
    }
    window.HAMods = window.HATweaks;
    window.HATweaks._loaded = true;
  } catch (e) {
    // ignore
  }

  waitForHass(60000)
    .then((hass) => {
      // Sync first so tweaks start with the user's cross-device settings.
      pullFromServer(hass).then(() => {
        TweakRegistry.initAll();
        console.log(LOG_TAG + ' Initialized');
      });
    })
    .catch((e) => {
      console.warn(LOG_TAG + ' hass not found, retrying in background', e);
      // Last-resort retry loop for slow HA startups (e.g. Companion App)
      const retry = setInterval(() => {
        if (getHass()) {
          clearInterval(retry);
          TweakRegistry.initAll();
          console.log(LOG_TAG + ' Initialized (late)');
        }
      }, 1000);
    });
})();