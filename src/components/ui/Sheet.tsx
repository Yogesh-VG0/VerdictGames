"use client";

import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/** Bottom sheet below the desktop layout. The native dialog makes the page
 * inert, closes on Escape and returns focus to the control that opened it. */
export default function Sheet({ open, onClose, title, children, footer, desktop = false }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; desktop?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    if (!open && element?.open) element.close();
  }, [open]);
  useEffect(() => {
    if (!open || desktop) return;
    const wide = window.matchMedia("(min-width: 64rem)");
    const leave = () => { if (wide.matches) onClose(); };
    wide.addEventListener("change", leave);
    return () => wide.removeEventListener("change", leave);
  }, [open, onClose, desktop]);
  return (
    <dialog ref={dialog} aria-label={title} className="sheet" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      {(open || desktop) && <>
        <div className="flex items-center justify-between border-b border-border py-1.5 pl-4 pr-2">
          <h2 className="text-base font-bold">{title}</h2>
          <button type="button" onClick={onClose} aria-label={"Close " + title.toLowerCase()}
            className="grid size-11 place-items-center rounded-xl text-secondary hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
        {footer && <div className="flex flex-wrap gap-2 border-t border-border p-3">{footer}</div>}
      </>}
    </dialog>
  );
}
