import React from 'react';
import { createPortal } from 'react-dom';
import { Coins, Cpu, DatabaseZap, Layers, Link2, Sparkles } from 'lucide-react';
import type { PiAgentProfile } from '../types/trpg';

export function formatTokensCompact(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}K`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(2)}K`;
  return String(Math.round(tokens));
}

export function formatUsdCost(usd: number | null | undefined): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd < 0) return '未定价';
  if (usd === 0) return '$0.00';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function getContextBarTone(
  percent: number | null | undefined,
  isCompacting?: boolean
): 'compacting' | 'hazard' | 'warn' | 'safe' {
  if (isCompacting) return 'compacting';
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'safe';
  if (percent >= 88) return 'hazard';
  if (percent >= 70) return 'warn';
  return 'safe';
}

function pricingSourceLabel(source?: NonNullable<PiAgentProfile['telemetry']>['pricingSource']): string {
  switch (source) {
    case 'provider':
      return '供应商回报计费';
    case 'live_catalog':
      return '上游模型目录计费';
    case 'pi_builtin':
      return 'Pi 内置计费表';
    default:
      return '未匹配到单价';
  }
}

export interface AgentTelemetryPopoverProps {
  agent: PiAgentProfile;
  anchorRect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onOpenWorkbench: (agentId: string) => void;
}

export const AgentTelemetryPopover: React.FC<AgentTelemetryPopoverProps> = ({
  agent,
  anchorRect,
  onMouseEnter,
  onMouseLeave,
  onOpenWorkbench,
}) => {
  const telemetry = agent.telemetry;
  const cardWidth = 344;
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;

  let left = anchorRect.left + anchorRect.width / 2 - cardWidth / 2;
  left = Math.max(12, Math.min(left, viewportW - cardWidth - 12));

  const openAbove = anchorRect.bottom + 360 > viewportH && anchorRect.top > 320;
  const top = openAbove ? Math.max(12, anchorRect.top - 8) : anchorRect.bottom + 8;

  const ctxPct = telemetry?.contextPercent ?? null;
  const clampedCtxPct = ctxPct !== null ? Math.max(0, Math.min(100, ctxPct)) : 0;
  const ctxTone = getContextBarTone(ctxPct, telemetry?.isCompacting);

  const lastCacheHit = telemetry?.lastTurn?.cacheHitRate ?? null;
  const totalCacheHit = telemetry?.totals.cacheHitRate ?? null;
  const primaryCacheHit = lastCacheHit ?? totalCacheHit;
  const clampedCachePct =
    primaryCacheHit !== null ? Math.max(0, Math.min(100, primaryCacheHit)) : 0;

  const modelLabel = telemetry?.model || agent.llmConfig?.model || agent.model || '未配置模型';
  const unitPrice = telemetry?.pricingPerMillion;

  const content = (
    <div
      className={`agent-telemetry-popover ${openAbove ? 'is-above' : ''}`}
      style={{ left, top, width: cardWidth }}
      role="dialog"
      aria-label={`${agent.name} 实时用量与缓存信息`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Header */}
      <div className="atp-head">
        <img
          className="avatar-img avatar-sm"
          src={agent.avatarUrl}
          alt={agent.name}
          style={{ borderColor: agent.accentColor }}
        />
        <div className="atp-head-main">
          <div className="atp-name-row">
            <span className="atp-name">{agent.name}</span>
            <span className="atp-role-badge">
              {agent.kind === 'kp' ? 'KP' : 'AI 玩家'}
            </span>
            {agent.sharedRef?.sharedId && (
              <span className="atp-shared-badge" title={`共享身份：${agent.sharedRef.sharedId}`}>
                <Link2 size={10} />
                共享会话
              </span>
            )}
          </div>
          <div className="atp-model-line" title={modelLabel}>
            <Cpu size={11} />
            <span>{modelLabel}</span>
          </div>
        </div>
      </div>

      {!telemetry ? (
        <div className="atp-empty">尚无会话用量记录，首次唤醒后将实时显示上下文、缓存与开销。</div>
      ) : (
        <>
          {/* Section 1: Context Window Live Bar */}
          <div className="atp-block">
            <div className="atp-row">
              <span className="atp-label">
                <Layers size={12} />
                实时上下文占用
              </span>
              <span className={`atp-val tabular is-${ctxTone}`}>
                {formatTokensCompact(telemetry.contextTokens)}
                {telemetry.contextWindow
                  ? ` / ${formatTokensCompact(telemetry.contextWindow)}`
                  : ' tokens'}
                {ctxPct !== null && (
                  <strong className="atp-pct"> {ctxPct.toFixed(1)}%</strong>
                )}
              </span>
            </div>
            <div className="atp-bar-track" aria-hidden="true">
              <div
                className={`atp-bar-fill is-${ctxTone}`}
                style={{
                  width: telemetry.isCompacting
                    ? '100%'
                    : ctxPct !== null
                      ? `${Math.max(2, clampedCtxPct)}%`
                      : telemetry.contextTokens > 0
                        ? '18%'
                        : '0%',
                }}
              />
            </div>
            <div className="atp-subrow">
              <span>
                {telemetry.isCompacting
                  ? '正在自动压缩上下文…'
                  : telemetry.compactionCount > 0
                    ? `已压缩 ${telemetry.compactionCount} 次`
                    : '尚未触发上下文压缩'}
              </span>
              {telemetry.lastCompactionBeforeTokens !== undefined && (
                <span className="tabular">
                  上次：{formatTokensCompact(telemetry.lastCompactionBeforeTokens)}
                  {telemetry.lastCompactionAfterTokens !== undefined
                    ? ` → ${formatTokensCompact(telemetry.lastCompactionAfterTokens)}`
                    : ''}
                </span>
              )}
            </div>
          </div>

          {/* Section 2: Prompt Cache Hit Info */}
          <div className="atp-block">
            <div className="atp-row">
              <span className="atp-label">
                <DatabaseZap size={12} />
                Prompt Cache 命中
              </span>
              <span className="atp-val tabular is-cache">
                {lastCacheHit !== null ? `本轮 ${lastCacheHit.toFixed(1)}%` : '本轮 —'}
                {totalCacheHit !== null && (
                  <span className="atp-muted"> · 累计 {totalCacheHit.toFixed(1)}%</span>
                )}
              </span>
            </div>
            <div className="atp-bar-track" aria-hidden="true">
              <div
                className="atp-bar-fill is-cache"
                style={{ width: `${clampedCachePct}%` }}
              />
            </div>
            <div className="atp-subrow tabular">
              <span>
                命中读取 {formatTokensCompact(telemetry.totals.cacheRead)}
                {telemetry.totals.cacheWrite > 0
                  ? ` · 写入 ${formatTokensCompact(telemetry.totals.cacheWrite)}`
                  : ''}
              </span>
              {typeof telemetry.totals.cacheSavingsUsd === 'number' &&
                telemetry.totals.cacheSavingsUsd > 0 && (
                  <span className="atp-savings-pill">
                    <Sparkles size={10} />
                    缓存省 {formatUsdCost(telemetry.totals.cacheSavingsUsd)}
                  </span>
                )}
            </div>
          </div>

          {/* Section 3: Cumulative Token & Cost Summary */}
          <div className="atp-block">
            <div className="atp-row">
              <span className="atp-label">
                <Coins size={12} />
                累计用量与开销（共 {telemetry.totals.turns} 轮）
              </span>
              <span className="atp-cost-total tabular">
                {formatUsdCost(telemetry.totals.costUsd)}
              </span>
            </div>
            <div className="atp-stat-grid tabular">
              <div className="atp-stat-cell">
                <span className="atp-stat-k">未缓存输入</span>
                <span className="atp-stat-v">{formatTokensCompact(telemetry.totals.input)}</span>
              </div>
              <div className="atp-stat-cell">
                <span className="atp-stat-k">缓存命中</span>
                <span className="atp-stat-v is-cache">
                  {formatTokensCompact(telemetry.totals.cacheRead)}
                </span>
              </div>
              <div className="atp-stat-cell">
                <span className="atp-stat-k">模型输出</span>
                <span className="atp-stat-v">{formatTokensCompact(telemetry.totals.output)}</span>
              </div>
              <div className="atp-stat-cell">
                <span className="atp-stat-k">总计 Tokens</span>
                <span className="atp-stat-v">
                  {formatTokensCompact(telemetry.totals.totalTokens)}
                </span>
              </div>
            </div>

            {telemetry.lastTurn && (
              <div className="atp-last-turn tabular">
                最近一轮：入 {formatTokensCompact(telemetry.lastTurn.input)} · 缓{' '}
                {formatTokensCompact(telemetry.lastTurn.cacheRead)} · 出{' '}
                {formatTokensCompact(telemetry.lastTurn.output)}
                {telemetry.lastTurn.costUsd !== null && (
                  <> · {formatUsdCost(telemetry.lastTurn.costUsd)}</>
                )}
              </div>
            )}

            <div className="atp-pricing-foot tabular">
              <span>{pricingSourceLabel(telemetry.pricingSource)}</span>
              {unitPrice && (
                <span>
                  ${unitPrice.input} / ${unitPrice.output}
                  {unitPrice.cacheRead > 0 ? ` / 缓 $${unitPrice.cacheRead}` : ''} /1M
                </span>
              )}
            </div>
          </div>
        </>
      )}

      <div className="atp-footer">
        <button
          type="button"
          className="btn-text atp-open-btn"
          onClick={() => onOpenWorkbench(agent.id)}
        >
          打开「{agent.name}」完整配置与观测台 →
        </button>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
};
