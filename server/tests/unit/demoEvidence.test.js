'use strict';

const zlib = require('zlib');

const {
  buildDamagedPalletPng,
  buildIntakeTallyPng,
} = require('../../src/scripts/demoEvidence');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Walks the PNG chunk list, so a truncated or malformed file fails loudly. */
function readChunks(buffer) {
  const chunks = [];
  let offset = PNG_SIGNATURE.length;

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    chunks.push({ type, data });
    offset += 12 + length;

    if (type === 'IEND') {
      break;
    }
  }

  return { chunks, trailingBytes: buffer.length - offset };
}

describe('demo evidence PNG generation', () => {
  const builders = [
    ['damaged pallet photo', buildDamagedPalletPng],
    ['warehouse intake tally sheet', buildIntakeTallyPng],
  ];

  it.each(builders)('builds a real, decodable PNG for the %s', (label, build) => {
    const buffer = build();

    expect(buffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(buffer.length).toBeGreaterThan(2048);

    const { chunks, trailingBytes } = readChunks(buffer);
    const types = chunks.map((chunk) => chunk.type);

    expect(types[0]).toBe('IHDR');
    expect(types).toContain('IDAT');
    expect(types[types.length - 1]).toBe('IEND');
    expect(trailingBytes).toBe(0);

    const ihdr = chunks[0].data;
    const width = ihdr.readUInt32BE(0);
    const height = ihdr.readUInt32BE(4);

    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    expect(ihdr[8]).toBe(8); // bit depth
    expect(ihdr[9]).toBe(2); // colour type: truecolour

    // The pixel payload must be a valid zlib stream of the right length.
    const idat = Buffer.concat(
      chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)
    );
    const raw = zlib.inflateSync(idat);

    expect(raw.length).toBe((width * 3 + 1) * height);
  });

  it('produces two visually different images', () => {
    const pallet = buildDamagedPalletPng();
    const tally = buildIntakeTallyPng();

    expect(pallet.equals(tally)).toBe(false);
    expect(pallet.length).not.toBe(tally.length);
  });
});
