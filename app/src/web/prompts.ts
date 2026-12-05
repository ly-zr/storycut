// LLM prompt templates shared with the Python engine: the files live in
// engine/storycut_engine/prompts and are bundled into the web build as text.
// Rendering matches engine/storycut_engine/prompts/__init__.py exactly.

const files = import.meta.glob("../../../engine/storycut_engine/prompts/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const TEMPLATES = new Map(
  Object.entries(files).map(([path, text]) => [path.replace(/^.*\/([^/]+)\.md$/, "$1"), text]),
);

export function render(name: string, values: Record<string, string | number>): string {
  const template = TEMPLATES.get(name);
  if (template === undefined) throw new Error(`no prompt template: ${name}`);
  return template
    .replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
      if (!(key in values)) throw new Error(`prompt ${name}: no value for {{${key}}}`);
      return String(values[key]);
    })
    .trim();
}
