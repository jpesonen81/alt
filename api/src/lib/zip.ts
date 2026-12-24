/** Stored (uncompressed) ZIP builder with no runtime dependency. */

export type ZipInput = {
  name: string;
  data: string | Uint8Array;
};

type PreparedFile = {
  name: string;
  bytes: Uint8Array;
  crc: number;
  offset: number;
  time: number;
  date: number;
};

const textEncoder = new TextEncoder();
let crcTable: Uint32Array | undefined;

function makeCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
}

export function crc32(bytes: Uint8Array): number {
  crcTable ??= makeCrcTable();
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function write16(view: DataView, offset: number, value: number): void {
  view.setUint16(offset, value, true);
}

function write32(view: DataView, offset: number, value: number): void {
  view.setUint32(offset, value >>> 0, true);
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

function concat(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

function inputBytes(data: ZipInput["data"]): Uint8Array {
  return typeof data === "string" ? textEncoder.encode(data) : data;
}

export type ZipSizeInput = {
  name: string;
  byteLength: number;
};

/** UTF-8 local + central directory + EOCD size for a stored ZIP. */
export function storedZipByteLength(files: ZipSizeInput[]): number {
  let total = 22;
  for (const file of files) {
    const nameLength = textEncoder.encode(file.name).byteLength;
    total += 30 + nameLength + file.byteLength + 46 + nameLength;
  }
  return total;
}

export function createStoredZip(inputs: ZipInput[], now = new Date()): Uint8Array {
  const { time, date } = dosDateTime(now);
  const localParts: Uint8Array[] = [];
  const files: PreparedFile[] = [];
  let offset = 0;

  for (const input of inputs) {
    const bytes = inputBytes(input.data);
    const name = textEncoder.encode(input.name);
    const crc = crc32(bytes);
    const header = new Uint8Array(30 + name.byteLength);
    const view = new DataView(header.buffer);
    write32(view, 0, 0x04034b50);
    write16(view, 4, 20);
    write16(view, 6, 0x0800);
    write16(view, 8, 0);
    write16(view, 10, time);
    write16(view, 12, date);
    write32(view, 14, crc);
    write32(view, 18, bytes.byteLength);
    write32(view, 22, bytes.byteLength);
    write16(view, 26, name.byteLength);
    write16(view, 28, 0);
    header.set(name, 30);
    localParts.push(header, bytes);
    files.push({ name: input.name, bytes, crc, offset, time, date });
    offset += header.byteLength + bytes.byteLength;
  }

  const centralParts: Uint8Array[] = [];
  let centralSize = 0;
  for (const file of files) {
    const name = textEncoder.encode(file.name);
    const header = new Uint8Array(46 + name.byteLength);
    const view = new DataView(header.buffer);
    write32(view, 0, 0x02014b50);
    write16(view, 4, 20);
    write16(view, 6, 20);
    write16(view, 8, 0x0800);
    write16(view, 10, 0);
    write16(view, 12, file.time);
    write16(view, 14, file.date);
    write32(view, 16, file.crc);
    write32(view, 20, file.bytes.byteLength);
    write32(view, 24, file.bytes.byteLength);
    write16(view, 28, name.byteLength);
    write16(view, 30, 0);
    write16(view, 32, 0);
    write16(view, 34, 0);
    write16(view, 36, 0);
    write32(view, 38, 0);
    write32(view, 42, file.offset);
    header.set(name, 46);
    centralParts.push(header);
    centralSize += header.byteLength;
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  write32(endView, 0, 0x06054b50);
  write16(endView, 4, 0);
  write16(endView, 6, 0);
  write16(endView, 8, files.length);
  write16(endView, 10, files.length);
  write32(endView, 12, centralSize);
  write32(endView, 16, offset);
  write16(endView, 20, 0);

  return concat([...localParts, ...centralParts, end]);
}
