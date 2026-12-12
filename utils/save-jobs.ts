import { runClipSave, type ClipSaveInput, type ClipSaveResult } from './clip-save';
import type { VaultProfile } from './types';

export interface SaveJob {
  id: string; tabId: number; sourceUrl: string; signature: string;
  target: 'obsidian' | 'feishu'; state: 'running' | 'finished' | 'error';
  message: string; result?: ClipSaveResult; updatedAt: number;
}

export function installSaveJobs(openUri: (uri: string) => Promise<void>) {
  const running = new Map<number, { job: SaveJob; profileId: string; method: VaultProfile['saveMethod']; closed: boolean; started: Promise<void> }>();
  const clearTab = async (tabId: number) => {
    const keys = Object.keys(await chrome.storage.session.get(null))
      .filter(key => key.startsWith(`clipper-draft:${tabId}:`) || key === `clipper-save:${tabId}`);
    if (keys.length) await chrome.storage.session.remove(keys);
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (!['ZHAOJI_CLIPPER_START_JOB', 'ZHAOJI_CLIPPER_GET_JOB'].includes(message?.type)) return;
    // Content scripts and websites cannot launch writes. Only this extension's own UI can.
    if (sender.id !== chrome.runtime.id || sender.tab || !sender.url?.startsWith(chrome.runtime.getURL(''))) {
      reply({ ok: false, error: '无法确认保存请求来源' }); return;
    }
    void (async () => {
      const tabId = Number(message.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) throw new Error('无法确定原网页');
      const key = `clipper-save:${tabId}`;
      if (message.type === 'ZHAOJI_CLIPPER_GET_JOB') {
        const saved = running.get(tabId)?.job ?? (await chrome.storage.session.get(key))[key] as SaveJob | undefined;
        const active = running.get(tabId);
        let job = active?.job ?? saved;
        if (job?.sourceUrl !== message.sourceUrl) job = undefined;
        if (job?.state === 'running' && !active) {
          job = { ...job, state: 'error', message: '浏览器中断了上次保存。请先检查目标是否已生成笔记，再决定是否重试。', updatedAt: Date.now() };
        }
        reply({ ok: true, job }); return;
      }
      const input = message.input as ClipSaveInput;
      if (!input?.profile || input.page?.url !== message.sourceUrl || typeof message.signature !== 'string') throw new Error('保存内容不完整，请重新读取');
      const existing = running.get(tabId);
      if (existing) {
        const sameRequest = existing.job.sourceUrl === message.sourceUrl && existing.job.signature === message.signature &&
          existing.profileId === input.profile.id && existing.method === input.profile.saveMethod;
        if (sameRequest) {
          await existing.started;
          reply({ ok: true, job: existing.job });
        }
        else reply({ ok: false, error: '这个标签页还有一项保存正在进行，请稍后重试' });
        return;
      }
      const job: SaveJob = {
        id: crypto.randomUUID(), tabId, sourceUrl: message.sourceUrl, signature: message.signature,
        target: input.profile.saveMethod === 'feishu' ? 'feishu' : 'obsidian',
        state: 'running', message: '正在整理正文与图片…', updatedAt: Date.now(),
      };
      const started = chrome.storage.session.set({ [key]: job });
      const active = { job, profileId: input.profile.id, method: input.profile.saveMethod, closed: false, started };
      running.set(tabId, active);
      let keepAlive: ReturnType<typeof setInterval> | undefined;
      const update = async (patch: Partial<SaveJob>) => {
        Object.assign(job, patch, { updatedAt: Date.now() });
        if (!active.closed) await chrome.storage.session.set({ [key]: { ...job } });
      };
      try {
        await started;
        reply({ ok: true, job });
        // A popup may close as soon as the user clicks elsewhere. Run independently of it.
        keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
        let result: ClipSaveResult;
        try {
          result = await runClipSave(input, msg => { void update({ message: msg }).catch(() => {}); }, openUri);
        } catch (error) {
          await update({ state: 'error', message: error instanceof Error ? error.message : String(error) });
          return;
        }
        await update({ state: 'finished', message: result.text, result });
      } finally {
        clearInterval(keepAlive);
        running.delete(tabId);
        if (active.closed) await clearTab(tabId).catch(() => {});
      }
    })().catch(error => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    return true;
  });
  chrome.tabs.onRemoved.addListener(tabId => {
    const active = running.get(tabId);
    if (active) active.closed = true;
    else void clearTab(tabId).catch(() => {});
  });
}
