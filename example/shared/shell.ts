/** Shared PWA lifecycle and path-routed SPA shell for both examples. */

function views(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[data-spa-view]')]
    .map((node) => node.dataset.spaView!)
    .filter(Boolean);
}

function resolveBasePath(available: readonly string[]): string {
  const pathname = location.pathname;
  for (const name of available) {
    const suffix = `/${name}`;
    if (pathname.endsWith(suffix)) return pathname.slice(0, -name.length);
    if (pathname.endsWith(`${suffix}/`)) return pathname.slice(0, -(name.length + 1));
  }
  return pathname.endsWith('/') ? pathname : `${pathname}/`;
}

function viewFromLocation(available: readonly string[], basePath: string): string {
  const params = new URLSearchParams(location.search);
  const redirected = params.get('p')?.replace(/^\/+|\/+$/g, '');
  if (redirected && available.includes(redirected)) return redirected;
  const hash = location.hash.replace(/^#\/?/, '');
  if (hash && available.includes(hash)) return hash;
  const rel = location.pathname.startsWith(basePath)
    ? location.pathname.slice(basePath.length).replace(/^\/+|\/+$/g, '')
    : '';
  return available.includes(rel) ? rel : available[0]!;
}

export function initSpa(): void {
  const available = views();
  if (!available.length) return;
  const basePath = resolveBasePath(available);
  const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-spa-link]')];

  const targetOf = (link: HTMLAnchorElement): string => {
    const explicit = link.dataset.spaTarget;
    if (explicit) return explicit;
    const href = (link.getAttribute('href') ?? '').replace(/^#/, '').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
    return href || available[0]!;
  };

  const urlFor = (view: string): string =>
    view === available[0] ? basePath : `${basePath}${view}`;

  const render = (requested?: string): void => {
    const active = requested && available.includes(requested)
      ? requested
      : viewFromLocation(available, basePath);
    for (const node of document.querySelectorAll<HTMLElement>('[data-spa-view]')) {
      node.hidden = node.dataset.spaView !== active;
    }
    for (const link of links) {
      const target = targetOf(link);
      link.setAttribute('href', urlFor(target));
      if (target === active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  };

  // Normalize GitHub Pages 404 redirect (`?p=protocol`), trailing slashes, or legacy `#hash`.
  const initial = viewFromLocation(available, basePath);
  const canonical = urlFor(initial);
  if (location.pathname !== canonical || location.search.includes('p=') || location.hash) {
    try { history.replaceState(null, '', canonical); } catch { /* ignore file:// restrictions */ }
  }

  for (const link of links) {
    link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      const target = targetOf(link);
      const nextUrl = urlFor(target);
      if (location.pathname !== nextUrl) {
        try { history.pushState(null, '', nextUrl); } catch { /* ignore */ }
      }
      render(target);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    });
  }

  window.addEventListener('popstate', () => {
    render();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  });
  window.addEventListener('hashchange', () => {
    const next = viewFromLocation(available, basePath);
    try { history.replaceState(null, '', urlFor(next)); } catch { /* ignore */ }
    render(next);
  });
  render(initial);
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
