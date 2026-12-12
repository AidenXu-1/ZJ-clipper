import { fetchImage } from './image-fetch';
import { composeNote } from './frontmatter';
import { buildObsidianUri, buildOpenUri } from './obsidian';
import { saveViaRest } from './rest';
import { saveToFeishu } from './feishu-api';
import { processNoteImages, isUnreferenceable, inlineImageRowsToHtml } from './images';
import { feishuTableImages } from './feishu-table-images';
import { loadSettings, saveSettings } from './storage';
import { safeName } from './filename';
import { restSaveFeedback, type FeedbackKind } from '../entrypoints/popup/feedback';
import { T } from './strings';
import type { ClipProperties, ExtractedPage, Settings, VaultProfile } from './types';
export interface ClipSaveInput {
  page: ExtractedPage; settings: Settings; profile: VaultProfile; props: ClipProperties;
  body: string; clipFolder: string; filename: string; saveImagesLocal: boolean;
}
export interface ClipSaveResult { uri: string; text: string; kind: FeedbackKind }
function buildFeishuMarkdown(props: ClipProperties, body: string): string {
  const meta: string[] = [];
  if (props.source) meta.push(`来源：${props.source}`);
  const line2: string[] = [];
  if (props.author) line2.push(`作者：${props.author}`);
  if (props.published) line2.push(`发布：${props.published}`);
  if (props.modified) line2.push(`修改：${props.modified}`);
  if (props.clipped) line2.push(`剪藏：${props.clipped}`);
  if (props.learningStatus) line2.push(`学习状态：${props.learningStatus}`);
  if (line2.length) meta.push(line2.join('　'));
  if (props.description) meta.push(props.description.replace(/\s+/g, ' ').trim());
  const head = meta.map((l) => `> ${l}`).join('\n');
  return head ? `${head}\n\n${body}\n` : `${body}\n`;
}


export async function runClipSave(input: ClipSaveInput, progress: (message: string) => void, openUri: (uri: string) => Promise<void>): Promise<ClipSaveResult> {
  const { page, settings, profile, props, body, clipFolder, filename, saveImagesLocal } = input;
  if (!props.title.trim() || !body.trim()) throw new Error('请填写标题和正文');
  if (profile.saveMethod === 'feishu') {
    const cfg = {
      appId: profile.feishuAppId || '', appSecret: profile.feishuAppSecret || '',
      domain: profile.feishuDomain || 'feishu.cn', spaceId: profile.feishuSpaceId || '',
      parentToken: profile.feishuParentToken || '', host: profile.feishuHost || '',
      userAccessToken: profile.feishuUserAccessToken || '', userRefreshToken: profile.feishuUserRefreshToken || '',
      userTokenExpireAt: profile.feishuUserTokenExpireAt || 0,
      onUserTokenRefresh: async (tokens: { accessToken: string; refreshToken: string; expireAt: number }) => {
        const latest = await loadSettings();
        await saveSettings({ ...latest, vaultProfiles: latest.vaultProfiles.map(p => p.id !== profile.id ? p : {
          ...p, feishuUserAccessToken: tokens.accessToken, feishuUserRefreshToken: tokens.refreshToken, feishuUserTokenExpireAt: tokens.expireAt,
        }) });
      },
    };
    const result = await saveToFeishu(cfg, props.title, buildFeishuMarkdown(props, body), [], progress);
    const tail = result.imagesTotal ? ' ' + T.feishuImages(result.imagesSaved, result.imagesTotal) + (result.imagesSaved < result.imagesTotal && result.lastError ? T.imagesSavedFail(result.lastError) : '') : '';
    return { uri: result.url, text: (result.partial ? T.savedPartial : T.savedOk) + tail + (result.warnings[0] ? `（${result.warnings[0]}）` : ''), kind: result.partial ? 'partial' : 'success' };
  }
  if (!filename.trim()) throw new Error('请填写文件名');
  const filePath = [clipFolder.trim().replace(/^\/+|\/+$/g, ''), safeName(filename)].filter(Boolean).join('/');
  let note = composeNote(props, body, settings);
  if (profile.saveMethod === 'rest') {
    if (!profile.restApiKey.trim()) throw new Error(T.needApiKey);
    const cfg = { baseUrl: profile.restBaseUrl, apiKey: profile.restApiKey };
    const imagesFolder = settings.folderPerClip ? clipFolder : settings.attachmentsFolder;
    const images = await processNoteImages(note, props.title, imagesFolder, cfg,
      (done, total) => progress(`正在保存图片 ${done}/${total}…`), page.inlineImages,
      saveImagesLocal ? undefined : isUnreferenceable, fetchImage, clipFolder.trim());
    note = inlineImageRowsToHtml(images.note, settings.folderPerClip);
    progress(T.writingNote);
    await saveViaRest(cfg, filePath, note);
    return { ...restSaveFeedback(images, saveImagesLocal), uri: buildOpenUri(profile.vaultName, filePath) };
  }
  if (!profile.vaultName.trim()) throw new Error(T.needVault);
  const uri = buildObsidianUri({ vault: profile.vaultName, filePath, content: note });
  await openUri(uri);
  const gated = [...note.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].some(m => isUnreferenceable(m[1])) ||
    feishuTableImages(note).some((image) => isUnreferenceable(image.url));
  return { uri: buildOpenUri(profile.vaultName, filePath), text: T.uriRequested + (gated ? T.gatedImagesUriNote : ''), kind: 'info' };
}
