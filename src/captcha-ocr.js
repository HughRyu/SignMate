/**
 * captcha-ocr.js — 简单验证码 OCR
 *
 * 使用 sharp 生成多组预处理图片，再用 tesseract.js 识别。
 * 针对 OpenCD 等第一代文本验证码设计。
 */

import sharp from "sharp";
import { createWorker } from "tesseract.js";

// Tesseract.js v6 defaults to jsDelivr for LSTM traineddata. The production
// container intermittently resets connections to that CDN, so use the
// projectNaptha mirror by default. It can still be overridden per call/env.
const DEFAULT_TESSERACT_LANG_PATH = "https://tessdata.projectnaptha.com/4.0.0";

let _worker = null;
let _workerReady = false;
let _workerKey = "";

async function getWorker(options = {}) {
  const whitelist = options.whitelist || "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const psm = String(options.psm || "8");
  const langPath = options.langPath || process.env.SIGNMATE_TESSDATA_LANG_PATH || DEFAULT_TESSERACT_LANG_PATH;
  const key = `${whitelist}|${psm}|${langPath}`;
  if (_worker && _workerReady && _workerKey === key) return _worker;
  if (_worker) { try { await _worker.terminate(); } catch {} }
  _worker = await createWorker("eng", 1, { logger: () => {}, langPath });
  await _worker.setParameters({
    tessedit_char_whitelist: whitelist,
    tessedit_pageseg_mode: psm,
  });
  _workerReady = true;
  _workerKey = key;
  return _worker;
}

function cleanText(text = "", options = {}) {
  const preserveCase = options.preserveCase === true;
  let cleaned = String(text || "").replace(/[^A-Za-z0-9]+/g, "").trim();
  if (!preserveCase) cleaned = cleaned.toUpperCase();
  cleaned = cleaned.replace(/[|]/g, preserveCase ? "l" : "I");
  const maxLen = Number(options.maxLen || 6);
  if (cleaned.length > maxLen) cleaned = cleaned.slice(-maxLen);
  return cleaned;
}

function scoreCandidate(text = "", options = {}) {
  if (!text) return -100;
  const len = text.length;
  const minLen = Number(options.minLen || 4);
  const maxLen = Number(options.maxLen || 6);
  let score = 0;
  if (len >= minLen && len <= maxLen) score += 100;
  else score -= Math.min(80, Math.abs(((minLen + maxLen) / 2) - len) * 24);
  score += Math.min(len, maxLen);
  if (/^[A-Za-z0-9]+$/.test(text)) score += 10;
  if (options.preferLowercase && /[a-z]/.test(text)) score += 4;
  if (!options.preserveCase && /^[A-Z]{4,6}$/.test(text)) score += 6;
  return score;
}

async function preprocessVariants(input, options = {}) {
  const width = Number(options.width || 220);
  const base = sharp(input).ensureAlpha().flatten({ background: "#ffffff" }).grayscale().resize({ width, withoutEnlargement: false });
  const variants = [];
  const thresholds = [96, 112, 128, 144, 160, 176];
  for (const threshold of thresholds) {
    variants.push(base.clone().normalize().threshold(threshold).png().toBuffer());
    variants.push(base.clone().median(1).sharpen().normalize().threshold(threshold).png().toBuffer());
  }
  variants.push(base.clone().normalize().png().toBuffer());
  variants.push(base.clone().negate().normalize().threshold(128).png().toBuffer());
  return Promise.all(variants);
}

export async function ocr(imageBuffer, options = {}) {
  const worker = await getWorker(options);
  const processedVariants = await preprocessVariants(imageBuffer, options);
  const seen = new Set();
  let best = "";
  let bestScore = -Infinity;

  for (const processed of processedVariants) {
    const { data: { text } } = await worker.recognize(processed);
    const cleaned = cleanText(text, options);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    const score = scoreCandidate(cleaned, options);
    if (score > bestScore) {
      best = cleaned;
      bestScore = score;
    }
    if (score >= Number(options.earlyScore || 116)) break;
  }
  return best;
}

// PHP GD's built-in Giant (font 5) bitmap glyphs, 8x10 visible pixels inside
// its 9x15 cell. HDSky and OpenCD both render sign-in CAPTCHAs with this fixed
// bitmap font. Each glyph is encoded as 10 rows of one byte (MSB = leftmost).
const GD_GIANT_FONT = {
  "0": "183c66c3c3c3c3663c18",
  "1": "1838781818181818187e",
  "2": "3c66c303060c183060ff",
  "3": "7cc603061c060303c67c",
  "4": "060e1e3666c6ff060606",
  "5": "fec0c0dce60303c3663c",
  "6": "3c66c2c0dce6c3c3663c",
  "7": "ff0303060c183060c0c0",
  "8": "3c66c3663c66c3c3663c",
  "9": "3c66c3c3673b0343663c",
  A: "183c66c3c3c3ffc3c3c3",
  B: "fcc6c3c6fcc6c3c3c6fc",
  C: "3e63c1c0c0c0c0c1633e",
  D: "fcc6c3c3c3c3c3c3c6fc",
  E: "fec0c0c0fcc0c0c0c0fe",
  F: "ffc0c0c0fcc0c0c0c0c0",
  G: "3e63c0c0c0c7c3c3633e",
  H: "c3c3c3c3ffc3c3c3c3c3",
  I: "7e18181818181818187e",
  J: "1e060606060606466c38",
  K: "c3c6ccd8f0f0d8ccc6c3",
  L: "c0c0c0c0c0c0c0c0c0fe",
  M: "c3e7ffdbdbdbc3c3c3c3",
  N: "c3e3f3f3dbdbcfc7c7c3",
  O: "3c66c3c3c3c3c3c3663c",
  P: "fec3c3c3fec0c0c0c0c0",
  Q: "3c66c3c3c3c3dbcf663d",
  R: "fec3c3c3fef8ccc6c3c3",
  S: "7ec3c0c07e030303c37e",
  T: "ff181818181818181818",
  U: "c3c3c3c3c3c3c3c3663c",
  V: "c3c3c36666663c3c1818",
  W: "c3c3c3c3dbdbdbffe7c3",
  X: "c3c3663c18183c66c3c3",
  Y: "c3c3663c181818181818",
  Z: "fe06060c183060c0c0fe",
};

const GD_GIANT_TEMPLATES = Object.entries(GD_GIANT_FONT).map(([char, hex]) => {
  const bits = [];
  for (let row = 0; row < 10; row++) {
    const value = parseInt(hex.slice(row * 2, row * 2 + 2), 16);
    for (let column = 0; column < 8; column++) bits.push((value >> (7 - column)) & 1);
  }
  return { char, bits, ones: bits.reduce((sum, bit) => sum + bit, 0) };
});

/**
 * Recognize a six-character CAPTCHA rendered with PHP GD's built-in Giant
 * bitmap font. Unlike Tesseract this is deterministic, offline, and tolerates
 * the sparse noise pixels used by the NexusPHP CAPTCHA generators.
 */
export async function recognizeGdGiantCaptcha(imageBuffer, options = {}) {
  const threshold = Number(options.threshold || 128);
  const { data, info } = await sharp(imageBuffer)
    .flatten({ background: "#ffffff" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const candidates = [];

  for (const template of GD_GIANT_TEMPLATES) {
    for (let y = 0; y <= height - 10; y++) {
      for (let x = 0; x <= width - 8; x++) {
        let truePositives = 0;
        let falsePositives = 0;
        let falseNegatives = 0;
        for (let dy = 0; dy < 10; dy++) {
          for (let dx = 0; dx < 8; dx++) {
            const dark = data[(y + dy) * width + x + dx] < threshold;
            const expected = template.bits[dy * 8 + dx] === 1;
            if (expected && dark) truePositives++;
            else if (expected) falseNegatives++;
            else if (dark) falsePositives++;
          }
        }
        const score = truePositives - 1.5 * falseNegatives - 0.8 * falsePositives;
        if (truePositives >= template.ones * 0.7 && score >= template.ones * 0.55) {
          candidates.push({ char: template.char, x, y, score });
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  let selected = [];
  for (const candidate of candidates) {
    if (selected.some(item => Math.abs(item.x - candidate.x) < 8 && Math.abs(item.y - candidate.y) < 5)) continue;
    selected.push(candidate);
  }
  const maxChars = Number(options.maxChars || 0);
  if (maxChars > 0 && selected.length > maxChars) {
    selected = selected.sort((a, b) => b.score - a.score).slice(0, maxChars);
  }
  selected.sort((a, b) => a.x - b.x);
  return selected.map(item => item.char).join("");
}

export async function destroy() {
  if (_worker) {
    try { await _worker.terminate(); } catch {}
    _worker = null;
    _workerReady = false;
    _workerKey = "";
  }
}
