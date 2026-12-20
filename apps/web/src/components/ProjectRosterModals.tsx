import React, { useEffect, useRef, useState } from 'react';
import { Copy, FolderOpen, Link2, Plus, RefreshCw, Settings2, Upload, X } from 'lucide-react';
import type { PiAgentProfile, PuppetCard, SharedAgentSummary } from '../types/trpg';

const AGENT_MODE_LABEL: Record<string, string> = {
  // 单个 Agent 的 demo 模式实际按项目全局选路执行，因此显示为「跟随全局」。
  demo: '跟随全局',
  openai_live: '在线',
  pi_cli_live: 'Pi CLI',
  acp_live: 'ACP 智能体',
};

/** 人类可读的模型标签；未单独指定模型时显示「跟随默认」而不是空括号。 */
function describeAgentModel(ag: PiAgentProfile): string {
  if (ag.kind === 'human_pl') return '人类直控';
  const rawMode = ag.llmConfig?.mode;
  const model = ag.llmConfig?.model?.trim();
  if (rawMode === 'acp_live') {
    const cmd = ag.llmConfig?.acpCommand?.trim() || '全局 ACP';
    return `ACP · ${cmd} (${model || '默认模型'})`;
  }
  const mode = (rawMode && AGENT_MODE_LABEL[rawMode]) || rawMode || '未知';
  if (model) return `${mode} · ${model}`;
  return rawMode === 'demo' ? '跟随全局设置' : `${mode} · 跟随默认模型`;
}

interface CastRosterModalProps {
  agents: PiAgentProfile[];
  puppets: PuppetCard[];
  onInspectAgent: (agentId: string) => void;
  onInspectPuppet: (puppetId: string) => void;
  onCreateAgent: (payload: {
    name: string;
    archetype?: string;
    titleBadge?: string;
    boundPuppetId?: string;
  }) => Promise<void>;
  onCreatePuppet: (payload: {
    name: string;
    roleType: 'pc' | 'npc';
    titleLine?: string;
    description?: string;
    personality?: string;
    ownerPlayerId?: string;
  }) => Promise<void>;
  onListSharedAgents?: () => Promise<{ vaultDir: string; agents: SharedAgentSummary[] }>;
  onMountSharedAgent?: (
    sharedId: string,
    mode: 'reference' | 'copy'
  ) => Promise<void>;
  onImportAgentBundle?: (bundle: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}

export const CastRosterModal: React.FC<CastRosterModalProps> = ({
  agents,
  puppets,
  onInspectAgent,
  onInspectPuppet,
  onCreateAgent,
  onCreatePuppet,
  onListSharedAgents,
  onMountSharedAgent,
  onImportAgentBundle,
  onClose,
}) => {
  const [tab, setTab] = useState<'players' | 'puppets'>('players');
  const [newPlName, setNewPlName] = useState('');
  const [newPlStyle, setNewPlStyle] = useState('');
  const [newPlPuppetId, setNewPlPuppetId] = useState(puppets[0]?.id || '');

  const [newCharName, setNewCharName] = useState('');
  const [newCharRole, setNewCharRole] = useState<'pc' | 'npc'>('npc');
  const [newCharTitle, setNewCharTitle] = useState('');
  const [newCharOwner, setNewCharOwner] = useState(agents[0]?.id || 'kp-core');
  const [busy, setBusy] = useState(false);

  const [sharedVaultDir, setSharedVaultDir] = useState('');
  const [sharedAgents, setSharedAgents] = useState<SharedAgentSummary[]>([]);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedNotice, setSharedNotice] = useState('');
  const bundleInputRef = useRef<HTMLInputElement | null>(null);

  const loadSharedVault = async () => {
    if (!onListSharedAgents) return;
    setSharedLoading(true);
    try {
      const res = await onListSharedAgents();
      setSharedVaultDir(res.vaultDir);
      setSharedAgents(res.agents);
    } catch {
      // ignore
    } finally {
      setSharedLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'players') {
      void loadSharedVault();
    }
  }, [tab]);

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-sheet" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">成员与独立模型总览（每个玩家 / 角色单独配置）</h3>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="canvas-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className="canvas-tab"
            aria-selected={tab === 'players'}
            onClick={() => setTab('players')}
          >
            玩家 / Agent 区（{agents.length}）
          </button>
          <button
            type="button"
            role="tab"
            className="canvas-tab"
            aria-selected={tab === 'puppets'}
            onClick={() => setTab('puppets')}
          >
            角色人偶区（{puppets.length}）
          </button>
        </div>

        <div className="modal-body">
          {tab === 'players' && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {agents.map((ag) => (
                  <div
                    key={ag.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '10px 12px',
                      backgroundColor: 'var(--bg-surface)',
                      borderLeft: `3px solid ${ag.accentColor}`,
                      borderRadius: 4,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                      <img className="avatar-img avatar-md" src={ag.avatarUrl} alt={ag.name} />
                      <div style={{ minWidth: 0 }}>
                        <div className="pc-stat-name">
                          {ag.name} · {ag.titleBadge}
                        </div>
                        <div className="stage-speaker-meta">
                          控「{ag.boundPuppetName}」 · 模型：{describeAgentModel(ag)}
                          {ag.kind !== 'human_pl' && ag.allowSelfEdit ? ' · 允许自改' : ''}
                          {ag.sharedRef?.sharedId ? ` · 共享引用(${ag.sharedRef.sharedId})` : ''}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-quiet"
                      onClick={() => {
                        onClose();
                        onInspectAgent(ag.id);
                      }}
                    >
                      <Settings2 size={14} />
                      独立配置
                    </button>
                  </div>
                ))}
              </div>

              <div className="inspector-section" style={{ marginTop: 6 }}>
                <h4 className="inspector-label">新增一名 AI 玩家（自动创建独立工作区目录）</h4>
                <div className="profile-fields">
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={newPlName}
                    onChange={(e) => setNewPlName(e.target.value)}
                    placeholder="玩家昵称，如：老周"
                  />
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={newPlStyle}
                    onChange={(e) => setNewPlStyle(e.target.value)}
                    placeholder="桌边风格，如：谨慎保守的规则律师"
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <select
                    className="sandbox-select"
                    value={newPlPuppetId}
                    onChange={(e) => setNewPlPuppetId(e.target.value)}
                  >
                    <option value="">暂不绑定人偶</option>
                    {puppets.map((p) => {
                      const holder = agents.find((a) => a.kind !== 'kp' && a.boundPuppetId === p.id);
                      const heldByHuman = holder?.kind === 'human_pl';
                      return (
                        <option key={p.id} value={p.id} disabled={heldByHuman}>
                          绑定人偶：{p.name}
                          {holder ? `（${heldByHuman ? '真人' : ''}${holder.name} 操控中${heldByHuman ? '' : '，将改绑'}）` : ''}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!newPlName.trim() || busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onCreateAgent({
                          name: newPlName.trim(),
                          archetype: newPlStyle.trim() || undefined,
                          boundPuppetId: newPlPuppetId || undefined,
                        });
                        setNewPlName('');
                        setNewPlStyle('');
                        setNewPlPuppetId('');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Plus size={14} />
                    添加 AI 玩家
                  </button>
                </div>
              </div>

              {(onListSharedAgents || onImportAgentBundle) && (
                <div className="inspector-section" style={{ marginTop: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <h4 className="inspector-label" style={{ margin: 0 }}>
                      <FolderOpen size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
                      本机共享 Agent 人物卡库 &amp; 导入记忆包
                    </h4>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {onImportAgentBundle && (
                        <>
                          <input
                            ref={bundleInputRef}
                            type="file"
                            accept=".json,application/json"
                            style={{ display: 'none' }}
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              setBusy(true);
                              setSharedNotice('');
                              try {
                                const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
                                await onImportAgentBundle(parsed);
                                setSharedNotice(`已成功导入人物卡包：${file.name}`);
                              } catch (err) {
                                setSharedNotice(`导入失败：${String(err)}`);
                              } finally {
                                setBusy(false);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-quiet"
                            disabled={busy}
                            onClick={() => bundleInputRef.current?.click()}
                          >
                            <Upload size={13} />
                            导入 JSON 人物卡包
                          </button>
                        </>
                      )}
                      {onListSharedAgents && (
                        <button
                          type="button"
                          className="btn-quiet"
                          disabled={sharedLoading}
                          onClick={() => void loadSharedVault()}
                        >
                          <RefreshCw size={13} />
                          {sharedLoading ? '扫描中…' : '刷新共享库'}
                        </button>
                      )}
                    </div>
                  </div>
                  {sharedVaultDir && (
                    <div className="stage-speaker-meta" style={{ marginTop: 4 }}>
                      当前共享目录：<code>{sharedVaultDir}</code>（可在「项目设置 → 存档、知识库与共享目录」更改）
                    </div>
                  )}
                  {sharedNotice && (
                    <div className="stage-speaker-meta" style={{ marginTop: 4, color: 'var(--accent)' }}>
                      {sharedNotice}
                    </div>
                  )}
                  {sharedAgents.length === 0 ? (
                    <div className="stage-speaker-meta" style={{ marginTop: 6 }}>
                      共享目录暂无人物卡。可在任意成员的「独立配置 → 个人档案」里点击「发布到共享目录」后跨团引用。
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                      {sharedAgents.map((sa) => (
                        <div
                          key={sa.sharedId}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            padding: '8px 10px',
                            backgroundColor: 'var(--bg-surface)',
                            borderLeft: `3px solid ${sa.accentColor}`,
                            borderRadius: 4,
                            flexWrap: 'wrap',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div className="pc-stat-name">
                              {sa.name} · {sa.titleBadge}{' '}
                              <span className="stage-speaker-meta">({sa.sharedId})</span>
                            </div>
                            <div className="stage-speaker-meta">
                              {sa.archetype || '共享桌友'}
                              {sa.puppetName ? ` · 含人偶「${sa.puppetName}」` : ''}
                              {sa.hasPiSession ? ` · 含持久会话(${sa.sessionFileCount ?? 1})` : ''}
                              {sa.hasStickers ? ` · 表情包 ${sa.stickerCount ?? 0} 张` : ''}
                              {` · 工作区 ${sa.workspaceFileCount} 份 · 记忆 ${sa.memoryEntryCount} 条`}
                            </div>
                          </div>
                          {onMountSharedAgent && (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className="btn-primary"
                                style={{ padding: '5px 9px', fontSize: 12 }}
                                disabled={busy}
                                onClick={async () => {
                                  setBusy(true);
                                  setSharedNotice('');
                                  try {
                                    await onMountSharedAgent(sa.sharedId, 'reference');
                                    setSharedNotice(`已通过实时共享引用挂载「${sa.name}」`);
                                  } catch (err) {
                                    setSharedNotice(`挂载失败：${String(err)}`);
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                                title="挂载为实时共享引用：与其他战役实时共享 AGENTS.md、持久 Pi 会话（.pi-sessions）与 Hindsight 记忆库"
                              >
                                <Link2 size={12} /> 共享引用挂载
                              </button>
                              <button
                                type="button"
                                className="btn-quiet"
                                style={{ padding: '5px 9px', fontSize: 12 }}
                                disabled={busy}
                                onClick={async () => {
                                  setBusy(true);
                                  setSharedNotice('');
                                  try {
                                    await onMountSharedAgent(sa.sharedId, 'copy');
                                    setSharedNotice(`已复制独立副本「${sa.name}」到本团`);
                                  } catch (err) {
                                    setSharedNotice(`复制失败：${String(err)}`);
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                                title="复制一份本团独立副本，后续改动不影响共享目录"
                              >
                                <Copy size={12} /> 复制副本
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'puppets' && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {puppets.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '10px 12px',
                      backgroundColor: 'var(--bg-surface)',
                      borderRadius: 4,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                      <img className="avatar-img avatar-md" src={p.avatarUrl} alt={p.name} />
                      <div style={{ minWidth: 0 }}>
                        <div className="pc-stat-name">
                          {p.name}（{p.roleType === 'pc' ? 'PC' : 'NPC'}）· {p.titleLine}
                        </div>
                        <div className="stage-speaker-meta">
                          归属：{p.ownerDisplayName} · 独立模型：
                          {p.llmConfig.runMode === 'acp'
                            ? `ACP · ${p.llmConfig.acpCommand?.trim() || '全局 ACP'} (${p.llmConfig.model || '默认模型'})`
                            : p.llmConfig.liveEnabled
                              ? `Live · ${p.llmConfig.model}`
                              : '离线占位'}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-quiet"
                      onClick={() => {
                        onClose();
                        onInspectPuppet(p.id);
                      }}
                    >
                      <Settings2 size={14} />
                      独立配置
                    </button>
                  </div>
                ))}
              </div>

              <div className="inspector-section" style={{ marginTop: 6 }}>
                <h4 className="inspector-label">新增角色人偶（自动生成 puppets/&lt;id&gt;.json）</h4>
                <div className="profile-fields">
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={newCharName}
                    onChange={(e) => setNewCharName(e.target.value)}
                    placeholder="角色姓名，如：保安老赵"
                  />
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={newCharTitle}
                    onChange={(e) => setNewCharTitle(e.target.value)}
                    placeholder="一句话定位，如：值守夜班大门的退休门卫"
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <select
                    className="sandbox-select"
                    value={newCharRole}
                    onChange={(e) => setNewCharRole(e.target.value as 'pc' | 'npc')}
                  >
                    <option value="npc">NPC（由 KP 调度）</option>
                    <option value="pc">PC（玩家角色）</option>
                  </select>
                  <select
                    className="sandbox-select"
                    value={newCharOwner}
                    onChange={(e) => setNewCharOwner(e.target.value)}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        归属玩家：{a.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!newCharName.trim() || busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onCreatePuppet({
                          name: newCharName.trim(),
                          roleType: newCharRole,
                          titleLine: newCharTitle.trim() || undefined,
                          ownerPlayerId: newCharOwner,
                        });
                        setNewCharName('');
                        setNewCharTitle('');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Plus size={14} />
                    添加角色人偶
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
