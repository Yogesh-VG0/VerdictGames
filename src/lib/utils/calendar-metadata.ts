import { buildCalendarPagePath, getCalendarSeoCopy, parseCalendarPageState } from "./gx-calendar";

export function calendarFacet(params?: URLSearchParams | Record<string, unknown>) {
  return ["status", "platform", "from", "show", "event"].some(key => params instanceof URLSearchParams ? params.has(key) : !!params && Object.hasOwn(params, key));
}

// Next owns the server tags. Restore only the values we changed so a
// departing Calendar cannot overwrite the next route's metadata.
export function syncCalendarMetadata(doc: Document, month: string, serverFacet: boolean) {
  const { pathname, search } = doc.location;
  const params = new URLSearchParams(search);
  const state = parseCalendarPageState(params);
  if (pathname !== "/calendar" || state.month !== month || ["week", "last30"].includes(params.get("range") ?? "")) return;
  const canonical = doc.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical || new URL(canonical.href).pathname !== "/calendar") return;
  const url = new URL(buildCalendarPagePath(month), canonical.href).href;
  const { title, description } = getCalendarSeoCopy(month);
  const cleanup: Array<() => void> = [];
  function set(node: Element, key: string, value: string) {
    const old = node.getAttribute(key);
    if (old === value || old === null) return;
    node.setAttribute(key, value);
    cleanup.push(() => {
      if (node.getAttribute(key) === value) node.setAttribute(key, old);
    });
  }
  set(canonical, "href", url);
  const titleNode = doc.querySelector("title");
  if (titleNode) {
    const old = titleNode.textContent;
    const next = title + " | Verdict Games";
    titleNode.textContent = next;
    cleanup.push(() => {
      if (titleNode.textContent === next) titleNode.textContent = old;
    });
  }
  for (const [selector, value] of [
    ['meta[property="og:url"]', url],
    ['meta[property="og:title"], meta[name="twitter:title"], meta[property="og:image:alt"], meta[name="twitter:image:alt"]', title],
    ['meta[name="description"], meta[property="og:description"], meta[name="twitter:description"]', description],
  ]) {
    doc.querySelectorAll(selector).forEach(node => set(node, "content", value));
  }
  const robots = doc.querySelector<HTMLMetaElement>('meta[name="robots"]');
  if (state.hadInvalidMonth || calendarFacet(params)) {
    if (!robots) {
      const tag = doc.createElement("meta");
      tag.name = "robots";
      tag.content = "noindex, follow";
      doc.head.append(tag);
      cleanup.push(() => tag.remove());
    }
  } else if (serverFacet && robots?.content === "noindex, follow") {
    // Only reset the exact Calendar directive issued by this page.
    set(robots, "content", "index, follow");
  }
  return () => cleanup.forEach(restore => restore());
}
