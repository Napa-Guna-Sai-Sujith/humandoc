import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractDocxText, extractRtfText } from "../extract-word";

function makeMinimalDocx(xml: string): Uint8Array {
  const name = Buffer.from("word/document.xml", "utf8");
  const payload = Buffer.from(xml, "utf8");
  const compressed = deflateRawSync(payload);

  // Local file header (30 + name.length)
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const cdOffset = local.length + compressed.length;
  const cd = Buffer.alloc(46 + name.length);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(compressed.length, 20);
  cd.writeUInt32LE(payload.length, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(0, 42);
  name.copy(cd, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return new Uint8Array(Buffer.concat([local, compressed, cd, eocd]));
}

describe("extract-word", () => {
  it("extracts paragraphs from a DOCX ZIP buffer", () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph.</w:t></w:r></w:p></w:body></w:document>';
    const text = extractDocxText(makeMinimalDocx(xml));
    expect(text).toBe("Hello & welcome\n\nSecond paragraph.");
  });

  it("extracts readable text from an RTF .doc buffer", () => {
    const rtf = Buffer.from("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello RTF\\par Second line.}", "latin1");
    expect(extractRtfText(new Uint8Array(rtf))).toBe("Hello RTF\nSecond line.");
  });
});
