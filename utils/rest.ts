// 兆基clipper —— 通过 Obsidian「Local REST API」插件直接写入仓库
// 插件文档：https://github.com/coddingtonbear/obsidian-local-rest-api
// 端点：PUT /vault/{path}  创建/覆盖文件；GET /  查询状态与鉴权

export interface RestConfig {
  baseUrl: string;
  apiKey: string;
}

const REST_TIMEOUT_MS = 12_000;
const TIMEOUT_MESSAGE = '等待 Obsidian 响应超时，请确认 Obsidian 和本地接口仍在运行';
const pendingImageWrites = new Map<string, Promise<boolean>>();

function normBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** 容错：去掉用户可能误粘的 "Bearer " 前缀与首尾空格，再拼成鉴权头 */
function authHeader(apiKey: string): string {
  const key = apiKey.trim().replace(/^Bearer\s+/i, '');
  return `Bearer ${key}`;
}

/** 把含扩展名的仓库内路径编码为 /vault/ 后的路径。 */
function vaultUrl(baseUrl: string, filePath: string): string {
  const encoded = filePath
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
  return `${normBase(baseUrl)}/vault/${encoded}`;
}

function request(cfg: RestConfig, url: string, body?: BodyInit, contentType?: string): Promise<Response> {
  const headers: Record<string, string> = { Authorization: authHeader(cfg.apiKey) };
  if (contentType) headers['Content-Type'] = contentType;
  return fetch(url, {
    method: body === undefined ? 'GET' : 'PUT',
    headers,
    body,
    signal: AbortSignal.timeout(REST_TIMEOUT_MS),
  });
}

function wasTimedOut(error: unknown): boolean {
  // A timed-out response body may report AbortError after its headers arrived.
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** 创建（或覆盖）一篇笔记 */
export async function saveViaRest(
  cfg: RestConfig,
  filePath: string,
  content: string,
): Promise<void> {
  let res: Response;
  try {
    res = await request(cfg, vaultUrl(cfg.baseUrl, filePath + '.md'), content, 'text/markdown; charset=utf-8');
  } catch (error) {
    if (wasTimedOut(error)) throw new Error(TIMEOUT_MESSAGE + '。重试前请先查看目标笔记');
    throw new Error(
      '无法连接到 Obsidian：请确认已安装并启用 Local REST API 插件，且已开启 HTTP 服务、地址填写正确',
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('鉴权失败：API Key 不正确');
  }
  if (!res.ok) {
    throw new Error(`保存失败：HTTP ${res.status} ${res.statusText}`);
  }
}

/** 查询仓库内是否已存在该笔记（200 存在 / 404 不存在）。失败一律按"不存在"，不阻断保存 */
export async function fileExists(cfg: RestConfig, filePath: string): Promise<boolean> {
  try {
    const res = await request(cfg, vaultUrl(cfg.baseUrl, filePath + '.md'));
    return res.ok;
  } catch {
    return false;
  }
}

/** Serialize the check and write for the same path, even across different clip jobs. */
async function saveImageAtPath(cfg: RestConfig, filePath: string, bytes: Uint8Array, mime: string): Promise<boolean> {
  const url = vaultUrl(cfg.baseUrl, filePath);
  const key = new URL(url).href;
  const previous = pendingImageWrites.get(key);
  const write = (async () => {
    await previous?.catch(() => {});
    const current = await request(cfg, url);
    if (current.ok) {
      const old = new Uint8Array(await current.arrayBuffer());
      return old.length === bytes.length && old.every((b, i) => b === bytes[i]);
    }
    if (current.status !== 404) throw new Error(`无法核对已有图片：HTTP ${current.status}`);
    const res = await request(cfg, url, bytes as unknown as BodyInit, mime || 'application/octet-stream');
    if (!res.ok) throw new Error(`写入图片失败：HTTP ${res.status}`);
    return true;
  })();
  pendingImageWrites.set(key, write);
  try {
    return await write;
  } catch (error) {
    if (wasTimedOut(error)) throw new Error(TIMEOUT_MESSAGE);
    throw error;
  } finally {
    if (pendingImageWrites.get(key) === write) pendingImageWrites.delete(key);
  }
}

/** 保留已有附件；内容不同时使用内容指纹区分，重试仍复用同一文件。 */
export async function putImageSafely(cfg: RestConfig, filePath: string, bytes: Uint8Array, mime: string): Promise<string> {
  if (await saveImageAtPath(cfg, filePath, bytes, mime)) return filePath;
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource);
  const suffix = Array.from(new Uint8Array(digest, 0, 8), b => b.toString(16).padStart(2, '0')).join('');
  const alternate = filePath.replace(/(\.[^.\/]+)$/, `-${suffix}$1`);
  if (await saveImageAtPath(cfg, alternate, bytes, mime)) return alternate;
  throw new Error('同名图片已存在，且图片内容不同');
}

/** 测试连接与鉴权（请求需要鉴权的 /vault/ 端点，以状态码判定，最可靠） */
export async function testRest(cfg: RestConfig): Promise<{ ok: boolean; msg: string }> {
  let res: Response;
  try {
    res = await request(cfg, `${normBase(cfg.baseUrl)}/vault/`);
  } catch (error) {
    return {
      ok: false,
      msg: wasTimedOut(error) ? TIMEOUT_MESSAGE : '无法连接：请检查插件是否启用、HTTP 服务是否开启、地址是否正确',
    };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, msg: 'API Key 不正确：请在插件里重新复制（注意首尾不要有空格）' };
  }
  if (res.ok) {
    return { ok: true, msg: '连接成功，鉴权通过 ✓' };
  }
  return { ok: false, msg: `连接失败：HTTP ${res.status} ${res.statusText}` };
}
