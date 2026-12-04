/**
 * Read single members of a large ZIP over HTTP range requests, without
 * downloading the whole archive. Used for the police.uk monthly archive
 * (about 1.7 GB, thousands of members) where we need under 10% of the bytes.
 *
 * Supports ZIP64 (the end-of-central-directory locator), stored (0) and
 * deflate (8) members. Everything else fails loudly.
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

const USER_AGENT = "sherlock-etl/0.1 (hackathon research project)";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  localHeaderOffset: number;
}

export interface RemoteZip {
  url: string;
  size: number;
  etag: string;
  lastModified: string;
  entries: ZipEntry[];
}

async function range(url: string, start: number, end: number): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}`, "User-Agent": USER_AGENT } });
    if (res.status === 206) return Buffer.from(await res.arrayBuffer());
    if (attempt >= 4 || (res.status < 500 && res.status !== 429)) {
      throw new Error(`range ${start}-${end} of ${url}: HTTP ${res.status}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

/** Follows redirects and returns the final URL plus size and version headers. */
export async function headZip(url: string): Promise<{ url: string; size: number; etag: string; lastModified: string }> {
  const res = await fetch(url, { method: "HEAD", redirect: "follow", headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`HEAD ${url}: HTTP ${res.status}`);
  if (res.headers.get("accept-ranges") !== "bytes") throw new Error(`${res.url} does not accept range requests`);
  return {
    url: res.url,
    size: Number(res.headers.get("content-length")),
    etag: (res.headers.get("etag") ?? "").replace(/"/g, ""),
    lastModified: res.headers.get("last-modified") ?? "",
  };
}

/** Parses central directory records. Pure, so it can be unit tested. */
export function parseCentralDirectory(dir: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50) {
    const method = dir.readUInt16LE(p + 10);
    const crc32 = dir.readUInt32LE(p + 16);
    let compressedSize = dir.readUInt32LE(p + 20);
    let uncompressedSize = dir.readUInt32LE(p + 24);
    const nameLen = dir.readUInt16LE(p + 28);
    const extraLen = dir.readUInt16LE(p + 30);
    const commentLen = dir.readUInt16LE(p + 32);
    let localHeaderOffset = dir.readUInt32LE(p + 42);
    const name = dir.toString("utf8", p + 46, p + 46 + nameLen);
    // ZIP64 extended information extra field (0x0001).
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = dir.readUInt16LE(e);
      const len = dir.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(dir.readBigUInt64LE(q)); q += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = Number(dir.readBigUInt64LE(q)); q += 8; }
        if (localHeaderOffset === 0xffffffff) { localHeaderOffset = Number(dir.readBigUInt64LE(q)); q += 8; }
      }
      e += 4 + len;
    }
    entries.push({ name, method, compressedSize, uncompressedSize, crc32, localHeaderOffset });
    p = extraEnd + commentLen;
  }
  return entries;
}

export async function openRemoteZip(startUrl: string): Promise<RemoteZip> {
  const head = await headZip(startUrl);
  const tailLen = Math.min(head.size, 128 * 1024);
  const tail = await range(head.url, head.size - tailLen, head.size - 1);
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("ZIP end of central directory not found");
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);
  let count = tail.readUInt16LE(eocd + 10);
  const loc = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07]), eocd);
  if (loc >= 0 && (cdOffset === 0xffffffff || cdSize === 0xffffffff || count === 0xffff)) {
    const z64Offset = Number(tail.readBigUInt64LE(loc + 8));
    const z64 = await range(head.url, z64Offset, z64Offset + 55);
    if (z64.readUInt32LE(0) !== 0x06064b50) throw new Error("bad ZIP64 end of central directory");
    count = Number(z64.readBigUInt64LE(32));
    cdSize = Number(z64.readBigUInt64LE(40));
    cdOffset = Number(z64.readBigUInt64LE(48));
  }
  const dir = await range(head.url, cdOffset, cdOffset + cdSize - 1);
  const entries = parseCentralDirectory(dir);
  if (entries.length !== count) throw new Error(`central directory lists ${entries.length} entries, expected ${count}`);
  return { ...head, entries };
}

// Standard CRC-32 (IEEE), for verifying each extracted member.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32Update(crc: number, buf: Buffer): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface MemberMeta {
  request: string;
  retrieved_at: string;
  sha256: string;
  archive_url: string;
  archive_etag: string;
  member: string;
  bytes: number;
}

/**
 * Extracts one member to `file` (the uncompressed CSV), streaming: the member
 * is never held in memory whole. Writes `file.meta.json` with the request,
 * time and sha256 of the extracted bytes. A finished member is never fetched
 * again unless `refresh` is set; a half-written one is discarded.
 */
export async function extractMember(zip: RemoteZip, entry: ZipEntry, file: string, refresh = false): Promise<MemberMeta> {
  const metaFile = `${file}.meta.json`;
  if (!refresh && existsSync(file) && existsSync(metaFile)) {
    const meta = JSON.parse(readFileSync(metaFile, "utf8")) as MemberMeta;
    if (statSync(file).size === meta.bytes) return meta;
  }
  if (entry.method !== 0 && entry.method !== 8) throw new Error(`${entry.name}: unsupported compression method ${entry.method}`);
  const lh = await range(zip.url, entry.localHeaderOffset, entry.localHeaderOffset + 29);
  if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error(`${entry.name}: bad local header`);
  const dataStart = entry.localHeaderOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const dataEnd = dataStart + entry.compressedSize - 1;
  const request = `GET ${zip.url} Range: bytes=${dataStart}-${dataEnd} (member ${entry.name})`;

  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  let crc = 0;
  let bytes = 0;

  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(zip.url, {
        headers: { Range: `bytes=${dataStart}-${dataEnd}`, "User-Agent": USER_AGENT, "If-Match": `"${zip.etag}"` },
      });
      if (res.status !== 206 || !res.body) throw new Error(`HTTP ${res.status}`);
      crc = 0;
      bytes = 0;
      const h = createHash("sha256");
      const src = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
      const tap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          h.update(chunk);
          crc = crc32Update(crc, chunk);
          bytes += chunk.length;
          cb(null, chunk);
        },
      });
      if (entry.method === 8) await pipeline(src, createInflateRaw(), tap, createWriteStream(tmp));
      else await pipeline(src, tap, createWriteStream(tmp));
      if (bytes !== entry.uncompressedSize) throw new Error(`size ${bytes}, expected ${entry.uncompressedSize}`);
      if (crc !== entry.crc32) throw new Error("CRC-32 mismatch");
      renameSync(tmp, file);
      const meta: MemberMeta = {
        request,
        retrieved_at: new Date().toISOString(),
        sha256: h.digest("hex"),
        archive_url: zip.url,
        archive_etag: zip.etag,
        member: entry.name,
        bytes,
      };
      writeFileSync(metaFile, JSON.stringify(meta, null, 2));
      return meta;
    } catch (err) {
      if (attempt >= 3) throw new Error(`${entry.name}: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
  }
}
