import { inflateRawSync } from "node:zlib";

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * Extract plain paragraphs from an OOXML .docx buffer using Node's built-in zlib.
 * Parses the ZIP central directory to handle data-descriptor entries reliably.
 */
export function extractDocxText(buf: Uint8Array): string {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Find End of Central Directory (0x06054b50)
  let eocd = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) {
    throw new Error("Not a valid DOCX ZIP archive");
  }

  const cdOffset = view.getUint32(eocd + 16, true);
  const cdEntries = view.getUint16(eocd + 10, true);
  let pos = cdOffset;
  let docXml: string | null = null;

  for (let i = 0; i < cdEntries && pos + 46 <= buf.length; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = new TextDecoder("utf-8").decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name === "word/document.xml") {
      if (localOffset + 30 > buf.length || view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error("Corrupt DOCX local header");
      }
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compressed = buf.subarray(dataStart, dataStart + compSize);
      const raw = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed) : null;
      if (!raw) throw new Error(`Unsupported DOCX compression method ${method}`);
      docXml = new TextDecoder("utf-8").decode(raw);
      break;
    }
  }

  if (!docXml) {
    throw new Error("word/document.xml not found in DOCX");
  }

  // Extract paragraphs (<w:p ...>...</w:p>) and text runs (<w:t ...>...</w:t>)
  const paragraphs: string[] = [];
  const pMatches = docXml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g) || [];
  for (const pXml of pMatches) {
    const withBreaks = pXml
      .replace(/<w:tab\s*\/>/g, "\t")
      .replace(/<w:br\s*[^>]*\/>/g, "\n");
    const parts: string[] = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let m: RegExpExecArray | null;
    while ((m = tRegex.exec(withBreaks)) !== null) {
      parts.push(decodeXmlEntities(m[1]));
    }
    const line = parts.join("").replace(/[ \t]+/g, " ").trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs.join("\n\n").trim();
}

/**
 * Extract readable text from an RTF .doc buffer in-process.
 */
export function extractRtfText(buf: Uint8Array): string {
  const raw = new TextDecoder("latin1").decode(buf);
  let out = "";
  let depth = 0;
  let skipDepth = -1;
  const skipGroups = new Set([
    "fonttbl", "colortbl", "stylesheet", "info", "pict", "object",
    "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf",
    "fldinst", "listtable", "listoverridetable", "revtbl", "rsidtbl",
  ]);

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "{") {
      depth++;
      if (skipDepth === -1) {
        const ahead = raw.slice(i + 1, i + 32);
        const gm = ahead.match(/^(?:\\\*\\|\\)([a-z]+)/i);
        if (gm && skipGroups.has(gm[1].toLowerCase())) {
          skipDepth = depth;
        }
      }
      i++;
    } else if (ch === "}") {
      if (skipDepth === depth) skipDepth = -1;
      depth = Math.max(0, depth - 1);
      i++;
    } else if (skipDepth !== -1) {
      i++;
    } else if (ch === "\\") {
      const next = raw[i + 1];
      if (!next) break;
      if (next === "'" && i + 3 < raw.length) {
        const code = parseInt(raw.slice(i + 2, i + 4), 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
        i += 4;
      } else if (next === "\\" || next === "{" || next === "}") {
        out += next;
        i += 2;
      } else if (next === "\r" || next === "\n") {
        out += "\n";
        i += 2;
      } else {
        const cm = raw.slice(i + 1).match(/^([a-z]+)(-?\d+)?\s?/i);
        if (cm) {
          const word = cm[1].toLowerCase();
          if (word === "par" || word === "line") out += "\n";
          else if (word === "tab") out += "\t";
          else if (word === "u" && cm[2]) {
            const cp = parseInt(cm[2], 10);
            out += String.fromCodePoint(cp < 0 ? cp + 65536 : cp);
          }
          i += 1 + cm[0].length;
        } else {
          i += 2;
        }
      }
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
