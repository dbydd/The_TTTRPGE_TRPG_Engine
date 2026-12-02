import fs from 'node:fs';
import path from 'node:path';
import type { ProjectStore } from '../db/projectManager';
import type { StickerCatalogItem, StickerImageAttachment } from '../engine/piSessionHub';

export interface ResolvedStickerVision {
  name: string;
  url: string;
  caption?: string;
  dataUrl?: string;
  filePath?: string;
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

const BUILTIN_LABEL_MAP: Record<string, string> = {
  'crit-success': '大成功!',
  'crit-fumble': '大失败...',
  'rush-in': '我直接莽了',
  'kp-smile': 'KP笑而不语',
  'rule-sus': '这规则有诈',
  'san-zero': '理智归零',
};

const BUILTIN_CAPTION_MAP: Record<string, string> = {
  'crit-success': '绿色 01 大成功卡片：天选调查员',
  'crit-fumble': '红色 99 大失败卡片：原地升天',
  'rush-in': '琥珀色 GO! 卡片：我直接莽了，别拦我',
  'kp-smile': '青色 :) 笑脸卡片：KP笑而不语，检定安排好吗',
  'rule-sus': '警告 ?! 卡片：这规则有诈，绝对被篡改了',
  'san-zero': '红色 SAN 卡片：理智归零，精神防线崩塌',
};

const RASTER_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function extractSvgTextCaption(filePath: string): string | undefined {
  try {
    const xml = fs.readFileSync(filePath, 'utf8');
    const texts = Array.from(xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi))
      .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
      .filter(Boolean);
    return texts.length > 0 ? texts.join(' · ') : undefined;
  } catch {
    return undefined;
  }
}

function loadStickerCaptions(stickersDir: string): Record<string, string> {
  const captionFile = path.join(stickersDir, 'captions.json');
  if (!fs.existsSync(captionFile)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(captionFile, 'utf8')) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export class StickerService {
  private readonly builtinStickersDir: string;

  constructor(builtinStickersDir: string) {
    this.builtinStickersDir = builtinStickersDir;
  }

  listProjectStickers(store: ProjectStore): StickerCatalogItem[] {
    const out: StickerCatalogItem[] = [];

    const projDir = store.getStickersDir();
    const captions = loadStickerCaptions(projDir);
    if (fs.existsSync(projDir)) {
      for (const file of fs.readdirSync(projDir).sort()) {
        const ext = path.extname(file).toLowerCase();
        if (!IMAGE_EXTS.has(ext) || file.startsWith('.')) continue;
        const stem = file.replace(/\.[^.]+$/, '');
        const fullPath = path.join(projDir, file);
        const caption =
          captions[file] ||
          captions[stem] ||
          (ext === '.svg' ? extractSvgTextCaption(fullPath) : undefined);
        out.push({
          id: `stk-proj-${file}`,
          name: stem,
          url: `/assets/stickers/project/${encodeURIComponent(file)}`,
          caption,
          source: 'project',
        });
      }
    }

    if (fs.existsSync(this.builtinStickersDir)) {
      for (const file of fs.readdirSync(this.builtinStickersDir).sort()) {
        const ext = path.extname(file).toLowerCase();
        if (!IMAGE_EXTS.has(ext) || file.startsWith('.')) continue;
        const stem = file.replace(/\.[^.]+$/, '');
        out.push({
          id: `stk-builtin-${file}`,
          name: BUILTIN_LABEL_MAP[stem] || stem,
          url: `/assets/stickers/builtin/${encodeURIComponent(file)}`,
          caption:
            BUILTIN_CAPTION_MAP[stem] ||
            extractSvgTextCaption(path.join(this.builtinStickersDir, file)),
          source: 'builtin',
        });
      }
    }
    return out;
  }

  resolveStickerVision(
    store: ProjectStore,
    sticker?: { url: string; name: string }
  ): ResolvedStickerVision | undefined {
    if (!sticker?.url) return undefined;
    const catalog = this.listProjectStickers(store);
    const entry = catalog.find((s) => s.url === sticker.url || s.name === sticker.name);

    let filePath: string | undefined;
    if (sticker.url.startsWith('/assets/stickers/project/')) {
      const fname = decodeURIComponent(sticker.url.slice('/assets/stickers/project/'.length));
      const candidate = path.join(store.getStickersDir(), path.basename(fname));
      if (fs.existsSync(candidate)) filePath = candidate;
    } else if (sticker.url.startsWith('/assets/stickers/builtin/')) {
      const fname = decodeURIComponent(sticker.url.slice('/assets/stickers/builtin/'.length));
      const candidate = path.join(this.builtinStickersDir, path.basename(fname));
      if (fs.existsSync(candidate)) filePath = candidate;
    }

    let dataUrl: string | undefined;
    if (filePath) {
      const ext = path.extname(filePath).toLowerCase();
      const mime = RASTER_MIME_MAP[ext];
      // Attach base64 data URL for raster images under 3MB (OpenAI vision endpoints support png/jpeg/webp/gif)
      if (mime) {
        try {
          const buf = fs.readFileSync(filePath);
          if (buf.byteLength <= 3 * 1024 * 1024) {
            dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
          }
        } catch {
          // ignore read error
        }
      }
    }

    return {
      name: sticker.name,
      url: sticker.url,
      caption: entry?.caption,
      dataUrl,
      filePath,
    };
  }

  resolveStickerImage(
    store: ProjectStore,
    sticker?: { url: string; name: string }
  ): StickerImageAttachment | undefined {
    const v = this.resolveStickerVision(store, sticker);
    if (!v) return undefined;
    let base64: string | undefined;
    let mimeType: string | undefined;
    if (v.dataUrl) {
      const m = v.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        mimeType = m[1];
        base64 = m[2];
      }
    }
    return { name: v.name, url: v.url, caption: v.caption, base64, mimeType };
  }
}
