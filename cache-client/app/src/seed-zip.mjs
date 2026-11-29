import { open } from 'node:fs/promises';
import { createInflateRaw } from 'node:zlib';
import { compose, Readable } from 'node:stream';

const END = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const zipLimits = { memberCount: 65534, directoryBytes: 8 * 1024 * 1024, offset: 0xfffffffe };

async function readAt(file, position, size) {
  const buffer = Buffer.alloc(size);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await file.read(buffer, offset, size - offset, position + offset);
    if (!bytesRead) throw new Error('Truncated ZIP');
    offset += bytesRead;
  }
  return buffer;
}

async function* readPayload(file, start, length) {
  for (let offset = 0; offset < length;) {
    const chunk = await readAt(file, start + offset, Math.min(64 * 1024, length - offset));
    offset += chunk.length;
    yield chunk;
  }
}

// The v1 pack fits in a single conventional ZIP. Read only its named members
// and stream the body to the caller without extracting paths to disk.
export async function openSeedZip(filename) {
  const file = await open(filename, 'r');
  try {
    const { size } = await file.stat();
    const tail = await readAt(file, Math.max(0, size - 65557), Math.min(size, 65557));
    let end = tail.length - 22;
    while (end >= 0 && (tail.readUInt32LE(end) !== END ||
           end + 22 + tail.readUInt16LE(end + 20) !== tail.length)) end--;
    if (end < 0 || tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6))
      throw new Error('Expected a single-volume seed ZIP');
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (count !== tail.readUInt16LE(end + 8) || count > zipLimits.memberCount ||
        directorySize > zipLimits.directoryBytes || directoryOffset > zipLimits.offset ||
        directoryOffset + directorySize > size - tail.length + end)
      throw new Error('Unsupported ZIP central directory');
    const directory = await readAt(file, directoryOffset, directorySize);
    const members = new Map();
    let offset = 0;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== CENTRAL)
        throw new Error('Invalid ZIP central directory');
      const flags = directory.readUInt16LE(offset + 8);
      const method = directory.readUInt16LE(offset + 10);
      const compressed = directory.readUInt32LE(offset + 20);
      const length = directory.readUInt32LE(offset + 24);
      const nameLength = directory.readUInt16LE(offset + 28);
      const disk = directory.readUInt16LE(offset + 34);
      const start = directory.readUInt32LE(offset + 42);
      const nameStart = offset + 46;
      offset = nameStart + nameLength + directory.readUInt16LE(offset + 30) + directory.readUInt16LE(offset + 32);
      if (offset > directory.length) throw new Error('Truncated ZIP member metadata');
      const name = utf8.decode(directory.subarray(nameStart, nameStart + nameLength));
      if (!name || members.has(name) || disk !== 0 || (flags & 0x2041) ||
          ![0, 8].includes(method) || start + 30 + compressed > directoryOffset ||
          (method === 0 && compressed !== length))
        throw new Error(`Invalid or unsupported ZIP member: ${name}`);
      members.set(name, { method, compressed, length, start });
    }
    if (offset !== directory.length) throw new Error('Unexpected ZIP directory data');

    return {
      members,
      async stream(name, size) {
        const entry = members.get(name);
        if (!entry || entry.length !== size) throw new Error(`Missing ZIP member or size mismatch: ${name}`);
        const header = await readAt(file, entry.start, 30);
        if (header.readUInt32LE(0) !== LOCAL || header.readUInt16LE(8) !== entry.method)
          throw new Error(`Invalid local ZIP header: ${name}`);
        const nameSize = header.readUInt16LE(26);
        const begin = entry.start + 30 + nameSize + header.readUInt16LE(28);
        if (begin + entry.compressed > directoryOffset || nameSize !== Buffer.byteLength(name) ||
            utf8.decode(await readAt(file, entry.start + 30, nameSize)) !== name)
          throw new Error(`Invalid ZIP payload location: ${name}`);
        const raw = Readable.from(readPayload(file, begin, entry.compressed));
        return entry.method === 8 ? compose(raw, createInflateRaw()) : raw;
      },
      close: () => file.close()
    };
  } catch (error) {
    await file.close();
    throw error;
  }
}
