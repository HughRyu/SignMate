import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { recognizeGdGiantCaptcha } from "../src/captcha-ocr.js";
import { renderGdGiantCaptcha } from "./gd-captcha-fixture.js";

test("GD Giant recognizer decodes HDSky and OpenCD CAPTCHA layouts", async () => {
  const hdsky = await renderGdGiantCaptcha("7MB8GE");
  const opencd = await renderGdGiantCaptcha("14MCR6");
  assert.equal(await recognizeGdGiantCaptcha(hdsky, { maxChars: 6 }), "7MB8GE");
  assert.equal(await recognizeGdGiantCaptcha(opencd, { maxChars: 6 }), "14MCR6");
});

test("GD Giant recognizer returns no code for an empty image", async () => {
  const blank = await sharp({
    create: { width: 150, height: 40, channels: 3, background: "#ffffff" },
  }).png().toBuffer();
  assert.equal(await recognizeGdGiantCaptcha(blank, { maxChars: 6 }), "");
});
