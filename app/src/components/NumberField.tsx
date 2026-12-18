import { useEffect, useState } from "react";

/** A number that is applied on Enter or when the field loses focus; Escape reverts it. */
export function NumberField({
  value,
  onCommit,
  step,
  min,
  max,
  suffix,
}: {
  value: number;
  onCommit: (value: number) => void;
  step: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text.replace(",", "."));
    if (Number.isFinite(v) && v !== value) onCommit(v);
    else setText(String(value));
  };
  return (
    <span className="number-field">
      <input
        className="input small"
        type="number"
        value={text}
        step={step}
        min={min}
        max={max}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setText(String(value));
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {suffix && <span className="faint small">{suffix}</span>}
    </span>
  );
}
