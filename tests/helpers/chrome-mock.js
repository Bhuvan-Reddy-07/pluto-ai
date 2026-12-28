/**
 * Reusable mocked Chrome Extension MV3 API harness for unit & integration tests.
 * Captures all tabs, runtime, scripting, debugger, storage, and alarm calls.
 */

export function createChromeMock(options = {}) {
  const initialTab = options.initialTab || {
    id: 101,
    windowId: 1,
    url: 'https://example.com',
    title: 'Example Page',
    active: true
  };

  const tabsStore = new Map([[initialTab.id, { ...initialTab }]]);
  const storageStore = new Map(Object.entries(options.storage || {}));
  const attachedDebuggers = new Set();

  const onUpdatedListeners = new Set();
  const onMessageListeners = new Set();
  const onEventListeners = new Set();
  const onDetachListeners = new Set();
  const onAlarmListeners = new Set();

  const calls = {
    tabsSendMessage: [],
    tabsUpdate: [],
    tabsCaptureVisibleTab: [],
    scriptingExecuteScript: [],
    scriptingInsertCSS: [],
    debuggerAttach: [],
    debuggerDetach: [],
    debuggerSendCommand: [],
    runtimeSendMessage: [],
    alarmsCreate: [],
    alarmsClear: []
  };

  let tabMessageHandler = options.tabMessageHandler || (async () => ({ success: true }));
  let screenshotDataUrl = options.screenshotDataUrl ||
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  const chromeMock = {
    runtime: {
      lastError: null,
      id: 'pluto-test-extension',
      onInstalled: { addListener() {} },
      onMessage: {
        addListener(fn) { onMessageListeners.add(fn); },
        removeListener(fn) { onMessageListeners.delete(fn); }
      },
      sendMessage(msg) {
        calls.runtimeSendMessage.push(msg);
        return Promise.resolve({ ok: true });
      },
      getURL(p) { return `chrome-extension://pluto-test-extension/${p}`; },
      openOptionsPage() { return Promise.resolve(); }
    },
    tabs: {
      async get(tabId) {
        const t = tabsStore.get(tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}`);
        return { ...t };
      },
      async query(queryInfo = {}) {
        const all = Array.from(tabsStore.values());
        if (queryInfo.active) {
          return all.filter(t => t.active).map(t => ({ ...t }));
        }
        return all.map(t => ({ ...t }));
      },
      async update(tabId, props = {}) {
        calls.tabsUpdate.push({ tabId, props });
        const existing = tabsStore.get(tabId) || { id: tabId, windowId: 1, active: true };
        const updated = { ...existing, ...props };
        tabsStore.set(tabId, updated);
        // Fire tab complete listeners asynchronously
        queueMicrotask(() => {
          for (const listener of onUpdatedListeners) {
            try { listener(tabId, { status: 'complete' }, updated); } catch {}
          }
        });
        return { ...updated };
      },
      async captureVisibleTab(windowId, captureOpts) {
        calls.tabsCaptureVisibleTab.push({ windowId, captureOpts });
        return screenshotDataUrl;
      },
      sendMessage(tabId, message, callback) {
        calls.tabsSendMessage.push({ tabId, message });
        chromeMock.runtime.lastError = null;
        Promise.resolve()
          .then(() => tabMessageHandler(tabId, message, tabsStore.get(tabId)))
          .then(res => {
            if (typeof callback === 'function') callback(res);
          })
          .catch(err => {
            if (typeof callback === 'function') {
              chromeMock.runtime.lastError = { message: err.message };
              callback(undefined);
              chromeMock.runtime.lastError = null;
            }
          });
      },
      onUpdated: {
        addListener(fn) { onUpdatedListeners.add(fn); },
        removeListener(fn) { onUpdatedListeners.delete(fn); }
      }
    },
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) {
            return Object.fromEntries(storageStore.entries());
          }
          if (typeof keys === 'string') {
            return storageStore.has(keys) ? { [keys]: storageStore.get(keys) } : {};
          }
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) if (storageStore.has(k)) out[k] = storageStore.get(k);
            return out;
          }
          const out = { ...keys };
          for (const k of Object.keys(keys)) if (storageStore.has(k)) out[k] = storageStore.get(k);
          return out;
        },
        async set(items = {}) {
          for (const [k, v] of Object.entries(items)) storageStore.set(k, v);
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) storageStore.delete(k);
        }
      }
    },
    scripting: {
      async executeScript(details) {
        calls.scriptingExecuteScript.push(details);
        return [];
      },
      async insertCSS(details) {
        calls.scriptingInsertCSS.push(details);
      }
    },
    debugger: {
      async attach(target, version) {
        calls.debuggerAttach.push({ target, version });
        if (attachedDebuggers.has(target.tabId)) {
          throw new Error(`Another debugger is already attached to the tab with id: ${target.tabId}.`);
        }
        attachedDebuggers.add(target.tabId);
      },
      async detach(target) {
        calls.debuggerDetach.push({ target });
        attachedDebuggers.delete(target.tabId);
        for (const l of onDetachListeners) {
          try { l(target, 'canceled_by_user'); } catch {}
        }
      },
      async sendCommand(target, method, params = {}) {
        calls.debuggerSendCommand.push({ target, method, params });
        if (!attachedDebuggers.has(target.tabId)) {
          throw new Error(`Debugger is not attached to the tab with id: ${target.tabId}.`);
        }
        return {};
      },
      onEvent: {
        addListener(fn) { onEventListeners.add(fn); },
        removeListener(fn) { onEventListeners.delete(fn); }
      },
      onDetach: {
        addListener(fn) { onDetachListeners.add(fn); },
        removeListener(fn) { onDetachListeners.delete(fn); }
      }
    },
    alarms: {
      create(name, info) { calls.alarmsCreate.push({ name, info }); },
      clear(name) { calls.alarmsClear.push({ name }); return Promise.resolve(true); },
      onAlarm: {
        addListener(fn) { onAlarmListeners.add(fn); },
        removeListener(fn) { onAlarmListeners.delete(fn); }
      }
    },
    sidePanel: {
      setPanelBehavior() { return Promise.resolve(); },
      open() { return Promise.resolve(); }
    }
  };

  return {
    chrome: chromeMock,
    calls,
    tabsStore,
    attachedDebuggers,
    setTabMessageHandler(fn) { tabMessageHandler = fn; },
    addTab(tab) { tabsStore.set(tab.id, { ...tab }); },
    setScreenshotDataUrl(url) { screenshotDataUrl = url; },
    install() {
      globalThis.chrome = chromeMock;
      return this;
    },
    uninstall() {
      delete globalThis.chrome;
    },
    resetCalls() {
      for (const key of Object.keys(calls)) calls[key].length = 0;
    }
  };
}
