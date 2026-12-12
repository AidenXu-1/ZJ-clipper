import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../popup/Icon';
import { ServiceLogo } from '@/components/ServiceLogo';
import { renderFilename, renderFolderName, todayCompact } from '@/utils/filename';
import { T } from '@/utils/strings';
import { loadSettings, saveSettings, newProfileId } from '@/utils/storage';
import { testRest } from '@/utils/rest';
import {
  testFeishu,
  listSpaces,
  listNodes,
  getSpaceInfo,
  getNodeInfo,
  FeishuConfig,
  FeishuSpace,
  FeishuNode,
} from '@/utils/feishu-api';
import { authorizeFeishuUser, feishuRedirectUri } from '@/utils/feishu/oauth';
import { DEFAULT_SETTINGS, SaveMethod, Settings, VaultProfile } from '@/utils/types';

/** 保存方式简称（仓库折叠头里的小标签） */
function methodLabel(m: SaveMethod): string {
  return m === 'rest' ? '本机保存' : m === 'feishu' ? '飞书知识库' : '链接保存';
}

const SECTIONS = [
  { id: 'vaults', label: '保存目标', icon: 'folder', title: '保存目标', description: '选择内容保存到哪里，设置连接方式与默认位置。' },
  { id: 'archive', label: '归档命名', icon: 'file', title: '归档与命名', description: '让每次剪藏的正文与图片，都有清楚的归档位置。' },
  { id: 'status', label: '学习状态', icon: 'check', title: '学习状态', description: '用你习惯的文字，区分待阅读和已经学过的内容。' },
  { id: 'props', label: '笔记属性', icon: 'edit', title: '笔记属性', description: '选择随正文一起保存的信息，方便日后查找。' },
  { id: 'theme', label: '外观', icon: 'sun', title: '外观', description: '选择适合你的阅读与剪藏环境。' },
] as const;

type FieldKey = keyof Settings['frontmatterFields'];

/** 从仓库档取飞书配置（picker 与测试用） */
function feishuCfg(
  p: VaultProfile,
  onUserTokenRefresh?: FeishuConfig['onUserTokenRefresh'],
): FeishuConfig {
  return {
    appId: p.feishuAppId || '',
    appSecret: p.feishuAppSecret || '',
    domain: p.feishuDomain || 'feishu.cn',
    spaceId: p.feishuSpaceId || '',
    parentToken: p.feishuParentToken || '',
    host: p.feishuHost || '',
    userAccessToken: p.feishuUserAccessToken || '',
    userRefreshToken: p.feishuUserRefreshToken || '',
    userTokenExpireAt: p.feishuUserTokenExpireAt || 0,
    onUserTokenRefresh,
  };
}

/** 飞书开放平台自建应用后台地址 */
function feishuOpenBase(p: VaultProfile): string {
  return (p.feishuDomain || 'feishu.cn') === 'larksuite.com'
    ? 'https://open.larksuite.com'
    : 'https://open.feishu.cn';
}

/** 尽量直达当前应用的「安全设置」；没填 App ID 时退回应用列表 */
function openFeishuSecuritySettings(p: VaultProfile) {
  const appId = (p.feishuAppId || '').trim();
  const base = feishuOpenBase(p);
  window.open(appId ? `${base}/app/${encodeURIComponent(appId)}/safe` : `${base}/app`, '_blank');
}

/** 尽量直达当前应用的「权限管理」；没填 App ID 时退回应用列表 */
function openFeishuPermissionSettings(p: VaultProfile) {
  const appId = (p.feishuAppId || '').trim();
  const base = feishuOpenBase(p);
  window.open(appId ? `${base}/app/${encodeURIComponent(appId)}/auth` : `${base}/app`, '_blank');
}

/** 节点选择器的当前下钻路径（面包屑），最后一项的子节点即当前列出的内容 */
interface NodeCrumb {
  token: string;
  title: string;
}

export function Options() {
  const [loadState, setLoadState] = useState<'loading'|'ready'|'error'>('loading');
  const [saveBusy, setSaveBusy] = useState(false);
  const [s, setS] = useState<Settings>(DEFAULT_SETTINGS);
  const [savedMsg, setSavedMsg] = useState('');
  const [savedOk, setSavedOk] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [testOk, setTestOk] = useState(false); // 测试连接结果文案
  const [testId, setTestId] = useState(''); // 该结果属于哪张卡片
  const [testingId, setTestingId] = useState(''); // 正在测试的卡片 id
  const [authingId, setAuthingId] = useState('');
  const [authMsg, setAuthMsg] = useState<{ id: string; msg: string; ok: boolean }>({ id: '', msg: '', ok: false });
  // 飞书 picker：按卡片 id 暂存知识库列表、当前层级节点、下钻路径、加载态/报错
  const [fzSpaces, setFzSpaces] = useState<Record<string, FeishuSpace[]>>({});
  const [fzNodes, setFzNodes] = useState<Record<string, FeishuNode[]>>({});
  const [fzPath, setFzPath] = useState<Record<string, NodeCrumb[]>>({});
  const [fzBusy, setFzBusy] = useState('');
  const [fzErr, setFzErr] = useState<{ id: string; msg: string }>({ id: '', msg: '' });
  const [fzLink, setFzLink] = useState<Record<string, string>>({}); // 粘贴的知识库/页面链接
  // 设置页分区：默认落在「保存目标」（飞书/Obsidian 配置都在这），避免一路下拉
  const [tab, setTab] = useState<'vaults' | 'archive' | 'status' | 'props' | 'theme'>('vaults');
  // 当前选中编辑的保存目标
  const [openVault, setOpenVault] = useState('');
  const targetListRef = useRef<HTMLDivElement>(null);
  const targetBodyRef = useRef<HTMLDivElement>(null);
  const newTargetRef = useRef('');
  const selectedId = s.vaultProfiles.some(p => p.id === openVault) ? openVault : s.vaultProfiles[0]?.id;

  useLayoutEffect(() => {
    if (loadState !== 'ready' || tab !== 'vaults') return;
    const list = targetListRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (list && row) {
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom + 4;
      else if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top + 4;
    }
    if (targetBodyRef.current) targetBodyRef.current.scrollTop = 0;
    if (newTargetRef.current === selectedId) {
      document.getElementById('target-name')?.focus({ preventScroll: true });
      newTargetRef.current = '';
    }
  }, [selectedId, tab, loadState]);

  useEffect(() => {
    loadSettings().then((v) => {
      setS(v);
      setLoadState('ready');
      setOpenVault(v.activeProfileId); // 默认展开当前生效的仓库
      v.vaultProfiles
        .filter((p) => p.saveMethod === 'feishu' && p.feishuUserAccessToken && p.feishuSpaceId)
        .forEach((p) => loadSpaces(p).catch(() => {}));
    }).catch(() => { setLoadState('error'); });
  }, []);

  // 应用主题到设置页本身（弹窗在 App.tsx 应用）
  useEffect(() => {
    document.documentElement.dataset.theme = s.theme;
  }, [s.theme]);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSavedMsg('');
    setS((prev) => ({ ...prev, [key]: value }));
  }

  // 仓库档为单一数据源：每张卡片直接编辑对应档
  function updateProfile(id: string, patch: Partial<VaultProfile>) {
    setSavedMsg('');
    setS((prev) => ({
      ...prev,
      vaultProfiles: prev.vaultProfiles.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  }

  function patchProfile(settings: Settings, id: string, patch: Partial<VaultProfile>): Settings {
    return {
      ...settings,
      vaultProfiles: settings.vaultProfiles.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    };
  }

  async function updateProfileAndSave(id: string, patch: Partial<VaultProfile>) {
    const nextSettings = patchProfile(s, id, patch);
    setS(nextSettings);
    await saveSettings(nextSettings);
  }

  function feishuCfgFor(p: VaultProfile): FeishuConfig {
    return feishuCfg(p, (tokens) =>
      updateProfileAndSave(p.id, {
        feishuUserAccessToken: tokens.accessToken,
        feishuUserRefreshToken: tokens.refreshToken,
        feishuUserTokenExpireAt: tokens.expireAt,
      }),
    );
  }

  function setActiveProfile(id: string) {
    setSavedMsg('');
    setS((prev) => ({ ...prev, activeProfileId: id }));
  }

  function addProfile() {
    const id = newProfileId();
    newTargetRef.current = id;
    setSavedMsg('');
    setS((prev) => {
      const np: VaultProfile = {
        id,
        vaultName: '',
        saveMethod: 'uri',
        restBaseUrl: DEFAULT_SETTINGS.restBaseUrl,
        restApiKey: '',
        defaultFolder: DEFAULT_SETTINGS.defaultFolder,
      };
      return { ...prev, vaultProfiles: [...prev.vaultProfiles, np] };
    });
    setOpenVault(id); // 新建后自动展开编辑
  }

  function removeProfile(id: string) {
    setSavedMsg('');
    setS((prev) => {
      if (prev.vaultProfiles.length <= 1) return prev;
      const remaining = prev.vaultProfiles.filter((p) => p.id !== id);
      return {
        ...prev,
        vaultProfiles: remaining,
        activeProfileId: prev.activeProfileId === id ? remaining[0].id : prev.activeProfileId,
      };
    });
  }

  async function testProfile(p: VaultProfile) {
    setTestId(p.id);
    setTestingId(p.id);
    setTestMsg('');
    setTestOk(false);
    try {
      const r = p.saveMethod === 'feishu'
        ? await testFeishu(feishuCfgFor(p))
        : await testRest({ baseUrl: p.restBaseUrl, apiKey: p.restApiKey });
      setTestMsg(r.msg);
      setTestOk(r.ok);
    } catch (error) { setTestMsg(error instanceof Error ? error.message : '连接失败，请检查设置后重试'); }
    finally { setTestingId(''); }
  }

  async function authFeishuProfile(p: VaultProfile) {
    setAuthingId(p.id);
    setAuthMsg({ id: p.id, msg: '', ok: false });
    try {
      const tokens = await authorizeFeishuUser(feishuCfgFor(p));
      await updateProfileAndSave(p.id, {
        feishuUserAccessToken: tokens.accessToken,
        feishuUserRefreshToken: tokens.refreshToken,
        feishuUserTokenExpireAt: tokens.expireAt,
      });
      setAuthMsg({ id: p.id, msg: '飞书用户授权成功 ✓', ok: true });
    } catch (e) {
      setAuthMsg({ id: p.id, msg: e instanceof Error ? e.message : String(e), ok: false });
    } finally {
      setAuthingId('');
    }
  }

  // ===== 飞书知识库 / 节点选择器 =====
  function setFzError(id: string, msg: string) {
    setFzErr({ id, msg });
  }

  // 拉取知识库列表
  async function loadSpaces(p: VaultProfile) {
    if (!p.feishuUserAccessToken) {
      setFzError(p.id, '请先完成「飞书登录授权」，再选择保存位置');
      return;
    }
    setFzBusy(p.id);
    setFzError('', '');
    try {
      const spaces = await listSpaces(feishuCfgFor(p));
      setFzSpaces((m) => ({ ...m, [p.id]: spaces }));
      if (p.feishuSpaceId) {
        setFzPath((m) => ({
          ...m,
          [p.id]: p.feishuParentToken
            ? [{ token: p.feishuParentToken, title: p.feishuParentTitle || '(已选页面)' }]
            : [],
        }));
        const nodes = await listNodes(
          { ...feishuCfgFor(p), spaceId: p.feishuSpaceId },
          p.feishuSpaceId,
          p.feishuParentToken || '',
        );
        setFzNodes((m) => ({ ...m, [p.id]: nodes }));
      }
      if (!spaces.length)
        setFzError(
          p.id,
          '列表接口没有返回知识库。优先用上面的「粘贴知识库 / 页面链接定位」；如果链接也解析失败，再检查应用是否已加入目标知识库、权限已开通并发布上线。',
        );
    } catch (e) {
      setFzError(p.id, e instanceof Error ? e.message : String(e));
    } finally {
      setFzBusy('');
    }
  }

  // 列出某层级的子节点
  async function loadNodes(p: VaultProfile, spaceId: string, parentToken: string) {
    setFzBusy(p.id);
    setFzError('', '');
    try {
      const nodes = await listNodes({ ...feishuCfgFor(p), spaceId }, spaceId, parentToken);
      setFzNodes((m) => ({ ...m, [p.id]: nodes }));
    } catch (e) {
      setFzError(p.id, e instanceof Error ? e.message : String(e));
    } finally {
      setFzBusy('');
    }
  }

  // 选定知识库：写入档，重置路径并列出目录第一层节点
  async function chooseSpace(p: VaultProfile, space: FeishuSpace) {
    await updateProfileAndSave(p.id, {
      feishuSpaceId: space.spaceId,
      feishuSpaceName: space.name,
      feishuParentToken: '',
      feishuParentTitle: '',
    });
    setFzPath((m) => ({ ...m, [p.id]: [] }));
    await loadNodes({ ...p, feishuSpaceId: space.spaceId }, space.spaceId, '');
  }

  // 下钻进入某节点（列出它的子节点）
  async function enterNode(p: VaultProfile, node: FeishuNode) {
    const path = [...(fzPath[p.id] || []), { token: node.nodeToken, title: node.title }];
    setFzPath((m) => ({ ...m, [p.id]: path }));
    await loadNodes(p, p.feishuSpaceId || '', node.nodeToken);
  }

  // 点面包屑回到某层级（idx=-1 表示目录第一层）
  async function gotoCrumb(p: VaultProfile, idx: number) {
    const path = (fzPath[p.id] || []).slice(0, idx + 1);
    setFzPath((m) => ({ ...m, [p.id]: path }));
    const parent = idx < 0 ? '' : path[idx].token;
    await loadNodes(p, p.feishuSpaceId || '', parent);
  }

  // 把某节点设为「目标位置」（新文档建在它下面）
  async function chooseTarget(p: VaultProfile, token: string, title: string) {
    await updateProfileAndSave(p.id, { feishuParentToken: token, feishuParentTitle: title });
    setSavedOk(true);
    setSavedMsg('飞书保存目录已更新 ✓');
    setTimeout(() => setSavedMsg(''), 1600);
  }

  // 直接粘贴知识库/页面链接定位（不依赖列表接口——和别的工具一样直接用 token）
  async function resolveLink(p: VaultProfile) {
    const raw = (fzLink[p.id] || '').trim();
    if (!raw) return;
    if (!p.feishuUserAccessToken) {
      setFzError(p.id, '请先完成「飞书登录授权」，再解析保存位置');
      return;
    }
    setFzBusy(p.id);
    setFzError('', '');
    try {
      const cfg = feishuCfgFor(p);
      let spaceId = '';
      let parentToken = '';
      let parentTitle = '';
      // 知识库首页/设置页链接 → 直接是 space_id；wiki 页面链接 → 是 node_token，需解析
      const mSpace = raw.match(/\/wiki\/(?:space|settings)\/([A-Za-z0-9]+)/);
      const mNode = raw.match(/\/wiki\/([A-Za-z0-9]+)/);
      if (mSpace) {
        spaceId = mSpace[1];
      } else if (mNode) {
        const n = await getNodeInfo(cfg, mNode[1]);
        spaceId = n.spaceId;
        parentToken = n.nodeToken;
        parentTitle = n.title;
      } else {
        // 裸 token：先按节点解析，失败再当作 space_id
        try {
          const n = await getNodeInfo(cfg, raw);
          spaceId = n.spaceId;
          parentToken = n.nodeToken;
          parentTitle = n.title;
        } catch {
          spaceId = raw;
        }
      }
      const info = await getSpaceInfo(cfg, spaceId);
      let host = '';
      try {
        host = new URL(raw).origin; // 记下租户站点域名，用于保存后的"打开"链接
      } catch {
        /* 不是完整链接（裸 token），host 留空走兜底 */
      }
      await updateProfileAndSave(p.id, {
        feishuSpaceId: info.spaceId,
        feishuSpaceName: info.name,
        feishuParentToken: parentToken,
        feishuParentTitle: parentTitle,
        ...(host ? { feishuHost: host } : {}),
      });
      setFzPath((m) => ({ ...m, [p.id]: parentTitle ? [{ token: parentToken, title: parentTitle }] : [] }));
      await loadNodes({ ...p, feishuSpaceId: info.spaceId }, info.spaceId, parentToken);
    } catch (e) {
      setFzError(p.id, e instanceof Error ? e.message : String(e));
    } finally {
      setFzBusy('');
    }
  }

  function toggleField(key: FieldKey) {
    setSavedMsg('');
    setS((prev) => ({
      ...prev,
      frontmatterFields: {
        ...prev.frontmatterFields,
        [key]: !prev.frontmatterFields[key],
      },
    }));
  }

  function copyText(text: string) {
    navigator.clipboard.writeText(text).catch(() => {});
  }

  function copyFeishuScopesAndOpenAuth(p: VaultProfile) {
    copyText(T.settingsFeishuScopesSearch);
    openFeishuPermissionSettings(p);
  }

  function feishuAuthStatus(p: VaultProfile): string {
    if (!p.feishuUserAccessToken) return T.settingsFeishuUnauthed;
    if ((p.feishuUserTokenExpireAt || 0) <= Date.now() + 60_000) return '授权已过期，请重新授权';
    return T.settingsFeishuAuthed;
  }

  // 自定义字段增删改
  function setCustomField(i: number, patch: Partial<{ key: string; value: string }>) {
    setSavedMsg('');
    setS((prev) => {
      const next = [...prev.customFields];
      next[i] = { ...next[i], ...patch };
      return { ...prev, customFields: next };
    });
  }
  function addCustomField() {
    setSavedMsg('');
    setS((prev) => ({ ...prev, customFields: [...prev.customFields, { key: '', value: '' }] }));
  }
  function removeCustomField(i: number) {
    setSavedMsg('');
    setS((prev) => ({ ...prev, customFields: prev.customFields.filter((_, j) => j !== i) }));
  }

  async function handleSave() {
    if (saveBusy) return;
    setSaveBusy(true);
    try { await saveSettings(s); setSavedOk(true); setSavedMsg(T.settingsSaved); }
    catch { setSavedOk(false); setSavedMsg('设置未保存成功，请重试'); }
    finally { setSaveBusy(false); }
  }

  if (loadState !== 'ready') return <div className="zc-load-state"><h1>兆基 Clipper 设置</h1><p role={loadState === 'error' ? 'alert' : 'status'}>{loadState === 'error' ? '未能读取设置，请重试。' : '正在读取设置'}</p>{loadState === 'error' && <button className="zc-btn" onClick={() => window.location.reload()}>重新读取</button>}</div>;

  const section = SECTIONS.find(item => item.id === tab)!;

  return (
    <div className="zc-opt">
      <aside className="zc-sidebar">
        <header className="zc-opt-head"><img className="zc-opt-logo" src="/logo.png" alt=""/><div><strong>兆基 Clipper</strong><span>设置</span></div></header>
        <nav className="zc-opt-nav" aria-label="设置分类">
          {SECTIONS.map(item => <button key={item.id} className={'zc-nav-item' + (tab === item.id ? ' on' : '')} aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}><Icon name={item.icon} size={17}/>{item.label}</button>)}
        </nav>
        <div className="zc-sidebar-footer">兆基 Clipper <span>4.2.1</span></div>
      </aside>
      <main className="zc-opt-main">
        <header className="zc-page-head"><div><h1>{section.title}</h1><p>{section.description}</p></div><div className="zc-save-action">{savedMsg && <span className={savedOk ? 'zc-ok' : 'zc-err'} role="status">{savedMsg}</span>}<button className="zc-btn zc-save-button" onClick={handleSave} disabled={saveBusy}>{saveBusy ? '正在保存' : '保存设置'}</button></div></header>
        <div className="zc-page-content">
          {tab === 'theme' && (
            <section className="zc-group">
              <div className="zc-group-title">界面主题</div>
              <div className="zc-theme-options">{([
                ['auto', '跟随系统', '随设备自动切换'],
                ['light', '浅色', '明亮、清晰的阅读空间'],
                ['dark', '深色', '适合夜间与暗光环境'],
              ] as const).map(([value, label, description]) => <label key={value} className={'zc-theme-choice' + (s.theme === value ? ' selected' : '')}><div className={'zc-theme-preview ' + value} aria-hidden="true"><div><i/><i/><i/><i/></div></div><span className="zc-theme-caption"><span>{label}</span><input type="radio" name="theme" value={value} checked={s.theme === value} onChange={() => update('theme', value)}/></span><small>{description}</small></label>)}</div>
            </section>
          )}

          {tab === 'archive' && (
            <div className="zc-group">
        <div className="zc-group-title">文件与图片</div>
        <p className="zc-hint">以下规则用于所有保存目标。每个目标的默认文件夹，在“保存目标”中分别设置。</p>

        <label className="zc-check zc-toggle-row">
          <input
            type="checkbox"
            checked={s.folderPerClip}
            onChange={(e) => update('folderPerClip', e.target.checked)}
          />
          {T.settingsFolderPerClip}
        </label>
        {s.folderPerClip ? (
          <>
            <label className="zc-l" htmlFor="folder-template">文件夹命名规则</label>
            <input
              className="zc-i"
              id="folder-template"
              value={s.folderNameTemplate}
              onChange={(e) => update('folderNameTemplate', e.target.value)}
            />
            <p className="zc-hint">{T.settingsFolderTplHint}</p><div className="zc-example"><span>文件夹预览</span><code>{renderFolderName(s.folderNameTemplate, { date: todayCompact(), channel: '网页', title: '一篇好内容' })}</code></div>
          </>
        ) : (
          <>
            <label className="zc-l" htmlFor="attachments-folder">图片保存文件夹</label>
            <input
              className="zc-i"
              id="attachments-folder"
              value={s.attachmentsFolder}
              onChange={(e) => update('attachmentsFolder', e.target.value)}
            />
            <p className="zc-hint">{T.settingsAttachFolderHint}</p>
          </>
        )}

        <label className="zc-l zc-mt" htmlFor="filename-template">文件命名规则</label>
        <input
          className="zc-i"
          id="filename-template"
          value={s.filenameTemplate}
          onChange={(e) => update('filenameTemplate', e.target.value)}
        />
        <p className="zc-hint">{T.settingsFilenameHint}</p><div className="zc-example"><span>文件名预览</span><code>{renderFilename(s.filenameTemplate, { title: '一篇好内容', date: todayCompact() })}.md</code></div>
            </div>
          )}

          {tab === 'status' && (
            <div className="zc-group">
        <div className="zc-group-title">状态文字</div>
        <div className="zc-two-cols">
          <div>
            <label className="zc-l" htmlFor="unreadTag">未学习显示为</label>
            <input
              className="zc-i"
              id="unreadTag"
              value={s.unreadTag}
              onChange={(e) => update('unreadTag', e.target.value)}
            />
          </div>
          <div>
            <label className="zc-l" htmlFor="learnedTag">已学习显示为</label>
            <input
              className="zc-i"
              id="learnedTag"
              value={s.learnedTag}
              onChange={(e) => update('learnedTag', e.target.value)}
            />
          </div>
        </div>
        <p className="zc-hint">剪藏时可在这两种状态间切换，文字会随笔记一起保存。</p>
            </div>
          )}

          {tab === 'props' && (
            <div className="zc-group">
        <div className="zc-group-title">随笔记保存的属性</div>
        <label className="zc-check zc-toggle-row">
          <input
            type="checkbox"
            checked={s.includeFrontmatter}
            onChange={(e) => update('includeFrontmatter', e.target.checked)}
          />
          附带笔记属性
        </label>
        {s.includeFrontmatter && (
          <>
            <div className="zc-fields">
              {/* tags 字段已交给下游 Agent 处理，clipper 不再写入，故不在此提供开关 */}
              {(Object.keys(s.frontmatterFields) as FieldKey[])
                .filter((key) => key !== 'tags')
                .map((key) => (
                <label className="zc-check" key={key}>
                  <input
                    type="checkbox"
                    checked={s.frontmatterFields[key]}
                    onChange={() => toggleField(key)}
                  />
                  {{ source: '来源链接', author: '作者', published: '发布日期', modified: '修改日期', description: '描述', clipped: '剪藏日期', tags: '标签' }[key]}
                </label>
              ))}
            </div>

            <label className="zc-l zc-mt">{T.settingsCustomFields}</label>
            {!s.customFields.length && <p className="zc-empty-fields">还没有自定义属性，可按需添加。</p>}
            {s.customFields.map((cf, i) => (
              <div className="zc-cf-row" key={i}>
                <input
                  className="zc-i zc-cf-key"
                  placeholder="属性名" aria-label="属性名"
                  value={cf.key}
                  onChange={(e) => setCustomField(i, { key: e.target.value })}
                />
                <input
                  className="zc-i zc-cf-val"
                  placeholder="固定值" aria-label="固定值"
                  value={cf.value}
                  onChange={(e) => setCustomField(i, { value: e.target.value })}
                />
                <button
                  className="zc-cf-del"
                  title="删除" aria-label={`删除第 ${i + 1} 项属性`}
                  onClick={() => removeCustomField(i)}
                >
                  ✕
                </button>
              </div>
            ))}
            <button className="zc-cf-add" onClick={addCustomField}>
              {T.cfAdd}
            </button>
            <p className="zc-hint">为每篇笔记加入固定信息，例如“类型：文章”“状态：未读”。</p>
          </>
        )}
            </div>
          )}

          {tab === 'vaults' && (
            <div className="zc-target-layout">
              <aside className="zc-target-sidebar" aria-label="保存目标">
                <div className="zc-target-sidebar-inner">
                <div className="zc-target-list-label">我的目标 <span>{s.vaultProfiles.length}</span></div>
                <div className="zc-target-list" ref={targetListRef} role="region" aria-label="知识库列表" tabIndex={0}>{s.vaultProfiles.map(p => <button key={p.id} className={'zc-target-item' + (p.id === selectedId ? ' selected' : '')} aria-pressed={p.id === selectedId} onClick={() => setOpenVault(p.id)} title={p.vaultName || p.feishuSpaceName || '未命名目标'}><span className={'zc-target-icon ' + p.saveMethod}><ServiceLogo service={p.saveMethod === 'feishu' ? 'feishu' : 'obsidian'} size={21}/></span><span className="zc-target-item-copy"><strong>{p.vaultName || p.feishuSpaceName || '未命名目标'}</strong><small>{methodLabel(p.saveMethod)}{p.id === s.activeProfileId ? ' · 默认' : ''}</small></span></button>)}</div>
                <button className="zc-add-target" onClick={addProfile}><span>＋</span>添加保存目标</button>
                </div>
              </aside>
              <section className="zc-target-editor" aria-label="目标详情">
        {s.vaultProfiles.map((p) => {
          if (p.id !== selectedId) return null;
          const pRest = p.saveMethod === 'rest';
          const pFeishu = p.saveMethod === 'feishu';
          const active = p.id === s.activeProfileId;
          return (
            <div
              className="zc-vault-card"
              key={p.id}
            >
              <div className="zc-editor-head"><h2>目标详情</h2><span className="service-brand"><ServiceLogo service={pFeishu ? 'feishu' : 'obsidian'} size={14}/>{pFeishu ? '飞书' : 'Obsidian'}</span></div>
              <div className="zc-vault-body" ref={targetBodyRef}>
              <label className="zc-l" htmlFor="target-name">{pFeishu ? '目标名称' : '仓库名称'}</label>
              <input
                className="zc-i"
                id="target-name"
                value={p.vaultName}
                placeholder={pFeishu ? '如 工作资料' : T.profileVaultPlaceholder}
                onChange={(e) => updateProfile(p.id, { vaultName: e.target.value })}
              />

              {!pFeishu && <p className="zc-hint">与 Obsidian 中显示的仓库名称一致。</p>}
              <label className="zc-l zc-mt">{T.settingsSaveMethod}</label>
              <div className="zc-method-cards">
                {([
                  ['uri', '链接保存', '简单配置'],
                  ['rest', '本机保存', '支持离线图片'],
                  ['feishu', '飞书知识库', '保存为云文档'],
                ] as const).map(([m, mt, md]) => (
                  <button
                    type="button"
                    key={m}
                    className={'zc-mcard' + (p.saveMethod === m ? ' on' : '')}
                    aria-pressed={p.saveMethod === m}
                    onClick={() =>
                      updateProfile(
                        p.id,
                        m === 'feishu'
                          ? { saveMethod: 'feishu', feishuDomain: p.feishuDomain || 'feishu.cn' }
                          : { saveMethod: m },
                      )
                    }
                  >
                    <span className="zc-mcard-radio" />
                    <span className="zc-mcard-text">
                      <span className="zc-mcard-title">{mt}</span>
                      <span className="zc-mcard-desc">{md}</span>
                    </span>
                  </button>
                ))}
              </div>
              {pRest && (
                <>
                  <p className="zc-method-note">通过 Obsidian 的 Local REST API 插件连接，可保存长文与图片。</p><label className="zc-l" htmlFor="rest-url">连接地址</label>
                  <input
                    className="zc-i"
                    id="rest-url"
                    value={p.restBaseUrl}
                    onChange={(e) => updateProfile(p.id, { restBaseUrl: e.target.value })}
                  />
                  <label className="zc-l" htmlFor="rest-key">连接密钥 <span className="zc-label-detail">API Key</span></label>
                  <input
                    className="zc-i"
                    id="rest-key"
                    type="password"
                    value={p.restApiKey}
                    onChange={(e) => updateProfile(p.id, { restApiKey: e.target.value })}
                  />
                  <div className="zc-actions">
                    <button
                      className="zc-btn zc-btn-ghost"
                      onClick={() => testProfile(p)}
                      disabled={testingId === p.id}
                    >
                      {testingId === p.id ? '正在测试' : T.settingsRestTest}
                    </button>
                    {testId === p.id && testMsg && <span className={testOk ? 'zc-ok' : 'zc-err'} role="status">{testMsg}</span>}
                  </div>
                  <p className="zc-hint">{T.settingsRestKeyHint}</p>
                </>
              )}
              {p.saveMethod === 'uri' && <p className="zc-hint">{T.settingsMethodUriHint}</p>}
              {pFeishu && (
                <>
                  <div className="zc-feishu-steps">
                    <section className="zc-feishu-step">
                      <div className="zc-step-head"><div><div className="zc-step-title">应用连接</div></div></div>
                      <div className="zc-row2">
                        <div>
                          <label className="zc-l" htmlFor="feishu-app-id">{T.settingsFeishuAppId}</label>
                          <input
                            className="zc-i"
                            id="feishu-app-id"
                            value={p.feishuAppId || ''}
                            placeholder="cli_xxxxxxxx"
                            onChange={(e) => updateProfile(p.id, { feishuAppId: e.target.value })}
                          />
                        </div>
                        <div>
                          <label className="zc-l" htmlFor="feishu-app-secret">{T.settingsFeishuAppSecret}</label>
                          <input
                            className="zc-i"
                            type="password"
                            id="feishu-app-secret"
                            value={p.feishuAppSecret || ''}
                            onChange={(e) => updateProfile(p.id, { feishuAppSecret: e.target.value })}
                          />
                        </div>
                      </div>
                      <details className="zc-advanced zc-setup-guide"><summary>首次连接？查看飞书应用配置说明</summary><div className="zc-guide-body">
                      <div className="zc-step-head">
                        <span className="zc-step-no">1</span>
                        <div>
                          <div className="zc-step-title">创建飞书应用</div>
                          <p className="zc-hint">{T.settingsFeishuGuide}</p>
                        </div>
                      </div>
                      <div className="zc-actions">
                        <button
                          className="zc-btn zc-btn-ghost"
                          onClick={() => window.open('https://open.feishu.cn/app', '_blank')}
                        >
                          {T.settingsFeishuOpenDev}
                        </button>
                        <button
                          className="zc-btn zc-btn-ghost"
                          onClick={() => copyFeishuScopesAndOpenAuth(p)}
                        >
                          {T.settingsFeishuCopyScopes}
                        </button>
                        <button
                          className="zc-btn zc-btn-ghost"
                          onClick={() => openFeishuSecuritySettings(p)}
                        >
                          {T.settingsFeishuOpenRedirectGuide}
                        </button>
                      </div>
                      <p className="zc-hint">权限清单：{T.settingsFeishuScopes}</p>
                      <p className="zc-hint">{T.settingsFeishuPermissionSearchHint}</p>
                      <label className="zc-l zc-mt">{T.settingsFeishuRedirectUri}</label>
                      <div className="zc-link-row">
                        <input className="zc-i" aria-label="OAuth 重定向 URL" value={feishuRedirectUri()} readOnly />
                        <button className="zc-btn zc-btn-ghost" onClick={() => copyText(feishuRedirectUri())}>
                          复制
                        </button>
                      </div>
                      <p className="zc-hint">{T.settingsFeishuRedirectHint}</p>
                      </div></details>
                      <details className="zc-advanced">
                        <summary>高级设置：数据中心</summary>
                        <div className="zc-seg">
                          <button
                            type="button"
                            className={'zc-seg-btn' + ((p.feishuDomain || 'feishu.cn') === 'feishu.cn' ? ' on' : '')}
                            onClick={() => updateProfile(p.id, { feishuDomain: 'feishu.cn' })}
                          >
                            飞书 feishu.cn
                          </button>
                          <button
                            type="button"
                            className={'zc-seg-btn' + (p.feishuDomain === 'larksuite.com' ? ' on' : '')}
                            onClick={() => updateProfile(p.id, { feishuDomain: 'larksuite.com' })}
                          >
                            Lark larksuite.com
                          </button>
                        </div>
                      </details>
                    </section>

                    <section className="zc-feishu-step">
                      <div className="zc-step-head">
                        <span className="zc-step-no">2</span>
                        <div>
                          <div className="zc-step-title">登录授权</div>
                          <p className="zc-hint">授权后，插件会以你本人身份读取和写入你有权限的飞书知识库。</p>
                        </div>
                      </div>
                      <div className="zc-actions">
                        <button
                          className="zc-btn"
                          onClick={() => authFeishuProfile(p)}
                          disabled={authingId === p.id}
                        >
                          {authingId === p.id ? '正在授权' : T.settingsFeishuOAuth}
                        </button>
                        <button className="zc-btn zc-btn-ghost" onClick={() => testProfile(p)} disabled={testingId === p.id}>{testingId === p.id ? '正在测试' : '测试连接'}</button>
                        {testId === p.id && testMsg && <span className={testOk ? 'zc-ok' : 'zc-err'} role="status">{testMsg}</span>}
                        <span className={!p.feishuUserAccessToken ? 'zc-muted-inline' : (p.feishuUserTokenExpireAt || 0) <= Date.now() + 60_000 ? 'zc-err' : 'zc-ok'}>
                          {feishuAuthStatus(p)}
                        </span>
                        {authMsg.id === p.id && authMsg.msg && <span className={authMsg.ok ? 'zc-ok' : 'zc-err'} role="status">{authMsg.msg}</span>}
                      </div>
                    </section>

                    <section className="zc-feishu-step">
                      <div className="zc-step-head">
                        <span className="zc-step-no">3</span>
                        <div>
                          <div className="zc-step-title">存到哪里</div>
                          <p className="zc-hint">
                            先选飞书仓库；下面会显示当前目录层级里的真实页面选项。如果列表里找不到，再用链接定位。
                          </p>
                        </div>
                      </div>
                      <div className="zc-primary-picker">
                        <div className="zc-actions zc-mt">
                          <button
                            className="zc-btn zc-btn-ghost"
                            onClick={() => loadSpaces(p)}
                            disabled={fzBusy === p.id}
                          >
                            {fzBusy === p.id ? '…' : T.settingsFeishuLoadSpaces}
                          </button>
                        </div>
                        {(fzSpaces[p.id]?.length ?? 0) > 0 && (
                          <select
                            className="zc-i"
                            aria-label="选择飞书知识库"
                            value={p.feishuSpaceId || ''}
                            onChange={(e) => {
                              const sp = fzSpaces[p.id].find((x) => x.spaceId === e.target.value);
                              if (sp) chooseSpace(p, sp);
                            }}
                          >
                            <option value="">{T.settingsFeishuPickSpace}</option>
                            {fzSpaces[p.id].map((sp) => (
                              <option key={sp.spaceId} value={sp.spaceId}>
                                {sp.name}
                              </option>
                            ))}
                          </select>
                        )}
                        {p.feishuSpaceId && (
                          <div className="zc-feishu-picker">
                            <div className="zc-feishu-crumbs">
                              <button className="zc-crumb" onClick={() => gotoCrumb(p, -1)}>
                                {T.feishuRoot}
                              </button>
                              {(fzPath[p.id] || []).map((c, idx) => (
                                <span key={c.token}>
                                  <span className="zc-crumb-sep"> / </span>
                                  <button className="zc-crumb" onClick={() => gotoCrumb(p, idx)}>
                                    {c.title}
                                  </button>
                                </span>
                              ))}
                            </div>
                            <div className="zc-feishu-current">
                              <span>
                                当前层级：
                                <b>{(fzPath[p.id] || []).at(-1)?.title || T.feishuRoot}</b>
                              </span>
                              <button
                                className="zc-btn zc-btn-ghost zc-btn-sm"
                                onClick={() => chooseTarget(
                                  p,
                                  (fzPath[p.id] || []).at(-1)?.token || '',
                                  (fzPath[p.id] || []).at(-1)?.title || '',
                                )}
                              >
                                保存到当前层级
                              </button>
                            </div>
                            <div className="zc-feishu-nodes">
                              {(fzNodes[p.id] || []).map((n) => (
                                <div className="zc-feishu-node" key={n.nodeToken}>
                                  <span className="zc-feishu-node-title">{n.title}</span>
                                  <button
                                    className="zc-btn zc-btn-ghost zc-btn-sm"
                                    onClick={() => chooseTarget(p, n.nodeToken, n.title)}
                                  >
                                    {T.feishuPickHere}
                                  </button>
                                  {n.hasChild && (
                                    <button
                                      className="zc-btn zc-btn-ghost zc-btn-sm"
                                      onClick={() => enterNode(p, n)}
                                      disabled={fzBusy === p.id}
                                    >
                                      {T.feishuEnter}
                                    </button>
                                  )}
                                </div>
                              ))}
                              {!fzNodes[p.id]?.length && (
                                <p className="zc-hint">{T.feishuNoChild}</p>
                              )}
                            </div>
                          </div>
                        )}
                      </div>

                      <details className="zc-advanced">
                        <summary>备用：用飞书链接定位保存位置</summary>
                        <label className="zc-l" htmlFor="feishu-location-link">飞书知识库或页面链接</label>
                        <p className="zc-hint">
                          粘知识库首页：新文档保存到这个仓库的目录第一层；粘知识库内某一页：新文档保存到那一页下面。
                        </p>
                        <div className="zc-link-row">
                          <input
                            className="zc-i"
                            id="feishu-location-link"
                            placeholder="https://xxx.feishu.cn/wiki/…"
                            value={fzLink[p.id] || ''}
                            onChange={(e) => setFzLink((m) => ({ ...m, [p.id]: e.target.value }))}
                          />
                          <button
                            className="zc-btn zc-btn-ghost"
                            onClick={() => resolveLink(p)}
                            disabled={fzBusy === p.id}
                          >
                            {fzBusy === p.id ? '…' : '解析为保存位置'}
                          </button>
                        </div>
                      </details>
                    </section>
                  </div>
                  {fzErr.id === p.id && fzErr.msg && <p className="zc-hint zc-err">{fzErr.msg}</p>}
                  <p className="zc-feishu-target">
                    {T.settingsFeishuTarget}
                    <b>
                      {' '}
                      {p.feishuSpaceName || '—'}
                      {' / '}
                      {p.feishuParentTitle || T.feishuRoot}
                    </b>
                  </p>
                </>
              )}
              {!pFeishu && (
                <>
                  <label className="zc-l zc-mt" htmlFor="default-folder">默认保存文件夹</label>
                  <input
                    className="zc-i"
                    id="default-folder"
                    value={p.defaultFolder}
                    placeholder="如 剪藏/"
                    onChange={(e) => updateProfile(p.id, { defaultFolder: e.target.value })}
                  />
                  <p className="zc-hint">留空时保存到仓库根目录。</p>
                </>
              )}
              <div className="zc-vault-foot">
                {!active && (
                  <button className="zc-btn zc-btn-ghost" onClick={() => setActiveProfile(p.id)}>
                    设为默认目标
                  </button>
                )}
                <button
                  className="zc-btn-danger"
                  disabled={s.vaultProfiles.length <= 1}
                  onClick={() => removeProfile(p.id)}
                >
                  删除此目标
                </button>
              </div>
              </div>
            </div>
          );
        })}
              </section>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
