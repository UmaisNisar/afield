/**
 * Category marker images for MapLibre (`map.addImage`), drawn on a canvas: a filled disc in the
 * category hue (DESIGN_SYSTEM §1), a white rim, and a white inner glyph (never emoji, §9).
 * Glyph paths are Lucide's (ISC licence, https://lucide.dev) on the 24 px grid, like components/Icon.
 * Loaded only with the map engine (browser only).
 */
import { CATEGORIES, type Category } from "@/lib/contracts";
import { ACCENT, CATEGORY_HUES, INK } from "@/lib/map/config";

const GLYPHS: Readonly<Record<Category, readonly string[]>> = {
  // music
  "music-nightlife": ["M9 18V5l12-2v13", "M3 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0", "M15 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0"],
  // image (galleries)
  "arts-exhibitions": [
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M7 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
    "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21",
  ],
  // clapperboard
  "stage-screen": [
    "M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z",
    "m6.2 5.3 3.1 3.9",
    "m12.4 3.4 3.1 4",
    "M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  ],
  // utensils
  "food-markets": ["M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2", "M7 2v20", "M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"],
  // tree-pine
  "outdoors-active": [
    "m17 14 3 3.3a1 1 0 0 1-.7 1.7H4.7a1 1 0 0 1-.7-1.7L7 14h-.3a1 1 0 0 1-.7-1.7L9 9h-.2A1 1 0 0 1 8 7.3L12 3l4 4.3a1 1 0 0 1-.8 1.7H15l3 3.3a1 1 0 0 1-.7 1.7H17Z",
    "M12 22v-3",
  ],
  // book-open
  "learn-make": [
    "M12 7v14",
    "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
  ],
  // users
  "community-culture": [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M5 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M16 3.13a4 4 0 0 1 0 7.75",
  ],
  // baby
  family: [
    "M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5",
    "M15 12h.01",
    "M9 12h.01",
    "M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1",
  ],
};

export type MarkerVariant = "base" | "featured" | "selected";

/** Disc diameters in CSS px. The tap target is larger: the engine queries a padded box. */
const SIZES: Readonly<Record<MarkerVariant, { disc: number; ring: number; ringColour: string; pad: number }>> = {
  base: { disc: 26, ring: 2, ringColour: "#FFFFFF", pad: 2 },
  featured: { disc: 30, ring: 3, ringColour: ACCENT, pad: 2 },
  selected: { disc: 38, ring: 3, ringColour: INK, pad: 4 },
};

export function markerImageId(category: Category, variant: MarkerVariant): string {
  return `afield-${variant}-${category}`;
}

export interface MarkerImage {
  id: string;
  data: ImageData;
  pixelRatio: number;
}

function draw(category: Category, variant: MarkerVariant, ratio: number): MarkerImage | null {
  const s = SIZES[variant];
  const css = s.disc + 2 * (s.ring + s.pad);
  const px = Math.ceil(css * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  const c = css / 2;

  // Soft shadow under the disc so it lifts off the paper.
  ctx.save();
  ctx.shadowColor = "rgba(28, 25, 21, 0.28)";
  ctx.shadowBlur = variant === "selected" ? 4 : 2;
  ctx.shadowOffsetY = 1;
  ctx.beginPath();
  ctx.arc(c, c, s.disc / 2 + s.ring, 0, Math.PI * 2);
  ctx.fillStyle = s.ringColour;
  ctx.fill();
  ctx.restore();

  // A white gap between a coloured ring and the disc keeps the hue readable.
  if (variant !== "base") {
    ctx.beginPath();
    ctx.arc(c, c, s.disc / 2 + 0.75, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(c, c, s.disc / 2 - (variant === "base" ? 0 : 0.75), 0, Math.PI * 2);
  ctx.fillStyle = CATEGORY_HUES[category];
  ctx.fill();

  // The glyph: Lucide's 24 grid scaled to ~56 % of the disc, white, round caps.
  const glyph = s.disc * 0.56;
  const k = glyph / 24;
  ctx.save();
  ctx.translate(c - glyph / 2, c - glyph / 2);
  ctx.scale(k, k);
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2.1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const d of GLYPHS[category]) ctx.stroke(new Path2D(d));
  ctx.restore();

  return { id: markerImageId(category, variant), data: ctx.getImageData(0, 0, px, px), pixelRatio: ratio };
}

/** Every category × variant, at the screen's pixel ratio (capped at 3). */
export function drawMarkerImages(): MarkerImage[] {
  const ratio = Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)));
  const out: MarkerImage[] = [];
  for (const category of CATEGORIES) {
    for (const variant of ["base", "featured", "selected"] as const) {
      const image = draw(category, variant, ratio);
      if (image) out.push(image);
    }
  }
  return out;
}
