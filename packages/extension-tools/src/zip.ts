/**
 * 极简 ZIP 写入器：deflate + UTF-8 文件名 + 正斜杠条目。
 *
 * 为什么不用系统压缩：Windows 的 `Compress-Archive` 写反斜杠条目，安装器会直接
 * 拒绝。条目顺序、方法（store/deflate）与元数据固定，便于复现与摘要核对。
 */
import { writeFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";

import type { PackageFile } from "./digest.js";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface ZipOptions {
  /** 固定时间戳（测试/可复现构建用）；默认取当前时间。 */
  timestamp?: Date;
}

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const UTF8_FLAG = 0x0800;
const VERSION_NEEDED = 20;
const UNIX_FILE_MODE = 0o100644;

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(date.getFullYear(), 1980);
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  const day =
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time: time & 0xffff, date: day & 0xffff };
}

/** 条目路径必须是包内相对路径：禁止反斜杠、绝对路径与 `..`。 */
export function assertSafeZipEntry(name: string): void {
  if (name.includes("\\")) {
    throw new Error(`zip 条目不允许反斜杠：${name}`);
  }
  if (name.startsWith("/") || name.split("/").includes("..")) {
    throw new Error(`zip 条目必须是包内相对路径：${name}`);
  }
}

/** 把包文件转换成 zip 条目，保持调用方顺序（调用方通常已按摘要顺序排好）。 */
export function toZipEntries(files: readonly PackageFile[]): ZipEntry[] {
  return files.map((file) => ({ name: file.name, data: file.data }));
}

export function createZip(
  entries: readonly ZipEntry[],
  options: ZipOptions = {},
): Buffer {
  const { time, date } = dosDateTime(options.timestamp ?? new Date());
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    assertSafeZipEntry(entry.name);
    const name = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const checksum = crc32(raw) >>> 0;
    const compressed = deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_FILE_HEADER, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_DIRECTORY_HEADER, 0);
    central.writeUInt16LE(VERSION_NEEDED, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((UNIX_FILE_MODE * 0x10000) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + payload.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, ...centrals, end]);
}

export function writeZip(
  path: string,
  entries: readonly ZipEntry[],
  options: ZipOptions = {},
): number {
  const buffer = createZip(entries, options);
  writeFileSync(path, buffer);
  return buffer.length;
}
