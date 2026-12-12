import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire, Module } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const require = createRequire(import.meta.url);
const fromWxt = createRequire(require.resolve('wxt'));
const { parseHTML } = fromWxt('linkedom');
const { build } = fromWxt('esbuild');
const folder = path.join(root, 'utils/extractors');
const original = await readFile(path.join(folder, 'feishu.ts'), 'utf8');
const result = await build({
  stdin: { contents: original + '\nexport {readyFeishuAppFrame, feishuAppHasDrawnContent, captureReadyFeishuApp, isLikelyLoadingVisualBlock};',
    resolveDir: folder, loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'cjs', alias: { '@': root }, logLevel: 'silent',
});
const compiled = new Module('feishu-embed-test');
compiled._compile(result.outputFiles[0].text, 'feishu-embed-test.cjs');
const { readyFeishuAppFrame, feishuAppHasDrawnContent, captureReadyFeishuApp, isLikelyLoadingVisualBlock } = compiled.exports;
const official = 'https://lf-fb.feishupkg.com/obj/larkdeveloper/app/cli_a3d2183c1d98d013/current/index.html';
const width = 64, height = 32;

function samplePixels(strokes = []) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [x, y, w, h] of strokes) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
      const pixel = (j * width + i) * 4;
      data[pixel] = 20; data[pixel + 1] = 40; data[pixel + 2] = 90;
    }
  }
  return data;
}

function fixture() {
  const { window, document } = parseHTML('<html><body><div data-block-type="isv" class="docx-isv-block"><div class="docx-block-loading-container"><iframe></iframe></div></div></body></html>');
  const block = document.querySelector('[data-block-type="isv"]');
  const frame = document.querySelector('iframe');
  const marker = frame.parentElement;
  const rect = { left: 100, top: 120, width: 818, height: 270, right: 918, bottom: 390 };
  const state = { hits: 0, shotCount: 0, topElement: frame, changed: () => {}, pixels: samplePixels([[4,5,5,6],[42,22,8,4]]) };
  frame.setAttribute('src', official);
  frame.getBoundingClientRect = () => ({ ...rect });
  window.innerWidth = 1024; window.innerHeight = 768;
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true, writable: true });
  document.elementFromPoint = () => { state.hits++; return state.topElement; };
  const createElement = document.createElement.bind(document);
  document.createElement = name => name !== 'canvas' ? createElement(name) : {
    width: 0, height: 0,
    getContext: () => ({ drawImage() {}, getImageData: () => ({ data: state.pixels }) }),
    toBlob: callback => callback(new Blob(['fixture'], { type: 'image/png' })),
  };
  Object.assign(globalThis, {
    window, document,
    getComputedStyle: el => ({ display: el.style.display || 'block', visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity || '1', contentVisibility: el.style.contentVisibility || 'visible', zIndex: 'auto', position: 'static' }),
    chrome: { runtime: { sendMessage: async () => {
      state.shotCount++; state.changed();
      return { ok: true, dataUrl: 'data:image/png;base64,Zg==' };
    } } },
    Image: class {
      naturalWidth = 1024; naturalHeight = 768;
      set src(_value) { queueMicrotask(() => this.onload()); }
    },
  });
  return { block, frame, marker, rect, state, document };
}

test('真实外壳结构：传统判定命中 loading，唯一可见官方 iframe 能通过 63 个前台采样点', () => {
  const { block, frame, state } = fixture();
  assert.equal(isLikelyLoadingVisualBlock(block), true);
  assert.equal(readyFeishuAppFrame(block), frame);
  assert.equal(state.hits, 63);
});

test('带真正的加载层、忙碌、状态文字、其他嵌入或非官方框架保持原处理', () => {
  for (const change of [
    ({ marker }) => marker.insertAdjacentHTML('beforeend', '<div class="spinner"></div>'),
    ({ marker }) => marker.classList.add('loading-spinner'),
    ({ marker }) => marker.setAttribute('aria-busy', 'true'),
    ({ marker }) => marker.append('加载中'),
    ({ marker }) => marker.className = 'app-loading',
    ({ frame }) => frame.setAttribute('srcdoc', '<body>…</body>'),
    ({ frame }) => frame.setAttribute('src', official.replace('lf-fb.feishupkg.com', 'unrelated.invalid')),
    ({ frame }) => frame.setAttribute('src', official.replace('lf-fb.feishupkg.com/', 'lf-fb.feishupkg.com:444/')),
    ({ frame }) => frame.setAttribute('src', official.replace('/obj/larkdeveloper/app/', '/other/')),
    ({ frame }) => frame.setAttribute('src', official.replace('/cli_a3d2183c1d98d013/', '/another-app/')),
    ({ frame }) => frame.remove(),
    ({ block }) => { block.setAttribute('data-block-type', 'board'); block.classList.remove('docx-isv-block'); },
    ({ marker }) => marker.appendChild(document.createElement('iframe')),
  ]) {
    const ctx = fixture();
    change(ctx);
    assert.equal(readyFeishuAppFrame(ctx.block), null);
  }
});

test('离屏、隐藏、遮挡及当前标签不可见时不触发截图', async () => {
  for (const change of [
    ({ rect }) => { rect.top = -1; },
    ({ rect }) => { rect.height = 10; },
    ({ marker }) => { marker.style.opacity = '0'; },
    ({ marker }) => { marker.style.visibility = 'hidden'; },
    ({ state, block }) => { state.topElement = block; },
    ({ document }) => { document.visibilityState = 'hidden'; },
  ]) {
    const ctx = fixture();
    change(ctx);
    assert.equal(await captureReadyFeishuApp(ctx.block), null);
    assert.equal(ctx.state.shotCount, 0);
  }
});

test('近乎空白、孤立的加载提示不作为有内容的时间线截图', () => {
  for (const pixels of [samplePixels(), samplePixels([[29,13,6,6]]), samplePixels([[5,14,54,4]]), samplePixels([[5,8,1,1],[55,25,1,1]])]) {
    assert.equal(feishuAppHasDrawnContent(pixels, width, height), false);
  }
  const timeline = samplePixels([[4,4,6,3],[20,16,4,3],[38,7,5,4],[52,23,3,3]]);
  assert.equal(feishuAppHasDrawnContent(timeline, width, height), true);
});

test('截图获得图像，前后仍是相同 iframe 和视口才接受', async () => {
  const { block, state } = fixture();
  const url = await captureReadyFeishuApp(block);
  assert.equal(state.shotCount, 1);
  assert.match(url, /^blob:/);
  URL.revokeObjectURL(url);
});

test('截图过程中切换过标签、iframe 移动、视口变化、源变化或空白均丢弃', async () => {
  for (const change of [
    ({ document }) => { document.visibilityState = 'hidden'; document.dispatchEvent(new window.Event('visibilitychange')); document.visibilityState = 'visible'; },
    ({ rect }) => { rect.top += 5; rect.bottom += 5; },
    () => { window.innerWidth -= 20; },
    ({ frame }) => { frame.setAttribute('src', official + '?changed'); },
    ({ state }) => { state.pixels = samplePixels(); },
  ]) {
    const ctx = fixture();
    ctx.state.changed = () => change(ctx);
    assert.equal(await captureReadyFeishuApp(ctx.block), null);
    assert.equal(ctx.state.shotCount, 1);
  }
});
