import fs from 'node:fs';
import path from 'node:path';
import type { ProjectStore } from '../db/projectManager';
import type { StickerCatalogItem, StickerImageAttachment } from '../engine/piSessionHub';
import {
  getSharedAgentDir,
  resolveAgentSharedStickersDir,
  resolveSharedAgentsVaultDir,
  resolveSharedVaultStickersDir,
} from '../engine/sharedAgentVault';
import type { CampaignSnapshot } from '../types';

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

function loadCampaignBestEffort(store: ProjectStore): CampaignSnapshot | null {
  try {
    if (typeof (store as unknown as { load?: unknown }).load === 'function') {
      return store.load();
    }
  } catch {
    // ignore partial mock stores
  }
  return null;
}

export class StickerService {
  private readonly builtinStickersDir: string;

  constructor(builtinStickersDir: string) {
    this.builtinStickersDir = builtinStickersDir;
  }

  listProjectStickers(store: ProjectStore): StickerCatalogItem[] {
    const out: StickerCatalogItem[] = [];
    const seenNames = new Set<string>();

    const appendFromDir = (
      dirPath: string | null | undefined,
      source: StickerCatalogItem['source'],
      buildUrl: (file: string) => string,
      idPrefix: string
    ) => {
      if (!dirPath || !fs.existsSync(dirPath)) return;
      const captions = loadStickerCaptions(dirPath);
      let files: string[];
      try {
        files = fs.readdirSync(dirPath).sort();
      } catch {
        return;
      }
      for (const file of files) {
        const ext = path.extname(file).toLowerCase();
        if (!IMAGE_EXTS.has(ext) || file.startsWith('.')) continue;
        const stem = file.replace(/\.[^.]+$/, '');
        const normKey = stem.trim().toLowerCase();
        if (seenNames.has(normKey)) continue;
        seenNames.add(normKey);
        const fullPath = path.join(dirPath, file);
        const caption =
          captions[file] ||
          captions[stem] ||
          (ext === '.svg' ? extractSvgTextCaption(fullPath) : undefined);
        out.push({
          id: `${idPrefix}-${file}`,
          name: stem,
          url: buildUrl(file),
          caption,
          source,
        });
      }
    };

    // 1. Campaign-local `<projectDir>/stickers/`
    const projDir = store.getStickersDir();
    appendFromDir(
      projDir,
      'project',
      (file) => `/assets/stickers/project/${encodeURIComponent(file)}`,
      'stk-proj'
    );

    // 2. Shared Vault stickers (mounted shared agents + vault-wide shared stickers/)
    const camp = loadCampaignBestEffort(store);
    const projectDir =
      typeof (store as unknown as { getProjectDir?: unknown }).getProjectDir === 'function'
        ? store.getProjectDir()
        : store.projectDir;
    if (camp) {
      const visitedSharedDirs = new Set<string>();
      for (const ag of camp.agents) {
        const agStickersDir = resolveAgentSharedStickersDir(projectDir, camp, ag);
        if (!agStickersDir || visitedSharedDirs.has(agStickersDir)) continue;
        visitedSharedDirs.add(agStickersDir);
        const sharedId = ag.sharedRef?.sharedId || ag.id;
        appendFromDir(
          agStickersDir,
          'shared',
          (file) =>
            `/assets/stickers/shared/agent/${encodeURIComponent(sharedId)}/${encodeURIComponent(file)}`,
          `stk-shared-${sharedId}`
        );
      }

      const vaultStickersDir = resolveSharedVaultStickersDir(camp, projectDir);
      if (vaultStickersDir && !visitedSharedDirs.has(vaultStickersDir)) {
        appendFromDir(
          vaultStickersDir,
          'shared',
          (file) => `/assets/stickers/shared/vault/${encodeURIComponent(file)}`,
          'stk-shared-vault'
        );
      }
    }

    // 3. Built-in default stickers
    if (fs.existsSync(this.builtinStickersDir)) {
      for (const file of fs.readdirSync(this.builtinStickersDir).sort()) {
        const ext = path.extname(file).toLowerCase();
        if (!IMAGE_EXTS.has(ext) || file.startsWith('.')) continue;
        const stem = file.replace(/\.[^.]+$/, '');
        const label = BUILTIN_LABEL_MAP[stem] || stem;
        if (seenNames.has(label.trim().toLowerCase())) continue;
        seenNames.add(label.trim().toLowerCase());
        out.push({
          id: `stk-builtin-${file}`,
          name: label,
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

  resolveSharedStickerFilePath(store: ProjectStore, relAfterShared: string): string | undefined {
    const clean = decodeURIComponent(relAfterShared || '').replace(/\.\./g, '');
    const camp = loadCampaignBestEffort(store);
    const projectDir =
      typeof (store as unknown as { getProjectDir?: unknown }).getProjectDir === 'function'
        ? store.getProjectDir()
        : store.projectDir;

    if (clean.startsWith('vault/')) {
      const fname = path.basename(clean.slice('vault/'.length));
      if (!fname) return undefined;
      const vaultStickersDir = resolveSharedVaultStickersDir(camp, projectDir);
      if (!vaultStickersDir) return undefined;
      const candidate = path.join(vaultStickersDir, fname);
      return fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : undefined;
    }

    if (clean.startsWith('agent/')) {
      const rest = clean.slice('agent/'.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx <= 0) return undefined;
      const sharedId = rest.slice(0, slashIdx);
      const fname = path.basename(rest.slice(slashIdx + 1));
      if (!sharedId || !fname) return undefined;

      const matchingAgent = camp?.agents.find((a) => a.sharedRef?.sharedId === sharedId);
      const vaultDir = resolveSharedAgentsVaultDir(camp, matchingAgent?.sharedRef?.vaultDir, projectDir);
      try {
        const candidate = path.join(getSharedAgentDir(vaultDir, sharedId), 'stickers', fname);
        return fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : undefined;
      } catch {
        return undefined;
      }
    }

    return undefined;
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
    } else if (sticker.url.startsWith('/assets/stickers/shared/')) {
      filePath = this.resolveSharedStickerFilePath(
        store,
        sticker.url.slice('/assets/stickers/shared/'.length)
      );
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
