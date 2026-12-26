/**
 * Shared SPA/PWA attention controller: document title blinking and optional
 * Web / Service Worker notifications when approval or user attention is needed.
 */

export interface AttentionStore {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

export interface NotificationPayload {
  title: string;
  body: string;
  tag?: string;
}

export interface AlertOptions {
  /** Keep blinking until stopAlert() is called (e.g. pending approval). */
  persistent?: boolean;
  /** Optional browser/PWA notification when enabled and tab is unfocused/hidden. */
  notify?: NotificationPayload;
}

export type NotificationState = 'enabled' | 'muted' | 'default' | 'denied' | 'unsupported';

export interface AttentionController {
  startAlert(label: string, options?: AlertOptions): void;
  pulseAlert(label: string, notify?: NotificationPayload): void;
  stopAlert(): void;
  notificationState(): NotificationState;
  toggleNotifications(): Promise<NotificationState>;
  bindControls(statusEl: HTMLElement | null, buttonEl: HTMLButtonElement | null): void;
}

function hasNotificationApi(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function isTabUnfocused(): boolean {
  if (typeof document === 'undefined') return false;
  return document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus());
}

export function createAttentionController(
  store: AttentionStore,
  options: { iconUrl?: string } = {},
): AttentionController {
  const baseTitle = typeof document !== 'undefined' ? document.title : 'Dapp Connect';
  const iconUrl = options.iconUrl ?? './icon.svg';
  let timer: ReturnType<typeof setInterval> | undefined;
  let activeLabel: string | undefined;
  let persistent = false;
  let toggle = false;
  let statusNode: HTMLElement | null = null;
  let buttonNode: HTMLButtonElement | null = null;

  const isEnabledPref = (): boolean => store.get<boolean>('notifications', true);

  const notificationState = (): NotificationState => {
    if (!hasNotificationApi()) return 'unsupported';
    const perm = Notification.permission;
    if (perm === 'denied') return 'denied';
    if (perm === 'default') return 'default';
    return isEnabledPref() ? 'enabled' : 'muted';
  };

  const renderControls = (): void => {
    const state = notificationState();
    if (statusNode) {
      switch (state) {
        case 'enabled':
          statusNode.textContent = 'Enabled (tab title + system alerts)';
          break;
        case 'muted':
          statusNode.textContent = 'Muted (tab title alerts only)';
          break;
        case 'default':
          statusNode.textContent = 'Not enabled (tab title alerts active)';
          break;
        case 'denied':
          statusNode.textContent = 'Blocked in browser (tab title alerts active)';
          break;
        case 'unsupported':
          statusNode.textContent = 'Unsupported (tab title alerts active)';
          break;
      }
    }
    if (buttonNode) {
      buttonNode.disabled = state === 'denied' || state === 'unsupported';
      if (state === 'enabled') buttonNode.textContent = 'Mute notifications';
      else if (state === 'muted') buttonNode.textContent = 'Unmute notifications';
      else if (state === 'denied') buttonNode.textContent = 'Notifications blocked';
      else if (state === 'unsupported') buttonNode.textContent = 'Notifications unavailable';
      else buttonNode.textContent = 'Enable notifications';
    }
  };

  const fireNotification = (payload: NotificationPayload): void => {
    if (notificationState() !== 'enabled') return;
    if (!isTabUnfocused()) return;
    const notifOptions: NotificationOptions = {
      body: payload.body,
      icon: iconUrl,
      badge: iconUrl,
      ...(payload.tag ? { tag: payload.tag } : {}),
    };
    void (async () => {
      try {
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
          const registration = await navigator.serviceWorker.ready;
          if (typeof registration.showNotification === 'function') {
            await registration.showNotification(payload.title, notifOptions);
            return;
          }
        }
      } catch {
        // Fall through to direct Window Notification API.
      }
      try {
        const notification = new Notification(payload.title, notifOptions);
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
      } catch {
        // Notification construction can fail in restricted contexts.
      }
    })();
  };

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const stopAlert = (): void => {
    clearTimer();
    activeLabel = undefined;
    persistent = false;
    toggle = false;
    if (typeof document !== 'undefined') document.title = baseTitle;
  };

  const startAlert = (label: string, alertOptions: AlertOptions = {}): void => {
    clearTimer();
    activeLabel = label;
    persistent = alertOptions.persistent ?? false;
    toggle = true;
    if (typeof document !== 'undefined') {
      document.title = `● ${label} — ${baseTitle}`;
      timer = setInterval(() => {
        if (!activeLabel) return;
        toggle = !toggle;
        document.title = toggle ? `● ${activeLabel} — ${baseTitle}` : `○ ${activeLabel} — ${baseTitle}`;
      }, 950);
    }
    if (alertOptions.notify) fireNotification(alertOptions.notify);
  };

  const pulseAlert = (label: string, notify?: NotificationPayload): void => {
    if (isTabUnfocused()) {
      startAlert(label, { persistent: false, ...(notify ? { notify } : {}) });
    }
  };

  const clearTransientOnFocus = (): void => {
    if (!activeLabel || persistent) return;
    if (typeof document !== 'undefined' && !document.hidden) stopAlert();
  };

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('focus', clearTransientOnFocus);
    document.addEventListener('visibilitychange', clearTransientOnFocus);
  }

  const toggleNotifications = async (): Promise<NotificationState> => {
    if (!hasNotificationApi()) {
      renderControls();
      return 'unsupported';
    }
    if (Notification.permission === 'default') {
      try {
        const result = await Notification.requestPermission();
        if (result === 'granted') store.set('notifications', true);
      } catch {
        // Ignore permission prompt errors.
      }
    } else if (Notification.permission === 'granted') {
      store.set('notifications', !isEnabledPref());
    }
    renderControls();
    return notificationState();
  };

  const bindControls = (
    statusEl: HTMLElement | null,
    buttonEl: HTMLButtonElement | null,
  ): void => {
    statusNode = statusEl;
    buttonNode = buttonEl;
    buttonNode?.addEventListener('click', () => {
      void toggleNotifications();
    });
    renderControls();
  };

  return {
    startAlert,
    pulseAlert,
    stopAlert,
    notificationState,
    toggleNotifications,
    bindControls,
  };
}
