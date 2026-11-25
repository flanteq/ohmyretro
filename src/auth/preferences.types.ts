export const PALETTES = [
  'default',
  'porcelain',
  'saffron',
  'rosewood',
  'sage',
  'lavender',
] as const;
export type Palette = (typeof PALETTES)[number];
export type Preferences = {
  revision: string;
  palette: Palette;
  timeZone: string | null;
};
export type PreferencesState = Preferences & {
  effectiveTimeZone: string;
  applicationTimeZone: string;
};
export type PreferencesPatch = {
  expectedRevision: string;
  patch: { palette?: Palette; timeZone?: string | null };
};
