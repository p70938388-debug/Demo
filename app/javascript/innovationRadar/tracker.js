const DEFAULT_RADAR_EVENTS_URL = 'http://localhost:8000/events';
const MAX_QUEUE_SIZE = 40;
const FLUSH_INTERVAL_MS = 1000;
const RAGE_CLICK_WINDOW_MS = 800;
const DEAD_CLICK_DELAY_MS = 700;

const state = {
  queue: [],
  flushTimer: null,
  interactionCount: 0,
  lastRoute: null,
  recentClicks: [],
  activeTask: null,
  completedTasks: new Set(),
  mutationVersion: 0,
};

const radarUrl = () =>
  window.INNOVATION_RADAR_URL ||
  document.querySelector('meta[name="innovation-radar-url"]')?.content ||
  DEFAULT_RADAR_EVENTS_URL;

const sessionId = () => {
  const key = 'innovation-radar-session-id';
  let value = window.sessionStorage?.getItem(key);
  if (!value) {
    value =
      window.crypto?.randomUUID?.() ||
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.sessionStorage?.setItem(key, value);
  }
  return value;
};

const safeUrl = value => {
  try {
    const url = new URL(value, window.location.origin);
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(value || '').split('?')[0].split('#')[0].slice(0, 300);
  }
};

const elementDetails = element => {
  const node = element?.closest?.(
    'button, a, input, select, textarea, [role="button"], [data-radar-task]'
  );
  if (!node) return { tag: element?.tagName?.toLowerCase() || 'unknown' };

  return {
    tag: node.tagName.toLowerCase(),
    id: node.id || undefined,
    role: node.getAttribute('role') || undefined,
    name: node.getAttribute('name') || undefined,
    test_id: node.getAttribute('data-testid') || undefined,
    radar_id: node.getAttribute('data-radar-id') || undefined,
    label:
      node.getAttribute('aria-label') ||
      node.getAttribute('data-radar-label') ||
      undefined,
  };
};

const eventKey = element => {
  const details = elementDetails(element);
  return [details.tag, details.id, details.radar_id, details.test_id, details.label]
    .filter(Boolean)
    .join(':');
};

const isRadarRequest = url => safeUrl(url) === safeUrl(radarUrl());

const flush = ({ keepalive = false } = {}) => {
  if (!state.queue.length) return;
  const events = state.queue.splice(0, state.queue.length);
  events.forEach(payload => {
    fetch(radarUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive,
      credentials: 'omit',
    }).catch(() => {
      // Telemetry must never affect the product UI.
    });
  });
};

const enqueue = payload => {
  if (state.queue.length >= MAX_QUEUE_SIZE) state.queue.shift();
  state.queue.push(payload);
  if (state.queue.length >= 10) flush();
  if (!state.flushTimer) {
    state.flushTimer = window.setTimeout(() => {
      state.flushTimer = null;
      flush();
    }, FLUSH_INTERVAL_MS);
  }
};

const track = (event, properties = {}) => {
  const payload = {
    source: 'posthog',
    external_id:
      window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    raw_payload: {
      event,
      product: 'chatwoot-local-poc',
      session_id: sessionId(),
      page_url: safeUrl(window.location.href),
      collected_at: new Date().toISOString(),
      ...properties,
    },
  };
  enqueue(payload);
};

const trackRequestFailure = (method, url, status, durationMs) => {
  if (!url || isRadarRequest(url)) return;
  track('request_failed', {
    method: String(method || 'GET').toUpperCase(),
    url: safeUrl(url),
    status: Number(status) || 0,
    duration_ms: Math.round(durationMs),
  });
};

const patchFetch = () => {
  if (!window.fetch || window.fetch.__innovationRadarPatched) return;
  const originalFetch = window.fetch.bind(window);
  const wrappedFetch = async (...args) => {
    const startedAt = performance.now();
    const request = args[0];
    const url = typeof request === 'string' ? request : request?.url;
    const method = args[1]?.method || request?.method || 'GET';
    try {
      const response = await originalFetch(...args);
      if (!response.ok) {
        trackRequestFailure(method, url, response.status, performance.now() - startedAt);
      }
      return response;
    } catch (error) {
      trackRequestFailure(method, url, 0, performance.now() - startedAt);
      throw error;
    }
  };
  wrappedFetch.__innovationRadarPatched = true;
  window.fetch = wrappedFetch;
};

const patchXhr = () => {
  const { open, send } = XMLHttpRequest.prototype;
  if (open.__innovationRadarPatched) return;

  XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...args) {
    this.__innovationRadarRequest = { method, url };
    return open.call(this, method, url, ...args);
  };
  XMLHttpRequest.prototype.send = function patchedSend(...args) {
    const request = this.__innovationRadarRequest;
    const startedAt = performance.now();
    this.addEventListener('loadend', () => {
      if (this.status >= 400 || this.status === 0) {
        trackRequestFailure(
          request?.method,
          request?.url,
          this.status,
          performance.now() - startedAt
        );
      }
    });
    return send.apply(this, args);
  };
  XMLHttpRequest.prototype.open.__innovationRadarPatched = true;
};

const patchNavigation = () => {
  const emitNavigation = () => {
    const route = safeUrl(window.location.href);
    if (route === state.lastRoute) return;
    state.lastRoute = route;
    track('navigation', { route });
  };
  ['pushState', 'replaceState'].forEach(method => {
    const original = history[method];
    history[method] = function patchedHistory(...args) {
      const result = original.apply(this, args);
      emitNavigation();
      return result;
    };
  });
  window.addEventListener('popstate', emitNavigation);
  window.addEventListener('hashchange', emitNavigation);
  emitNavigation();
};

const trackClick = event => {
  const target = event.target;
  const details = elementDetails(target);
  const key = eventKey(target);
  state.interactionCount += 1;
  const now = Date.now();
  state.recentClicks = state.recentClicks.filter(
    click => now - click.at < RAGE_CLICK_WINDOW_MS
  );
  state.recentClicks.push({ at: now, key });

  track('click', { element: details });
  if (
    key &&
    state.recentClicks.filter(click => click.key === key).length >= 3
  ) {
    track('rage_click', { element: details, count: 3 });
    state.recentClicks = state.recentClicks.filter(click => click.key !== key);
  }

  const task = target.closest?.('[data-radar-task]')?.dataset.radarTask;
  if (task && task !== state.activeTask) {
    state.activeTask = task;
    state.completedTasks.delete(task);
    track('task_started', { task });
  }
  const completedTask = target.closest?.('[data-radar-task-complete]')?.dataset
    .radarTaskComplete;
  if (completedTask) completeTask(completedTask);

  const interactive = target.closest?.(
    'button, a, [role="button"], input, select, textarea'
  );
  if (interactive && !interactive.disabled) {
    const mutationAtClick = state.mutationVersion;
    window.setTimeout(() => {
      const navigated = state.lastRoute !== safeUrl(window.location.href);
      if (!navigated && mutationAtClick === state.mutationVersion) {
        track('dead_click', { element: details });
      }
    }, DEAD_CLICK_DELAY_MS);
  }
};

const trackValidationError = event => {
  const field = event.target;
  track('validation_error', {
    field: {
      tag: field?.tagName?.toLowerCase(),
      name: field?.getAttribute?.('name') || undefined,
      type: field?.getAttribute?.('type') || undefined,
    },
  });
};

const startTask = task => {
  if (!task) return;
  state.activeTask = String(task).slice(0, 120);
  state.completedTasks.delete(state.activeTask);
  track('task_started', { task: state.activeTask });
};

function completeTask(task = state.activeTask) {
  if (!task || state.completedTasks.has(task)) return;
  state.completedTasks.add(task);
  track('task_completed', { task: String(task).slice(0, 120) });
  if (state.activeTask === task) state.activeTask = null;
  flush({ keepalive: true });
}

export const startInnovationRadarTracking = () => {
  if (window.__innovationRadarTrackingStarted) return;
  window.__innovationRadarTrackingStarted = true;
  window.innovationRadar = { track, startTask, completeTask };

  document.addEventListener('click', trackClick, true);
  document.addEventListener('invalid', trackValidationError, true);
  document.addEventListener(
    'submit',
    event => {
      if (!event.target.checkValidity()) track('validation_error', { form: true });
    },
    true
  );
  window.addEventListener('error', event => {
    track('javascript_error', {
      message: String(event.message || 'unknown').slice(0, 300),
      source: safeUrl(event.filename || window.location.href),
      line: event.lineno || undefined,
    });
  });
  window.addEventListener('unhandledrejection', event => {
    track('javascript_error', {
      message: String(event.reason?.message || event.reason || 'rejection').slice(
        0,
        300
      ),
      kind: 'unhandledrejection',
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.activeTask) {
      track('task_abandoned', { task: state.activeTask });
      flush({ keepalive: true });
    }
  });
  window.addEventListener('pagehide', () => {
    if (state.activeTask) track('task_abandoned', { task: state.activeTask });
    flush({ keepalive: true });
  });
  new MutationObserver(() => {
    state.mutationVersion += 1;
  }).observe(document.documentElement, { childList: true, subtree: true });

  patchFetch();
  patchXhr();
  patchNavigation();
};
