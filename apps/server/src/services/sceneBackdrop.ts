import fs from 'node:fs';
import path from 'node:path';
import type { ProjectStore } from '../db/projectManager';
import type { CampaignSnapshot, SceneBackdropConfig } from '../types';

export interface SceneBackdropPatch {
  clear?: boolean;
  assetId?: string;
  imageUrl?: string;
  label?: string;
  imageOpacity?: number;
  blurPx?: number;
  foregroundOpacity?: number;
}

export type SceneBackdropApplyResult =
  | { ok: true; sceneBackdrop: SceneBackdropConfig | null }
  | { ok: false; status: number; error: string };

function clampNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.min(max, Math.max(min, v)) * 100) / 100;
}

function normalizeImageInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('assets/')) return `/${trimmed}`;
  return trimmed;
}

function isAllowedImageUrl(url: string, projectDir: string): boolean {
  if (!url || url.includes('..')) return false;
  if (url.startsWith('/assets/')) {
    const rel = url.slice('/assets/'.length);
    const assetsRoot = path.resolve(projectDir, 'assets');
    const abs = path.resolve(assetsRoot, rel);
    return abs.startsWith(assetsRoot + path.sep) && fs.existsSync(abs) && fs.statSync(abs).isFile();
  }
  return url.startsWith('data:image/') || /^https?:\/\//i.test(url);
}

/**
 * 统一更新工作台背景图与前景毛玻璃透明度，供 HTTP 路由和 Agent 工具共用。
 * 会先扫描 assets/uploads/ 中刚落盘的图片并注册到素材库。
 */
export function applySceneBackdropUpdate(
  camp: CampaignSnapshot,
  store: Pick<ProjectStore, 'getProjectDir' | 'syncUploadedImagesToAssets'>,
  patch: SceneBackdropPatch,
  updatedBy: string
): SceneBackdropApplyResult {
  store.syncUploadedImagesToAssets(camp, { sourceLabel: updatedBy });

  const fgOpacity = clampNum(patch.foregroundOpacity, 0.12, 0.95);
  const imgOpacity = clampNum(patch.imageOpacity, 0.15, 1.0);
  const blur = clampNum(patch.blurPx, 0, 24);
  const nowIso = new Date().toISOString();

  if (patch.clear) {
    camp.sceneBackdrop =
      fgOpacity !== undefined
        ? {
            imageUrl: '',
            foregroundOpacity: fgOpacity,
            updatedBy,
            updatedAt: nowIso,
          }
        : null;
    return { ok: true, sceneBackdrop: camp.sceneBackdrop };
  }

  let resolvedUrl = camp.sceneBackdrop?.imageUrl || '';
  let resolvedAssetId = camp.sceneBackdrop?.assetId;
  let resolvedLabel =
    typeof patch.label === 'string' ? patch.label.trim().slice(0, 80) : camp.sceneBackdrop?.label;

  if (typeof patch.assetId === 'string' && patch.assetId.trim()) {
    const target = camp.assets.find((a) => a.id === patch.assetId!.trim());
    if (!target) {
      return { ok: false, status: 404, error: `素材库中未找到 ID 为 ${patch.assetId} 的素材` };
    }
    resolvedUrl = target.url;
    resolvedAssetId = target.id;
    if (typeof patch.label !== 'string' || !patch.label.trim()) {
      resolvedLabel = target.name;
    }
  } else if (typeof patch.imageUrl === 'string') {
    const normalized = normalizeImageInput(patch.imageUrl);
    if (!normalized) {
      resolvedUrl = '';
      resolvedAssetId = undefined;
    } else {
      if (!isAllowedImageUrl(normalized, store.getProjectDir())) {
        return {
          ok: false,
          status: 400,
          error: '背景图片地址无效，请传入素材库资产 ID、已存在的 /assets/... 文件、http(s) URL 或 data:image/',
        };
      }
      resolvedUrl = normalized;
      const matched = camp.assets.find((a) => a.url === normalized);
      resolvedAssetId = matched?.id;
      if (matched && (typeof patch.label !== 'string' || !patch.label.trim())) {
        resolvedLabel = matched.name;
      }
    }
  }

  const next: SceneBackdropConfig = {
    imageUrl: resolvedUrl,
    ...(resolvedAssetId ? { assetId: resolvedAssetId } : {}),
    ...(resolvedLabel ? { label: resolvedLabel } : {}),
    imageOpacity: imgOpacity ?? camp.sceneBackdrop?.imageOpacity ?? 0.78,
    blurPx: blur ?? camp.sceneBackdrop?.blurPx ?? 2,
    ...(fgOpacity !== undefined
      ? { foregroundOpacity: fgOpacity }
      : camp.sceneBackdrop?.foregroundOpacity !== undefined
        ? { foregroundOpacity: camp.sceneBackdrop.foregroundOpacity }
        : {}),
    updatedBy,
    updatedAt: nowIso,
  };

  camp.sceneBackdrop = next;
  return { ok: true, sceneBackdrop: next };
}
