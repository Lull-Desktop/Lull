#!/usr/bin/env node
/**
 * 本地 npm registry：发布验收专用的「最小可安装 registry」（零 npm 依赖）。
 *
 * 背景：`@lull-ext` scope 还没有发布权限，但公开链路
 *   npx @lull-ext/create-extension@latest . --type game --json
 * 必须被证明可用。本脚本把 `scripts/release-pack.mjs` 产出的 tarball 装进一个
 * 真实的 HTTP registry 协议里：
 * - `@lull-ext/*` 的 metadata / tarball 由本地 manifest 提供（shasum + integrity 全部实算，
 *   与 npm publish 后 registry 返回的形状一致）；
 * - 其它包（vite / typescript / esbuild …）透明代理到上游 registry（默认
 *   registry.npmmirror.com），`dist.tarball` 原样透传，不下载、不改写。
 *
 * 用法
 *   node scripts/release-registry.mjs --dir artifacts/release [--port 0]
 *                                     [--port-file <file>]
 *                                     [--proxy-registry https://registry.npmmirror.com]
 *
 * 启动成功后 stdout 只输出一行 JSON：
 *   {"ok":true,"port":4873,"registry":"http://127.0.0.1:4873/"}
 * 访问日志写 stderr；SIGINT / SIGTERM 退出前先关闭监听 socket。
 *
 * 端点
 *   GET /__health                        {ok:true, packages:<去重包数>}
 *   GET /@lull-ext%2Fgame-sdk                npm packument（也接受 /@lull-ext/game-sdk）
 *   GET /@lull-ext/game-sdk/-/<file>.tgz     tarball 字节（仅 manifest 里登记的文件）
 *   GET /<其它路径>                       代理到 --proxy-registry（metadata 有短 TTL 缓存）
 *
 * 设计约束：单个坏请求不得让进程崩溃；`..` / 反斜杠 / 非法编码一律 4xx；
 * 只接受 GET/HEAD。纯函数（buildMetadata / tarballPathFor / parseRequestPath）单独导出，
 * 便于在没有 socket 的情况下做单元测试。
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  DEFAULT_RELEASE_DIR,
  displayPath,
  formatBytes,
  isMain,
  parseArgs,
  validateReleaseManifest,
} from "./release-lib.mjs";

/** 上游 registry：用户 `.npmrc` 里的默认镜像，验收时 vite/typescript 从这里解析。 */
export const DEFAULT_PROXY_REGISTRY = "https://registry.npmmirror.com";
export const DEFAULT_HOST = "127.0.0.1";

const METADATA_CACHE_TTL_MS = 5 * 60 * 1000;
const METADATA_CACHE_MAX = 64;
const UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_LOG_ENTRIES = 2000;

function logStderr(message) {
  process.stderr.write(`[registry] ${message}\n`);
}

function sha1Hex(buffer) {
  return createHash("sha1").update(buffer).digest("hex");
}

function normalizeBaseUrl(baseUrl) {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

// ---------------------------------------------------------------------------
// 纯函数（可单测，不碰 socket / 文件）
// ---------------------------------------------------------------------------

/** tarball 的 registry 相对路径：`@lull-ext/game-sdk` + 文件名 → `/@lull-ext/game-sdk/-/<file>.tgz`。 */
export function tarballPathFor(name, file) {
  return `/${name}/-/${file}`;
}

/** 绝对 tarball URL（packument 的 `dist.tarball`）。 */
export function tarballUrlFor(baseUrl, name, file) {
  return `${normalizeBaseUrl(baseUrl)}${name}/-/${file}`;
}

/** 宽松 semver 比较：只用于在多个版本里挑 `dist-tags.latest`。 */
export function compareVersions(left, right) {
  const parse = (value) =>
    String(value)
      .split(/[.+-]/)
      .map((part) => {
        const parsed = Number.parseInt(part, 10);
        return Number.isNaN(parsed) ? 0 : parsed;
      });
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 由 manifest 单元构造 npm packument。
 *
 * @param {Array<{name: string, version: string, file: string, shasum: string, integrity: string, license?: string}>} units
 * @param {string} baseUrl 形如 `http://127.0.0.1:4873/`
 * @returns {Map<string, {name: string, "dist-tags": {latest: string}, versions: Record<string, any>}>}
 *          键为小写包名（npm 请求的 URL 大小写不敏感）。
 */
export function buildMetadata(units, baseUrl) {
  const base = normalizeBaseUrl(baseUrl);
  const packages = new Map();
  for (const unit of units) {
    if (typeof unit?.name !== "string" || !unit.name.startsWith("@")) {
      throw new TypeError(`buildMetadata: 非法包名 ${JSON.stringify(unit?.name)}`);
    }
    if (typeof unit.version !== "string" || unit.version === "") {
      throw new TypeError(`buildMetadata: ${unit.name} 缺少 version`);
    }
    if (typeof unit.file !== "string" || unit.file === "") {
      throw new TypeError(`buildMetadata: ${unit.name} 缺少 tarball 文件名`);
    }
    const key = unit.name.toLowerCase();
    let document = packages.get(key);
    if (document === undefined) {
      document = { name: unit.name, "dist-tags": {}, versions: {} };
      packages.set(key, document);
    }
    const version = {
      name: unit.name,
      version: unit.version,
      dist: {
        tarball: tarballUrlFor(base, unit.name, unit.file),
        shasum: unit.shasum,
        integrity: unit.integrity,
      },
    };
    // 透传 tarball 里 package.json 的关键字段（bin / dependencies / peers / engines …）。
    const packageManifest = unit.package ?? unit.packageManifest ?? null;
    if (packageManifest !== null && typeof packageManifest === "object") {
      for (const field of METADATA_FIELDS) {
        if (packageManifest[field] !== undefined) version[field] = packageManifest[field];
      }
    }
    if (version.license === undefined && typeof unit.license === "string" && unit.license !== "") {
      version.license = unit.license;
    }
    document.versions[unit.version] = version;
    const latest = document["dist-tags"].latest;
    if (latest === undefined || compareVersions(unit.version, latest) > 0) {
      document["dist-tags"].latest = unit.version;
    }
  }
  return packages;
}

function isSafeTarballFile(file) {
  if (typeof file !== "string" || file === "") return false;
  if (file.includes("/") || file.includes("\\") || file.includes("..")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/.test(file);
}

/** 从 packument 里透传的 package.json 字段：npm 解析可执行文件/依赖/peer 时必须的。 */
const METADATA_FIELDS = [
  "bin",
  "license",
  "engines",
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "os",
  "cpu",
  "deprecated",
];

function readCString(buffer, start, length) {
  let end = start;
  const limit = Math.min(start + length, buffer.length);
  while (end < limit && buffer[end] !== 0) end += 1;
  return buffer.subarray(start, end).toString("utf8");
}

/**
 * 从 npm pack 产物（gzip + tar）里读 `package/package.json`。
 *
 * registry 的 packument 必须带 `bin`（否则 `npx @lull-ext/create-extension` 会报
 * "could not determine executable to run"）以及 dependencies/peerDependencies，
 * 这些字段只有 tarball 里的 package.json 最权威——因此直接从 tarball 读，
 * 不依赖仓库里 packages/ 的源文件。
 *
 * @param {Buffer} buffer tarball 字节
 * @returns {Record<string, any> | null} 解析失败返回 null
 */
export function readPackageManifestFromTarball(buffer) {
  let tar;
  try {
    tar = gunzipSync(buffer);
  } catch {
    return null;
  }
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const fullName = prefix === "" ? name : `${prefix}/${name}`;
    const sizeText = readCString(header, 124, 12).trim();
    const size = /^[0-7]+$/.test(sizeText) ? Number.parseInt(sizeText, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + 512;
    if ((typeFlag === "0" || typeFlag === "\0") && fullName === "package/package.json") {
      try {
        return JSON.parse(tar.subarray(dataStart, dataStart + size).toString("utf8"));
      } catch {
        return null;
      }
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}

/**
 * 解析 registry 请求路径（不含 query）。
 *
 * @param {string} pathname `new URL(req.url).pathname`
 * @returns {{kind: "health"|"metadata"|"tarball"|"proxy"|"unknown"|"invalid", name?: string, file?: string, reason?: string}}
 */
export function parseRequestPath(pathname) {
  if (typeof pathname !== "string" || pathname === "") {
    return { kind: "invalid", reason: "empty path" };
  }
  if (pathname.includes("\0") || pathname.includes("\\")) {
    return { kind: "invalid", reason: "unsafe path" };
  }

  const segments = [];
  for (const raw of pathname.split("/")) {
    if (raw === "") continue;
    let decoded;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return { kind: "invalid", reason: "malformed percent-encoding" };
    }
    if (decoded === "." || decoded === "..") {
      return { kind: "invalid", reason: "path traversal" };
    }
    if (decoded.includes("\0")) {
      return { kind: "invalid", reason: "unsafe path" };
    }
    segments.push(decoded);
  }

  if (segments.length === 1 && segments[0] === "__health") {
    return { kind: "health" };
  }
  if (segments.length === 0) {
    return { kind: "proxy" };
  }
  if (!segments[0].startsWith("@")) {
    return { kind: "proxy" };
  }

  let name;
  let rest;
  if (segments[0].includes("/")) {
    // /@lull-ext%2Fgame-sdk  → 单段、解码后带斜杠
    name = segments[0];
    rest = segments.slice(1);
    if (name.split("/").length !== 2) return { kind: "invalid", reason: "invalid scoped name" };
  } else if (segments.length >= 2 && !segments[1].startsWith("@")) {
    // /@lull-ext/game-sdk
    name = `${segments[0]}/${segments[1]}`;
    rest = segments.slice(2);
  } else {
    return { kind: "invalid", reason: "incomplete scoped name" };
  }

  // 非 @lull-ext scope 一律代理上游（例如 @esbuild/win32-x64 的 metadata）。
  if (!name.toLowerCase().startsWith("@lull-ext/")) {
    return { kind: "proxy" };
  }
  if (rest.length === 0) {
    return { kind: "metadata", name };
  }
  if (rest.length === 2 && rest[0] === "-") {
    if (!isSafeTarballFile(rest[1])) {
      return { kind: "invalid", reason: "unsafe tarball file name" };
    }
    return { kind: "tarball", name, file: rest[1] };
  }
  // @lull-ext 的其它路径（错误 tarball 名、子路径）不代理，直接 404。
  return { kind: "unknown", name };
}

// ---------------------------------------------------------------------------
// 加载 release 目录
// ---------------------------------------------------------------------------

/**
 * 读取 manifest + tarball，独立核对摘要后放进内存。
 * 摘要不一致直接抛错：本地 registry 绝不能提供与 manifest 不符的字节。
 */
export function loadRelease(dir = DEFAULT_RELEASE_DIR) {
  const releaseDir = resolve(dir);
  const check = validateReleaseManifest(releaseDir, { allowPartial: true });
  if (!check.ok) {
    throw new Error(
      `release 目录不可用：${displayPath(releaseDir)}（${check.problems.length} 项问题）\n` +
        `  - ${check.problems.join("\n  - ")}`,
    );
  }
  const units = check.units.map((entry) => {
    const buffer = readFileSync(entry.absFile);
    const packageManifest = readPackageManifestFromTarball(buffer);
    return {
      name: entry.name,
      version: entry.version,
      file: entry.file,
      bytes: buffer.length,
      sha256: entry.sha256,
      integrity: entry.integrity,
      shasum: sha1Hex(buffer),
      package: packageManifest,
      buffer,
    };
  });
  return { dir: releaseDir, manifest: check.manifest, units };
}

function tarballKey(name, file) {
  return `${name.toLowerCase()}\0${file}`;
}

// ---------------------------------------------------------------------------
// HTTP 响应工具
// ---------------------------------------------------------------------------

function writeResponse(res, { status = 200, headers = {}, body = null, sendBody = true }) {
  const buffer = body === null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { ...headers, "Content-Length": String(buffer.length) });
  if (sendBody && buffer.length > 0) res.end(buffer);
  else res.end();
  return buffer.length;
}

function sendJson(res, status, payload, { sendBody = true, extraHeaders = {} } = {}) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, "utf8");
  return writeResponse(res, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders },
    body,
    sendBody,
  });
}

function formatAccessLog(entry) {
  let detail = entry.kind;
  if (entry.kind === "proxy") {
    detail = `proxy→${entry.upstream ?? "upstream"}${entry.source === "cache" ? " (cache)" : ""}`;
  }
  return `${entry.method} ${entry.path} ${entry.status} ${detail} ${formatBytes(entry.bytes)} ${entry.ms} ms`;
}

// ---------------------------------------------------------------------------
// 代理上游 registry
// ---------------------------------------------------------------------------

function acceptVariant(accept) {
  return typeof accept === "string" && accept.includes("install-v1") ? "corgi" : "full";
}

/**
 * 代理一个非 @lull-ext 请求到上游 registry；metadata 缓存短 TTL，避免每个工程 install 都回源。
 * 失败（网络/超时）返回 502 JSON，而不是把异常抛给调用方。
 */
async function proxyRequest(context, pathAndSearch, accept, entry) {
  const cacheKey = `${acceptVariant(accept)}|${pathAndSearch}`;
  const cached = context.cache.get(cacheKey);
  if (cached !== undefined && Date.now() - cached.storedAt < METADATA_CACHE_TTL_MS) {
    entry.source = "cache";
    entry.upstream = cached.upstream;
    return { ...cached, source: "cache" };
  }

  let upstreamUrl;
  try {
    upstreamUrl = new URL(pathAndSearch, context.proxyRegistry);
  } catch (error) {
    entry.source = "error";
    return {
      status: 502,
      body: Buffer.from(
        `${JSON.stringify({ error: "bad upstream path", message: String(error?.message ?? error) })}\n`,
      ),
      contentType: "application/json; charset=utf-8",
      upstream: context.proxyRegistry,
      source: "error",
    };
  }
  entry.upstream = upstreamUrl.href;

  let response;
  try {
    response = await fetch(upstreamUrl, {
      headers: {
        accept: typeof accept === "string" && accept !== "" ? accept : "application/json",
        "accept-encoding": "identity",
        "user-agent": "lull-release-registry/1.0",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (error) {
    entry.source = "error";
    return {
      status: 502,
      body: Buffer.from(
        `${JSON.stringify({
          error: "upstream request failed",
          registry: context.proxyRegistry,
          message: String(error?.message ?? error),
        })}\n`,
      ),
      contentType: "application/json; charset=utf-8",
      upstream: upstreamUrl.href,
      source: "error",
    };
  }

  let body;
  try {
    body = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    entry.source = "error";
    return {
      status: 502,
      body: Buffer.from(
        `${JSON.stringify({ error: "upstream body read failed", message: String(error?.message ?? error) })}\n`,
      ),
      contentType: "application/json; charset=utf-8",
      upstream: upstreamUrl.href,
      source: "error",
    };
  }

  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  const result = {
    status: response.status,
    body,
    contentType,
    upstream: upstreamUrl.href,
    source: "proxy",
  };

  // 只缓存成功返回的 JSON metadata；tarball 不缓存（体积大，且验收不需要）。
  if (
    response.ok &&
    contentType.includes("json") &&
    context.cache.size < METADATA_CACHE_MAX
  ) {
    result.storedAt = Date.now();
    context.cache.set(cacheKey, result);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 请求处理
// ---------------------------------------------------------------------------

async function dispatch(req, res, context, entry) {
  const method = (req.method ?? "GET").toUpperCase();
  const sendBody = method !== "HEAD";
  entry.method = method;

  if (method !== "GET" && method !== "HEAD") {
    entry.kind = "method";
    entry.bytes = sendJson(
      res,
      405,
      { error: "method not allowed", allowed: ["GET", "HEAD"] },
      { sendBody: false, extraHeaders: { Allow: "GET, HEAD" } },
    );
    return;
  }

  let url;
  try {
    url = new URL(req.url ?? "/", context.origin);
  } catch {
    entry.kind = "invalid";
    entry.bytes = sendJson(res, 400, { error: "bad request url" }, { sendBody });
    return;
  }

  if (url.pathname === "/__health") {
    entry.kind = "health";
    entry.bytes = sendJson(
      res,
      200,
      { ok: true, packages: context.metadata.size },
      { sendBody },
    );
    return;
  }

  const parsed = parseRequestPath(url.pathname);
  if (parsed.kind === "health") {
    entry.kind = "health";
    entry.bytes = sendJson(res, 200, { ok: true, packages: context.metadata.size }, { sendBody });
    return;
  }
  if (parsed.kind === "invalid") {
    entry.kind = "invalid";
    entry.bytes = sendJson(
      res,
      400,
      { error: "bad request path", reason: parsed.reason },
      { sendBody },
    );
    return;
  }

  if (parsed.kind === "metadata") {
    entry.kind = "metadata";
    entry.name = parsed.name;
    const document = context.metadata.get(parsed.name.toLowerCase());
    if (document === undefined) {
      entry.bytes = sendJson(res, 404, { error: "not found", name: parsed.name }, { sendBody });
      return;
    }
    entry.bytes = sendJson(res, 200, document, { sendBody });
    return;
  }

  if (parsed.kind === "tarball") {
    entry.kind = "tarball";
    entry.name = parsed.name;
    entry.file = parsed.file;
    const unit = context.tarballs.get(tarballKey(parsed.name, parsed.file));
    if (unit === undefined) {
      entry.bytes = sendJson(
        res,
        404,
        { error: "not found", name: parsed.name, file: parsed.file },
        { sendBody },
      );
      return;
    }
    entry.bytes = writeResponse(res, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Lull-Registry": "local",
      },
      body: unit.buffer,
      sendBody,
    });
    return;
  }

  if (parsed.kind === "unknown") {
    entry.kind = "unknown";
    entry.name = parsed.name;
    entry.bytes = sendJson(res, 404, { error: "not found", name: parsed.name }, { sendBody });
    return;
  }

  // 其余全部代理上游。
  entry.kind = "proxy";
  entry.path = `${url.pathname}${url.search}`;
  const proxied = await proxyRequest(context, entry.path, req.headers.accept, entry);
  entry.source = proxied.source;
  entry.upstream = proxied.upstream;
  entry.status = proxied.status;
  entry.bytes = writeResponse(res, {
    status: proxied.status,
    headers: {
      "Content-Type": proxied.contentType,
      "X-Lull-Registry": proxied.source === "cache" ? "proxy-cache" : "proxy",
    },
    body: proxied.body,
    sendBody,
  });
}

function createRequestHandler(context) {
  return function handle(req, res) {
    const startedAt = Date.now();
    const entry = {
      method: req.method ?? "GET",
      path: req.url ?? "/",
      kind: "other",
      status: 0,
      bytes: 0,
      source: "local",
      ms: 0,
    };
    Promise.resolve()
      .then(() => dispatch(req, res, context, entry))
      .catch((error) => {
        entry.kind = "error";
        try {
          if (!res.headersSent) {
            entry.bytes = sendJson(res, 500, {
              error: "internal error",
              message: String(error?.message ?? error),
            });
          } else {
            res.destroy();
          }
        } catch {
          // 连接已经断开：忽略
        }
      })
      .finally(() => {
        entry.ms = Date.now() - startedAt;
        entry.status = res.statusCode;
        context.record(entry);
      });
  };
}

// ---------------------------------------------------------------------------
// 启动 / 关闭
// ---------------------------------------------------------------------------

/**
 * 在 127.0.0.1 上启动 registry（port 0 = 临时端口）。
 *
 * @param {{
 *   dir?: string,
 *   port?: number,
 *   host?: string,
 *   proxyRegistry?: string,
 *   log?: boolean,
 *   onRequest?: (entry: any) => void,
 *   release?: ReturnType<typeof loadRelease>,
 * }} [options]
 * @returns {Promise<{
 *   port: number,
 *   host: string,
 *   registry: string,
 *   origin: string,
 *   server: import("node:http").Server,
 *   units: any[],
 *   release: ReturnType<typeof loadRelease>,
 *   metadata: Map<string, any>,
 *   requests: any[],
 *   close: () => Promise<void>,
 * }>}
 */
export async function startRegistry(options = {}) {
  const release = options.release ?? loadRelease(options.dir ?? DEFAULT_RELEASE_DIR);
  const host = options.host ?? DEFAULT_HOST;
  const proxyRegistry = normalizeBaseUrl(options.proxyRegistry ?? DEFAULT_PROXY_REGISTRY);

  const tarballs = new Map();
  for (const unit of release.units) {
    tarballs.set(tarballKey(unit.name, unit.file), unit);
  }

  let port = 0;
  const requests = [];
  const cache = new Map();
  const context = {
    host,
    port: 0,
    origin: `http://${host}:0`,
    proxyRegistry,
    tarballs,
    metadata: new Map(),
    cache,
    record(entry) {
      requests.push(entry);
      if (requests.length > MAX_LOG_ENTRIES) {
        requests.splice(0, requests.length - MAX_LOG_ENTRIES);
      }
      if (typeof options.onRequest === "function") {
        try {
          options.onRequest(entry);
        } catch {
          // 回调异常不影响服务
        }
      }
      if (options.log !== false) logStderr(formatAccessLog(entry));
    },
  };

  const server = createServer(createRequestHandler(context));
  // npm 会复用 keep-alive 连接；默认 5s 太短，安装时反复重连会拖慢验收。
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  server.on("clientError", (_error, socket) => {
    try {
      if (socket.writable) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      } else {
        socket.destroy();
      }
    } catch {
      // 忽略
    }
  });

  await new Promise((resolvePromise, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolvePromise();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port ?? 0, host);
  });

  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;
  if (!Number.isInteger(port) || port <= 0) {
    server.close();
    throw new Error("registry 启动后没有拿到有效端口");
  }
  const origin = `http://${host}:${port}`;
  const registry = `${origin}/`;
  context.port = port;
  context.origin = origin;
  // 监听成功后才知道最终端口，packument 的 dist.tarball 必须带这个端口。
  context.metadata = buildMetadata(release.units, registry);

  // 监听成功之后的 server error（极少）只记录，不让进程崩溃。
  server.on("error", (error) => {
    logStderr(`server error: ${String(error?.message ?? error)}`);
  });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await new Promise((resolvePromise) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolvePromise();
      };
      const timer = setTimeout(finish, 5000);
      timer.unref?.();
      server.close(finish);
      // 立刻断掉 keep-alive 连接，否则 close 回调可能等满超时。
      server.closeAllConnections?.();
    });
  }

  return {
    port,
    host,
    registry,
    origin,
    server,
    units: release.units,
    release,
    metadata: context.metadata,
    requests,
    close,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HELP = `本地 npm registry（发布验通用，零依赖）

用法
  node scripts/release-registry.mjs [选项]

选项
  --dir <dir>             release 目录（manifest.json + tarball），默认 artifacts/release
  --port <n>              监听端口，0 = 临时端口（默认 0）
  --port-file <file>      把 {"ok":true,"port":...,"registry":...} 写入该文件
  --proxy-registry <url>  非 @lull-ext 请求的上游 registry，默认 ${DEFAULT_PROXY_REGISTRY}
  --help                  显示本帮助

启动成功后 stdout 输出一行 JSON（含实际端口），访问日志写 stderr。
`;

async function main(argv) {
  const args = parseArgs(argv, {
    dir: "string",
    port: "string",
    "port-file": "string",
    "proxy-registry": "string",
    help: "boolean",
  });
  const unknown = Object.keys(args).filter((key) => key.startsWith("unknown:"));
  if (unknown.length > 0) {
    logStderr(`未知参数：${unknown.map((key) => key.slice("unknown:".length)).join(", ")}`);
    process.stdout.write(HELP);
    return 2;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }
  let port = 0;
  if (typeof args.port === "string") {
    port = Number.parseInt(args.port, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      logStderr(`--port 必须是 0..65535 的整数，实际 ${JSON.stringify(args.port)}`);
      return 2;
    }
  }

  let registry;
  try {
    registry = await startRegistry({
      dir: args.dir ?? DEFAULT_RELEASE_DIR,
      port,
      proxyRegistry: args["proxy-registry"] ?? DEFAULT_PROXY_REGISTRY,
      log: true,
    });
  } catch (error) {
    logStderr(`启动失败：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const payload = { ok: true, port: registry.port, registry: registry.registry };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  if (typeof args["port-file"] === "string") {
    try {
      writeFileSync(resolve(args["port-file"]), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    } catch (error) {
      logStderr(`写 --port-file 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  logStderr(
    `listening on ${registry.registry}（${registry.units.length} 个发布单元，` +
      `共 ${formatBytes(registry.units.reduce((sum, unit) => sum + unit.bytes, 0))}）`,
  );
  logStderr(`上游 registry：${args["proxy-registry"] ?? DEFAULT_PROXY_REGISTRY}`);

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logStderr(`收到 ${signal}，关闭 registry ...`);
    try {
      await registry.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}