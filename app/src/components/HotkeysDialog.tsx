import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ACTIONS, comboOf, DEFAULT_KEYMAP, rebind, RESERVED, saveKeymap, type Action, type Keymap } from "../lib/hotkeys";
import { Modal } from "./Modal";

/** The list of hotkeys; a click on a binding waits for the new key. */
export function HotkeysDialog({ keymap, onChange, onClose }: { keymap: Keymap; onChange: (keymap: Keymap) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState<Action | null>(null);

  useEffect(() => {
    if (!waiting) return;
    const onKey = (e: KeyboardEvent) => {
      const combo = comboOf(e);
      if (!combo) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (combo !== "Escape" && !RESERVED.has(combo)) {
        const next = rebind(keymap, waiting, combo);
        saveKeymap(next);
        onChange(next);
      }
      setWaiting(null);
    };
    // Capture: the key must not reach the editor or close the dialog.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [waiting, keymap, onChange]);

  const reset = () => {
    const next = { ...DEFAULT_KEYMAP };
    saveKeymap(next);
    onChange(next);
  };

  return (
    <Modal title={t("hotkeys.title")} onClose={onClose}>
      <p className="faint small">{t("hotkeys.hint")}</p>
      <div className="hotkeys">
        {ACTIONS.map((action) => (
          <div key={action} className="hotkey-row">
            <span className="small">{t(`hotkeys.actions.${action}`)}</span>
            <button className={`btn small ${waiting === action ? "primary" : ""}`} onClick={() => setWaiting(action)}>
              {waiting === action ? t("hotkeys.press") : keymap[action].join(", ") || "—"}
            </button>
          </div>
        ))}
        <div className="hotkey-row">
          <span className="small">{t("hotkeys.snapshot")}</span>
          <span className="faint small">Ctrl+S</span>
        </div>
      </div>
      <div className="row">
        <button className="btn" onClick={reset}>
          {t("hotkeys.reset")}
        </button>
      </div>
    </Modal>
  );
}
