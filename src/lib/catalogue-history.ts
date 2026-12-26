import { catalogueRevision } from './catalogue-revision.mjs';

// Stop a restored page from painting cached results before the current
// withdrawal revision is known. No history writes or scroll changes.
export function guardCatalogueHistory() {
  const dialog = document.createElement('dialog');
  dialog.className = 'catalogue-history-check';
  dialog.setAttribute('aria-label', 'Catalogue availability');
  dialog.addEventListener('cancel', event => event.preventDefault());
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload page';
  reload.onclick = () => location.reload();
  dialog.append(status, reload);
  let active: AbortController | undefined;
  let pendingPath: string | undefined;
  const cover = () => {
    active?.abort();
    active = undefined;
    pendingPath = undefined;
    status.textContent = 'Checking availability…';
    reload.hidden = true;
    if (!dialog.isConnected) document.body.append(dialog);
    if (!dialog.open) dialog.showModal();
  };
  const reveal = () => {
    dialog.close();
    dialog.remove();
  };
  const verify = async () => {
    if (/^\/(?:auth|reset-password|admin|settings)(?:\/|$)/.test(location.pathname)) {
      active?.abort();
      active = undefined;
      pendingPath = undefined;
      reveal();
      return;
    }
    // pageshow and popstate can announce the same traversal. No query
    // parameters, referrers or authentication tokens belong in this probe.
    const path = location.pathname;
    if (pendingPath === path && active && !active.signal.aborted) return;
    cover();
    pendingPath = path;
    const controller = new AbortController();
    active = controller;
    const timer = window.setTimeout(() => controller.abort(), 3500);
    try {
      const challenge = crypto.randomUUID();
      const response = await fetch(location.origin + path, {
        method: 'HEAD', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
        signal: controller.signal, headers: { 'X-Verdict-History': challenge },
      });
      if (controller !== active) return;
      if (!controller.signal.aborted && response.status === 204 &&
          response.headers.get('x-verdict-history') === challenge &&
          response.headers.get('x-verdict-revision') === catalogueRevision &&
          response.headers.get('cache-control')?.includes('no-store')) {
        reveal();
        window.dispatchEvent(new Event('verdict-history-verified'));
        return;
      }
    } catch {
      // A failed verification must never reveal a cached document.
    } finally {
      if (controller === active) pendingPath = undefined;
      window.clearTimeout(timer);
    }
    if (controller === active) {
      status.textContent = 'This saved page could not be verified. Reload to check the latest version.';
      reload.hidden = false;
      reload.focus({ preventScroll: true });
    }
  };
  const onShow = (event: PageTransitionEvent) => {
    if (event.persisted) void verify();
  };
  const onHide = (event: PageTransitionEvent) => {
    if (event.persisted) cover();
  };
  window.addEventListener('popstate', verify, true);
  window.addEventListener('pageshow', onShow);
  window.addEventListener('pagehide', onHide);
  return () => {
    active?.abort();
    active = undefined;
    window.removeEventListener('popstate', verify, true);
    window.removeEventListener('pageshow', onShow);
    window.removeEventListener('pagehide', onHide);
    reveal();
  };
}
