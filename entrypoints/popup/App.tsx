import type { SaveJob } from '@/utils/save-jobs';
import { useEffect, useMemo, useState, useRef } from 'react';
import { countDraftCharacters, assertBackgroundSaved, fingerprintDraft, type FeedbackKind } from './feedback';
import { Icon } from './Icon';
import { ServiceLogo } from '@/components/ServiceLogo';
import { isAuthGatedHost } from '@/utils/hosts';
import { Reader } from './Reader';
import { Sheet } from './Sheet';
import { TargetDropdown } from './TargetDropdown';
import { T } from '@/utils/strings';
import { loadSettings, saveSettings, activeProfile } from '@/utils/storage';
import { composeNote } from '@/utils/frontmatter';
import { buildObsidianUri, URI_LENGTH_WARN } from '@/utils/obsidian';
import { fileExists } from '@/utils/rest';
import { isUnreferenceable } from '@/utils/images';
import { sendToTab } from '@/utils/messaging';
import {
  channelName,
  renderFilename,
  renderFolderName,
  safeName,
  today,
  todayCompact,
} from '@/utils/filename';
import {
  ClipProperties,
  ExtractedPage,
  ExtractResponse,
  Settings,
  VaultProfile,
} from '@/utils/types';

type Phase = 'loading' | 'ready' | 'error';
type SaveTarget = 'obsidian' | 'feishu';

/** Read and save against the same source tab, even after an asynchronous extraction. */
async function extractTab(tab: Pick<chrome.tabs.Tab, 'id' | 'url'> | undefined, fullCapture = false): Promise<ExtractResponse> {
  const url = tab?.url ?? '';
  if (
    !tab?.id ||
    !url ||
    /^(chrome|edge|about|view-source|chrome-extension):/.test(url) ||
    url.startsWith('https://chromewebstore.google.com')
  ) {
    return { ok: false, error: T.restrictedPage };
  }
  try {
    return await sendToTab<ExtractResponse>(tab.id, { type: 'ZHAOJI_CLIPPER_EXTRACT', fullCapture });
  } catch {
    return { ok: false, error: '无法连接到页面，请刷新页面后重试' };
  }
}

/** 拼接 仓库内路径：文件夹 + 文件名 */
function joinPath(folder: string, filename: string): string {
  const f = folder.trim().replace(/^\/+|\/+$/g, '');
  const name = safeName(filename);
  return f ? `${f}/${name}` : name;
}

/** 拼接两段文件夹路径 */
function joinFolder(a: string, b: string): string {
  const x = a.trim().replace(/^\/+|\/+$/g, '');
  const y = b.trim().replace(/^\/+|\/+$/g, '');
  return [x, y].filter(Boolean).join('/');
}

function activeObsidianProfile(s: Settings): VaultProfile | undefined {
  const active = activeProfile(s);
  if (active && active.saveMethod !== 'feishu') return active;
  return s.vaultProfiles.find((p) => p.saveMethod !== 'feishu');
}

function activeFeishuProfile(s: Settings): VaultProfile | undefined {
  const active = activeProfile(s);
  if (active?.saveMethod === 'feishu') return active;
  return s.vaultProfiles.find((p) => p.saveMethod === 'feishu');
}

export function App() {
  const [overlay, setOverlay] = useState<null | 'options' | 'properties' | 'tools'>(null);
  const [targetOpen, setTargetOpen] = useState(false);
  const [mode, setMode] = useState<'read' | 'edit'>('read');
  const [scopeDrafts, setScopeDrafts] = useState({ full: '', selection: '' });
  const [undoBody, setUndoBody] = useState<{ body: string; useSelection: boolean; scopeDrafts: { full: string; selection: string } } | null>(null);
  const [draftWarning, setDraftWarning] = useState('');
  const [sourceTabId, setSourceTabId] = useState<number>();
  const titleField = useRef<HTMLTextAreaElement>(null);
  const busyRef = useRef(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [errMsg, setErrMsg] = useState('');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<ExtractedPage | null>(null);

  // 可编辑字段
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [useSelection, setUseSelection] = useState(false);
  const [author, setAuthor] = useState('');
  const [published, setPublished] = useState('');
  const [modified, setModified] = useState('');
  const [description, setDescription] = useState('');
  const [learned, setLearned] = useState(false);
  const [folder, setFolder] = useState('');
  const [filename, setFilename] = useState('');
  const [vault, setVault] = useState('');
  const [saveImagesLocal, setSaveImagesLocal] = useState(false); // 图片处理：true=下载到本地，false=引用链接

  const [savingTarget, setSavingTarget] = useState<SaveTarget | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; kind: FeedbackKind; signature: string; fromJob?: true; operation?: 'save' } | null>(null);
  const [savedReceipt, setSavedReceipt] = useState<{ uri: string; signature: string } | null>(null);
  const [signedDraft, setSignedDraft] = useState<{ draft: string; fingerprint: string }>();
  const latestJob = useRef<SaveJob>();
  const [reloadKey, setReloadKey] = useState(0);
  const [alreadyExists, setAlreadyExists] = useState(false); // 目标已存在（#1 去重，仅 REST）
  const [fullCapturing, setFullCapturing] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);

  useEffect(() => {
    (async () => {
      const [{ response: resp, tabId }, s] = await Promise.all([
        chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => ({
          response: await extractTab(tab), tabId: tab?.id,
        })),
        loadSettings(),
      ]);
      setSettings(s);
      document.documentElement.dataset.theme = s.theme; // 应用主题（auto/light/dark）
      const obsProfile = activeProfile(s);
      setVault(obsProfile?.vaultName || s.vaultName);
      setFolder(obsProfile?.defaultFolder || s.defaultFolder);
      setSaveImagesLocal(s.saveImagesLocal);
      if (!resp.ok) {
        setErrMsg(resp.error);
        setPhase('error');
        return;
      }
      const d = resp.data;
      setSourceTabId(tabId);
      const draftKey = `clipper-draft:${tabId}:${d.url}`;
      const draft = (await chrome.storage.session.get(draftKey))[draftKey];
      setPage(draft?.page ? { ...draft.page, highlights: d.highlights } : d);
      if (draft) {
        setTitle(draft.title); setBody(draft.body); setUseSelection(draft.useSelection);
        setScopeDrafts(draft.scopeDrafts); setAuthor(draft.author); setPublished(draft.published);
        setModified(draft.modified); setDescription(draft.description); setLearned(draft.learned);
        setFilename(draft.filename); setMode(draft.mode || 'read');
        if (draft.profileId === s.activeProfileId) setFolder(draft.folder);
        setPhase('ready'); return;
      }
      setScopeDrafts({ full: d.contentMarkdown, selection: d.selectionMarkdown });
      setTitle(d.title);
      const hasSel = !!d.selectionMarkdown.trim();
      setUseSelection(hasSel);
      setBody(hasSel ? d.selectionMarkdown : d.contentMarkdown);
      setAuthor(d.author);
      setPublished(d.published);
      setModified(d.modified || '');
      setDescription(d.description || '');
      setFilename(renderFilename(s.filenameTemplate, { title: d.title, date: todayCompact() }));
      setPhase('ready');
    })().catch((e) => {
      setErrMsg(T.loadFailed + (e instanceof Error ? `：${e.message}` : ''));
      setPhase('error');
    });
  }, [reloadKey]);

  // 完整抓取：让页面自动滚动加载全文后重新提取
  async function handleFullCapture() {
    if (fullCapturing) return;
    setFullCapturing(true);
    setSavedMsg('');
    try {
      const resp = await extractTab({ id: sourceTabId, url: page?.url }, true);
      if (resp.ok) {
        const d = resp.data;
        if (d.url !== page?.url) {
          setSavedMsg('原网页地址已变化，请重新打开剪藏窗口', 'error');
          return;
        }
        setUndoBody({ body, useSelection, scopeDrafts });
        setPage(d);
        setScopeDrafts(prev => ({ ...prev, full: d.contentMarkdown, ...(useSelection ? { selection: body } : {}) }));
        setUseSelection(false);
        setBody(d.contentMarkdown);
      } else {
        setSavedMsg(resp.error, 'error');
      }
    } catch (e) {
      setSavedMsg(e instanceof Error ? e.message : '完整抓取失败，请重试', 'error');
    } finally {
      setFullCapturing(false);
    }
  }

  // 生成诊断信息并复制到剪贴板（用于排查抓取不准的页面）
  async function handleDiagnose() {
    if (diagnosing) return;
    if (!window.confirm(T.diagnosePrivacyConfirm)) return;
    setDiagnosing(true);
    setSavedMsg('');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;
      const resp = await sendToTab<{ ok: boolean; dump?: string }>(tab.id, {
        type: 'ZHAOJI_CLIPPER_DIAGNOSE',
      });
      if (resp?.ok && resp.dump) {
        await navigator.clipboard.writeText(resp.dump);
        setSavedMsg(T.diagnoseCopied);
      } else {
        setSavedMsg(T.diagnoseFailed);
      }
    } catch {
      setSavedMsg(T.diagnoseFailed);
    } finally {
      setDiagnosing(false);
    }
  }

  // 把本页高亮插入正文顶部
  function insertHighlights() {
    if (!page?.highlights.length) return;
    const md =
      '## 高亮\n\n' +
      page.highlights.map((h) => `> ${h.replace(/\s+/g, ' ').trim()}`).join('\n\n');
    setBody((prev) => `${md}\n\n${prev}`);
  }

  // 清除本页高亮
  async function clearHighlights() {
    try {
      if (!sourceTabId) throw new Error('无法连接原页面');
      const resp = await sendToTab(sourceTabId, { type: 'ZHAOJI_CLIPPER_CLEAR_HIGHLIGHTS' });
      if (resp?.ok === false) throw new Error(resp.error || '清除高亮失败');
    } catch (e) { setSavedMsg(e instanceof Error ? e.message : '清除高亮失败', 'error'); return; }
    setPage((p) => (p ? { ...p, highlights: [] } : p));
  }

  async function changeHighlightFloating(enabled: boolean) {
    if (!settings) return;
    const next = { ...settings, highlightFloatingButton: enabled };
    setSettings(next);
    try { await saveSettings(next); } catch { setSettings(settings); setSavedMsg('设置未能保存，请重试', 'error'); }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      await sendToTab(tab.id, {
        type: 'ZHAOJI_CLIPPER_SET_HIGHLIGHT_FLOATING',
        enabled,
      }).catch(() => {});
    }
  }

  // 切换选区/整页
  function toggleSource(useSel: boolean) {
    if (!page) return;
    if (useSel === useSelection) return;
    setScopeDrafts(prev => ({ ...prev, [useSelection ? 'selection' : 'full']: body }));
    setUseSelection(useSel);
    setBody(useSel ? scopeDrafts.selection : scopeDrafts.full);
  }

  // 一键切换仓库档：把所选档的配置镜像到当前生效配置，立即持久化（不用进设置/刷新）
  async function switchProfile(id: string) {
    if (!settings) return;
    const p = settings.vaultProfiles.find((x) => x.id === id);
    if (!p) return;
    const next: Settings = {
      ...settings,
      activeProfileId: id,
      saveMethod: p.saveMethod,
      vaultName: p.vaultName,
      restBaseUrl: p.restBaseUrl,
      restApiKey: p.restApiKey,
      defaultFolder: p.defaultFolder,
    };
    setSettings(next);
    setVault(p.vaultName);
    setFolder(p.defaultFolder);
    setSavedMsg('');
    try { await saveSettings(next); } catch { setSettings(settings); setVault(vault); setFolder(folder); setSavedMsg('设置未能保存，请重试', 'error'); }
  }

  // 切换图片处理方式（下载到本地 / 引用链接）。与设置页同一开关，改动同步回设置，两处保持一致
  async function changeImageMode(download: boolean) {
    setSaveImagesLocal(download);
    if (!settings) return;
    const next = { ...settings, saveImagesLocal: download };
    setSettings(next);
    try { await saveSettings(next); } catch { setSettings(settings); setSaveImagesLocal(saveImagesLocal); setSavedMsg('设置未能保存，请重试', 'error'); }
  }

  // 目标子文件夹：开启「每篇独立文件夹」时 = 基础文件夹/年月日-渠道-标题
  const clipFolder = useMemo(() => {
    if (!settings?.folderPerClip || !page) return folder;
    const channel = channelName(page.domain, page.site);
    const sub = renderFolderName(settings.folderNameTemplate, {
      date: todayCompact(),
      channel,
      title: safeName(title || page.title),
    });
    return joinFolder(folder, sub);
  }, [settings, page, folder, title]);

  // 学习状态字段值：已学习 / 未学习（独立 frontmatter 字段，不再混进 tags）
  const learningStatus = learned
    ? settings?.learnedTag || '已学习'
    : settings?.unreadTag || '未学习';

  const obsidianProfile = settings ? activeObsidianProfile(settings) : undefined;
  const feishuProfile = settings ? activeFeishuProfile(settings) : undefined;
  const obsidianMethod = obsidianProfile?.saveMethod || settings?.saveMethod;
  const currentProfile = settings ? activeProfile(settings) : undefined;
  const isFeishu = currentProfile?.saveMethod === 'feishu';

  const draftSignature = useMemo(() => JSON.stringify([
    title, body, author, published, modified, description, learned, clipFolder, filename,
    vault, saveImagesLocal, obsidianProfile?.id, obsidianProfile?.vaultName,
    obsidianProfile?.restBaseUrl, obsidianProfile?.saveMethod, settings?.activeProfileId,
    feishuProfile?.id, feishuProfile?.feishuSpaceId,
    feishuProfile?.feishuParentToken, settings?.includeFrontmatter,
    settings?.frontmatterFields, settings?.customFields, settings?.attachmentsFolder,
    settings?.folderPerClip, settings?.learnedTag, settings?.unreadTag,
  ]), [title, body, author, published, modified, description, learned, clipFolder,
    filename, vault, saveImagesLocal, obsidianProfile, feishuProfile, settings]);
  useEffect(() => {
    let active = true;
    void fingerprintDraft(draftSignature).then(fingerprint => {
      if (active) setSignedDraft({ draft: draftSignature, fingerprint });
    }).catch(() => {});
    return () => { active = false; };
  }, [draftSignature]);
  const fingerprint = signedDraft?.draft === draftSignature ? signedDraft.fingerprint : undefined;
  const savedUri = savedReceipt && savedReceipt.signature === fingerprint ? savedReceipt.uri : null;
  const currentFeedback = feedback?.signature === (feedback?.fromJob ? fingerprint : draftSignature) ? feedback : null;
  const savedMsg = currentFeedback?.text || '';
  const wordCount = useMemo(() => countDraftCharacters(body), [body]);

  function setSavedMsg(text: string, kind: FeedbackKind = 'info', operation?: 'save') {
    setFeedback(text ? { text, kind, signature: draftSignature, operation } : null);
  }

  function retryLoad() {
    setErrMsg('');
    setPhase('loading');
    setReloadKey((n) => n + 1);
  }

  const uriPreviewLength = useMemo(() => {
    if (!page || !settings) return 0;
    const props: ClipProperties = {
      title,
      source: page.url,
      author,
      published,
      modified,
      description,
      clipped: today(),
      learningStatus,
      tags: [],
      stats: page.stats,
    };
    const note = composeNote(props, body, settings);
    return buildObsidianUri({
      vault: obsidianProfile?.vaultName || vault,
      filePath: joinPath(clipFolder, filename),
      content: note,
    })
      .length;
  }, [page, settings, title, author, published, modified, description, learningStatus, body, obsidianProfile, vault, clipFolder, filename]);

  // #1 去重：REST 模式下查目标路径是否已存在（仅提示，不阻断；失败按不存在）
  useEffect(() => {
    if (
      !settings || isFeishu ||
      obsidianMethod !== 'rest' ||
      !obsidianProfile?.restApiKey.trim() ||
      !filename.trim()
    ) {
      setAlreadyExists(false);
      return;
    }
    let cancelled = false;
    const path = joinPath(clipFolder, filename);
    fileExists({ baseUrl: obsidianProfile.restBaseUrl, apiKey: obsidianProfile.restApiKey }, path).then((ex) => {
      if (!cancelled) setAlreadyExists(ex);
    });
    return () => {
      cancelled = true;
    };
  }, [settings, isFeishu, obsidianMethod, obsidianProfile, clipFolder, filename]);

  async function handleSave(target: SaveTarget) {
    if (!page || !settings || fullCapturing || savingTarget || busyRef.current) return;
    if (!title.trim() || !body.trim() || (target === 'obsidian' && !filename.trim())) { setSavedMsg('请填写标题、正文和文件名', 'error'); return; }
    setSavedReceipt(null);
    setSavedMsg('');
    const method = obsidianProfile?.saveMethod || settings.saveMethod;
    const isRest = method === 'rest';
    const obsVault = (obsidianProfile?.vaultName || vault).trim();

    if (target === 'obsidian' && !obsidianProfile) {
      setSavedMsg('请先在设置里添加一个 Obsidian 保存目标', 'error');
      return;
    }
    if (target === 'obsidian' && isRest && !obsidianProfile?.restApiKey.trim()) {
      setSavedMsg(T.needApiKey, 'error');
      return;
    }
    if (target === 'obsidian' && method === 'uri' && !obsVault) {
      setSavedMsg(T.needVault, 'error');
      return;
    }
    if (target === 'feishu' && !feishuProfile) {
      setSavedMsg('请先在设置里添加一个飞书知识库保存目标', 'error');
      return;
    }
    if (target === 'feishu' && (!feishuProfile?.feishuAppId?.trim() || !feishuProfile?.feishuAppSecret?.trim())) {
      setSavedMsg(T.feishuNeedApp, 'error');
      return;
    }
    if (target === 'feishu' && !feishuProfile?.feishuSpaceId) {
      setSavedMsg(T.feishuNeedSpace, 'error');
      return;
    }
    busyRef.current = true;
    setSavingTarget(target);
    try {
      const profile = target === 'feishu' ? feishuProfile : obsidianProfile;
      if (!profile || !sourceTabId) throw new Error('无法确定保存目标，请重新读取');
      const signature = fingerprint ?? await fingerprintDraft(draftSignature);
      const response = await chrome.runtime.sendMessage({ type: 'ZHAOJI_CLIPPER_START_JOB',
        tabId: sourceTabId, sourceUrl: page.url, signature,
        input: { page, settings, profile, body, clipFolder, filename, saveImagesLocal,
          props: { title, source: page.url, author, published, modified, description, clipped: today(), learningStatus, tags: [], stats: page.stats } },
      });
      if (!response?.ok) throw new Error(response?.error || '未收到保存结果，请重试');
      applyJob(response.job);
    } catch (error) {
      busyRef.current = false; setSavingTarget(null);
      setSavedMsg(error instanceof Error ? error.message : String(error), 'error', 'save');
    }
  }

  function applyJob(job: SaveJob) {
    const previous = latestJob.current;
    if (previous?.id === job.id && (previous.updatedAt > job.updatedAt ||
      (previous.state !== 'running' && job.state === 'running'))) return;
    latestJob.current = job;
    const running = job.state === 'running';
    busyRef.current = running;
    setSavingTarget(running ? job.target : null);
    setFeedback({ text: job.message, kind: running ? 'info' : job.result?.kind || 'error', signature: job.signature, fromJob: true, operation: 'save' });
    setSavedReceipt(job.result?.uri ? { uri: job.result.uri, signature: job.signature } : null);
  }

  useEffect(() => {
    if (!sourceTabId || !page) return;
    let active = true;
    chrome.runtime.sendMessage({ type: 'ZHAOJI_CLIPPER_GET_JOB', tabId: sourceTabId, sourceUrl: page.url }).then(response => {
      if (active && response?.job) applyJob(response.job);
    }).catch(() => {});
    const listener = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area !== 'session') return;
      const job = changes[`clipper-save:${sourceTabId}`]?.newValue as SaveJob | undefined;
      if (job?.sourceUrl === page.url) applyJob(job);
    };
    chrome.storage.onChanged.addListener(listener);
    return () => { active = false; chrome.storage.onChanged.removeListener(listener); };
  }, [sourceTabId, page?.url]);

  // #2 保存后打开该笔记：飞书是 https 网页（直接开新标签），Obsidian 走 obsidian:// 通道
  async function handleOpenNote() {
    if (!savedUri) return;
    try {
      if (/^https?:/.test(savedUri)) {
        await chrome.tabs.create({ url: savedUri });
      } else {
        const response = await chrome.runtime.sendMessage({ type: 'ZHAOJI_CLIPPER_SAVE', url: savedUri });
        assertBackgroundSaved(response);
      }
      window.close();
    } catch (e) {
      setSavedMsg(e instanceof Error ? e.message : String(e), 'error');
    }
  }

  // 学习状态切换：已学习 / 未学习（写入独立 frontmatter 字段）
  function toggleLearned(next: boolean) {
    setLearned(next);
  }

  useEffect(() => {
    if (phase !== 'ready' || !page || !sourceTabId || !settings) return;
    const key = `clipper-draft:${sourceTabId}:${page.url}`;
    const draft = { page, title, body, useSelection, scopeDrafts, author, published, modified, description, learned, folder, filename, mode, profileId: settings.activeProfileId };
    const persist = () => { void chrome.storage.session.set({ [key]: draft }).then(() => setDraftWarning('')).catch(() => setDraftWarning('草稿暂存未成功，关闭窗口前请先保存')); };
    persist();
    window.addEventListener('pagehide', persist);
    return () => window.removeEventListener('pagehide', persist);
  }, [phase, page, sourceTabId, title, body, useSelection, scopeDrafts, author, published, modified, description, learned, folder, filename, mode, settings]);

  useEffect(() => {
    const field = titleField.current;
    if (field) { field.style.height = '0px'; field.style.height = `${Math.min(field.scrollHeight, 88)}px`; }
  }, [title, phase]);

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !overlay && !targetOpen && phase === 'ready') {
        event.preventDefault(); void handleSave(isFeishu ? 'feishu' : 'obsidian');
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  });

  function openSettings() { void chrome.runtime.openOptionsPage().catch(() => setSavedMsg('设置页未能打开，请重试', 'error')); }

  const brand = <div className="clip-brand"><img src="/logo.png" alt=""/><span>兆基<span className="brand-latin">Clipper</span></span></div>;
  if (phase === 'loading') return <main className="clipper"><header className="clip-header">{brand}</header><div className="empty-state" role="status"><span className="spinner"/><p>正在读取网页和保存设置</p></div></main>;
  if (phase === 'error' || !settings || !page) return <main className="clipper"><header className="clip-header">{brand}<button className="icon-button" aria-label="设置" onClick={openSettings}><Icon name="settings"/></button></header><div className="empty-state"><Icon name="alert" size={26}/><h2>暂时无法读取这页</h2><p role="alert">{errMsg || '请刷新网页后重试'}</p><button className="primary-save" onClick={retryLoad}>重新读取</button></div></main>;
  const saving = !!savingTarget;
  const canOpen = !!savedUri && currentFeedback?.kind !== 'partial' && currentFeedback?.kind !== 'error';
  const targetName = isFeishu ? '飞书知识库' : 'Obsidian';
  const targetPath = isFeishu ? `${currentProfile?.feishuSpaceName || '未选择知识库'} / ${currentProfile?.feishuParentTitle || '知识库根目录'}` : folder || '仓库根目录';
  const gatedImages = !isFeishu && obsidianMethod === 'uri' && /!\[[^\]]*\]\(([^)\s]+)\)/g.test(body) && [...body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].some(m => isUnreferenceable(m[1]));
  return <main className="clipper" aria-label="兆基 Clipper 剪藏">
    <header className="clip-header">{brand}<div className="header-actions"><button className="icon-button" aria-label="剪藏工具" title={`剪藏工具 · ${page.highlights.length} 条高亮`} onClick={() => setOverlay('tools')}><Icon name="more"/>{page.highlights.length > 0 && <span className="tool-dot"/>}</button><button className="icon-button" aria-label="设置" title="完整设置" onClick={openSettings}><Icon name="settings" size={17}/></button></div></header>
    <TargetDropdown profiles={settings.vaultProfiles} currentId={currentProfile?.id} open={targetOpen}
      disabled={saving} onOpenChange={setTargetOpen} onSelect={id => { void switchProfile(id); }} onManage={openSettings}>
      <span className={'service-icon ' + (isFeishu ? 'feishu' : 'obsidian')}><ServiceLogo service={isFeishu ? 'feishu' : 'obsidian'} size={22}/></span><span className="dest-copy"><span className="dest-top"><span>{currentProfile?.vaultName || '设置保存目标'}</span><em>{targetName}</em></span><span className="dest-path">{targetPath}</span></span><Icon name="chevron" size={17}/>
    </TargetDropdown>
    <div className="workspace" aria-busy={fullCapturing}>
      <div className="title-block"><label className="sr-only" htmlFor="note-title">笔记标题</label><textarea ref={titleField} id="note-title" rows={1} value={title} onChange={e => setTitle(e.target.value)} spellCheck={false} disabled={saving}/><div className="source-line">{page.site === '飞书' || isAuthGatedHost(page.url) ? <ServiceLogo service="feishu" size={14}/> : <Icon name="file" size={13}/>}<a href={page.url} target="_blank" rel="noreferrer" title={page.url}>{page.site || page.domain}</a><span className="separator">·</span><span>{wordCount.toLocaleString()} 字</span><button className="property-entry" onClick={() => setOverlay('properties')}>属性 <span>{[author, published, modified, description, today(), learningStatus, page.url].filter(Boolean).length}</span><Icon name="chevron" size={12}/></button></div></div>
      <div className="content-toolbar"><div className="segmented" aria-label="正文显示方式"><button onClick={() => setMode('read')} className={mode === 'read' ? 'selected' : ''} aria-pressed={mode === 'read'}>阅读</button><button onClick={() => setMode('edit')} className={mode === 'edit' ? 'selected' : ''} aria-pressed={mode === 'edit'}>编辑</button></div><div className="content-actions"><select className="scope-button" aria-label="剪藏范围" value={useSelection ? 'selection' : 'full'} onChange={e => toggleSource(e.target.value === 'selection')} disabled={saving || fullCapturing}><option value="full">整页正文</option><option value="selection" disabled={!scopeDrafts.selection.trim()}>选中文字</option></select><button className={'capture-button' + (fullCapturing ? ' spinning' : '')} onClick={handleFullCapture} aria-label={fullCapturing ? '正在完整提取' : '完整提取'} aria-busy={fullCapturing} title="加载原网页中尚未展开的全文，完成后可撤销替换" disabled={saving || fullCapturing}><Icon name="refresh" size={14}/><span>{fullCapturing ? '正在提取' : '完整提取'}</span></button></div></div>
      {fullCapturing && <div className="inline-feedback" role="status">正在加载全文，请保持原网页打开</div>}
      {undoBody !== null && !fullCapturing && <div className="inline-feedback">全文已更新<button onClick={() => { setBody(undoBody.body); setUseSelection(undoBody.useSelection); setScopeDrafts(undoBody.scopeDrafts); setUndoBody(null); }}>撤销此次替换</button></div>}
      {mode === 'read' ? (body.trim() ? <Reader body={body} page={page} title={title}/> : <div className="empty-reader">没有读到正文。可以试试完整提取，或切换到编辑粘贴内容。</div>) : <div className="editor-wrap"><label className="sr-only" htmlFor="note-content">编辑正文</label><textarea id="note-content" className="body-editor" value={body} onChange={e => setBody(e.target.value)} spellCheck={false} disabled={saving}/><div className="editor-tip">支持 Markdown · 仅修改本次剪藏</div></div>}
    </div>
    <footer className="clip-footer">
      {draftWarning && <div className="save-warning" role="status">{draftWarning}</div>}
      {alreadyExists && !saving && !savedUri && <div className="save-warning" role="status"><Icon name="alert" size={13}/>已有同名笔记，保存将覆盖正文</div>}
      {!isFeishu && obsidianMethod === 'uri' && uriPreviewLength > URI_LENGTH_WARN && <div className="save-warning">正文较长，链接传递可能不完整，建议在设置中改用本机保存。</div>}
      {gatedImages && <div className="save-warning">包含需登录的图片，链接方式无法下载，可改用本机保存。</div>}
      {savedMsg && <div className={'feedback ' + (currentFeedback?.kind || 'info')} role={currentFeedback?.kind === 'error' ? 'alert' : 'status'}><Icon name={currentFeedback?.kind === 'success' ? 'check' : currentFeedback?.kind === 'error' || currentFeedback?.kind === 'partial' ? 'alert' : 'info'} size={15}/><span>{savedMsg}</span>{canOpen && <button aria-label="关闭剪藏窗口" onClick={() => window.close()}>关闭</button>}</div>}
      {!saving && !canOpen && <div className="save-summary"><span>{isFeishu ? <ServiceLogo service="feishu" size={14}/> : <Icon name="image" size={14}/>}{isFeishu ? '存为飞书文档' : obsidianMethod === 'uri' ? '链接方式 · 图片保留原链接' : saveImagesLocal ? '图片存到本地' : '图片保留原链接'}</span><button onClick={() => setOverlay('options')}>剪藏选项<Icon name="chevron" size={12}/></button></div>}
      <button className={'primary-save ' + (canOpen ? 'saved-button' : '')} onClick={() => canOpen ? handleOpenNote() : handleSave(isFeishu ? 'feishu' : 'obsidian')} disabled={saving || fullCapturing || !title.trim() || !body.trim() || (!isFeishu && !filename.trim())}>
        <span>{saving ? <><span className="spinner"/>{savingTarget === 'feishu' ? '正在保存到飞书' : '正在保存'}</> : canOpen ? <>在 {targetName} 中打开<Icon name="external" size={15}/></> : currentFeedback?.kind === 'error' && currentFeedback.operation === 'save' ? '重新保存' : currentFeedback?.kind === 'partial' ? '重新保存并补齐图片' : <>保存到 {targetName}</>}</span>{!saving && !canOpen && <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} ↵</kbd>}
      </button>
      {canOpen && <button className="continue-editing" onClick={() => { setSavedReceipt(null); setFeedback(null); setMode('edit'); }}>继续编辑这篇内容</button>}
    </footer>
    {overlay && <Sheet title={{ options: '剪藏选项', properties: '笔记属性', tools: '剪藏工具' }[overlay]} onClose={() => setOverlay(null)}>
      {overlay === 'properties' && <fieldset className="sheet-content" disabled={saving}>
        <div className="property-row"><label htmlFor="prop-author">作者</label><input id="prop-author" value={author} onChange={e => setAuthor(e.target.value)} placeholder="未填写"/></div>
        <div className="property-row"><label htmlFor="prop-published">发布日期</label><input id="prop-published" value={published} onChange={e => setPublished(e.target.value)} placeholder="YYYY-MM-DD"/></div>
        <div className="property-row"><label htmlFor="prop-modified">修改日期</label><input id="prop-modified" value={modified} onChange={e => setModified(e.target.value)} placeholder="YYYY-MM-DD"/></div>
        <div className="property-row"><label htmlFor="prop-clipped">创建日期</label><input id="prop-clipped" value={today()} readOnly/></div>
        <div className="property-row description-row"><label htmlFor="prop-description">描述</label><textarea id="prop-description" value={description} onChange={e => setDescription(e.target.value)} placeholder="内容摘要，可修改" rows={3}/></div>
        <div className="property-row"><label htmlFor="prop-learned">学习状态</label><button id="prop-learned" className={'learned-toggle ' + (learned ? 'learned' : '')} title={learningStatus} onClick={() => toggleLearned(!learned)} aria-pressed={learned}>{learned && <Icon name="check" size={13}/>} <span>{learningStatus}</span></button></div>
        <div className="source-detail"><label htmlFor="prop-source">来源</label><textarea id="prop-source" readOnly value={page.url} rows={2}/><div><button onClick={() => navigator.clipboard.writeText(page.url).then(() => setSavedMsg('来源链接已复制')).catch(() => setSavedMsg('未能复制，可选中来源链接手动复制', 'error'))}>复制链接</button><a href={page.url} target="_blank" rel="noreferrer">查看原网页 <Icon name="external" size={12}/></a></div></div>
        <p className="field-note">属性按完整设置中的字段开关随正文保存。</p><button className="sheet-done" onClick={() => setOverlay(null)}>完成</button>
      </fieldset>}
      {overlay === 'options' && <fieldset className="sheet-content" disabled={saving}>
        {!isFeishu && <><div className="option-group"><label className="field-label" htmlFor="save-folder">本次保存文件夹</label><input className="text-field" id="save-folder" value={folder} onChange={e => setFolder(e.target.value)}/><p className="field-note">只调整本篇；默认位置可在设置中修改。</p></div><div className="option-group"><label className="field-label" htmlFor="filename">文件名</label><div className="filename-field"><input id="filename" value={filename} onChange={e => setFilename(e.target.value)}/><span>.md</span></div><p className="field-note">默认由标题生成，可单独修改。</p></div><div className="option-group"><span className="field-label">图片</span><div className="radio-stack"><label><input type="radio" name="images" checked={saveImagesLocal && obsidianMethod === 'rest'} disabled={obsidianMethod !== 'rest'} onChange={() => void changeImageMode(true)}/><span><strong>存到本地</strong><small>{obsidianMethod === 'rest' ? '保存后可离线查看' : '需要在设置中启用本机保存'}</small></span></label><label><input type="radio" name="images" checked={!saveImagesLocal || obsidianMethod !== 'rest'} onChange={() => void changeImageMode(false)}/><span><strong>保留原链接</strong><small>需登录的图片在本机保存时仍会下载</small></span></label></div></div></>}
        <div className="location-detail"><Icon name="folder" size={17}/><div><b>{isFeishu ? '飞书保存位置' : '完整保存位置'}</b><p>{currentProfile?.vaultName || '未命名目标'} / {isFeishu ? targetPath : `${joinPath(clipFolder, filename)}.md`}</p></div></div>
        {isFeishu && <div className="context-note"><Icon name="info" size={16}/><p>正文将导入为飞书文档。公开图片由飞书解析，需要登录的图片可能无法导入。</p></div>}
        <button className="manage-targets" onClick={openSettings}><Icon name="settings" size={15}/>归档、图片与目标的完整设置</button><button className="sheet-done" onClick={() => setOverlay(null)}>完成</button>
      </fieldset>}
      {overlay === 'tools' && <div className="sheet-content tools-content">
        <div className="tool-row"><Icon name="highlight"/><span><b>划词高亮</b><small>快捷键 ⌘ / Ctrl + Shift + Y</small></span><label className="toggle"><input type="checkbox" checked={settings.highlightFloatingButton} onChange={e => void changeHighlightFloating(e.target.checked)} aria-label="划词浮动按钮"/><span/></label></div>
        <div className="highlight-actions"><p>本页已有 <b>{page.highlights.length}</b> 条高亮</p><button disabled={!page.highlights.length || saving} onClick={() => { insertHighlights(); setOverlay(null); setMode('read'); }}>插入正文</button><button disabled={!page.highlights.length || saving} onClick={() => void clearHighlights()}>清除本页高亮</button></div>
        <button className="tool-row" disabled={diagnosing} onClick={() => { setOverlay(null); void handleDiagnose(); }}><Icon name="info"/><span><b>{diagnosing ? '正在生成诊断信息' : '抓取有问题？生成诊断信息'}</b><small>确认后复制页面结构，便于查找原因</small></span></button><button className="sheet-done" onClick={() => setOverlay(null)}>完成</button>
      </div>}
    </Sheet>}
  </main>;
}
