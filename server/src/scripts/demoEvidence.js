'use strict';

/**
 * Generates the demo evidence PNG without any image dependency.
 *
 * The drawing is deliberately made of hard-edged rectangles (no antialiasing)
 * so it renders crisply, and the paper background carries a small deterministic
 * noise field so the buffer is a realistic photo-sized file (well over 2 KB)
 * rather than a few hundred bytes of flat colour. Encoding is a hand-rolled
 * PNG: signature, IHDR, one zlib-compressed IDAT and IEND, colour type 2.
 */

const zlib = require('zlib');

const WIDTH = 640;
const HEIGHT = 440;
const MIN_BYTES = 2048;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const COLOR_TYPE_RGB = 2;
const BIT_DEPTH = 8;
const BYTES_PER_PIXEL = 3;

/* CRC-32 (PNG polynomial), built once. ---------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let n = 0; n < 256; n += 1) {
    let c = n;

    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    table[n] = c >>> 0;
  }

  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;

  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const typeBytes = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);

  return Buffer.concat([length, typeBytes, data, crc]);
}

/* A tiny deterministic PRNG so every run paints the same photo. --------- */

function mulberry32(seed) {
  let state = seed >>> 0;

  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Canvas ----------------------------------------------------------------- */

function createCanvas(width, height) {
  const pixels = new Uint8Array(width * height * BYTES_PER_PIXEL);

  function put(x, y, [r, g, b]) {
    if (x < 0 || y < 0 || x >= width || y >= height) {
      return;
    }

    const offset = (y * width + x) * BYTES_PER_PIXEL;
    pixels[offset] = r;
    pixels[offset + 1] = g;
    pixels[offset + 2] = b;
  }

  function fillRect(x, y, w, h, color) {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        put(px, py, color);
      }
    }
  }

  function strokeRect(x, y, w, h, color, thickness = 2) {
    fillRect(x, y, w, thickness, color);
    fillRect(x, y + h - thickness, w, thickness, color);
    fillRect(x, y, thickness, h, color);
    fillRect(x + w - thickness, y, thickness, h, color);
  }

  /**
   * Hatching inside a region: every `period` pixels a `stripe`-wide diagonal
   * band. Used to mark the crushed carton, which is the point of the photo.
   */
  function hatchRect(x, y, w, h, color, { period = 26, stripe = 7 } = {}) {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        if ((px + py) % period < stripe) {
          put(px, py, color);
        }
      }
    }
  }

  return { width, height, pixels, put, fillRect, strokeRect, hatchRect };
}

/** Shade a base colour by +/- `amplitude` to break flat-run compression. */
function shade(base, random, amplitude) {
  const delta = Math.round((random() * 2 - 1) * amplitude);

  return base.map((channel) => Math.min(255, Math.max(0, channel + delta)));
}

const PAPER = [246, 243, 235];
const INK = [15, 23, 42];
const TEAL = [15, 118, 110];
const SLATE = [203, 213, 225];
const STEEL = [100, 116, 139];
const WOOD = [161, 98, 7];
const WOOD_DARK = [120, 72, 5];
const CARTON = [219, 234, 254];
const CARTON_EDGE = [30, 58, 138];
const DANGER = [185, 28, 28];
const WHITE = [255, 255, 255];

function drawPackingSlipPassport(canvas, random) {
  const { fillRect, strokeRect, width, height } = canvas;

  // Paper background: near-white with a fine grain, so the file is photo-like.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      canvas.put(x, y, shade(PAPER, random, 5));
    }
  }

  // Frame + header band.
  strokeRect(10, 10, width - 20, height - 20, [148, 163, 184], 3);
  fillRect(14, 14, width - 28, 62, TEAL);

  // Header "type": three white bars standing in for a stencilled title.
  fillRect(36, 30, 250, 12, WHITE);
  fillRect(36, 48, 150, 8, [204, 251, 241]);
  fillRect(width - 190, 30, 140, 12, [204, 251, 241]);
  fillRect(width - 190, 48, 96, 8, WHITE);

  // Packing-slip column on the left: label lines of decreasing width.
  const slipX = 34;
  const slipY = 96;
  fillRect(slipX, slipY, 232, 168, WHITE);
  strokeRect(slipX, slipY, 232, 168, [148, 163, 184], 2);

  for (let index = 0; index < 6; index += 1) {
    const lineWidth = index === 0 ? 150 : [190, 165, 200, 120, 175][index - 1];
    fillRect(slipX + 16, slipY + 18 + index * 24, lineWidth, 7, index === 0 ? INK : SLATE);
  }

  // Barcode-ish block: alternating bars, deterministic widths.
  for (let index = 0; index < 28; index += 1) {
    const barWidth = 2 + Math.floor(random() * 4);
    const gap = 2 + Math.floor(random() * 3);
    const x = slipX + 16 + index * 7;

    if (x + barWidth < slipX + 216) {
      fillRect(x, slipY + 140, barWidth, 16, INK);
    }

    if (gap < 0) {
      break;
    }
  }

  // The damage tag: a red block with white "text" bars.
  fillRect(slipX + 150, slipY + 12, 68, 22, DANGER);
  fillRect(slipX + 158, slipY + 19, 52, 4, WHITE);
  fillRect(slipX + 158, slipY + 26, 34, 3, [254, 202, 202]);
}

function drawPallet(canvas) {
  const { fillRect, strokeRect, hatchRect } = canvas;

  // Pallet deck: two long slats over three bearers.
  const deckY = 356;
  fillRect(268, deckY, 330, 16, WOOD);
  fillRect(268, deckY + 40, 330, 16, WOOD);
  fillRect(268, deckY + 8, 330, 4, WOOD_DARK);
  fillRect(268, deckY + 48, 330, 4, WOOD_DARK);

  for (const bearerX of [286, 420, 554]) {
    fillRect(bearerX, deckY + 14, 26, 28, WOOD_DARK);
  }

  // Two intact cartons stacked on the left half of the pallet.
  const cartons = [
    { x: 282, y: 246, w: 128, h: 104 },
    { x: 282, y: 138, w: 128, h: 100 },
  ];

  for (const carton of cartons) {
    fillRect(carton.x, carton.y, carton.w, carton.h, CARTON);
    strokeRect(carton.x, carton.y, carton.w, carton.h, CARTON_EDGE, 3);
    // Carton seam + label.
    fillRect(carton.x + 12, carton.y + 16, carton.w - 24, 6, [147, 197, 253]);
    fillRect(carton.x + 12, carton.y + 30, 74, 5, CARTON_EDGE);
    fillRect(carton.x + 12, carton.y + carton.h - 26, 46, 12, [191, 219, 254]);
  }

  // The crushed carton on the right: squashed top edge, red hatching.
  fillRect(438, 236, 140, 114, [254, 242, 242]);
  strokeRect(438, 236, 140, 114, DANGER, 3);
  hatchRect(441, 239, 134, 108, DANGER, { period: 28, stripe: 6 });

  // Torn flap: a diagonal wedge of paper over the hatch.
  for (let y = 0; y < 44; y += 1) {
    for (let x = 0; x < 44 - y; x += 1) {
      canvas.put(438 + 96 + x, 236 + y, [254, 226, 226]);
    }
  }

  // Footer: caption strip and a small "photo" metadata block.
  fillRect(34, 392, 232, 10, SLATE);
  fillRect(34, 408, 140, 6, [226, 232, 240]);
  fillRect(452, 392, 126, 10, SLATE);
  fillRect(452, 408, 84, 6, [226, 232, 240]);
}

/** Encodes the canvas as a real PNG (colour type 2, 8 bits per channel). */
function encodePng(canvas) {
  const { width, height, pixels } = canvas;
  const stride = width * BYTES_PER_PIXEL;
  const raw = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type: none
    Buffer.from(pixels.buffer, y * stride, stride).copy(raw, rowStart + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(BIT_DEPTH, 8);
  ihdr.writeUInt8(COLOR_TYPE_RGB, 9);
  ihdr.writeUInt8(0, 10); // compression: deflate
  ihdr.writeUInt8(0, 11); // filter method: adaptive
  ihdr.writeUInt8(0, 12); // interlace: none

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A warehouse intake tally sheet: header band, ruled count rows, a column of
 * tally marks and a "counted / ordered" summary block. Same hard-edged
 * rectangle style as the pallet photo, so it photographs like a clipboard page.
 */
function drawIntakeTallySheet(canvas, random) {
  const { fillRect, strokeRect } = canvas;

  // Clip-board paper: near-white with a fine grain.
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      canvas.put(x, y, shade(PAPER, random, 4));
    }
  }

  // Frame + header band, with a stencilled title and a "280 / 300" block.
  strokeRect(10, 10, WIDTH - 20, HEIGHT - 20, [148, 163, 184], 3);
  fillRect(14, 14, WIDTH - 28, 56, STEEL);
  fillRect(36, 30, 236, 11, WHITE);
  fillRect(36, 47, 132, 7, [226, 232, 240]);

  fillRect(WIDTH - 200, 24, 160, 36, WHITE);
  fillRect(WIDTH - 190, 34, 74, 14, INK);
  fillRect(WIDTH - 108, 34, 26, 14, STEEL);
  fillRect(WIDTH - 78, 34, 30, 14, INK);

  // Header row of the tally table.
  fillRect(34, 92, 420, 18, SLATE);
  fillRect(34, 92, 150, 18, [148, 163, 184]);
  fillRect(486, 92, 120, 18, [148, 163, 184]);

  // Count rows: label bars + a tally column of five-stroke groups.
  const rowTop = 126;
  const rowHeight = 34;

  for (let row = 0; row < 6; row += 1) {
    const y = rowTop + row * rowHeight;

    fillRect(42, y + 10, 120 + Math.floor(random() * 40), 7, INK);
    fillRect(42, y + 22, 80 + Math.floor(random() * 50), 4, SLATE);

    // Tally marks: groups of four uprights with a diagonal gate stroke.
    const groups = row < 5 ? 7 : 4;

    for (let group = 0; group < groups; group += 1) {
      const gx = 190 + group * 52;

      for (let stroke = 0; stroke < 4; stroke += 1) {
        fillRect(gx + stroke * 8, y + 7, 3, 20, INK);
      }

      for (let step = 0; step < 22; step += 1) {
        canvas.put(gx + 2 + step, y + 26 - step, DANGER);
        canvas.put(gx + 3 + step, y + 26 - step, DANGER);
      }
    }

    fillRect(494, y + 10, 44 + Math.floor(random() * 20), 7, TEAL);
    fillRect(560, y + 10, 36, 7, STEEL);
    fillRect(34, y + rowHeight - 2, WIDTH - 68, 1, SLATE);
  }

  // Summary block: counted (280) against ordered (300), flagged short.
  fillRect(34, 356, 250, 56, WHITE);
  strokeRect(34, 356, 250, 56, CARTON_EDGE, 2);
  fillRect(48, 368, 96, 8, INK);
  fillRect(48, 384, 150, 6, SLATE);

  fillRect(304, 356, 302, 56, [254, 242, 242]);
  strokeRect(304, 356, 302, 56, DANGER, 2);
  fillRect(318, 368, 120, 8, DANGER);
  fillRect(318, 384, 240, 6, [254, 202, 202]);
  fillRect(318, 394, 180, 5, [254, 202, 202]);

  // Signature strip along the bottom of the clipboard page.
  fillRect(34, 414, 150, 6, SLATE);
  fillRect(210, 412, 120, 10, [226, 232, 240]);
  fillRect(360, 414, 90, 6, SLATE);
  fillRect(480, 412, 126, 10, [226, 232, 240]);
}

/** Asserts a generated buffer really is a non-trivial PNG. */
function assertPng(buffer, label) {
  if (
    buffer.length < MIN_BYTES ||
    !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    throw new Error(
      `demoEvidence: ${label} is not a valid, non-trivial PNG image`
    );
  }

  return buffer;
}

/**
 * A believable "damaged pallet in Bay 4" photo: packing slip, pallet, two
 * intact cartons and one crushed, hatched carton.
 *
 * @returns {Buffer} PNG bytes (asserted to be a real PNG of at least 2 KB)
 */
function buildDamagedPalletPng() {
  const canvas = createCanvas(WIDTH, HEIGHT);

  drawPackingSlipPassport(canvas, mulberry32(0xc0ffee));
  drawPallet(canvas);

  return assertPng(encodePng(canvas), 'buildDamagedPalletPng');
}

/**
 * A believable warehouse intake tally sheet, used as the second evidence file
 * on the disputed PO so the receipt can be checked against a document.
 *
 * @returns {Buffer} PNG bytes (asserted to be a real PNG of at least 2 KB)
 */
function buildIntakeTallyPng() {
  const canvas = createCanvas(WIDTH, HEIGHT);

  drawIntakeTallySheet(canvas, mulberry32(0x5eed1e));

  return assertPng(encodePng(canvas), 'buildIntakeTallyPng');
}

module.exports = { buildDamagedPalletPng, buildIntakeTallyPng, WIDTH, HEIGHT };
