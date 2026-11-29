import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { sha } from './shared.mjs';

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

export async function respondAsset(req, res, result) {
  let status = result.status;
  const size = result.size ?? result.body.length;
  const headers = {
    ...result.headers,
    'cache-control': status === 200 ? 'private, no-cache' : 'no-store',
    'accept-ranges': 'bytes'
  };
  delete headers['set-cookie'];
  delete headers['x-fcc-asset-hash'];
  delete headers['x-fcc-asset-size'];
  delete headers['x-fcc-namespace'];
  if (status === 200) {
    headers.etag = '"fcc-' + (result.hash ?? sha(result.body)) + '"';
    const tags = String(req.headers['if-none-match'] ?? '').split(',').map(tag => tag.trim().replace(/^W\//, ''));
    if (tags.includes(headers.etag) || tags.includes('*')) {
      delete headers['content-length'];
      res.writeHead(304, headers);
      return res.end();
    }
  }
  let range;
  if (req.headers.range && status === 200 &&
      (!req.headers['if-range'] || req.headers['if-range'] === headers.etag)) {
    range = byteRange(req.headers.range, size);
    if (!range) {
      res.writeHead(416, { 'content-range': 'bytes */' + size });
      return res.end();
    }
    headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
    status = 206;
  }
  headers['content-length'] = String(range ? range.end - range.start + 1 : size);
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  if (result.file) return pipeline(createReadStream(result.file, range), res);
  return res.end(range ? result.body.subarray(range.start, range.end + 1) : result.body);
}
