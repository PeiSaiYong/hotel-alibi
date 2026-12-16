import { SHARE } from "./copy";

export const CARD_W = 1200;
export const CARD_H = 630;

export interface ShareCardData {
  masthead: string;
  strapline: string;
  actLine: string;
  title: string;
  verdict: [string, string];
  tone: "win" | "loss" | "neutral";
  /** How many replies were sent, and how many the call allowed. */
  repliesUsed: number;
  repliesAllowed: number;
  /** The state word its suspicion reached at worst ("WARY"). null when the act keeps no count. */
  worst: string | null;
  image?: string;
}

/** The two counts the card prints, and nothing else beside the act and the result: the writer's words (script W9). */
export const CARD_COUNTS = {
  replies: SHARE.repliesUsed,
  worst: SHARE.suspicionAtWorst,
} as const;

const DISPLAY = '"Bodoni Moda", "Didot", Georgia, serif';
const LABEL = '"Barlow Condensed", "Arial Narrow", sans-serif';

const TONE: Record<ShareCardData["tone"], string> = {
  win: "#ffd60a",
  loss: "#ff453a",
  neutral: "#f2e9da",
};

/**
 * The grain is the same on every draw of the same card: its dots come from a
 * small generator started from the card's own words (the act and the result).
 */
function seeded(words: string): () => number {
  let seed = 2166136261;
  for (let i = 0; i < words.length; i++) {
    seed ^= words.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

function fit(ctx: CanvasRenderingContext2D, text: string, font: (px: number) => string, max: number, start: number, min: number): number {
  let size = start;
  ctx.font = font(size);
  while (size > min && ctx.measureText(text).width > max) {
    size -= 2;
    ctx.font = font(size);
  }
  return size;
}

function spaced(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, tracking: number): number {
  let cursor = x;
  for (const char of text) {
    ctx.fillText(char, cursor, y);
    cursor += ctx.measureText(char).width + tracking;
  }
  return cursor - x;
}

/**
 * Draws the 1200×630 share card. It prints the masthead and strapline, the act
 * with its time label, the act's title, the result stamp and two counts, and
 * nothing else: no player input, no chat quotes, nothing personal, and nothing
 * from outside the story. The same result always gives the same picture.
 */
export async function drawShareCard(canvas: HTMLCanvasElement, data: ShareCardData): Promise<void> {
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  try {
    await Promise.all([
      document.fonts.load(`italic 700 64px ${DISPLAY}`),
      document.fonts.load(`700 64px ${DISPLAY}`),
      document.fonts.load(`700 64px ${LABEL}`),
      document.fonts.load(`600 24px ${LABEL}`),
    ]);
  } catch {
    /* fall back to system faces */
  }

  const accent = TONE[data.tone];
  ctx.fillStyle = "#0b0506";
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  const still = data.image ? await loadImage(data.image) : null;
  if (still) {
    const scale = Math.max(CARD_W / still.width, CARD_H / still.height);
    const w = still.width * scale;
    const h = still.height * scale;
    ctx.globalAlpha = 0.72;
    ctx.drawImage(still, CARD_W - w, (CARD_H - h) / 2, w, h);
    ctx.globalAlpha = 1;
  } else {
    const glow = ctx.createRadialGradient(930, 250, 20, 930, 250, 620);
    glow.addColorStop(0, "#7a1826");
    glow.addColorStop(0.5, "#2b0a10");
    glow.addColorStop(1, "#0b0506");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
  }

  const shade = ctx.createLinearGradient(0, 0, CARD_W, 0);
  shade.addColorStop(0, "rgba(11,5,6,0.97)");
  shade.addColorStop(0.52, "rgba(11,5,6,0.82)");
  shade.addColorStop(1, "rgba(11,5,6,0.25)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  const floor = ctx.createLinearGradient(0, CARD_H - 220, 0, CARD_H);
  floor.addColorStop(0, "rgba(11,5,6,0)");
  floor.addColorStop(1, "rgba(11,5,6,0.92)");
  ctx.fillStyle = floor;
  ctx.fillRect(0, CARD_H - 220, CARD_W, 220);

  // film grain, from a fixed seed
  const next = seeded([data.actLine, data.verdict[0], data.verdict[1]].join("|"));
  for (let i = 0; i < 5200; i++) {
    ctx.fillStyle = `rgba(255,240,220,${(next() * 0.05).toFixed(4)})`;
    ctx.fillRect(Math.round(next() * CARD_W), Math.round(next() * CARD_H), 1.4, 1.4);
  }

  const left = 64;
  ctx.textBaseline = "alphabetic";

  // the act and its time label
  ctx.fillStyle = accent;
  ctx.fillRect(left, 66, 34, 3);
  ctx.font = `600 22px ${LABEL}`;
  spaced(ctx, data.actLine.toUpperCase(), left + 50, 76, 4);

  // masthead
  ctx.fillStyle = "#f2e9da";
  ctx.font = `700 60px ${DISPLAY}`;
  spaced(ctx, data.masthead.toUpperCase(), left, 158, 10);
  ctx.fillStyle = "rgba(242,233,218,0.62)";
  ctx.font = `600 20px ${LABEL}`;
  spaced(ctx, data.strapline.toUpperCase(), left + 2, 192, 5.5);

  // title
  ctx.fillStyle = "#f2e9da";
  fit(ctx, data.title, (px) => `italic 500 ${px}px ${DISPLAY}`, 640, 58, 34);
  ctx.fillText(data.title, left, 276);

  // verdict stamp
  ctx.save();
  ctx.translate(left, 318);
  ctx.rotate(-0.035);
  const stampFont = (px: number) => `700 ${px}px ${LABEL}`;
  const size = Math.min(
    fit(ctx, data.verdict[0], stampFont, 640, 78, 40),
    fit(ctx, data.verdict[1], stampFont, 640, 78, 40)
  );
  ctx.font = stampFont(size);
  const width = Math.max(ctx.measureText(data.verdict[0]).width, ctx.measureText(data.verdict[1]).width);
  const boxH = size * 2 + 44;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 5;
  ctx.strokeRect(0, 0, width + 52, boxH);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(8, 8, width + 36, boxH - 16);
  ctx.fillStyle = accent;
  ctx.fillText(data.verdict[0], 26, size + 12);
  ctx.fillText(data.verdict[1], 26, size * 2 + 22);
  ctx.restore();

  // counts
  let x = left;
  const stat = (label: string, value: string) => {
    ctx.fillStyle = "rgba(242,233,218,0.6)";
    ctx.font = `600 18px ${LABEL}`;
    const labelWidth = spaced(ctx, label, x, 548, 3.5);
    ctx.fillStyle = "#f2e9da";
    ctx.font = `700 40px ${LABEL}`;
    ctx.fillText(value, x, 590);
    x += Math.max(210, labelWidth + 56, ctx.measureText(value).width + 70);
  };
  stat(CARD_COUNTS.replies, `${data.repliesUsed}/${data.repliesAllowed}`);
  if (data.worst) stat(CARD_COUNTS.worst, data.worst);

  // evidence tape edge
  const stripe = 22;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, CARD_H - 10, CARD_W, 10);
  ctx.clip();
  for (let sx = -stripe; sx < CARD_W + stripe; sx += stripe * 2) {
    ctx.fillStyle = "#ffd60a";
    ctx.beginPath();
    ctx.moveTo(sx, CARD_H);
    ctx.lineTo(sx + stripe, CARD_H);
    ctx.lineTo(sx + stripe + 10, CARD_H - 10);
    ctx.lineTo(sx + 10, CARD_H - 10);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}
