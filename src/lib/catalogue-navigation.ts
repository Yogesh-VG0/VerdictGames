// Read only from event handlers. This is a navigation hint, never admission.
// Packaged Compare uses an HTML member, with no matching Flight tree.
export function usesCatalogueDocuments() {
  return /^vgcat-[a-f0-9]{32}$/.test(document.documentElement.getAttribute('data-dpl-id') ?? '');
}
