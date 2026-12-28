import { previewCredentials } from './preview-credentials';
import { pilotGeneration } from './catalogue-navigation';
import { cataloguePickerSlug } from './catalogue-picker.mjs';
import { catalogueRevision } from './catalogue-revision.mjs';

declare global {
  interface Window {
    __vgHistoryReady?: (verify: () => void) => void;
  }
}

// Stop a restored page from painting cached results before the current
// withdrawal revision is known. No history writes or scroll changes.
export function guardCatalogueHistory() {
  const generation = pilotGeneration();
  // An archived Compare document needs the same game admission on Back.
  // Ordinary pages never forward search strings, even for a single selection.
  const probePath = () => {
    if (!generation || location.pathname !== '/compare') return location.pathname;
    const slug = cataloguePickerSlug(location.pathname, location.search);
    return slug ? '/compare?g1=' + slug : null;
  };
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
    // pageshow and popstate can announce the same traversal.
    const path = probePath();
    if (pendingPath === path && active && !active.signal.aborted) return;
    cover();
    pendingPath = path ?? undefined;
    const controller = new AbortController();
    active = controller;
    const timer = window.setTimeout(() => controller.abort(), 3500);
    try {
      if (generation === undefined || !path) throw Error('Invalid catalogue history target');
      const challenge = crypto.randomUUID();
      const response = await fetch(location.origin + path, {
        method: 'HEAD',
        // An anonymous package may have been archived before sign-in.
        credentials: generation
          ? (location.origin === 'https://www.verdict.games' ? 'same-origin' : 'omit')
          : previewCredentials(),
        referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
        signal: controller.signal, headers: {
          'X-Verdict-History': challenge,
          ...(generation && { 'X-Verdict-Pilot-Generation': generation }),
        },
      });
      if (controller !== active) return;
      // A different generation may authorize a fresh document but never
      // reveal the archived one. Keep the cover in place until navigation.
      if (generation && response.status === 409 && !controller.signal.aborted &&
          probePath() === path && response.headers.get('x-verdict-reload') === generation &&
          response.headers.get('x-verdict-history') === challenge &&
          response.headers.get('x-verdict-revision') === catalogueRevision &&
          response.headers.get('cache-control') === 'private, no-store') {
        location.reload();
        return;
      }
      if (probePath() === path && !controller.signal.aborted && response.status === 204 &&
          response.headers.get('x-verdict-history') === challenge &&
          response.headers.get('x-verdict-pilot-generation') === generation &&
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
  window.addEventListener('popstate', verify, { capture: true });
  window.addEventListener('pageshow', onShow);
  window.addEventListener('pagehide', onHide);
  // verify() installs the modal synchronously before its first await. Attach
  // every live listener before retiring the pre-hydration cover.
  window.__vgHistoryReady?.(() => { void verify(); });
  return () => {
    active?.abort();
    active = undefined;
    window.removeEventListener('popstate', verify, { capture: true });
    window.removeEventListener('pageshow', onShow);
    window.removeEventListener('pagehide', onHide);
    reveal();
  };
}
