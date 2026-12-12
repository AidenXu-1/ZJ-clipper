
/** Marks only the images created while converting a Feishu HTML table. */
export const FEISHU_TABLE_IMAGE_ATTRIBUTE = 'data-zhaoji-table-image';

const TABLE_OR_FENCE = /^ {0,3}([~]{3,}|[\x60]{3,})[^\r\n]*|^<table\b[\s\S]*?<\/table>/gim;
const IMAGE_TAG = /<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const MARKER = new RegExp('\\s' + FEISHU_TABLE_IMAGE_ATTRIBUTE + '="true"(?=\\s|/?>)', 'i');
const SOURCE = /(\ssrc=")([^"]*)(")/i;
const ALT = /\salt="([^"]*)"/i;

function unescapeAttribute(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  return value.replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) => entities[entity]);
}

interface FeishuTableImage {
  index: number;
  tag: string;
  url: string;
  alt: string;
}

export function feishuTableImages(markdown: string): FeishuTableImage[] {
  const images: FeishuTableImage[] = [];
  let fence: string | undefined;
  for (const match of markdown.matchAll(TABLE_OR_FENCE)) {
    const marker = match[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !match[0].trim().slice(marker.length)) {
        fence = undefined;
      }
      continue;
    }
    if (fence) continue;
    for (const img of match[0].matchAll(IMAGE_TAG)) {
      const tag = img[0];
      if (!MARKER.test(tag)) continue;
      const url = unescapeAttribute(tag.match(SOURCE)?.[2] || '');
      if (!/^(https?:\/\/|blob:)\S+$/i.test(url)) continue;
      images.push({ index: match.index! + img.index!, tag, url, alt: unescapeAttribute(tag.match(ALT)?.[1] || '') });
    }
  }
  return images;
}

export function replaceFeishuTableImages(markdown: string, pathFor: (url: string) => string | undefined): string {
  const parts: string[] = [];
  let from = 0;
  for (const { index, tag, url } of feishuTableImages(markdown)) {
    const localPath = pathFor(url);
    if (!localPath) continue;
    parts.push(markdown.slice(from, index), tag.replace(SOURCE, (_, before, _old, after) => before + localPath + after).replace(MARKER, ''));
    from = index + tag.length;
  }
  return parts.length ? parts.join('') + markdown.slice(from) : markdown;
}
