import sharp from "sharp";

const GD_GIANT_TEST_GLYPHS = {
  "1": "1838781818181818187e",
  "4": "060e1e3666c6ff060606",
  "6": "3c66c2c0dce6c3c3663c",
  "7": "ff0303060c183060c0c0",
  "8": "3c66c3663c66c3c3663c",
  B: "fcc6c3c6fcc6c3c3c6fc",
  C: "3e63c1c0c0c0c0c1633e",
  E: "fec0c0c0fcc0c0c0c0fe",
  G: "3e63c0c0c0c7c3c3633e",
  M: "c3e7ffdbdbdbc3c3c3c3",
  R: "fec3c3c3fef8ccc6c3c3",
};

export async function renderGdGiantCaptcha(code) {
  const width = 150;
  const height = 40;
  const pixels = Buffer.alloc(width * height * 3, 255);
  const setPixel = (x, y, value = 0) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const offset = (y * width + x) * 3;
    pixels[offset] = value;
    pixels[offset + 1] = value;
    pixels[offset + 2] = value;
  };
  [...code].forEach((char, index) => {
    const hex = GD_GIANT_TEST_GLYPHS[char];
    if (!hex) throw new Error(`missing test glyph ${char}`);
    for (let row = 0; row < 10; row++) {
      const bits = parseInt(hex.slice(row * 2, row * 2 + 2), 16);
      for (let column = 0; column < 8; column++) {
        if ((bits >> (7 - column)) & 1) setPixel(25 + index * 18 + column, 15 + row);
      }
    }
  });
  for (const [x, y] of [[12, 8], [56, 31], [104, 34], [137, 12]]) setPixel(x, y);
  return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
}
