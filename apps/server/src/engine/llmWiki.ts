import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CampaignSnapshot, LlmWikiOverview, LlmWikiPageSummary } from '../types';

export const LOCAL_LLMWIKI_DIR_NAME = 'llmwiki';

function expandHomeDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export interface ResolvedLlmWikiLocation {
  wikiDir: string;
  isExternal: boolean;
  relLabel: string;
}

/**
 * Resolves the active local LLM Wiki knowledge base directory:
 * - If `camp.modelConfig.llmwikiDir` is configured, mounts that local path (relative to projectDir or absolute/`~`).
 * - Otherwise defaults to `<project-dir>/llmwiki`.
 */
export function resolveLlmWikiDir(
  projectDir: string,
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null
): ResolvedLlmWikiLocation {
  const configured = expandHomeDir(camp?.modelConfig?.llmwikiDir || '');
  const localDefault = path.resolve(projectDir, LOCAL_LLMWIKI_DIR_NAME);
  if (!configured) {
    return {
      wikiDir: localDefault,
      isExternal: false,
      relLabel: `${LOCAL_LLMWIKI_DIR_NAME}/`,
    };
  }
  const resolved = path.isAbsolute(configured)
    ? path.resolve(configured)
    : path.resolve(projectDir, configured);
  const relFromProject = path.relative(path.resolve(projectDir), resolved);
  const insideProject = !relFromProject.startsWith('..') && !path.isAbsolute(relFromProject);
  return {
    wikiDir: resolved,
    isExternal: !insideProject,
    relLabel: insideProject
      ? `${relFromProject.split(path.sep).join('/') || LOCAL_LLMWIKI_DIR_NAME}/`
      : resolved,
  };
}

export function renderDefaultLlmWikiIndex(camp?: Pick<CampaignSnapshot, 'title' | 'subtitle'>): string {
  const title = camp?.title?.trim() || '当前跑团项目';
  return [
    `# LLMWiki · ${title} 本地知识库索引`,
    ``,
    `> 本目录为本地 **LLM Wiki** 知识库入口（持久化 Markdown 知识图谱）。KP 与 AI 玩家均可按需读取、检索并维护条目，沉淀跨回合的世界观设定、人物关系、实体档案、规则解读与推理综合笔记。`,
    ``,
    `## 维护约定（Schema）`,
    `- **索引优先**：新增或重写页面后，同步更新本 \`INDEX.md\` 的条目清单与一行摘要，并在 \`LOG.md\` 追加时间戳记录。`,
    `- **结构化分目录**：推荐按 \`entities/\`（人物与势力）、\`places/\`（地点与建筑）、\`clues/\`（线索与假说）、\`synthesis/\`（跨轮推理综述）组织 \`.md\` 页面，页面间用 \`[[页面名]]\` 互链。`,
    `- **信息边界**：KP 的绝密幕后真相仍请留在 \`lore/\`（\`L4_kp_secret\`）或 KP 私有工作区；\`llmwiki/\` 仅存放面向全桌开放或已公开核实的知识。`,
    ``,
    `## 已有页面`,
    `- [[INDEX]] — 知识库总目录与维护约定`,
    `- [[LOG]] — 知识库变更与整理日志`,
    ``,
  ].join('\n');
}

export function renderDefaultLlmWikiLog(camp?: Pick<CampaignSnapshot, 'title'>): string {
  const title = camp?.title?.trim() || '当前跑团项目';
  const today = new Date().toISOString().slice(0, 10);
  return [
    `# LLMWiki 变更日志`,
    ``,
    `- **${today}** · 初始化《${title}》本地 LLM Wiki 知识库入口。`,
    ``,
  ].join('\n');
}

/**
 * Ensures the local `llmwiki/` directory and starter `INDEX.md` / `LOG.md` exist.
 * Never overwrites existing user or Agent edits.
 */
export function ensureLlmWikiDirectory(
  projectDir: string,
  camp?: Pick<CampaignSnapshot, 'title' | 'subtitle' | 'modelConfig'> | null
): ResolvedLlmWikiLocation {
  const loc = resolveLlmWikiDir(projectDir, camp);
  // Always ensure the project-local `llmwiki/` directory exists as a first-class directory entry
  const localDir = path.resolve(projectDir, LOCAL_LLMWIKI_DIR_NAME);
  try {
    fs.mkdirSync(localDir, { recursive: true });
    const localIndex = path.join(localDir, 'INDEX.md');
    const localLog = path.join(localDir, 'LOG.md');
    if (!fs.existsSync(localIndex)) {
      fs.writeFileSync(localIndex, renderDefaultLlmWikiIndex(camp || undefined), 'utf8');
    }
    if (!fs.existsSync(localLog)) {
      fs.writeFileSync(localLog, renderDefaultLlmWikiLog(camp || undefined), 'utf8');
    }
    if (loc.isExternal) {
      fs.mkdirSync(loc.wikiDir, { recursive: true });
      const extIndex = path.join(loc.wikiDir, 'INDEX.md');
      if (!fs.existsSync(extIndex) && fs.readdirSync(loc.wikiDir).length === 0) {
        fs.writeFileSync(extIndex, renderDefaultLlmWikiIndex(camp || undefined), 'utf8');
      }
    }
  } catch {
    // Ignore unwritable external mounts cleanly
  }
  return loc;
}

function resolveSafeWikiPagePath(
  wikiDir: string,
  rawRelPath: string
): { ok: true; absPath: string; relPosix: string } | { ok: false; error: string } {
  const cleaned = rawRelPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.startsWith('.')) {
    return { ok: false, error: '非法知识库页面路径' };
  }
  const withExt = /\.(md|markdown|txt)$/i.test(cleaned) ? cleaned : `${cleaned}.md`;
  const root = path.resolve(wikiDir);
  const absPath = path.resolve(root, withExt);
  const rel = path.relative(root, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '越权路径：禁止访问 LLMWiki 目录之外' };
  }
  return { ok: true, absPath, relPosix: rel.split(path.sep).join('/') };
}

function extractTitleAndExcerpt(relPosix: string, content: string): { title: string; excerpt: string } {
  const lines = content.split(/\r?\n/);
  let title = path.basename(relPosix, path.extname(relPosix));
  const bodyLines: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('#') && title === path.basename(relPosix, path.extname(relPosix))) {
      title = t.replace(/^#+\s*/, '').trim() || title;
      continue;
    }
    if (t.startsWith('>')) {
      bodyLines.push(t.replace(/^>\s*/, ''));
    } else {
      bodyLines.push(t);
    }
    if (bodyLines.join(' ').length >= 160) break;
  }
  return {
    title,
    excerpt: bodyLines.join(' ').slice(0, 160),
  };
}

export function listLlmWikiOverview(
  projectDir: string,
  camp?: Pick<CampaignSnapshot, 'title' | 'subtitle' | 'modelConfig'> | null,
  maxPages = 200
): LlmWikiOverview {
  const loc = ensureLlmWikiDirectory(projectDir, camp);
  const pages: LlmWikiPageSummary[] = [];

  const walk = (curr: string, prefix: string) => {
    if (pages.length >= maxPages || !fs.existsSync(curr)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(curr, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
        try {
          const stat = fs.statSync(full);
          const content = fs.readFileSync(full, 'utf8');
          const { title, excerpt } = extractTitleAndExcerpt(rel, content);
          pages.push({
            path: rel,
            title,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString(),
            excerpt,
          });
        } catch {
          // ignore unreadable file
        }
        if (pages.length >= maxPages) return;
      }
    }
  };

  walk(loc.wikiDir, '');
  pages.sort((a, b) => {
    if (a.path === 'INDEX.md') return -1;
    if (b.path === 'INDEX.md') return 1;
    if (a.path === 'LOG.md') return -1;
    if (b.path === 'LOG.md') return 1;
    return a.path.localeCompare(b.path);
  });

  return {
    wikiDir: loc.wikiDir,
    isExternal: loc.isExternal,
    relLabel: loc.relLabel,
    pageCount: pages.length,
    pages,
  };
}

export function readLlmWikiPage(
  projectDir: string,
  camp: Pick<CampaignSnapshot, 'title' | 'subtitle' | 'modelConfig'> | null,
  rawRelPath: string
): { ok: true; path: string; content: string; wikiDir: string } | { ok: false; error: string } {
  const loc = ensureLlmWikiDirectory(projectDir, camp);
  const resolved = resolveSafeWikiPagePath(loc.wikiDir, rawRelPath);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.absPath)) {
    return { ok: false, error: `未找到知识库页面：${resolved.relPosix}` };
  }
  return {
    ok: true,
    path: resolved.relPosix,
    content: fs.readFileSync(resolved.absPath, 'utf8'),
    wikiDir: loc.wikiDir,
  };
}

export function writeLlmWikiPage(
  projectDir: string,
  camp: Pick<CampaignSnapshot, 'title' | 'subtitle' | 'modelConfig'> | null,
  rawRelPath: string,
  content: string
): { ok: true; path: string; wikiDir: string } | { ok: false; error: string } {
  const loc = ensureLlmWikiDirectory(projectDir, camp);
  const resolved = resolveSafeWikiPagePath(loc.wikiDir, rawRelPath);
  if (!resolved.ok) return resolved;
  fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
  fs.writeFileSync(resolved.absPath, content, 'utf8');
  return {
    ok: true,
    path: resolved.relPosix,
    wikiDir: loc.wikiDir,
  };
}

export function deleteLlmWikiPage(
  projectDir: string,
  camp: Pick<CampaignSnapshot, 'title' | 'subtitle' | 'modelConfig'> | null,
  rawRelPath: string
): { ok: true; path: string; wikiDir: string } | { ok: false; error: string } {
  const loc = ensureLlmWikiDirectory(projectDir, camp);
  const resolved = resolveSafeWikiPagePath(loc.wikiDir, rawRelPath);
  if (!resolved.ok) return resolved;
  if (fs.existsSync(resolved.absPath)) {
    fs.unlinkSync(resolved.absPath);
  }
  return {
    ok: true,
    path: resolved.relPosix,
    wikiDir: loc.wikiDir,
  };
}
