// Generates the PWA and Apple icons from public/icons/icon.svg (the single source).
// Run with `npm run icons` after changing the SVG, and commit the PNGs.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const dir = fileURLToPath(new URL("../public/icons/", import.meta.url));
const source = await readFile(`${dir}icon.svg`, "utf8");

const fill = source.match(/<rect[^>]*fill="([^"]+)"/)?.[1];
const star = source.match(/<path[^>]*\sfill="([^"]+)"[^>]*\sd="([^"]+)"/);
if (!fill || !star) throw new Error("icon.svg must contain a <rect fill> and a <path fill d>");
const [, starFill, starPath] = star;

/**
 * Full-bleed square (no transparent corners) with the ✦ scaled to `starRatio` of the edge.
 * iOS rounds apple-touch-icon itself; maskable icons need the mark inside the 80 % safe circle.
 */
function fullBleed(starRatio) {
  const scale = (512 * starRatio) / 19; // the star spans 19 units of its 24-unit grid
  const offset = 256 - 12 * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${fill}"/>
  <path transform="translate(${offset} ${offset}) scale(${scale})" fill="${starFill}" d="${starPath}"/>
</svg>`;
}

const outputs = [
  { file: "icon-192.png", size: 192, svg: source }, // "any": rounded square, transparent corners
  { file: "icon-512.png", size: 512, svg: source },
  { file: "apple-touch-icon.png", size: 180, svg: fullBleed(0.5) },
  { file: "icon-maskable-512.png", size: 512, svg: fullBleed(0.42) }, // well inside the safe zone
];

for (const { file, size, svg } of outputs) {
  await sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png({ compressionLevel: 9 }).toFile(`${dir}${file}`);
  console.log(`wrote public/icons/${file} (${size}×${size})`);
}
