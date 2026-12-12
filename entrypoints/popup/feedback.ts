import { T } from '@/utils/strings';

export type FeedbackKind = 'info' | 'success' | 'partial' | 'error';

/** Keep the save receipt small even when the draft contains a long article. */
export async function fingerprintDraft(draft: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draft));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function countDraftCharacters(text: string): number {
  const readable = text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/!\[\[[^\]]*\]\]/g, '')
    .replace(/\s/g, '');
  return Array.from(readable).length;
}

/** A protocol request acknowledges dispatch; it does not confirm a note exists. */
export function assertBackgroundSaved(response: unknown): void {
  if (!response || typeof response !== 'object' || !('ok' in response) || response.ok !== true) {
    const error = response && typeof response === 'object' && 'error' in response
      ? response.error : undefined;
    throw new Error(typeof error === 'string' && error ? error : T.noSaveResponse);
  }
}

export function restSaveFeedback(
  images: { saved: number; total: number; lastError: string },
  download: boolean,
): { text: string; kind: FeedbackKind } {
  if (!images.total) return { text: T.savedOk, kind: 'success' };
  const summary = download
    ? T.imagesSavedAll(images.saved, images.total)
    : T.imagesSavedGated(images.saved, images.total);
  const incomplete = images.saved < images.total;
  return {
    text: `${incomplete ? T.bodySavedPartial : T.bodySaved}；${summary}${incomplete && images.lastError ? T.imagesSavedFail(images.lastError) : ''}`,
    kind: incomplete ? 'partial' : 'success',
  };
}
