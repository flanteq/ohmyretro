export const DEFAULT_PALETTE = 'default';

// Palette and light/dark are independent. Only these presets may select the
// color overrides in style.css; board column colors remain board data.
export const PALETTE_PRESETS = Object.freeze(
  [
    { value: 'default', labelKey: 'paletteDefault' },
    { value: 'rosewood', labelKey: 'paletteRosewood' },
    { value: 'saffron', labelKey: 'paletteSaffron' },
    { value: 'sage', labelKey: 'paletteSage' },
    { value: 'porcelain', labelKey: 'palettePorcelain' },
    { value: 'lavender', labelKey: 'paletteLavender' },
  ].map((preset) => Object.freeze(preset)),
);

export function normalizePalette(value) {
  return PALETTE_PRESETS.some((preset) => preset.value === value)
    ? value
    : DEFAULT_PALETTE;
}
