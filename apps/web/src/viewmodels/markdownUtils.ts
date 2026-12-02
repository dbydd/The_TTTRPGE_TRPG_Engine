import type { AssetItem } from '../types/trpg';

/**
 * Pure Markdown + Extension preprocessing helpers (zero React / DOM dependencies).
 * Supports:
 * - Defense-in-depth stripping of internal legacy tool tags & <think> blocks
 * - Raw <svg>...</svg> lifting into fenced ```svg blocks (rendered via DOMPurify)
 * - LaTeX delimiters \(...\) and \[...\] normalization to $...$ / $$...$$
 * - Obsidian-style ![[assetName]] image embeds and project-relative image path resolution
 */

const LEGACY_PROTOCOL_TAIL_RE =
  /\[(?:KP_(?:NARRATE|REQUEST_CHECK|UNLOCK_LORE|UPDATE_QUEST|MOVE_ZONE|SPAWN_WIDGET|SPAWN_WIDGET_HTML|EDIT_PUPPET|WRITE_PROJECT_FILE)|ROLL_DICE|SEND_STICKER|DIRECT_PUPPET|CREATE_CHANNEL|CHANGE_OUTFIT|FLAG_RULE|SELF_PROFILE|SELF_NOTE):[\s\S]*$/i;

const THINK_BLOCK_RE = /<think>[\s\S]*?(?:<\/think>|$)/gi;

export function stripInternalChatTags(raw: string): string {
  const cleaned = raw.replace(LEGACY_PROTOCOL_TAIL_RE, '').replace(THINK_BLOCK_RE, '').trim();
  return cleaned || raw;
}

export function resolveMarkdownImageUrl(
  rawSrc: string | undefined,
  assets: AssetItem[] = []
): string {
  const src = (rawSrc || '').trim();
  if (!src) return '';
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:image/') ||
    src.startsWith('blob:') ||
    src.startsWith('/assets/')
  ) {
    return src;
  }

  // `asset:<id-or-name>` explicit asset library lookup
  if (/^asset:/i.test(src)) {
    const key = decodeURIComponent(src.slice(6)).trim().toLowerCase();
    const matched =
      assets.find((a) => a.id.toLowerCase() === key) ||
      assets.find((a) => a.name.toLowerCase() === key) ||
      assets.find((a) => a.name.toLowerCase().includes(key) || a.url.toLowerCase().includes(key));
    return matched?.url || src;
  }

  // Relative project asset paths emitted by agents (e.g. `assets/uploads/x.png`, `uploads/x.png`, `stickers/x.png`)
  const normalized = src.replace(/^\.\//, '').replace(/^\/+/, '');
  if (normalized.startsWith('assets/')) {
    return `/${normalized}`;
  }
  if (
    normalized.startsWith('uploads/') ||
    normalized.startsWith('stickers/') ||
    normalized.startsWith('seed/')
  ) {
    return `/assets/${normalized}`;
  }

  // Match bare asset name or filename in current campaign's asset library
  const lower = normalized.toLowerCase();
  const byLibrary =
    assets.find((a) => a.name.toLowerCase() === lower) ||
    assets.find((a) => a.url.toLowerCase().endsWith(`/${lower}`));
  if (byLibrary) return byLibrary.url;

  return src;
}

export function isSvgCodeBlock(language: string, code: string): boolean {
  const lang = language.trim().toLowerCase();
  const trimmed = code.trim();
  if (lang === 'svg') return /<svg[\s>]/i.test(trimmed);
  if ((lang === 'xml' || lang === 'html') && /^<svg[\s>]/i.test(trimmed) && /<\/svg>\s*$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function transformNonCodeSegment(segment: string, assets: AssetItem[]): string {
  // Split around inline code spans (`...`) so we never mutate code examples
  const parts = segment.split(/(`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // inline code

      let out = part;

      // 1. Lift raw inline <svg ...>...</svg> blocks into fenced ```svg blocks for sanitized rendering
      out = out.replace(/<svg\b[\s\S]*?<\/svg>/gi, (svgMatch) => {
        return `\n\n\`\`\`svg\n${svgMatch.trim()}\n\`\`\`\n\n`;
      });

      // 2. Convert Obsidian-style image embeds ![[nameOrFile]] into standard Markdown images
      out = out.replace(/!\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_m, targetRaw, altRaw) => {
        const target = String(targetRaw).trim();
        const alt = String(altRaw || target).trim();
        const resolved = resolveMarkdownImageUrl(`asset:${target}`, assets);
        const finalSrc = resolved.startsWith('asset:')
          ? resolveMarkdownImageUrl(target, assets)
          : resolved;
        return `![${alt}](${finalSrc})`;
      });

      // 3. Normalize display math \[ ... \] -> $$ ... $$
      out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => {
        const trimmed = String(expr).trim();
        return `\n$$\n${trimmed}\n$$\n`;
      });

      // 4. Normalize inline math \( ... \) -> $ ... $
      out = out.replace(/\\\((.+?)\\\)/g, (_m, expr) => `$${String(expr).trim()}$`);

      return out;
    })
    .join('');
}

export function preprocessRichMarkdown(
  raw: string,
  options?: { stripLegacyProtocolTags?: boolean; assets?: AssetItem[] }
): string {
  const base = options?.stripLegacyProtocolTags ? stripInternalChatTags(raw) : raw;
  const assets = options?.assets ?? [];

  // Split by fenced code blocks (```...``` or ~~~...~~~) so existing code fences are left untouched
  const fenceRegex = /(^|\n)(```[\s\S]*?\n```|~~~[\s\S]*?\n~~~)(?=\n|$)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(base)) !== null) {
    const leadNewline = match[1];
    const fenceBlock = match[2];
    const textBefore = base.slice(lastIndex, match.index + leadNewline.length);
    if (textBefore) {
      result += transformNonCodeSegment(textBefore, assets);
    }
    result += fenceBlock;
    lastIndex = match.index + match[0].length;
  }

  const tail = base.slice(lastIndex);
  if (tail) {
    result += transformNonCodeSegment(tail, assets);
  }

  return result;
}
