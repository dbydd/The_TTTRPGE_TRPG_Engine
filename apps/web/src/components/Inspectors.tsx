import React, { useEffect, useState } from 'react';
import { Save, Shirt, Sparkles, X } from 'lucide-react';
import { PROTOCOL_LABELS, normalizeModelProtocol } from '../viewmodels';
import { ModelPickerModal } from './ModelPickerModal';
import type {
  AgentContextFileItem,
  AssetItem,
  DiscoveredModel,
  LLMProtocolKnobs,
  LoreEntry,
  ModelApiProtocol,
  PuppetCard,
  PuppetLLMConfig,
  StageEntry,
  UserRole,
} from '../types/trpg';

function protocolPillLabel(api?: ModelApiProtocol): string {
  const resolved = normalizeModelProtocol(api);
  if (resolved === 'openai-responses') return 'Responses';
  if (resolved === 'anthropic-messages') return 'Anthropic';
  return 'OpenAI Chat';
}

interface ProtocolKnobsEditorProps {
  knobs: LLMProtocolKnobs;
  onChange: (patch: Partial<LLMProtocolKnobs>) => void;
}

const ProtocolKnobsEditor: React.FC<ProtocolKnobsEditorProps> = ({
  knobs,
  onChange,
}) => {
  let jsonError = '';
  if (knobs.extraBodyJson && knobs.extraBodyJson.trim()) {
    try {
      const parsed = JSON.parse(knobs.extraBodyJson.trim());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        jsonError = '必须是 JSON 对象，例如 {"min_p": 0.05}';
      }
    } catch {
      jsonError = 'JSON 格式有误，保存后将被忽略';
    }
  }

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
      <h4 className="inspector-label" style={{ marginBottom: 8 }}>
        上下文窗口、采样参数与协议特定旋钮（留空一律沿用上游模型默认配置，不预设 token 或窗口限制）
      </h4>
      <div className="profile-fields">
        <div className="field-group">
          <label className="field-label">单次输出上限 (max_tokens，留空=上游默认)</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={0}
            step={1024}
            placeholder="留空沿用上游模型默认（不传限制）"
            value={knobs.maxTokens ?? ''}
            onChange={(e) =>
              onChange({ maxTokens: e.target.value !== '' ? Number(e.target.value) : undefined })
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label">覆盖上下文历史条数（留空=不限制）</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={0}
            step={1}
            placeholder="留空不限制（由上游模型窗口托管）"
            value={knobs.contextWindowMessages ?? ''}
            onChange={(e) =>
              onChange({
                contextWindowMessages: e.target.value !== '' ? Number(e.target.value) : undefined,
              })
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label">上下文字符预算 (max_chars，留空=上游默认)</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={1000}
            step={10000}
            placeholder="留空沿用上游模型默认窗口，不裁剪"
            value={knobs.contextMaxChars ?? ''}
            onChange={(e) =>
              onChange({ contextMaxChars: e.target.value ? Number(e.target.value) : undefined })
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label">Top-P (top_p)</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={0.05}
            max={1}
            step={0.05}
            placeholder="默认不传 (如 0.9)"
            value={knobs.topP ?? ''}
            onChange={(e) => onChange({ topP: e.target.value ? Number(e.target.value) : undefined })}
          />
        </div>
        <div className="field-group">
          <label className="field-label">Presence Penalty（防复读）</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={-2}
            max={2}
            step={0.1}
            placeholder="0"
            value={knobs.presencePenalty ?? ''}
            onChange={(e) =>
              onChange({ presencePenalty: e.target.value !== '' ? Number(e.target.value) : undefined })
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label">Frequency Penalty</label>
          <input
            className="composer-textarea tabular"
            style={{ minHeight: 36 }}
            type="number"
            min={-2}
            max={2}
            step={0.1}
            placeholder="0"
            value={knobs.frequencyPenalty ?? ''}
            onChange={(e) =>
              onChange({
                frequencyPenalty: e.target.value !== '' ? Number(e.target.value) : undefined,
              })
            }
          />
        </div>
        <div className="field-group">
          <label className="field-label">思考等级 (reasoning_effort)</label>
          <select
            className="sandbox-select"
            style={{ minHeight: 36 }}
            value={knobs.reasoningEffort || 'default'}
            onChange={(e) =>
              onChange({
                reasoningEffort: e.target.value as LLMProtocolKnobs['reasoningEffort'],
              })
            }
          >
            <option value="default">默认（不透传，由模型决定）</option>
            <option value="none">none（关闭推理）</option>
            <option value="minimal">minimal（极简思考）</option>
            <option value="low">low（轻量思考）</option>
            <option value="medium">medium（均衡思考）</option>
            <option value="high">high（深度思考）</option>
          </select>
        </div>
        <div className="field-group">
          <label className="field-label">输出详略 (verbosity)</label>
          <select
            className="sandbox-select"
            style={{ minHeight: 36 }}
            value={knobs.verbosity || 'default'}
            onChange={(e) =>
              onChange({ verbosity: e.target.value as LLMProtocolKnobs['verbosity'] })
            }
          >
            <option value="default">默认（不透传）</option>
            <option value="low">low（简明精悍）</option>
            <option value="medium">medium（适中）</option>
            <option value="high">high（详尽展开）</option>
          </select>
        </div>
        <div className="field-group">
          <label className="field-label">思考模板开关 (chat_template_kwargs.enable_thinking)</label>
          <select
            className="sandbox-select"
            style={{ minHeight: 36 }}
            value={knobs.enableThinking || 'default'}
            onChange={(e) =>
              onChange({ enableThinking: e.target.value as LLMProtocolKnobs['enableThinking'] })
            }
          >
            <option value="default">默认（不传 chat_template_kwargs）</option>
            <option value="on">开启思考 (enable_thinking: true)</option>
            <option value="off">关闭思考 (enable_thinking: false)</option>
          </select>
        </div>
      </div>

      <div className="field-group" style={{ marginTop: 8 }}>
        <label className="field-label">
          自定义协议透传参数（Extra JSON Body，合并进请求体）
        </label>
        <textarea
          className="composer-textarea"
          rows={2}
          placeholder='例如：{"min_p": 0.05, "repetition_penalty": 1.08}'
          value={knobs.extraBodyJson || ''}
          onChange={(e) => onChange({ extraBodyJson: e.target.value })}
        />
        {jsonError && (
          <span className="rule-sheet-sub" style={{ color: '#f0a4a4' }}>
            {jsonError}
          </span>
        )}
      </div>
    </div>
  );
};

interface PromptInspectorModalProps {
  entry: StageEntry;
  puppet: PuppetCard | undefined;
  allLore: LoreEntry[];
  recentStage: StageEntry[];
  onClose: () => void;
}

export const PromptInspectorModal: React.FC<PromptInspectorModalProps> = ({
  entry,
  puppet,
  allLore,
  onClose,
}) => {
  const activeOutfit = puppet?.outfits.find((o) => o.id === puppet.activeOutfitId);
  const triggered = allLore.filter((l) => entry.triggeredLoreIds.includes(l.id));

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">人偶区动态 Prompt 透视 · {entry.speakerName}</h3>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="inspector-section">
            <h4 className="inspector-label">模型路由与防超游边界</h4>
            <pre className="inspector-pre">
              {`实际调用模型：${entry.modelUsed}\n组装策略：按当前镜头动态编译（不依赖静态 KV Cache 命中）\n防超游隔离：已剔除全部 OOC 桌边聊天与 L4 KP 秘密世界书`}
            </pre>
          </div>
          {puppet ? (
            <>
              <div className="inspector-section">
                <h4 className="inspector-label">当前服装外貌锚点（随换装实时同步）</h4>
                <pre className="inspector-pre">
                  {activeOutfit
                    ? `造型：${activeOutfit.name}\n描写提示：${activeOutfit.visualPromptNote}`
                    : '默认常服'}
                </pre>
              </div>
              <div className="inspector-section">
                <h4 className="inspector-label">System 表演契约与认知红线</h4>
                <pre className="inspector-pre">
                  {`表演契约：${puppet.actingContract}\n认知边界：${puppet.knowledgeScope.join('；')}`}
                </pre>
              </div>
              <div className="inspector-section">
                <h4 className="inspector-label">
                  本轮命中的世界书（{triggered.length} 条 · L1/L2/L3）
                </h4>
                <pre className="inspector-pre">
                  {triggered.length > 0
                    ? triggered.map((l) => `[${l.layer}] ${l.title}\n${l.content}`).join('\n\n')
                    : '（本轮未命中额外关键词世界书）'}
                </pre>
              </div>
              <div className="inspector-section">
                <h4 className="inspector-label">单轮临时导演指令（Ephemeral）</h4>
                <pre className="inspector-pre">
                  {entry.ephemeralDirection || '（自由回应模式：无额外私有导演指令）'}
                </pre>
              </div>
            </>
          ) : (
            <div className="inspector-section">
              <h4 className="inspector-label">KP 旁白桥接消息（role: user）</h4>
              <pre className="inspector-pre">{entry.swipes[entry.activeSwipe]}</pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface PuppetInspectorModalProps {
  puppet: PuppetCard;
  allLore: LoreEntry[];
  assets: AssetItem[];
  userRole: UserRole;
  onSwitchOutfit: (puppetId: string, outfitId: string) => Promise<void>;
  onAddOutfit: (
    puppetId: string,
    newOutfit: { name: string; description: string; avatarUrl: string; visualPromptNote: string }
  ) => Promise<void>;
  onUpdatePuppetConfig: (
    puppetId: string,
    payload: {
      description?: string;
      personality?: string;
      actingContract?: string;
      titleLine?: string;
      hp?: number;
      cognition?: number;
      condition?: string;
      inventory?: string[];
      llmConfig?: Partial<PuppetLLMConfig>;
    }
  ) => Promise<void>;
  onLoadContextFiles?: (
    puppetId: string
  ) => Promise<{ puppetId: string; puppetName: string; contextFiles: AgentContextFileItem[] }>;
  onSaveContextFile?: (
    puppetId: string,
    path: string,
    content: string
  ) => Promise<{ savedPath: string; scope: string; contextFiles: AgentContextFileItem[] }>;
  onClose: () => void;
}

export const PuppetInspectorModal: React.FC<PuppetInspectorModalProps> = ({
  puppet,
  allLore,
  assets,
  userRole,
  onSwitchOutfit,
  onAddOutfit,
  onUpdatePuppetConfig,
  onLoadContextFiles,
  onSaveContextFile,
  onClose,
}) => {
  const [tab, setTab] = useState<'wardrobe' | 'data' | 'context' | 'model'>('wardrobe');
  const [ctxFiles, setCtxFiles] = useState<AgentContextFileItem[]>([]);
  const [selectedCtxPath, setSelectedCtxPath] = useState('');
  const [ctxDraft, setCtxDraft] = useState('');
  const [ctxDirty, setCtxDirty] = useState(false);
  const [ctxLoading, setCtxLoading] = useState(false);

  useEffect(() => {
    setCtxFiles([]);
    setSelectedCtxPath('');
    setCtxDraft('');
    setCtxDirty(false);
  }, [puppet.id]);
  const [newOutfitName, setNewOutfitName] = useState('');
  const [newOutfitAssetUrl, setNewOutfitAssetUrl] = useState(
    assets.find((a) => a.category === 'outfit')?.url || puppet.avatarUrl
  );
  const [newOutfitNote, setNewOutfitNote] = useState('');

  // Editable character data fields
  const [titleLine, setTitleLine] = useState(puppet.titleLine);
  const [description, setDescription] = useState(puppet.description);
  const [personality, setPersonality] = useState(puppet.personality);
  const [actingContract, setActingContract] = useState(puppet.actingContract);
  const [hp, setHp] = useState(puppet.stateProjection.hp);
  const [cognition, setCognition] = useState(puppet.stateProjection.cognition);
  const [condition, setCondition] = useState(puppet.stateProjection.condition);
  const [inventoryText, setInventoryText] = useState(puppet.stateProjection.inventory.join('、'));

  // Per-puppet LLM config
  const [llm, setLlm] = useState<PuppetLLMConfig>(puppet.llmConfig);
  const [acpArgsDraft, setAcpArgsDraft] = useState((puppet.llmConfig.acpArgs || []).join(' '));
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');

  useEffect(() => {
    setLlm(puppet.llmConfig);
    setAcpArgsDraft((puppet.llmConfig.acpArgs || []).join(' '));
  }, [puppet.id, puppet.llmConfig]);

  const handleSelectCatalogModel = (m: DiscoveredModel) => {
    setLlm((prev) => ({
      ...prev,
      liveEnabled: true,
      api: normalizeModelProtocol(m.api),
      baseUrl: m.baseUrl,
      apiKey: m.apiKey || prev.apiKey,
      model: m.id,
    }));
    setToast(`已从模型库选定 ${m.providerName} / ${m.id}（请点击保存生效）`);
  };

  const visibleLore = allLore.filter((l) => {
    if (userRole === 'human_kp') return true;
    if (l.layer === 'L4_kp_secret') return false;
    if (l.layer === 'L3_puppet' && l.ownerPuppetId !== puppet.id) return false;
    return true;
  });

  const handleCreateOutfit = async () => {
    if (!newOutfitName.trim() || saving) return;
    setSaving(true);
    try {
      await onAddOutfit(puppet.id, {
        name: newOutfitName.trim(),
        description: newOutfitNote.trim() || '剧情中临时更换的新造型',
        avatarUrl: newOutfitAssetUrl,
        visualPromptNote: newOutfitNote.trim() || `身着${newOutfitName.trim()}`,
      });
      setNewOutfitName('');
      setNewOutfitNote('');
      setToast('新造型已写入 puppets/' + puppet.id + '.json 并穿戴生效');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
        <div className="modal-sheet" style={{ maxWidth: 800 }} onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3 className="modal-title">人偶档案、换装与独立配置 · {puppet.name}</h3>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="canvas-tabs" role="tablist">
          {(
            [
              ['wardrobe', '三视图与换装'],
              ['data', '人设与数值数据'],
              ['context', 'Context Files（纯戏内前缀）'],
              ['model', '独立模型与世界书'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="canvas-tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id);
                if (id === 'context' && onLoadContextFiles && ctxFiles.length === 0) {
                  setCtxLoading(true);
                  void onLoadContextFiles(puppet.id)
                    .then((res) => {
                      setCtxFiles(res.contextFiles);
                      const first = res.contextFiles[0];
                      if (first) {
                        setSelectedCtxPath(first.path);
                        setCtxDraft(first.content);
                        setCtxDirty(false);
                      }
                    })
                    .finally(() => setCtxLoading(false));
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="modal-body">
          {toast && <div className="stage-direction-note">{toast}</div>}

          {tab === 'wardrobe' && (
            <>
              <div className="profile-banner">
                <img className="avatar-img avatar-lg" src={puppet.avatarUrl} alt={puppet.name} />
                <div className="stage-entry-main">
                  <div className="pc-stat-name" style={{ fontSize: 'var(--text-heading)' }}>
                    {puppet.name} · {puppet.titleLine}
                  </div>
                  <div className="stage-speaker-meta">
                    绑定玩家：{puppet.ownerDisplayName} · 文件映射：puppets/{puppet.id}.json
                  </div>
                  <div className="stage-speaker-meta">
                    独立模型：
                    {puppet.llmConfig.runMode === 'acp'
                      ? `ACP · ${puppet.llmConfig.acpCommand || '全局 ACP'} (${puppet.llmConfig.model || '默认模型'})`
                      : puppet.llmConfig.model || '未选择模型'}
                  </div>
                </div>
              </div>

              {puppet.turnaroundUrl && (
                <div className="inspector-section">
                  <h4 className="inspector-label">人设三视图设定稿（Character Turnaround Sheet）</h4>
                  <img
                    className="turnaround-img"
                    src={puppet.turnaroundUrl}
                    alt={`${puppet.name} 人设三视图`}
                  />
                </div>
              )}

              <div className="inspector-section">
                <h4 className="inspector-label">剧情换装衣橱（点击切换，立即同步头像与 Prompt）</h4>
                <div className="outfit-grid">
                  {puppet.outfits.map((outfit) => {
                    const isActive = outfit.id === puppet.activeOutfitId;
                    return (
                      <button
                        key={outfit.id}
                        type="button"
                        className={`outfit-option ${isActive ? 'is-active' : ''}`}
                        onClick={async () => {
                          await onSwitchOutfit(puppet.id, outfit.id);
                          setToast(`已换装为「${outfit.name}」`);
                        }}
                      >
                        <img
                          className="avatar-img avatar-md"
                          src={outfit.avatarUrl}
                          alt={outfit.name}
                        />
                        <div className="outfit-info">
                          <span className="outfit-name">
                            {outfit.name} {isActive ? '（穿着中）' : ''}
                          </span>
                          <span className="outfit-desc">{outfit.description}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span className="field-label">从素材库新建并穿上新服装造型</span>
                  <div className="profile-fields">
                    <input
                      className="composer-textarea"
                      style={{ minHeight: 36 }}
                      value={newOutfitName}
                      onChange={(e) => setNewOutfitName(e.target.value)}
                      placeholder="新服装名称，如：透明防雨斗篷"
                    />
                    <select
                      className="sandbox-select"
                      style={{ height: 36 }}
                      value={newOutfitAssetUrl}
                      onChange={(e) => setNewOutfitAssetUrl(e.target.value)}
                    >
                      {assets.map((a) => (
                        <option key={a.id} value={a.url}>
                          素材：{a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="composer-textarea"
                      style={{ minHeight: 36 }}
                      value={newOutfitNote}
                      onChange={(e) => setNewOutfitNote(e.target.value)}
                      placeholder="给模型的服装外貌描写锚点（选填）"
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={handleCreateOutfit}
                      disabled={!newOutfitName.trim() || saving}
                    >
                      <Shirt size={14} />
                      添加并换装
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'data' && (
            <div className="inspector-section">
              <h4 className="inspector-label">
                直接编辑人偶卡与数值（持久化写入 puppets/{puppet.id}.json）
              </h4>
              <div className="profile-fields">
                <div className="field-group">
                  <label className="field-label">角色定位</label>
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={titleLine}
                    onChange={(e) => setTitleLine(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">即时体感状态</label>
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={condition}
                    onChange={(e) => setCondition(e.target.value)}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">体力（上限 {puppet.stateProjection.hpMax}）</label>
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    type="number"
                    value={hp}
                    onChange={(e) => setHp(Number(e.target.value))}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">
                    认知稳定（上限 {puppet.stateProjection.cognitionMax}）
                  </label>
                  <input
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    type="number"
                    value={cognition}
                    onChange={(e) => setCognition(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="field-group">
                <label className="field-label">随身物品（顿号或逗号分隔）</label>
                <input
                  className="composer-textarea"
                  style={{ minHeight: 36 }}
                  value={inventoryText}
                  onChange={(e) => setInventoryText(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">人物外貌与背景描述</label>
                <textarea
                  className="composer-textarea"
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">性格底色</label>
                <textarea
                  className="composer-textarea"
                  rows={2}
                  value={personality}
                  onChange={(e) => setPersonality(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label">表演契约（System 约束）</label>
                <textarea
                  className="composer-textarea"
                  rows={2}
                  value={actingContract}
                  onChange={(e) => setActingContract(e.target.value)}
                />
              </div>
              <div>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await onUpdatePuppetConfig(puppet.id, {
                        titleLine,
                        description,
                        personality,
                        actingContract,
                        hp,
                        cognition,
                        condition,
                        inventory: inventoryText
                          .split(/[、,，]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      });
                      setToast(`已保存到 puppets/${puppet.id}.json`);
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  <Save size={14} />
                  保存人偶数据到文件
                </button>
              </div>
            </div>
          )}

          {tab === 'context' && (() => {
            const activeFile =
              ctxFiles.find((f) => f.path === selectedCtxPath) || ctxFiles[0] || null;
            return (
              <div className="inspector-section" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="stage-direction-note">
                  人偶侧采用纯戏内（IC）稳定前缀文件系统：<strong>STAGE_SYSTEM.md</strong>（舞台协议）与{' '}
                  <strong>puppets/{puppet.id}/PUPPET.md</strong>（人偶角色卡）由 Pi SDK 原生常驻注入，与桌边 OOC 玩家文件物理隔离；修改保存后下一轮自动热重载。
                </div>
                {ctxLoading ? (
                  <div className="stage-speaker-meta">正在读取人偶 Context Files...</div>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {ctxFiles.map((f) => (
                        <button
                          key={f.path}
                          type="button"
                          className={activeFile?.path === f.path ? 'btn-primary' : 'btn-quiet'}
                          onClick={() => {
                            setSelectedCtxPath(f.path);
                            setCtxDraft(f.content);
                            setCtxDirty(false);
                          }}
                          title={f.path}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                    {activeFile && (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span className="stage-speaker-meta omp-mono">
                            {activeFile.path} · {activeFile.editable ? '稳定前缀（可编辑落盘）' : '只读编译预览'}
                          </span>
                          {activeFile.editable && onSaveContextFile && (
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={saving || !ctxDirty}
                              onClick={async () => {
                                setSaving(true);
                                try {
                                  const res = await onSaveContextFile(
                                    puppet.id,
                                    activeFile.path,
                                    ctxDraft
                                  );
                                  setCtxFiles(res.contextFiles);
                                  const updated = res.contextFiles.find(
                                    (x) => x.path === activeFile.path
                                  );
                                  if (updated) setCtxDraft(updated.content);
                                  setCtxDirty(false);
                                  setToast(`已落盘 ${res.savedPath}，人偶下一轮自动热重载稳定前缀`);
                                } finally {
                                  setSaving(false);
                                }
                              }}
                            >
                              <Save size={14} />
                              {saving ? '保存中...' : '保存到磁盘'}
                            </button>
                          )}
                        </div>
                        {activeFile.editable ? (
                          <textarea
                            className="composer-textarea omp-mono"
                            rows={16}
                            style={{ fontSize: 12.5, lineHeight: 1.55 }}
                            value={ctxDraft}
                            onChange={(e) => {
                              setCtxDraft(e.target.value);
                              setCtxDirty(true);
                            }}
                            spellCheck={false}
                          />
                        ) : (
                          <pre className="inspector-pre" style={{ maxHeight: 420 }}>
                            {activeFile.content}
                          </pre>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            );
          })()}

          {tab === 'model' && (
            <>
              <div className="inspector-section">
                <h4 className="inspector-label">
                  为「{puppet.name}」单独配置推理模型（互不影响其他角色）
                </h4>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                  <span className="field-label" style={{ margin: 0 }}>
                    人偶运行方式（Run Mode）
                  </span>
                  <div className="segmented" role="group" aria-label="人偶运行模式">
                    <button
                      type="button"
                      className="segmented-item"
                      aria-pressed={(llm.runMode || 'llm_api') === 'llm_api'}
                      onClick={() => setLlm({ ...llm, runMode: 'llm_api' })}
                    >
                      LLM API
                    </button>
                    <button
                      type="button"
                      className="segmented-item"
                      aria-pressed={llm.runMode === 'acp'}
                      onClick={() => setLlm({ ...llm, liveEnabled: true, runMode: 'acp' })}
                    >
                      ACP 智能体协议
                    </button>
                  </div>
                </div>

                {llm.runMode === 'acp' ? (
                  <>
                    <div className="inspector-model-card">
                      <div className="inspector-model-card-info">
                        <div className="s-provider-title-line">
                          <span className="inspector-model-card-id omp-mono">
                            {llm.model || 'ACP 智能体默认模型'}
                          </span>
                          <span className="s-proto-pill is-openai-responses">ACP</span>
                        </div>
                        <div className="stage-speaker-meta omp-mono">
                          {llm.acpCommand?.trim()
                            ? `${llm.acpCommand} ${(llm.acpArgs || []).join(' ')}`.trim()
                            : '留空继承全局人偶 / Agent ACP 启动命令'}
                        </div>
                      </div>
                    </div>

                    <div className="profile-fields" style={{ marginTop: 10 }}>
                      <div className="field-group">
                        <label className="field-label">ACP 启动命令（留空跟随全局）</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          placeholder="例如：omp（留空继承全局 ACP）"
                          value={llm.acpCommand || ''}
                          onChange={(e) => setLlm({ ...llm, acpCommand: e.target.value })}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">ACP 启动参数（空格分隔）</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          placeholder="--mode=acp"
                          value={acpArgsDraft}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setAcpArgsDraft(raw);
                            setLlm({
                              ...llm,
                              acpArgs: raw
                                .split(/[\s,]+/)
                                .map((s) => s.trim())
                                .filter(Boolean),
                            });
                          }}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">ACP 模型 ID（可选）</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          placeholder="留空则使用 ACP 智能体默认模型"
                          value={llm.model}
                          onChange={(e) => setLlm({ ...llm, model: e.target.value })}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">ACP 会话模式 ID（可选）</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          placeholder="留空使用默认 mode"
                          value={llm.acpModeId || ''}
                          onChange={(e) =>
                            setLlm({ ...llm, acpModeId: e.target.value || undefined })
                          }
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="inspector-model-card">
                      <div className="inspector-model-card-info">
                        <div className="s-provider-title-line">
                          <span className="inspector-model-card-id omp-mono">
                            {llm.model || '未选择模型'}
                          </span>
                          <span
                            className={`s-proto-pill is-${normalizeModelProtocol(llm.api)}`}
                            title={PROTOCOL_LABELS[normalizeModelProtocol(llm.api)].full}
                          >
                            {protocolPillLabel(llm.api)}
                          </span>
                        </div>
                        <div className="stage-speaker-meta omp-mono">
                          {llm.baseUrl || '未配置端点（点击右侧「选择模型」从供应商目录选取）'}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => setModelPickerOpen(true)}
                      >
                        <Sparkles size={14} />
                        选择模型
                      </button>
                    </div>

                    <div className="profile-fields" style={{ marginTop: 10 }}>
                      <div className="field-group">
                        <label className="field-label">API 协议 (Protocol)</label>
                        <select
                          className="sandbox-select"
                          style={{ minHeight: 36 }}
                          value={normalizeModelProtocol(llm.api)}
                          onChange={(e) =>
                            setLlm({ ...llm, api: e.target.value as ModelApiProtocol })
                          }
                        >
                          <option value="openai-completions">OpenAI Chat (/v1/chat/completions)</option>
                          <option value="openai-responses">OpenAI Responses (/v1/responses)</option>
                          <option value="anthropic-messages">Anthropic Messages (/v1/messages)</option>
                        </select>
                      </div>
                      <div className="field-group">
                        <label className="field-label">Base URL</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          placeholder="https://api.openai.com/v1"
                          value={llm.baseUrl}
                          onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">Model ID</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          value={llm.model}
                          onChange={(e) => setLlm({ ...llm, model: e.target.value })}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">API Key</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          type="password"
                          value={llm.apiKey}
                          onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
                        />
                      </div>
                      <div className="field-group">
                        <label className="field-label">Temperature</label>
                        <input
                          className="composer-textarea"
                          style={{ minHeight: 36 }}
                          type="number"
                          step="0.05"
                          min="0"
                          max="1.5"
                          value={llm.temperature}
                          onChange={(e) => setLlm({ ...llm, temperature: Number(e.target.value) })}
                        />
                      </div>
                    </div>
                    <ProtocolKnobsEditor
                      knobs={llm}
                      onChange={(patch) => setLlm({ ...llm, ...patch })}
                    />
                  </>
                )}
                <div style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await onUpdatePuppetConfig(puppet.id, { llmConfig: llm });
                        setToast(`已保存 ${puppet.name} 的独立模型与协议参数`);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <Save size={14} />
                    保存人偶独立模型
                  </button>
                </div>
              </div>

              <div className="inspector-section">
                <h4 className="inspector-label">四层世界书状态（L4 对 PL 严格隔离）</h4>
                <pre className="inspector-pre">
                  {visibleLore
                    .map(
                      (l) =>
                        `[${l.layer}] ${l.title} · ${l.unlocked ? '已解锁' : '未解锁迷雾'}\n关键词：${l.keys.join(', ')}\n${l.unlocked || userRole === 'human_kp' ? l.content : '（尚未在剧情中解锁）'}`
                    )
                    .join('\n\n')}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
      </div>
      <ModelPickerModal
        open={modelPickerOpen}
        title={`为「${puppet.name}」选择人偶演绎模型`}
        currentModel={llm.model}
        currentBaseUrl={llm.baseUrl}
        onSelect={handleSelectCatalogModel}
        onClose={() => setModelPickerOpen(false)}
      />
    </>
  );
};

export { SettingsModal } from './SettingsModal';
