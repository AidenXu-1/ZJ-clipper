import { isAuthGatedHost } from './hosts';
/** ArrayBuffer → base64（分块，避免大图爆栈） */
function bufToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/** 跨域下载图片字节（带登录态，可取鉴权图片如飞书） */
export async function fetchImage(
  url: string,
): Promise<{ ok: true; base64: string; mime: string } | { ok: false; error: string }> {
  try {
    // 仅对需登录的站点（飞书/Lark）带 Cookie；公开图一律不带，最小化 Cookie 暴露面
    const credentials = isAuthGatedHost(url) ? 'include' : 'omit';
    const res = await fetch(url, { credentials, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const mime = res.headers.get('content-type')?.split(';')[0]?.trim() || '';
    if (!mime.startsWith('image/')) return { ok: false, error: `非图片(${mime})` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 12 * 1024 * 1024) return { ok: false, error: '图片过大(>12MB)' };
    return { ok: true, base64: bufToBase64(buf), mime };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
