// Style presets for Shuffle. Each maps to the style labels catalogue pieces
// carry; AI Fill prefers matching pieces wherever the room has a choice, and
// falls back to anything that fits when none match.
export interface StylePreset {
  id: string;
  label: string;
  emoji: string;
  styles: string[];
}

export const STYLE_PRESETS: StylePreset[] = [
  { id: 'any', label: 'Mixed', emoji: '🎲', styles: [] },
  { id: 'scandi', label: 'Scandinavian', emoji: '🌿', styles: ['Scandinavian', 'Scandi', 'Minimalist', 'Japandi', 'Organic Modern'] },
  { id: 'japandi', label: 'Japandi', emoji: '🍵', styles: ['Japandi', 'Minimalist', 'Organic Modern', 'Scandinavian'] },
  { id: 'industrial', label: 'Industrial', emoji: '🏭', styles: ['Industrial', 'Loft', 'Metal', 'Utility', 'Commercial', 'Retro'] },
  { id: 'boho', label: 'Boho', emoji: '🪴', styles: ['Bohemian', 'Eclectic', 'Rustic', 'Coastal', 'Cottage', 'Playful'] },
  { id: 'modern', label: 'Modern', emoji: '◻️', styles: ['Modern', 'Contemporary', 'Mid-Century', 'Minimalist'] },
  { id: 'classic', label: 'Classic', emoji: '🏛️', styles: ['Traditional', 'Classic', 'Transitional', 'Farmhouse', 'Shaker', 'Victorian', 'Colonial'] },
  { id: 'luxe', label: 'Luxe', emoji: '✨', styles: ['Luxury', 'Glam', 'Art Deco', 'Parisian'] },
];

export const styleById = (id: string | undefined) => STYLE_PRESETS.find((s) => s.id === id) ?? STYLE_PRESETS[0];
