export const DEFAULT_PALETTE = 'default';
export const PALETTES = [
  DEFAULT_PALETTE,
  'porcelain',
  'saffron',
  'rosewood',
  'sage',
  'lavender',
] as const;
export type Palette = (typeof PALETTES)[number];
export function isPalette(value: unknown): value is Palette {
  return PALETTES.some((palette) => palette === value);
}
export const DEFAULT_VISUAL_STYLE = 'classic';
export const VISUAL_STYLES = [
  DEFAULT_VISUAL_STYLE,
  'folio',
  'alloy',
  'nexus',
] as const;
export type VisualStyle = (typeof VISUAL_STYLES)[number];
export function isVisualStyle(value: unknown): value is VisualStyle {
  return VISUAL_STYLES.some((style) => style === value);
}
export type Preferences = {
  revision: string;
  palette: Palette;
  timeZone: string | null;
  visualStyle: VisualStyle;
};
export type PreferencesState = Preferences & {
  effectiveTimeZone: string;
  applicationTimeZone: string;
};
export type PreferencesPatch = {
  expectedRevision: string;
  patch: {
    palette?: Palette;
    timeZone?: string | null;
    visualStyle?: VisualStyle;
  };
};
