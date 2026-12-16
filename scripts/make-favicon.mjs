#!/usr/bin/env node
/**
 * Draws the site icon and writes it into public/:
 *
 *   favicon.svg            the icon browsers use in a tab
 *   favicon.ico            16, 32 and 48 px, for anything that asks for /favicon.ico
 *   apple-touch-icon.png   180 px on a full-bleed night ground, for a phone's home screen
 *
 * The icon is the Hotel Alibi Art Deco geometric brass key emblem from
 * index.html on a dark night tile, so it reads sharply on both light and dark
 * browser tab bars. Running `node scripts/make-favicon.mjs` rebuilds all three files.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

/**
 * Hotel Alibi Art Deco geometric brass key emblem (viewBox 0 0 44 54).
 * `bold` thickens stroke weights so the 16 px raster tab icon stays crisp.
 */
function keyEmblem({ bold = false, transform }) {
  const bowWidth = bold ? 2.4 : 1.5;
  const shaftWidth = bold ? 2.8 : 2;
  const chevronWidth = bold ? 1.8 : 1.2;
  return (
    `<g transform="${transform}" fill="none" stroke="url(#brass)" stroke-width="${bowWidth}">` +
    '<path d="M22 2 34 14 22 26 10 14Z"/>' +
    '<path d="M22 7.5 28.5 14 22 20.5 15.5 14Z"/>' +
    `<path d="M22 26v25m-3-21h6m-6 3h6m-3 8h7v4h-4v3h4v3h-7" stroke-width="${shaftWidth}"/>` +
    `<path d="M12 6 4 14l12 12M32 6l8 8-12 12M1 19l12 12m30-12L31 31" stroke-width="${chevronWidth}"/>` +
    '<path d="m22 11 3 3-3 3-3-3Z" stroke="none" fill="url(#brass)"/>' +
    "</g>"
  );
}

function icon({ bold = false, ground = false } = {}) {
  const backdrop = ground
    ? '<rect width="64" height="64" fill="url(#night)"/>' +
      '<rect x="4.5" y="4.5" width="55" height="55" rx="11" fill="none" stroke="#edcb8c" stroke-opacity=".28" stroke-width="1"/>'
    : '<rect x="2" y="2" width="60" height="60" rx="14" fill="url(#night)" stroke="#edcb8c" stroke-opacity=".34" stroke-width="1.5"/>';
  const transform = ground
    ? "translate(13.52 9.74) scale(0.84)"
    : "translate(11.6 7.4) scale(0.927)";
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    "<defs>" +
    '<radialGradient id="night" cx="50%" cy="32%" r="76%">' +
    '<stop offset="0" stop-color="#142124"/>' +
    '<stop offset="1" stop-color="#090e10"/>' +
    "</radialGradient>" +
    '<linearGradient id="brass" gradientUnits="userSpaceOnUse" x1="2" y1="2" x2="42" y2="52">' +
    '<stop offset="0" stop-color="#fff4de"/>' +
    '<stop offset=".5" stop-color="#edcb8c"/>' +
    '<stop offset="1" stop-color="#c89d54"/>' +
    "</linearGradient>" +
    "</defs>" +
    backdrop +
    keyEmblem({ bold, transform }) +
    "</svg>\n"
  );
}

/** An .ico file is a small directory followed by the images; PNG data is allowed as is. */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size, 0);
    entry.writeUInt8(size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

async function main() {
  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    throw new Error("The 'sharp' package is needed to write the PNG sizes. Run npm install first.");
  }

  const render = (svg, size) =>
    sharp(Buffer.from(svg), { density: (72 * size * 4) / 64 }).resize(size, size).png().toBuffer();

  const images = [];
  for (const size of [16, 32, 48]) {
    images.push({ size, png: await render(icon({ bold: size === 16 }), size) });
  }

  await writeFile(path.join(OUT, "favicon.svg"), icon());
  await writeFile(path.join(OUT, "favicon.ico"), ico(images));
  await writeFile(path.join(OUT, "apple-touch-icon.png"), await render(icon({ ground: true }), 180));
  console.log("wrote favicon.svg, favicon.ico (16, 32, 48), apple-touch-icon.png (180) to public/");
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
