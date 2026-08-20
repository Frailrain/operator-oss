// The curated set of glyphs a project can pick as its avatar (avatar_kind='icon',
// avatar_value=<one of these keys>). Server-side truth for PATCH validation and
// the client-side avatar renderer both consume this list, so they can never
// drift: whitelist a new key here and both the picker and the wire validation
// pick it up. Keys are stable identifiers persisted in the DB — DO NOT rename
// one without a migration, or existing projects lose their glyph.
export const PROJECT_ICON_LIST = [
  "folder",
  "github",
  "terminal",
  "chart",
  "bolt",
  "spark",
  "flag",
  "doc",
  "git",
  "gear",
] as const;

export type ProjectIconKey = (typeof PROJECT_ICON_LIST)[number];

export const PROJECT_ICON_KEYS: ReadonlySet<string> = new Set(PROJECT_ICON_LIST);
