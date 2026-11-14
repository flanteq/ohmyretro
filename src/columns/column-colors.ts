export const COLUMN_COLORS = [
  'blue',
  'coral',
  'violet',
  'mint',
  'amber',
  'cyan',
  'slate',
] as const;
export const DEFAULT_COLUMN_COLORS = [
  'blue',
  'coral',
  'violet',
  'cyan',
  'amber',
];

export function columnColor(
  style: string | null | undefined,
  position = 0,
): string {
  if (COLUMN_COLORS.includes(style as (typeof COLUMN_COLORS)[number]))
    return style!;
  // Existing boards store Bootstrap classes in this field.
  const legacy: Record<string, string> = {
    success: 'mint',
    danger: 'coral',
    primary: 'blue',
    secondary: 'slate',
    info: 'cyan',
    warning: 'amber',
  };
  const token = style?.match(
    /(?:bg|border)-(success|danger|primary|secondary|info|warning)(?:-subtle)?(?:\s|$)/,
  )?.[1];
  return token
    ? legacy[token]
    : DEFAULT_COLUMN_COLORS[position % DEFAULT_COLUMN_COLORS.length];
}
