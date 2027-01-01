"use client";

/// The New Year card, drawn on the phone as a picture the owner can share. The
/// amount sold is never on it unless the owner asks for it.
export interface CardContent {
  title: string;
  sub: string;
  /// Big number and what it means. Empty for a shop that is just starting.
  stats: [string, string][];
  /// One wide line under the numbers.
  line: [string, string] | null;
  builtOn: string;
  dark: boolean;
}

export const CARD = { w: 1080, h: 1350 };
const FONT = '"Plus Jakarta Sans Variable", "Inter Variable", sans-serif';

const image = (src: string) =>
  new Promise<HTMLImageElement | null>((done) => {
    const i = new Image();
    i.onload = () => done(i);
    i.onerror = () => done(null);
    i.src = src;
  });

/// Breaks a text over lines, and shortens the last one if it still doesn't fit.
export function wrap(text: string, width: number, lines: number, measure: (s: string) => number): string[] {
  const cut = (s: string) => {
    if (measure(s) <= width) return s;
    const letters = Array.from(s);
    while (letters.length && measure(`${letters.join("")}…`) > width) letters.pop();
    return `${letters.join("").trimEnd()}…`;
  };
  const out: string[] = [];
  let now = "";
  for (const word of text.trim().split(/\s+/)) {
    const next = now ? `${now} ${word}` : word;
    if (!now || measure(next) <= width || out.length === lines - 1) now = next;
    else {
      out.push(cut(now));
      now = word;
    }
  }
  return [...out, cut(now)];
}

export async function drawCard(c: CardContent): Promise<Blob> {
  const [logo, qie] = await Promise.all([
    image("/brand/veriga-wordmark-light.png"),
    image("/brand/qie-logo.png"),
    document.fonts.load(`800 60px ${FONT}`, "Veriga").catch(() => []),
    document.fonts.load('800 60px "Inter Variable"', "₦").catch(() => []),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = CARD.w;
  canvas.height = CARD.h;
  const g = canvas.getContext("2d")!;
  const pad = 84;
  const inner = CARD.w - pad * 2;
  const text = (s: string, x: number, y: number, size: number, weight: number, color: string, align: CanvasTextAlign = "left") => {
    g.font = `${weight} ${size}px ${FONT}`;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(s, x, y);
  };
  const fit = (s: string, x: number, y: number, size: number, weight: number, color: string, width: number) => {
    g.font = `${weight} ${size}px ${FONT}`;
    while (size > 24 && g.measureText(s).width > width) g.font = `${weight} ${--size}px ${FONT}`;
    text(s, x, y, size, weight, color);
  };
  const box = (x: number, y: number, w: number, h: number, r: number, color: string) => {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.fillStyle = color;
    g.fill();
  };

  const back = g.createLinearGradient(0, 0, CARD.w, CARD.h);
  if (c.dark) {
    back.addColorStop(0, "#17132b");
    back.addColorStop(1, "#2c1f63");
  } else {
    back.addColorStop(0, "#7c4dff");
    back.addColorStop(0.55, "#5f4bff");
    back.addColorStop(1, "#3d6bff");
  }
  g.fillStyle = back;
  g.fillRect(0, 0, CARD.w, CARD.h);
  const panel = c.dark ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.18)";
  const soft = "rgba(255,255,255,0.84)";

  if (logo) g.drawImage(logo, pad, 84, (logo.width / logo.height) * 76, 76);

  // A long shop name gets smaller letters and a third line.
  const measure = (s: string) => g.measureText(s).width;
  let size = 92;
  g.font = `800 ${size}px ${FONT}`;
  let title = wrap(c.title, inner, 2, measure);
  if (title.some((l) => l.endsWith("…"))) {
    size = 66;
    g.font = `800 ${size}px ${FONT}`;
    title = wrap(c.title, inner, 3, measure);
  }
  let y = 310;
  for (const l of title) {
    text(l, pad, y, size, 800, "#ffffff");
    y += size * 1.11;
  }
  g.font = `500 42px ${FONT}`;
  for (const l of wrap(c.sub, inner, 3, (s) => g.measureText(s).width)) {
    text(l, pad, y, 42, 500, soft);
    y += 58;
  }

  const gap = 28;
  const w = (inner - gap) / 2;
  const top = 610;
  c.stats.slice(0, 4).forEach(([n, label], i) => {
    const x = pad + (i % 2) * (w + gap);
    const at = top + Math.floor(i / 2) * (200 + gap);
    box(x, at, w, 200, 36, panel);
    fit(n, x + 36, at + 100, 74, 800, "#ffffff", w - 72);
    fit(label, x + 36, at + 156, 34, 500, soft, w - 72);
  });
  if (c.line) {
    const at = c.stats.length ? top + 2 * (200 + gap) : 860;
    const h = c.stats.length ? 116 : 180;
    box(pad, at, inner, h, 36, panel);
    if (c.stats.length) {
      fit(c.line[0], pad + 36, at + 72, 36, 500, soft, inner / 2 - 40);
      g.font = `800 46px ${FONT}`;
      let size = 46;
      while (size > 24 && g.measureText(c.line[1]).width > inner / 2 - 40) g.font = `800 ${--size}px ${FONT}`;
      text(c.line[1], pad + inner - 36, at + 75, size, 800, "#ffffff", "right");
    } else {
      fit(c.line[0], pad + 36, at + 82, 54, 800, "#ffffff", inner - 72);
      fit(c.line[1], pad + 36, at + 138, 36, 500, soft, inner - 72);
    }
  }

  const foot = CARD.h - 84;
  text("veriga.xyz", pad, foot, 44, 800, "#ffffff");
  text(c.builtOn, CARD.w - pad, foot, 36, 600, "#ffffff", "right");
  if (qie) {
    g.font = `600 36px ${FONT}`;
    const x = CARD.w - pad - g.measureText(c.builtOn).width - 50;
    // The logo has dark parts, so it sits on white.
    g.beginPath();
    g.arc(x, foot - 13, 36, 0, Math.PI * 2);
    g.fillStyle = "#ffffff";
    g.fill();
    const h = 54;
    const qw = (qie.width / qie.height) * h;
    g.drawImage(qie, x - qw / 2, foot - 13 - h / 2, qw, h);
  }
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("This phone could not make the picture."))), "image/jpeg", 0.92));
}
