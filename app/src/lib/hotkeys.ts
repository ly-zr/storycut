// Editor hotkeys (docs/timeline.md): default bindings, the user's own ones from local storage,
// and the key combination of a keyboard event. Keys are read from `event.code`, the physical
// key, so the shortcuts work the same with a Russian or any other layout.

export const ACTIONS = [
  "playPause",
  "shuttleBack",
  "shuttleStop",
  "shuttleForward",
  "frameBack",
  "frameForward",
  "secondBack",
  "secondForward",
  "prevEdit",
  "nextEdit",
  "split",
  "delete",
  "rippleDelete",
  "copy",
  "cut",
  "paste",
  "duplicate",
  "selectAll",
  "deselect",
  "undo",
  "redo",
  "zoomIn",
  "zoomOut",
  "marker",
] as const;

export type Action = (typeof ACTIONS)[number];
export type Keymap = Record<Action, string[]>;

export const DEFAULT_KEYMAP: Keymap = {
  playPause: ["Space"],
  shuttleBack: ["J"],
  shuttleStop: ["K"],
  shuttleForward: ["L"],
  frameBack: ["ArrowLeft"],
  frameForward: ["ArrowRight"],
  secondBack: ["Shift+ArrowLeft"],
  secondForward: ["Shift+ArrowRight"],
  prevEdit: ["ArrowUp"],
  nextEdit: ["ArrowDown"],
  split: ["S", "Ctrl+B"],
  delete: ["Delete", "Backspace"],
  rippleDelete: ["Shift+Delete", "Shift+Backspace"],
  copy: ["Ctrl+C"],
  cut: ["Ctrl+X"],
  paste: ["Ctrl+V"],
  duplicate: ["Ctrl+D"],
  selectAll: ["Ctrl+A"],
  deselect: ["Escape"],
  undo: ["Ctrl+Z"],
  redo: ["Ctrl+Shift+Z", "Ctrl+Y"],
  zoomIn: ["=", "+"],
  zoomOut: ["-"],
  marker: ["M"],
};

/** Ctrl+S (a version snapshot) is handled by the autosave and cannot be rebound. */
export const RESERVED = new Set(["Ctrl+S"]);

const STORAGE_KEY = "storycut.hotkeys";

const CODE_NAMES: Record<string, string> = {
  Equal: "=",
  NumpadAdd: "+",
  Minus: "-",
  NumpadSubtract: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
};

/** The key name of a physical key code: KeyS → S, Digit1 → 1, Equal → =. */
export function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (CODE_NAMES[code]) return CODE_NAMES[code];
  if (/^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/.test(code)) return null; // a modifier alone
  return code || null;
}

/**
 * The key name from `event.key`, for events without a physical code (some remote desktops,
 * on-screen keyboards and automation send none).
 */
export function keyNameOfKey(key: string): string | null {
  if (!key || key === "Unidentified" || /^(Control|Shift|Alt|Meta|OS)$/.test(key)) return null;
  if (key === " ") return "Space";
  return key.length === 1 ? key.toUpperCase() : key;
}

interface KeyEventLike {
  code: string;
  key?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** "Ctrl+Shift+Z" for a key event, or null for a modifier pressed alone. */
export function comboOf(event: KeyEventLike): string | null {
  const key = event.code ? keyName(event.code) : keyNameOfKey(event.key ?? "");
  if (!key) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  // "+" is Shift+= on most layouts: keep it as the key itself.
  if (event.shiftKey && event.code !== "NumpadAdd" && key !== "+") parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

export function loadKeymap(): Keymap {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    const saved = raw ? (JSON.parse(raw) as Partial<Record<string, unknown>>) : {};
    const out = { ...DEFAULT_KEYMAP };
    for (const action of ACTIONS) {
      const keys = saved[action];
      if (Array.isArray(keys) && keys.every((k) => typeof k === "string")) out[action] = keys as string[];
    }
    return out;
  } catch {
    return { ...DEFAULT_KEYMAP };
  }
}

/** Saves only the bindings that differ from the defaults. */
export function saveKeymap(keymap: Keymap): void {
  const own = Object.fromEntries(
    ACTIONS.filter((a) => keymap[a].join("|") !== DEFAULT_KEYMAP[a].join("|")).map((a) => [a, keymap[a]]),
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify(own));
}

/** Binds `combo` to `action` alone: no other action keeps it. */
export function rebind(keymap: Keymap, action: Action, combo: string): Keymap {
  const out = { ...keymap };
  for (const a of ACTIONS) out[a] = out[a].filter((k) => k !== combo);
  out[action] = [combo];
  return out;
}

export function actionOf(keymap: Keymap, combo: string): Action | null {
  return ACTIONS.find((a) => keymap[a].includes(combo)) ?? null;
}

/** Shuttle speeds of repeated J and L presses (docs/timeline.md: "повтор ускоряет"). */
export function nextShuttle(current: number, playing: boolean, direction: 1 | -1): { shuttle: number; play: boolean } {
  if (direction > 0) {
    if (current > 0) return { shuttle: Math.min(8, current * 2), play: false };
    // L once (or after J): normal playback with sound.
    if (current < 0 || (current === 0 && !playing)) return { shuttle: 0, play: true };
    return { shuttle: 2, play: false };
  }
  return { shuttle: current < 0 ? Math.max(-8, current * 2) : -1, play: false };
}
