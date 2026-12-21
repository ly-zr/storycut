import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** A wider dialog (grids of pictures). */
  wide?: boolean;
}

export function Modal({ title, onClose, children, wide }: Props) {
  const { t } = useTranslation();
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Only the topmost of stacked dialogs closes (licenses over the export dialog).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const all = document.querySelectorAll(".modal-backdrop");
      if (all[all.length - 1] === backdrop.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" ref={backdrop} onMouseDown={onClose}>
      <div
        className={wide ? "modal wide" : "modal"}
        role="dialog"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="btn ghost icon" onClick={onClose} title={t("common.close")}>
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
