import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  Hand,
  Heart,
  PartyPopper,
  ThumbsUp,
  Projector,
  StickyNote,
  Sparkles,
} from '@lucide/vue';
import Icon from '../src/components/Icon.vue';
import { REACTION_KEYS } from '../src/lib/presentation-state';

const renderIcon = (name, size = 21) => renderToString(h(Icon, { name, size }));

describe('reaction SVG icons', () => {
  it.each(REACTION_KEYS)(
    'renders %s as a scalable decorative SVG',
    async (name) => {
      for (const size of [18, 21, 24, 28, 36]) {
        const svg = await renderIcon(name, size);
        expect(svg).toContain(`<svg`);
        expect(svg).toContain(`width="${size}"`);
        expect(svg).toContain(`height="${size}"`);
        // Inline-template SSR normalizes this attribute; browser SVG geometry
        // is checked separately through namespaceURI and viewBox.baseVal.
        expect(svg).toMatch(/viewBox="0 0 24 24"/i);
        expect(svg).toContain('stroke="currentColor"');
        expect(svg).toContain('stroke-width="1.8"');
        expect(svg).toContain('aria-hidden="true"');
        expect(svg).not.toMatch(/<text\b|[\u{1F300}-\u{1FAFF}]/u);
      }
    },
  );
  it('gives each reaction its own SVG, with applause and thinking replacing the old symbols', async () => {
    const icons = await Promise.all(
      REACTION_KEYS.map((key) => renderIcon(key)),
    );
    expect(
      new Set(icons.map((svg) => svg.replace(/ data-icon="[^"]+"/, ''))).size,
    ).toBe(7);
    const clap = await renderIcon('clap'),
      think = await renderIcon('think');
    expect(clap).toContain('retro-reaction-icon');
    expect(think).toContain('retro-reaction-icon');
    expect(clap).not.toContain('lucide-hand-metal');
    expect(think).not.toContain('lucide-brain');
  });
  it.each([
    ['like', ThumbsUp],
    ['heart', Heart],
    ['celebrate', PartyPopper],
    ['hand', Hand],
    ['presentation', Projector],
    ['cards', StickyNote],
    ['sparkles', Sparkles],
  ])('keeps the existing %s SVG unchanged', async (name, component) => {
    expect(await renderIcon(name, 17)).toBe(
      await renderToString(
        h(component, {
          size: 17,
          'stroke-width': 1.8,
          'data-icon': name,
          'aria-hidden': 'true',
        }),
      ),
    );
  });
});
