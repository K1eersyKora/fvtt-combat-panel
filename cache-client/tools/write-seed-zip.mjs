import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { zipLimits } from '../app/src/seed-zip.mjs';

const flags = 0x0808; // UTF-8 names and a CRC/size descriptor after each payload.
const dosDate = 0x0021; // 1980-01-01

function prepare(entries) {
  if (entries.length > zipLimits.memberCount) throw new Error('Too many ZIP members');
  let offset = 0;
  let directoryBytes = 0;
  const members = entries.map(entry => {
    const name = Buffer.from(entry.name);
    if (!name.length || name.length > 0xffff || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0)
      throw new Error('Invalid ZIP member: ' + entry.name);
    const member = { ...entry, name, offset };
    offset += 30 + name.length + entry.bytes + 16;
    directoryBytes += 46 + name.length;
    return member;
  });
  if (directoryBytes > zipLimits.directoryBytes || offset + directoryBytes + 22 > zipLimits.offset)
    throw new Error('Seed pack exceeds the single-volume ZIP limit. Export smaller groups of paths.');
  return { members, offset, directoryBytes };
}

async function* records({ members, offset, directoryBytes }) {
  for (const entry of members) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(entry.bytes, 18);
    local.writeUInt32LE(entry.bytes, 22);
    local.writeUInt16LE(entry.name.length, 26);
    yield local;
    yield entry.name;

    let size = 0;
    let checksum = 0;
    for await (const chunk of entry.stream()) {
      size += chunk.length;
      if (size > entry.bytes) throw new Error('Resource grew while building ZIP: ' + entry.name);
      checksum = crc32(chunk, checksum);
      yield chunk;
    }
    if (size !== entry.bytes) throw new Error('Resource shrank while building ZIP: ' + entry.name);
    entry.checksum = checksum;
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(checksum, 4);
    descriptor.writeUInt32LE(size, 8);
    descriptor.writeUInt32LE(size, 12);
    yield descriptor;
  }

  for (const entry of members) {
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(entry.checksum, 16);
    central.writeUInt32LE(entry.bytes, 20);
    central.writeUInt32LE(entry.bytes, 24);
    central.writeUInt16LE(entry.name.length, 28);
    central.writeUInt32LE(entry.offset, 42);
    yield central;
    yield entry.name;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(members.length, 8);
  end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directoryBytes, 12);
  end.writeUInt32LE(offset, 16);
  yield end;
}

export async function writeSeedZip(output, entries) {
  const archive = prepare(entries);
  await pipeline(Readable.from(records(archive), { objectMode: false }), createWriteStream(output, { flags: 'wx' }));
}
