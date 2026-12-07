import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { MiddlewareHandler } from 'hono';

const MIME_TYPE_MAP: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function isReservedControlPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/local-mcp' ||
    pathname.startsWith('/local-mcp/') ||
    pathname === '/ws' ||
    pathname === '/ui-config.json'
  );
}

async function readStaticFileResponse(filePath: string, method: string): Promise<Response | null> {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) {
      return null;
    }
    const contentType =
      MIME_TYPE_MAP[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const headers = new Headers({
      'content-type': contentType,
      'content-length': String(fileStat.size),
    });
    if (method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }
    const content = await readFile(filePath);
    return new Response(new Uint8Array(content), { status: 200, headers });
  } catch {
    return null;
  }
}

async function serveWebUiAsset(
  distDir: string,
  pathname: string,
  method: string,
): Promise<Response | null> {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }

  if (decodedPath.includes('\0')) {
    return new Response('Bad Request', { status: 400 });
  }

  const normalizedRel = decodedPath.replace(/^\/+/, '');
  const targetRel = normalizedRel.length === 0 ? 'index.html' : normalizedRel;
  const candidatePath = resolve(distDir, targetRel);

  // 严格限制在前端构建产物目录内，阻断 ../ 路径穿越读取宿主机任意文件
  if (candidatePath !== distDir && !candidatePath.startsWith(`${distDir}${sep}`)) {
    return new Response('Forbidden', { status: 403 });
  }

  const directFile = await readStaticFileResponse(candidatePath, method);
  if (directFile !== null) {
    return directFile;
  }

  // 无后缀路径回退到 SPA index.html，由前端路由器接管页面视图
  if (extname(targetRel).length === 0) {
    return readStaticFileResponse(resolve(distDir, 'index.html'), method);
  }

  return null;
}

/**
 * 为已构建的 web-ui 产物目录创建静态资源与 SPA 回退中间件；目录不存在时返回 null。
 */
export function createStaticWebUiMiddleware(
  webUiDistDir: string | undefined,
): MiddlewareHandler | null {
  if (webUiDistDir === undefined || webUiDistDir.trim().length === 0) {
    return null;
  }
  const resolvedDir = resolve(webUiDistDir);
  if (!existsSync(resolvedDir)) {
    return null;
  }

  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      await next();
      return;
    }
    if (isReservedControlPath(c.req.path)) {
      await next();
      return;
    }
    const assetResponse = await serveWebUiAsset(resolvedDir, c.req.path, c.req.method);
    if (assetResponse !== null) {
      return assetResponse;
    }
    await next();
    return;
  };
}
