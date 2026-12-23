import type { Browser } from "@playwright/test";

/**
 * Small real files for the upload: the server reads the first bytes of every
 * upload and refuses a file that is not what its name says, so made-up bytes
 * will not do. No tool outside the browser is needed.
 */

/**
 * Records a few seconds of a drawn-on canvas with the browser's own
 * MediaRecorder: a real WebM (VP8) of about 60 kB. A recording made this way
 * carries no length, which players need for seeking and resuming, so the
 * length is written into the file afterwards.
 */
export async function makeWebmVideo(browser: Browser, seconds = 6): Promise<Buffer> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto("about:blank");
    const base64 = await page.evaluate(async (length) => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      document.body.appendChild(canvas);
      const pen = canvas.getContext("2d")!;
      const recorder = new MediaRecorder(canvas.captureStream(15), {
        mimeType: "video/webm;codecs=vp8",
        videoBitsPerSecond: 150_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const start = performance.now();
      const draw = () => {
        const t = (performance.now() - start) / 1000;
        pen.fillStyle = `hsl(${(t * 50) % 360},70%,40%)`;
        pen.fillRect(0, 0, 320, 180);
        pen.fillStyle = "#fff";
        pen.font = "32px sans-serif";
        pen.fillText(`E2E ${t.toFixed(1)}`, 20, 60);
        if (t < length) requestAnimationFrame(draw);
      };
      draw();
      recorder.start(200);
      await new Promise((resolve) => setTimeout(resolve, length * 1000));
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        recorder.stop();
      });
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      let text = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(text);
    }, seconds);
    return withWebmDuration(Buffer.from(base64, "base64"), seconds * 1000);
  } finally {
    await context.close();
  }
}

/** Reads an EBML element id at a position: its bytes as hex, and how many there are. */
function elementId(bytes: Buffer, at: number): { hex: string; length: number } {
  let length = 1;
  for (let mask = 0x80; length <= 4 && !(bytes[at]! & mask); mask >>= 1) length += 1;
  return { hex: bytes.subarray(at, at + length).toString("hex"), length };
}

/** Reads an EBML size at a position. `unknown` is the "until the end" size live recordings use. */
function elementSize(
  bytes: Buffer,
  at: number,
): { value: number; length: number; unknown: boolean } {
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(bytes[at]! & mask)) {
    length += 1;
    mask >>= 1;
  }
  let value = bytes[at]! & (mask - 1);
  let unknown = value === mask - 1;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[at + i]!;
    if (bytes[at + i] !== 0xff) unknown = false;
  }
  return { value, length, unknown };
}

const SEGMENT = "18538067";
const INFO = "1549a966";

/** Adds the Duration field (milliseconds) to a WebM's Info section. */
export function withWebmDuration(webm: Buffer, milliseconds: number): Buffer {
  let at = 0;
  const header = elementId(webm, at);
  const headerSize = elementSize(webm, at + header.length);
  at += header.length + headerSize.length + headerSize.value;

  const segment = elementId(webm, at);
  if (segment.hex !== SEGMENT) throw new Error("Not a WebM file: no Segment.");
  at += segment.length + elementSize(webm, at + segment.length).length;

  while (at < webm.length) {
    const id = elementId(webm, at);
    const size = elementSize(webm, at + id.length);
    if (size.unknown) break;
    const bodyStart = at + id.length + size.length;
    const bodyEnd = bodyStart + size.value;
    if (id.hex === INFO) {
      const duration = Buffer.alloc(11);
      duration.set([0x44, 0x89, 0x88]);
      duration.writeDoubleBE(milliseconds, 3);
      const body = Buffer.concat([webm.subarray(bodyStart, bodyEnd), duration]);
      const newSize = Buffer.alloc(8);
      newSize.writeBigUInt64BE(BigInt(body.length));
      newSize[0] = 0x01;
      return Buffer.concat([
        webm.subarray(0, at),
        Buffer.from(id.hex, "hex"),
        newSize,
        body,
        webm.subarray(bodyEnd),
      ]);
    }
    at = bodyEnd;
  }
  throw new Error("Not a WebM file this helper understands: no Info section.");
}

/** A one-page PDF with one line of text. */
export function makePdf(line: string): Buffer {
  const text = `BT /F1 18 Tf 30 100 Td (${line.replace(/[()\\]/g, "")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const table = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
