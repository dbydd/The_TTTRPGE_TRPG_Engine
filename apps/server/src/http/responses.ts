import fs from 'node:fs';
import path from 'node:path';
import type { ServerContext } from '../services/context';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export function safeExtFromMime(mime: string, filename = ''): string {
  if (mime.includes('png')) return '.png';
  if (mime.includes('webp')) return '.webp';
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  const ext = path.extname(filename).toLowerCase();
  return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.png';
}

export async function serveStaticFile(
  pathname: string,
  ctx: ServerContext
): Promise<Response> {
  const rel = decodeURIComponent(pathname.replace(/^\/assets\//, '')).replace(/\.\./g, '');
  const activeStore = ctx.projects.getStore();
  const candidates = [
    rel.startsWith('stickers/project/')
      ? path.join(activeStore.getStickersDir(), path.basename(rel.slice('stickers/project/'.length)))
      : '',
    rel.startsWith('stickers/shared/')
      ? ctx.stickers.resolveSharedStickerFilePath(
          activeStore,
          rel.slice('stickers/shared/'.length)
        ) || ''
      : '',
    rel.startsWith('stickers/builtin/') && ctx.paths?.builtinStickersDir
      ? path.join(ctx.paths.builtinStickersDir, path.basename(rel.slice('stickers/builtin/'.length)))
      : '',
    path.join(activeStore.projectDir, 'assets', rel),
    ctx.paths?.webDistDir ? path.join(ctx.paths.webDistDir, 'assets', rel) : '',
  ].filter(Boolean);

  for (const filePath of candidates) {
    const file = Bun.file(filePath);
    if (await file.exists()) {
      return new Response(file, {
        headers: {
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
  }
  return new Response('Asset not found', { status: 404 });
}

export async function serveWebApp(
  pathname: string,
  ctx: ServerContext
): Promise<Response | null> {
  const distDir = ctx.paths.webDistDir;
  if (!distDir || !fs.existsSync(distDir)) return null;

  const cleanRel = decodeURIComponent(pathname.replace(/^\/+/, '')).replace(/\.\./g, '');
  if (cleanRel) {
    const directPath = path.join(distDir, cleanRel);
    const directFile = Bun.file(directPath);
    if (fs.existsSync(directPath) && fs.statSync(directPath).isFile() && (await directFile.exists())) {
      return new Response(directFile, {
        headers: {
          'Cache-Control': cleanRel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    }
  }

  const indexPath = path.join(distDir, 'index.html');
  const indexFile = Bun.file(indexPath);
  if (await indexFile.exists()) {
    return new Response(indexFile, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  }
  return null;
}
