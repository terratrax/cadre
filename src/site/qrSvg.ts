/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder & inline SVG renderer for
 * the /studios interactive Protocol v2 link builder (Byte mode, V1-V15, EC L/M).
 */

export type QrEcLevel = 'L' | 'M';

export interface QrMatrix {
  readonly version: number;
  readonly ecLevel: QrEcLevel;
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

export interface StudioConnectLinksInput {
  endpoint: string;
  token: string;
  studioName: string;
  capabilities: Array<'guided_shoot' | 'retouching'>;
  accentColor?: string;
  surfaceTint?: 'obsidian' | 'warm-noir' | 'slate';
}

export function buildStudioConnectLinks(input: StudioConnectLinksInput): {
  httpsUrl: string;
  nativeUri: string;
} {
  const params = new URLSearchParams();
  const cleanEndpoint = input.endpoint.trim().replace(/\/+$/, '') || 'https://studio.example';
  params.set('endpoint', cleanEndpoint);
  params.set('token', input.token.trim() || 'demo_token_replace_me');
  if (input.studioName.trim()) {
    params.set('studio', input.studioName.trim().slice(0, 48));
  }
  if (input.capabilities.length > 0) {
    params.set('capabilities', input.capabilities.join(','));
  }
  if (input.accentColor && /^#[0-9a-fA-F]{6}$/.test(input.accentColor.trim())) {
    params.set('accent', input.accentColor.trim().toUpperCase());
  }
  if (input.surfaceTint) {
    params.set('tint', input.surfaceTint);
  }
  params.set('v', '2');
  const fragment = params.toString();
  return {
    httpsUrl: `https://cadre.clarovi.io/connect#${fragment}`,
    nativeUri: `cadre://connect#${fragment}`,
  };
}

// ------------------------------------------------------------------ GF(256) & Reed-Solomon
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(gen.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < gen.length; j++) {
      next[j] = (next[j] ?? 0) ^ gen[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(gen[j]!, root);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

interface VersionSpec {
  readonly total: number;
  readonly ecPerBlock: number;
  readonly blocks: number;
}

const SPECS: Record<QrEcLevel, readonly VersionSpec[]> = {
  L: [
    { total: 0, ecPerBlock: 0, blocks: 0 },
    { total: 26, ecPerBlock: 7, blocks: 1 },
    { total: 44, ecPerBlock: 10, blocks: 1 },
    { total: 70, ecPerBlock: 15, blocks: 1 },
    { total: 100, ecPerBlock: 20, blocks: 1 },
    { total: 134, ecPerBlock: 26, blocks: 1 },
    { total: 172, ecPerBlock: 18, blocks: 2 },
    { total: 196, ecPerBlock: 20, blocks: 2 },
    { total: 242, ecPerBlock: 24, blocks: 2 },
    { total: 292, ecPerBlock: 30, blocks: 2 },
    { total: 346, ecPerBlock: 18, blocks: 4 },
    { total: 404, ecPerBlock: 20, blocks: 4 },
    { total: 466, ecPerBlock: 24, blocks: 4 },
    { total: 532, ecPerBlock: 26, blocks: 4 },
    { total: 581, ecPerBlock: 30, blocks: 4 },
    { total: 655, ecPerBlock: 22, blocks: 6 },
  ],
  M: [
    { total: 0, ecPerBlock: 0, blocks: 0 },
    { total: 26, ecPerBlock: 10, blocks: 1 },
    { total: 44, ecPerBlock: 16, blocks: 1 },
    { total: 70, ecPerBlock: 26, blocks: 1 },
    { total: 100, ecPerBlock: 18, blocks: 2 },
    { total: 134, ecPerBlock: 24, blocks: 2 },
    { total: 172, ecPerBlock: 16, blocks: 4 },
    { total: 196, ecPerBlock: 18, blocks: 4 },
    { total: 242, ecPerBlock: 22, blocks: 4 },
    { total: 292, ecPerBlock: 22, blocks: 5 },
    { total: 346, ecPerBlock: 26, blocks: 5 },
    { total: 404, ecPerBlock: 30, blocks: 5 },
    { total: 466, ecPerBlock: 22, blocks: 8 },
    { total: 532, ecPerBlock: 22, blocks: 9 },
    { total: 581, ecPerBlock: 24, blocks: 9 },
    { total: 655, ecPerBlock: 24, blocks: 10 },
  ],
};

const ALIGN: readonly (readonly number[])[] = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70],
];

function chooseVersion(byteLen: number, ec: QrEcLevel): number {
  for (let v = 1; v <= 15; v++) {
    const s = SPECS[ec][v]!;
    const dataBytes = s.total - s.ecPerBlock * s.blocks;
    const countBits = v <= 9 ? 8 : 16;
    if (4 + countBits + byteLen * 8 <= dataBytes * 8) return v;
  }
  throw new Error(`QR payload too long (${byteLen} bytes)`);
}

function buildCodewords(utf8: Uint8Array, v: number, ec: QrEcLevel): Uint8Array {
  const s = SPECS[ec][v]!;
  const totalData = s.total - s.ecPerBlock * s.blocks;
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4);
  push(utf8.length, v <= 9 ? 8 : 16);
  for (let i = 0; i < utf8.length; i++) push(utf8[i]!, 8);
  const capBits = totalData * 8;
  push(0, Math.min(4, capBits - bits.length));
  if (bits.length % 8 !== 0) push(0, 8 - (bits.length % 8));
  let pad = 0xec;
  while (bits.length < capBits) {
    push(pad, 8);
    pad = pad === 0xec ? 0x11 : 0xec;
  }
  const raw = new Uint8Array(totalData);
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) raw[i >>> 3]! |= 1 << (7 - (i & 7));
  }
  const shortLen = Math.floor(totalData / s.blocks);
  const numShort = s.blocks - (totalData % s.blocks);
  const dataBlks: Uint8Array[] = [];
  const ecBlks: Uint8Array[] = [];
  let off = 0;
  for (let b = 0; b < s.blocks; b++) {
    const len = shortLen + (b >= numShort ? 1 : 0);
    const slice = raw.subarray(off, off + len);
    off += len;
    dataBlks.push(slice);
    ecBlks.push(rsRemainder(slice, s.ecPerBlock));
  }
  const out = new Uint8Array(s.total);
  let pos = 0;
  const maxData = shortLen + (totalData % s.blocks > 0 ? 1 : 0);
  for (let i = 0; i < maxData; i++) {
    for (let b = 0; b < s.blocks; b++) {
      if (i < dataBlks[b]!.length) out[pos++] = dataBlks[b]![i]!;
    }
  }
  for (let i = 0; i < s.ecPerBlock; i++) {
    for (let b = 0; b < s.blocks; b++) out[pos++] = ecBlks[b]![i]!;
  }
  return out;
}

function drawFormat(m: boolean[][], fn: boolean[][], sz: number, ec: QrEcLevel, mask: number) {
  const data = ((ec === 'L' ? 1 : 0) << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const set = (x: number, y: number, d: boolean) => { m[y]![x] = d; fn[y]![x] = true; };
  for (let i = 0; i <= 5; i++) set(8, i, ((bits >>> i) & 1) !== 0);
  set(8, 7, ((bits >>> 6) & 1) !== 0);
  set(8, 8, ((bits >>> 7) & 1) !== 0);
  set(7, 8, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) set(14 - i, 8, ((bits >>> i) & 1) !== 0);
  for (let i = 0; i < 8; i++) set(sz - 1 - i, 8, ((bits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i++) set(8, sz - 15 + i, ((bits >>> i) & 1) !== 0);
  set(8, sz - 8, true);
}

function drawVersion(m: boolean[][], fn: boolean[][], sz: number, v: number) {
  if (v < 7) return;
  let rem = v;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (v << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const d = ((bits >>> i) & 1) !== 0;
    const a = sz - 11 + (i % 3);
    const b = Math.floor(i / 3);
    m[b]![a] = d; fn[b]![a] = true;
    m[a]![b] = d; fn[a]![b] = true;
  }
}

function maskCond(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

export function encodeStudioQrMatrix(text: string, ecLevel: QrEcLevel = 'M'): QrMatrix {
  if (!text) throw new Error('QR payload must be non-empty');
  const utf8 = new TextEncoder().encode(text);
  const version = chooseVersion(utf8.length, ecLevel);
  const size = version * 4 + 17;
  const cw = buildCodewords(utf8, version, ecLevel);
  const m = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const fn = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const set = (x: number, y: number, d: boolean) => { m[y]![x] = d; fn[y]![x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx; const y = cy + dy;
      if (x >= 0 && y >= 0 && x < size && y < size) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const ac = ALIGN[version]!;
  for (let i = 0; i < ac.length; i++) for (let j = 0; j < ac.length; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === ac.length - 1) || (i === ac.length - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      set(ac[i]! + dx, ac[j]! + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  drawFormat(m, fn, size, ecLevel, 0);
  drawVersion(m, fn, size, version);

  let bi = 0;
  for (let r = size - 1; r >= 1; r -= 2) {
    if (r === 6) r = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = r - j;
      const y = ((r + 1) & 2) === 0 ? size - 1 - v : v;
      if (!fn[y]![x] && bi < cw.length * 8) {
        m[y]![x] = ((cw[bi >>> 3]! >>> (7 - (bi & 7))) & 1) !== 0;
        bi++;
      }
    }
  }

  let bestMask = 0;
  let bestDarkDiff = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (!fn[y]![x] && maskCond(mask, x, y)) m[y]![x] = !m[y]![x];
    }
    let dark = 0;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (m[y]![x]) dark++;
    const diff = Math.abs(dark * 2 - size * size);
    if (diff < bestDarkDiff) { bestDarkDiff = diff; bestMask = mask; }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (!fn[y]![x] && maskCond(mask, x, y)) m[y]![x] = !m[y]![x];
    }
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (!fn[y]![x] && maskCond(bestMask, x, y)) m[y]![x] = !m[y]![x];
  }
  drawFormat(m, fn, size, ecLevel, bestMask);
  return { version, ecLevel, size, modules: m };
}

export function renderStudioQrSvg(text: string, sizePx = 220): string {
  const quiet = 4;
  const qr = encodeStudioQrMatrix(text, 'M');
  const view = qr.size + quiet * 2;
  const parts: string[] = [];
  for (let y = 0; y < qr.size; y++) {
    let x = 0;
    while (x < qr.size) {
      if (!qr.modules[y]![x]) { x++; continue; }
      let run = 1;
      while (x + run < qr.size && qr.modules[y]![x + run]) run++;
      parts.push(`M${x + quiet},${y + quiet}h${run}v1h-${run}z`);
      x += run;
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" width="${sizePx}" height="${sizePx}" role="img" aria-label="Studio invite QR code" shape-rendering="crispEdges">`,
    `<rect width="${view}" height="${view}" fill="#FFFFFF"/>`,
    `<path d="${parts.join('')}" fill="#0A0A0A"/>`,
    `</svg>`,
  ].join('');
}
