import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, Upload, X } from 'lucide-react';
import type {
  AssetCategory,
  AssetItem,
  ExportFormat,
  PiAgentProfile,
  PuppetCard,
} from '../types/trpg';
import { useManagementViewModel, useWorkspaceViewModel } from '../viewmodels';

interface AssetLibraryModalProps {
  assets: AssetItem[];
  puppets: PuppetCard[];
  agents: PiAgentProfile[];
  onUploadAsset: (params: {
    file: File;
    name: string;
    category: AssetCategory;
    description?: string;
    tags?: string;
  }) => Promise<void>;
  onImportSillyTavernCard: (file: File) => Promise<void>;
  onImportWorldInfo: (
    json: Record<string, unknown>,
    layer: 'L1_public' | 'L2_discovered' | 'L4_kp_secret'
  ) => Promise<void>;
  onBindAssetToPuppet: (
    puppetId: string,
    mode: 'avatar' | 'turnaround' | 'outfit',
    asset: AssetItem
  ) => Promise<void>;
  onBindAssetToPlayer: (agentId: string, asset: AssetItem) => Promise<void>;
  onClose: () => void;
}

const CATEGORY_LABELS: Record<'all' | AssetCategory, string> = {
  all: '全部素材',
  puppet_avatar: '角色肖像',
  turnaround: '人设三视图',
  outfit: '剧情服装',
  player_avatar: '玩家头像',
  quest_art: '任务卡配图',
  scene_bg: '场景背景',
};

export const AssetLibraryModal: React.FC<AssetLibraryModalProps> = ({
  assets,
  puppets,
  agents,
  onUploadAsset,
  onImportSillyTavernCard,
  onImportWorldInfo,
  onBindAssetToPuppet,
  onBindAssetToPlayer,
  onClose,
}) => {
  const workspaceVM = useWorkspaceViewModel();
  const [filter, setFilter] = useState<'all' | AssetCategory>('all');
  const [uploadName, setUploadName] = useState('');
  const [uploadCategory, setUploadCategory] = useState<AssetCategory>('outfit');
  const [uploadDesc, setUploadDesc] = useState('');
  const [busyMsg, setBusyMsg] = useState('');
  const [bindTargetId, setBindTargetId] = useState<string>(puppets[0]?.id || '');

  const filtered = filter === 'all' ? assets : assets.filter((a) => a.category === filter);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyMsg('正在上传素材至本地素材库...');
    try {
      await onUploadAsset({
        file,
        name: uploadName.trim() || file.name.replace(/\.[^.]+$/, ''),
        category: uploadCategory,
        description: uploadDesc.trim() || undefined,
      });
      setUploadName('');
      setUploadDesc('');
      setBusyMsg('素材上传成功并已入库！');
    } catch (err) {
      setBusyMsg(`上传失败：${String(err)}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleCardImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyMsg('正在解析 SillyTavern V2/V3 角色卡...');
    try {
      await onImportSillyTavernCard(file);
      setBusyMsg('SillyTavern 角色卡导入成功，已加入在场人偶池！');
    } catch (err) {
      setBusyMsg(`解析失败：${String(err)}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleWorldInfoImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyMsg('正在导入 SillyTavern 世界书 JSON...');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      await onImportWorldInfo(parsed, 'L1_public');
      setBusyMsg('世界书导入成功，已并入 L1 公共常识书！');
    } catch (err) {
      setBusyMsg(`导入失败：${String(err)}`);
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-sheet" style={{ maxWidth: 860 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">全局素材库与酒馆资产导入</h3>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Upload & SillyTavern import bar */}
          <div className="inspector-section">
            <h4 className="inspector-label">上传新图片素材 / 导入 SillyTavern 资产</h4>
            <div className="profile-fields">
              <div className="field-group">
                <label className="field-label" htmlFor="asset-name-input">
                  素材名称
                </label>
                <input
                  id="asset-name-input"
                  className="composer-textarea"
                  style={{ minHeight: 36 }}
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="例如：调查员 · 夜行装束"
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="asset-cat-select">
                  素材分类
                </label>
                <select
                  id="asset-cat-select"
                  className="sandbox-select"
                  style={{ height: 36 }}
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value as AssetCategory)}
                >
                  <option value="outfit">剧情服装差分</option>
                  <option value="turnaround">人设三视图</option>
                  <option value="puppet_avatar">角色肖像头像</option>
                  <option value="player_avatar">玩家个人头像</option>
                  <option value="quest_art">任务卡 / 线索配图</option>
                  <option value="scene_bg">场景背景图</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
              <label className="btn-primary" style={{ cursor: 'pointer' }}>
                <Upload size={14} />
                上传本地图片到素材库
                <input type="file" accept="image/*" hidden onChange={handleFileUpload} />
              </label>

              <label className="btn-quiet" style={{ cursor: 'pointer' }}>
                导入酒馆 PNG/JSON 角色卡
                <input type="file" accept=".png,.json" hidden onChange={handleCardImport} />
              </label>

              <label className="btn-quiet" style={{ cursor: 'pointer' }}>
                导入酒馆世界书 JSON
                <input type="file" accept=".json" hidden onChange={handleWorldInfoImport} />
              </label>
            </div>

            {busyMsg && <div className="stage-speaker-meta">{busyMsg}</div>}
          </div>

          {/* Filter & quick bind target */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div className="segmented" role="tablist">
              {(['all', 'puppet_avatar', 'turnaround', 'outfit', 'scene_bg'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    className="segmented-item"
                    aria-selected={filter === cat}
                    onClick={() => setFilter(cat)}
                  >
                    {CATEGORY_LABELS[cat]}
                  </button>
                )
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="field-label">快捷绑定对象</span>
              <select
                className="sandbox-select"
                value={bindTargetId}
                onChange={(e) => setBindTargetId(e.target.value)}
              >
                {puppets.map((p) => (
                  <option key={p.id} value={p.id}>
                    人偶：{p.name}
                  </option>
                ))}
                {agents.map((a) => (
                  <option key={a.id} value={`agent:${a.id}`}>
                    玩家：{a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Asset Grid */}
          <div className="asset-grid">
            {filtered.map((asset) => {
              const isAgentBind = bindTargetId.startsWith('agent:');
              return (
                <div key={asset.id} className="asset-tile">
                  <img className="asset-thumb" src={asset.url} alt={asset.name} />
                  <div className="asset-name">{asset.name}</div>
                  <div className="asset-meta">
                    {CATEGORY_LABELS[asset.category]} {asset.description ? `· ${asset.description}` : ''}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {isAgentBind ? (
                      <button
                        type="button"
                        className="btn-text bridge-link"
                        onClick={async () => {
                          await onBindAssetToPlayer(bindTargetId.replace('agent:', ''), asset);
                          setBusyMsg(`已设为玩家头像：${asset.name}`);
                        }}
                      >
                        设为玩家头像
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn-text bridge-link"
                          onClick={async () => {
                            await onBindAssetToPuppet(bindTargetId, 'outfit', asset);
                            setBusyMsg(`已作为新换装造型加入并穿上：${asset.name}`);
                          }}
                        >
                          设为换装
                        </button>
                        <button
                          type="button"
                          className="btn-text"
                          onClick={async () => {
                            await onBindAssetToPuppet(bindTargetId, 'turnaround', asset);
                            setBusyMsg(`已绑定为角色三视图：${asset.name}`);
                          }}
                        >
                          设为三视图
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn-text"
                      onClick={async () => {
                        await workspaceVM.updateSceneBackdrop({
                          assetId: asset.id,
                          label: asset.name,
                        });
                        setBusyMsg(`已设为工作台背景：${asset.name}`);
                      }}
                    >
                      设为背景
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

interface ExportStudioModalProps {
  userRole: import('../types/trpg').UserRole;
  onClose: () => void;
}

export const ExportStudioModal: React.FC<ExportStudioModalProps> = ({ userRole, onClose }) => {
  const managementVM = useManagementViewModel();
  const [format, setFormat] = useState<ExportFormat>('novel');
  const [preview, setPreview] = useState<{ filename: string; content: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    managementVM.getExportPreview(format).then((res) => {
      if (active) setPreview(res);
    });
    return () => {
      active = false;
    };
  }, [format, userRole, managementVM]);

  const handleCopy = async () => {
    if (!preview) return;
    await navigator.clipboard.writeText(preview.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    window.location.href = `/api/export?format=${encodeURIComponent(format)}&role=${encodeURIComponent(userRole)}&download=1`;
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-sheet" style={{ maxWidth: 800 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">跑团记录导出 · 小说与短剧创作工坊</h3>
          <button type="button" className="btn-text" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div className="segmented" role="tablist">
              {(
                [
                  ['novel', '纯小说版'],
                  ['screenplay', '短剧分场剧本'],
                  ['full_md', '双区全量战报'],
                  ['json', '完整 JSON'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className="segmented-item accent-active"
                  aria-selected={format === id}
                  onClick={() => setFormat(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-quiet" onClick={handleCopy} disabled={!preview}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? '已复制' : '复制全文'}
              </button>
              <button type="button" className="btn-primary" onClick={handleDownload}>
                <Download size={14} />
                下载 {preview?.filename || '文件'}
              </button>
            </div>
          </div>

          <p className="rule-sheet-sub" style={{ margin: 0 }}>
            {format === 'novel'
              ? '自动剥离全部桌边讨论、骰点与工具轨迹，仅按场次整理人偶区纯文学叙事，可直接用于连载小说初稿。'
              : format === 'screenplay'
                ? '自动附带人物与服装造型表、主支线任务梗概、分场标题与导演调度提示，适合短剧、漫剧或有声剧二次创作。'
                : format === 'full_md'
                  ? '完整保留 IC 演出与 OOC 桌边吐槽、权威骰点与 Pi 工具调用记录，适合跑团复盘与 Replay 视频脚本。'
                  : '完整 SQLite 快照 JSON，包含所有角色卡、世界书、服装与素材索引，支持归档迁移。'}
          </p>

          <pre className="export-preview">{preview ? preview.content : '正在生成导出预览...'}</pre>
        </div>
      </div>
    </div>
  );
};
