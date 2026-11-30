import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { IconButton } from "./Button.jsx";

const dialogWidths = {
  default: "w-[min(42rem,calc(100%-2rem))]",
  wide: "w-[min(64rem,calc(100%-2rem))]",
};

/** Renders an accessible modal with focus handling and background scroll locking. */
export function Dialog({ open, onClose, title, description, children, footer, size = "default" }) {
  const ref = useRef(null); const opener = useRef(null); const titleId = useId(); const descriptionId = useId();
  useEffect(() => {
    const dialog = ref.current;
    return () => {
      const target = opener.current;
      queueMicrotask(() => { if (!dialog?.isConnected) target?.focus?.(); });
    };
  }, []);
  useEffect(() => { const dialog = ref.current; if (!dialog) return; if (open && !dialog.open) { opener.current = document.activeElement; dialog.showModal(); requestAnimationFrame(() => dialog.querySelector("[data-autofocus], button, a, input, select, textarea")?.focus()); } if (!open && dialog.open) { dialog.close(); opener.current?.focus?.(); } }, [open]);
  return <dialog ref={ref} className={`m-auto max-h-[calc(100dvh-2rem)] ${dialogWidths[size] || dialogWidths.default} overflow-x-hidden overflow-y-auto rounded-dialog border border-line bg-surface p-0 text-ink shadow-floating`} aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} onClose={() => { if (open) onClose(); }}><div className="flex items-start justify-between gap-6 border-b border-line px-5 py-6 sm:px-7"><div><h2 id={titleId} className="font-display text-[clamp(1.5rem,2.4vw,1.875rem)] leading-tight text-brand-950">{title}</h2>{description ? <p id={descriptionId} className="mt-2 text-sm leading-6 text-muted">{description}</p> : null}</div><IconButton label="Close dialog" onClick={onClose}><X className="size-5" /></IconButton></div><div className="p-5 sm:p-7">{children}</div>{footer ? <div className="flex flex-wrap justify-end gap-3 border-t border-line p-5 sm:px-7 sm:py-5">{footer}</div> : null}</dialog>;
}
