import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";
import ru from "./ru.json";

export const UI_LANGUAGES = ["ru", "en"] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

const STORAGE_KEY = "storycut.uiLanguage";

function initialLanguage(): UiLanguage {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
  if (saved === "ru" || saved === "en") return saved;
  const nav = typeof navigator !== "undefined" ? navigator.language : "ru";
  return nav.toLowerCase().startsWith("ru") ? "ru" : "en";
}

void i18n.use(initReactI18next).init({
  resources: { ru: { translation: ru }, en: { translation: en } },
  lng: initialLanguage(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export function setUiLanguage(language: UiLanguage): void {
  localStorage.setItem(STORAGE_KEY, language);
  void i18n.changeLanguage(language);
  document.documentElement.lang = language;
}

export default i18n;
