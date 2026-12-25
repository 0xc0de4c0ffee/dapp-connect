/** Shared PWA lifecycle and lightweight hash-routed SPA shell for both demos. */

function views(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-spa-view]')]
    .map((node) => node.dataset.spaView!)
    .filter(Boolean);
}

export function initSpa(): void {
  const available = views();
  if (!available.length) return;
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-spa-link]')];
  const render = (): void => {
    const requested = location.hash.replace(/^#/, '');
    const active = available.includes(requested) ? requested : available[0]!;
    for (const node of document.querySelectorAll<HTMLElement>('[data-spa-view]')) {
      node.hidden = node.dataset.spaView !== active;
    }
    for (const link of links) {
      const target = (link.getAttribute('href') ?? '').replace(/^#/, '');
      if (target === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };
  window.addEventListener('hashchange', () => {
    render();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  });
  render();
}

function isStandalone(): boolean {
  return Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Register `./sw.js`, expose install when available, and require user-approved updates. */
export function initPwa(cachePrefix: string): void {
  const installButton = document.querySelector<HTMLButtonElement>('#install');
  const updateBar = document.querySelector<HTMLElement>('#update-bar');
  const applyUpdate = document.querySelector<HTMLButtonElement>('#apply-update');
  let installPrompt: (Event & { prompt(): Promise<void>; userChoice: Promise<unknown> }) | undefined;

  const syncInstall = (): void => {
    if (installButton) installButton.hidden = !installPrompt || isStandalone();
  };
  if (isStandalone() && installButton) installButton.hidden = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event as Event & { prompt(): Promise<void>; userChoice: Promise<unknown> };
    syncInstall();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
    syncInstall();
  });
  if (window.matchMedia) {
    window.matchMedia('(display-mode: standalone)').addEventListener?.('change', syncInstall);
  }
  installButton?.addEventListener('click', async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice.catch(() => undefined);
    installPrompt = undefined;
    syncInstall();
  });

  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  const swUrl = new URL('./sw.js', location.href).href;
  const scope = new URL('./', location.href).href;
  if (!import.meta.env.PROD) {
    // Development uses Vite HMR; a caching worker would serve stale modules and CSS.
    void navigator.serviceWorker.getRegistrations()
      .then((registrations) => Promise.all(registrations
        .filter((registration) => registration.scope === scope ||
          [registration.active, registration.waiting, registration.installing]
            .some((worker) => worker?.scriptURL === swUrl))
        .map((registration) => registration.unregister())))
      .catch(() => undefined);
    if ('caches' in window) {
      const prefix = `${cachePrefix}-`;
      void caches.keys()
        .then((keys) => Promise.all(keys
          .filter((key) => key.startsWith(prefix))
          .map((key) => caches.delete(key))))
        .catch(() => undefined);
    }
    return;
  }
  const showUpdate = (worker: ServiceWorker): void => {
    if (!updateBar || !applyUpdate) return;
    updateBar.hidden = false;
    applyUpdate.onclick = () => worker.postMessage({ type: 'SKIP_WAITING' });
  };
  void (async () => {
    try {
      const registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      if (registration.waiting) showUpdate(registration.waiting);
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) showUpdate(installing);
        });
      });
      let reloading = false;
      let hadController = Boolean(navigator.serviceWorker.controller);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) { hadController = true; return; }
        if (reloading) return;
        reloading = true;
        location.reload();
      });
    } catch { /* PWA capabilities are optional. */ }
  })();
}
