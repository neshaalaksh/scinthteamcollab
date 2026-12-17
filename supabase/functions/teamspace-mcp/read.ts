// Turns a downloaded file into something Claude can read: text for documents, sheets, slides,
// PDFs and plain-text files; the picture itself for images. Anything else: not readable here.

import { unzipSync, strFromU8 } from 'npm:fflate@0.8.2';
import { extractText, getDocumentProxy } from 'npm:unpdf@1.4.0';

export const MAX_TEXT = 100_000;   // characters sent to Claude from one file

export type Readable =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; mime: string; base64: string }
  | { kind: 'unsupported' };

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 5 * 1024 * 1024;

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

// Text runs (<w:t>, <a:t>) in Word/PowerPoint XML, with paragraph breaks kept.
function ooxmlText(xml: string, para: RegExp, run: RegExp) {
  return xml.split(para).map((p) => [...p.matchAll(run)].map((m) => decodeXml(m[1])).join(''))
    .filter((l) => l.trim()).join('\n');
}

function docx(files: Record<string, Uint8Array>) {
  const doc = files['word/document.xml'];
  if (!doc) return '';
  return ooxmlText(strFromU8(doc), /<\/w:p>/, /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g);
}

function pptx(files: Record<string, Uint8Array>) {
  const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  return slides.map((k, i) => `--- Slide ${i + 1}\n` + ooxmlText(strFromU8(files[k]), /<\/a:p>/, /<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)).join('\n\n');
}

// Each sheet as CSV-ish rows (values only; formulas show their last saved result).
function xlsx(files: Record<string, Uint8Array>) {
  const shared: string[] = [];
  const ss = files['xl/sharedStrings.xml'];
  if (ss) {
    for (const si of strFromU8(ss).split('</si>')) {
      const parts = [...si.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decodeXml(m[1]));
      if (si.includes('<si')) shared.push(parts.join(''));
    }
  }
  const wb = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  const names = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => decodeXml(m[1]));
  const sheets = Object.keys(files).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  const cell = (c: string) => {
    const type = c.match(/\bt="([^"]*)"/)?.[1];
    if (type === 'inlineStr') return [...c.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decodeXml(m[1])).join('');
    const v = c.match(/<v>([^<]*)<\/v>/)?.[1];
    if (v === undefined) return '';
    return type === 's' ? (shared[Number(v)] ?? '') : decodeXml(v);
  };
  const csv = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return sheets.map((k, i) => {
    const rows = strFromU8(files[k]).split('</row>').map((r) =>
      [...r.matchAll(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)].map((m) => {
        const ref = m[0].match(/\br="([A-Z]+)\d+"/)?.[1] ?? '';
        return { col: ref.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0), v: cell(m[0]) };
      })).filter((r) => r.some((c) => c.v !== ''));
    const lines = rows.map((r) => {
      const out: string[] = [];
      for (const c of r) { if (c.col > 0) out[c.col - 1] = csv(c.v); else out.push(csv(c.v)); }
      return Array.from(out, (v) => v ?? '').join(',');
    });
    return `--- Sheet: ${names[i] ?? `Sheet ${i + 1}`}\n${lines.join('\n')}`;
  }).join('\n\n');
}

const TEXTY = /^(text\/|application\/(json|xml|csv|x-yaml|yaml|rtf)$)/;
const OOXML: Record<string, (f: Record<string, Uint8Array>) => string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': docx,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': pptx,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': xlsx,
};
const BY_EXT: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
};

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const clip = (text: string): Readable => {
  const t = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { kind: 'text', text: t.slice(0, MAX_TEXT), truncated: t.length > MAX_TEXT };
};

export async function readable(name: string, mime: string, bytes: Uint8Array): Promise<Readable> {
  // Uploads sometimes come in as application/octet-stream: go by the file name then.
  const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const type = !mime || mime === 'application/octet-stream' ? (BY_EXT[ext] || mime) : mime;

  if (IMAGES.includes(type)) {
    if (bytes.length > MAX_IMAGE) return { kind: 'unsupported' };
    return { kind: 'image', mime: type, base64: b64(bytes) };
  }
  if (type === 'application/pdf') {
    const pdf = await getDocumentProxy(bytes);
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    return clip((text as string[]).map((t, i) => `--- Page ${i + 1} of ${totalPages}\n${t}`).join('\n\n'));
  }
  if (OOXML[type]) return clip(OOXML[type](unzipSync(bytes)));
  if (TEXTY.test(type)) return clip(new TextDecoder().decode(bytes));
  return { kind: 'unsupported' };
}
