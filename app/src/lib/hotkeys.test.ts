import { describe, expect, it } from "vitest";
import { actionOf, comboOf, DEFAULT_KEYMAP, keyName, nextShuttle, rebind } from "./hotkeys";

const key = (code: string, mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  code,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe("hotkeys", () => {
  it("reads the physical key, whatever the layout", () => {
    expect(keyName("KeyS")).toBe("S");
    expect(keyName("Digit4")).toBe("4");
    expect(keyName("Equal")).toBe("=");
    expect(keyName("ShiftLeft")).toBeNull();
    expect(comboOf(key("KeyZ", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+Z");
    expect(comboOf(key("KeyD", { metaKey: true }))).toBe("Ctrl+D");
    expect(comboOf(key("NumpadAdd", { shiftKey: true }))).toBe("+");
    // Without a code, the key itself.
    expect(comboOf({ ...key(""), key: "s", ctrlKey: true })).toBe("Ctrl+S");
    expect(comboOf({ ...key(""), key: " " })).toBe("Space");
    expect(comboOf({ ...key(""), key: "+", shiftKey: true })).toBe("+");
    expect(comboOf({ ...key(""), key: "Shift", shiftKey: true })).toBeNull();
  });

  it("finds the action of a combination", () => {
    expect(actionOf(DEFAULT_KEYMAP, "S")).toBe("split");
    expect(actionOf(DEFAULT_KEYMAP, "Shift+Delete")).toBe("rippleDelete");
    expect(actionOf(DEFAULT_KEYMAP, "Ctrl+Y")).toBe("redo");
    expect(actionOf(DEFAULT_KEYMAP, "Q")).toBeNull();
  });

  it("a key belongs to one action after rebinding", () => {
    const map = rebind(DEFAULT_KEYMAP, "marker", "S");
    expect(actionOf(map, "S")).toBe("marker");
    expect(map.split).toEqual(["Ctrl+B"]);
  });

  it("repeated J and L speed the shuttle up", () => {
    expect(nextShuttle(0, false, 1)).toEqual({ shuttle: 0, play: true });
    expect(nextShuttle(0, true, 1)).toEqual({ shuttle: 2, play: false });
    expect(nextShuttle(2, false, 1)).toEqual({ shuttle: 4, play: false });
    expect(nextShuttle(8, false, 1).shuttle).toBe(8);
    expect(nextShuttle(0, true, -1)).toEqual({ shuttle: -1, play: false });
    expect(nextShuttle(-4, false, -1).shuttle).toBe(-8);
    expect(nextShuttle(-2, false, 1)).toEqual({ shuttle: 0, play: true });
  });
});
