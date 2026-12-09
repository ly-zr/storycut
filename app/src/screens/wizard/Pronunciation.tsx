// Pronunciation in step 5 (ADR 0040): the dictionary card, a paragraph with clickable words and
// the word editor that sets a word's stress or reading for the paragraph, project or all projects.

import { BookA, ChevronDown, ChevronRight, Play, Plus, RefreshCw, Square, SpellCheck, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Paragraph, Project, VoiceSettings } from "../../engine/types";
import { play, stopPlayback, usePlayer } from "../../lib/audioPlayer";
import {
  canStress,
  entryOf,
  letters,
  mergedDictionary,
  normalizeStress,
  projectDictionary,
  stressIndex,
  tokens,
  withParagraphEntry,
  withProjectEntry,
  withStress,
} from "../../lib/pronunciation";
import { checkStress, useJob, useStressJob } from "../../lib/jobs";
import {
  autoStressOn,
  homographOf,
  openHomographs,
  STRESS_LANGUAGE,
  stressOf,
  uncheckedWords,
  withAutoStress,
} from "../../lib/stress";
import { patchParagraph } from "../../lib/voice";
import { usePronunciation } from "../../state/pronunciationStore";
import { requireClient } from "../../state/engineStore";
import { useProject } from "../../state/projectStore";
import { JobLine } from "./JobLine";

type Scope = "paragraph" | "project" | "global";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Plays how a text is read with the narrator's voice. */
function useListen(settings: VoiceSettings, project: Project) {
  const playing = usePlayer((s) => s.playing);
  const [error, setError] = useState<string | null>(null);
  const listen = async (id: string, text: string) => {
    if (playing === id) return stopPlayback();
    const client = requireClient();
    if (!client.ttsPreview || !text.trim()) return;
    setError(null);
    try {
      await play(id, [{ url: async () => URL.createObjectURL(await client.ttsPreview!(settings, text, project.language)) }]);
    } catch (e) {
      setError(message(e));
      stopPlayback();
    }
  };
  return { playing, listen, error };
}

/** The project's dictionary and the user's dictionary for all projects. */
export function PronunciationCard({ project, settings }: { project: Project; settings: VoiceSettings }) {
  const { t } = useTranslation();
  const update = useProject((s) => s.update);
  const global = usePronunciation((s) => s.dictionaries[project.language]) ?? {};
  const setGlobal = usePronunciation((s) => s.setEntry);
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"project" | "global">("project");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const { playing, listen, error } = useListen(settings, project);

  const own = projectDictionary(project);
  const dictionary = scope === "project" ? own : global;
  const setEntry = (key: string, value: string | null) =>
    scope === "project" ? update((p) => withProjectEntry(p, key, value)) : setGlobal(project.language, key, value);
  const count = Object.keys(own).length + Object.keys(global).length;
  const add = () => {
    if (!from.trim() || !to.trim()) return;
    setEntry(from, to);
    setFrom("");
    setTo("");
  };

  return (
    <div className="card">
      <div className="row clickable" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <BookA size={15} />
        <strong className="grow">{t("voice.dictionary.title")}</strong>
        <span className="faint small">{t("voice.dictionary.count", { count })}</span>
      </div>
      {open && (
        <>
          <p className="faint small">{t("voice.dictionary.hint")}</p>
          <div className="seg">
            {(["project", "global"] as const).map((s) => (
              <button key={s} className={`seg-btn ${scope === s ? "on" : ""}`} onClick={() => setScope(s)}>
                {t(`voice.dictionary.scopes.${s}`)}
              </button>
            ))}
          </div>
          <div className="dict-list">
            {Object.entries(dictionary)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, value]) => (
                <div className="dict-row" key={key}>
                  <span className="small">{key}</span>
                  <span className="faint">→</span>
                  <input
                    className="input small"
                    defaultValue={value}
                    onBlur={(e) => e.target.value !== value && setEntry(key, e.target.value)}
                  />
                  <button className="btn ghost icon small" title={t("voice.dictionary.listen")} onClick={() => void listen(`dict:${key}`, value)}>
                    {playing === `dict:${key}` ? <Square size={12} /> : <Play size={12} />}
                  </button>
                  <button className="btn ghost icon small" title={t("voice.dictionary.remove")} onClick={() => setEntry(key, null)}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            {!Object.keys(dictionary).length && <span className="faint small">{t("voice.dictionary.empty")}</span>}
          </div>
          <div className="dict-row">
            <input className="input small" placeholder={t("voice.dictionary.written")} value={from} onChange={(e) => setFrom(e.target.value)} />
            <span className="faint">→</span>
            <input
              className="input small"
              placeholder={t("voice.dictionary.spoken")}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
            />
            <button className="btn ghost icon small" disabled={!to.trim()} title={t("voice.dictionary.listen")} onClick={() => void listen("dict:new", to)}>
              {playing === "dict:new" ? <Square size={12} /> : <Play size={12} />}
            </button>
            <button className="btn ghost icon small" disabled={!from.trim() || !to.trim()} title={t("voice.dictionary.add")} onClick={add}>
              <Plus size={12} />
            </button>
          </div>
          {error && <JobLine error={error} />}
        </>
      )}
    </div>
  );
}

/** The paragraph's text with clickable words; markup is shown dimmed and is not clickable. */
export function ClickableText({
  paragraph,
  project,
  selected,
  onPick,
}: {
  paragraph: Paragraph;
  project: Project;
  selected: string | null;
  onPick: (word: string) => void;
}) {
  const global = usePronunciation((s) => s.dictionaries[project.language]);
  const dictionary = mergedDictionary(global, projectDictionary(project), paragraph.pronunciation);
  const auto = autoStressOn(project);
  // A homograph no dictionary settles: the voice decides, the user may want to.
  const open = (word: string) => auto && !entryOf(dictionary, word) && Boolean(homographOf(project, word));
  let key = 0;
  return (
    <div className="voice-words">
      {paragraph.text.split(/(\[\[[^\]]*\]\])/).map((part) =>
        part.startsWith("[[") ? (
          <span key={key++} className="voice-markup">
            {part}
          </span>
        ) : (
          tokens(part).map((tok) =>
            tok.word ? (
              <span
                key={key++}
                className={`voice-word ${entryOf(dictionary, tok.text) ? "has-entry" : ""} ${open(tok.text) ? "homograph" : ""} ${selected?.toLocaleLowerCase() === tok.text.toLocaleLowerCase() ? "selected" : ""}`}
                title={entryOf(dictionary, tok.text) ?? (open(tok.text) ? homographOf(project, tok.text)!.join(" / ") : undefined)}
                onClick={() => onPick(tok.text)}
              >
                {tok.text}
              </span>
            ) : (
              <span key={key++}>{tok.text}</span>
            ),
          )
        ),
      )}
    </div>
  );
}

/** Stress and reading of one word, saved for the paragraph, the project or all projects. */
export function WordEditor({
  word,
  paragraph,
  project,
  settings,
  onClose,
}: {
  word: string;
  paragraph: Paragraph;
  project: Project;
  settings: VoiceSettings;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const update = useProject((s) => s.update);
  const global = usePronunciation((s) => s.dictionaries[project.language]);
  const setGlobal = usePronunciation((s) => s.setEntry);
  const levels: [Scope, string | undefined][] = [
    ["paragraph", entryOf(paragraph.pronunciation, word)],
    ["project", entryOf(projectDictionary(project), word)],
    ["global", entryOf(global, word)],
  ];
  const current = levels.find(([, value]) => value !== undefined);
  const lower = word.toLocaleLowerCase();
  const autoForm = autoStressOn(project) ? stressOf(project)?.words[lower] : undefined;
  const variants = homographOf(project, lower);
  const [reading, setReading] = useState(current?.[1] ?? autoForm ?? lower);
  const [scope, setScope] = useState<Scope>(current?.[0] ?? "paragraph");
  const { playing, listen, error } = useListen(settings, project);

  const single = !/\s/.test(reading.trim());
  const stressed = stressIndex(reading);
  const setStress = (index: number) => setReading(withStress(reading, index === stressed ? -1 : index));

  const setAt = (where: Scope, value: string | null) => {
    if (where === "paragraph") update((p) => patchParagraph(p, paragraph.id, (para) => withParagraphEntry(para, lower, value)));
    else if (where === "project") update((p) => withProjectEntry(p, lower, value));
    else setGlobal(project.language, lower, value);
  };
  const save = () => {
    setAt(scope, normalizeStress(reading));
    // A narrower entry would hide the one just saved.
    if (scope !== "paragraph" && levels[0]![1] !== undefined) setAt("paragraph", null);
    if (scope === "global" && levels[1]![1] !== undefined) setAt("project", null);
    onClose();
  };
  const remove = () => {
    for (const [where, value] of levels) if (value !== undefined) setAt(where, null);
    onClose();
  };

  return (
    <div className="card word-editor">
      <div className="row">
        <strong className="grow">{word}</strong>
        <button className="btn ghost icon small" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      {variants && (
        <div className="row">
          <span className="muted small">{t("voice.stress.variants")}</span>
          {variants.map((v) => (
            <button key={v} className={`btn small ${normalizeStress(reading) === v ? "primary" : ""}`} onClick={() => setReading(v)}>
              {v}
            </button>
          ))}
        </div>
      )}
      {!current && autoForm && autoForm !== lower && <span className="faint small">{t("voice.stress.fromAuto")}</span>}
      {single && canStress(reading) && (
        <div className="row">
          <span className="muted small">{t("voice.dictionary.stress")}</span>
          <span className="stress-letters">
            {letters(reading).map((l, i) =>
              l.vowel ? (
                <button key={i} className={`stress-letter vowel ${i === stressed ? "on" : ""}`} onClick={() => setStress(i)}>
                  {i === stressed ? `${l.ch}\u0301` : l.ch}
                </button>
              ) : (
                <span key={i} className="stress-letter">
                  {l.ch}
                </span>
              ),
            )}
          </span>
        </div>
      )}
      <label className="field">
        <span>{t("voice.dictionary.readAs")}</span>
        <input className="input" value={reading} onChange={(e) => setReading(e.target.value)} />
      </label>
      <div className="row">
        <div className="seg">
          {(["paragraph", "project", "global"] as const).map((s) => (
            <button key={s} className={`seg-btn ${scope === s ? "on" : ""}`} onClick={() => setScope(s)}>
              {t(`voice.dictionary.scopes.${s}`)}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button className="btn small" onClick={() => void listen("word", reading)}>
          {playing === "word" ? <Square size={12} /> : <Play size={12} />}
          {t("voice.dictionary.listenWord")}
        </button>
        {current && (
          <button className="btn small ghost" onClick={remove}>
            {t("voice.dictionary.remove")}
          </button>
        )}
        <button className="btn small primary" disabled={!reading.trim()} onClick={save}>
          {t("voice.dictionary.save")}
        </button>
      </div>
      <span className="faint small">{t("voice.dictionary.afterSave")}</span>
      {error && <JobLine error={error} />}
    </div>
  );
}

/** Automatic stress for Russian (ADR 0041): on or off, new words, homographs to settle. */
export function StressCard({ project }: { project: Project }) {
  const { t } = useTranslation();
  const update = useProject((s) => s.update);
  const global = usePronunciation((s) => s.dictionaries[project.language]);
  const { jobId, error } = useStressJob();
  const job = useJob(jobId);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  if (project.language !== STRESS_LANGUAGE) return null;

  const on = autoStressOn(project);
  const known = stressOf(project);
  const unchecked = on ? uncheckedWords(project).length : 0;
  const homographs = on ? openHomographs(project, mergedDictionary(global, projectDictionary(project))) : [];
  const shown = all ? homographs : homographs.slice(0, 24);
  const settle = (word: string, form: string) => update((p) => withProjectEntry(p, word, form));

  return (
    <div className="card">
      <div className="row clickable" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <SpellCheck size={15} />
        <strong className="grow">{t("voice.stress.title")}</strong>
        <span className="faint small">
          {on ? t("voice.stress.summary", { words: Object.keys(known?.words ?? {}).length, homographs: homographs.length }) : t("voice.stress.off")}
        </span>
      </div>
      {open && (
        <>
          <p className="faint small">{t("voice.stress.hint")}</p>
          <label className="row small">
            <input type="checkbox" checked={on} onChange={(e) => update((p) => withAutoStress(p, e.target.checked))} />
            {t("voice.stress.auto")}
          </label>
          {on && (
            <div className="row">
              <span className="muted small grow">
                {unchecked
                  ? t("voice.stress.unchecked", { count: unchecked })
                  : t("voice.stress.checked", { missing: known?.missing.length ?? 0 })}
              </span>
              <button className="btn small" disabled={!unchecked || Boolean(jobId)} onClick={() => void checkStress()}>
                <RefreshCw size={12} />
                {t("voice.stress.check")}
              </button>
            </div>
          )}
          {job && <JobLine job={job} />}
          {error && <JobLine error={error} />}
          {on && homographs.length > 0 && (
            <>
              <span className="muted small">{t("voice.stress.homographs")}</span>
              <div className="homograph-list">
                {shown.map((h) => (
                  <div className="homograph-row" key={h.word}>
                    <span className="small grow">
                      {h.word} <span className="faint">×{h.paragraphs}</span>
                    </span>
                    {h.variants.map((v) => (
                      <button key={v} className="btn small ghost" title={t("voice.stress.settle")} onClick={() => settle(h.word, v)}>
                        {v}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              {homographs.length > shown.length && (
                <button className="btn small ghost" onClick={() => setAll(true)}>
                  {t("voice.stress.more", { count: homographs.length - shown.length })}
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
