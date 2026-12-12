import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadModules } from './bundle.mjs';

const require = createRequire(import.meta.url);
const { DOMParser } = createRequire(require.resolve('wxt'))('linkedom');
globalThis.DOMParser = DOMParser;
const { prepareFeishuImageBlocks } = await loadModules(process.cwd(), ['./utils/extractors/feishu']);
const preview = 'https://internal-api-drive-stream.feishu.cn/space/api/box/stream/download/preview/Example11/?preview_type=16';
const blob = 'blob:https://example.feishu.cn/missing';

const image = (src, alt = '说明') => `<img src="${src}" alt="${alt}">`;
const slot = inner => '<div class="image-block-container"><div class="img">' + inner + '</div></div>';
const block = (id, contents, caption = '图注') =>
  `<div data-block-type="image" data-block-id="${id}">${contents}<p>${caption}</p></div>`;
const parse = html => new DOMParser().parseFromString('<html><body>' + html + '</body></html>', 'text/html');
const layers = block('one', slot(image(preview) + image(blob)));
const sources = html => [...parse(html).querySelectorAll('img')].map(img => img.getAttribute('src'));

async function assertNotInspected(examples) {
  let calls = 0;
  for (const html of examples) {
    assert.equal(await prepareFeishuImageBlocks(html, async () => { calls++; return true; }), html);
  }
  assert.equal(calls, 0);
}

function setBrowser(t, images, fetchImage) {
  const document = globalThis.document;
  const location = globalThis.location;
  globalThis.document = { images };
  globalThis.location = { origin: 'https://example.feishu.cn' };
  t.mock.method(globalThis, 'fetch', fetchImage);
  t.after(() => {
    globalThis.document = document;
    globalThis.location = location;
  });
}

test('同一图像容器的失效图层被移除，图注和前后正文原样保留', async () => {
  const source = '<h2>照片</h2>' + layers + '<p>完</p>';
  const result = await prepareFeishuImageBlocks(source, async () => true);
  assert.deepEqual(sources(result), [preview]);
  assert.equal(parse(result).body.textContent, parse(source).body.textContent);
});

test('同一编号在两个副本中使用不同地址，仅移除已失效的图片节点', async () => {
  const source = '<section>' + block('one', slot(image(blob))) + '</section>' + block('one', slot(image(preview)));
  const result = await prepareFeishuImageBlocks(source, async () => true);
  assert.deepEqual(sources(result), [preview]);
  assert.equal(parse(result).body.textContent, parse(source).body.textContent);
});

test('两个来源都可读时，不更换图片或选择较小预览图', async () => {
  assert.equal(await prepareFeishuImageBlocks(layers, async () => false), layers);
});

test('最终仅有预览图、仅有临时图时，完全原样保留', async () => {
  await assertNotInspected([block('one', slot(image(preview))), block('one', slot(image(blob)))]);
});

test('同名图片有不同编号、不同记录或属于两个独立容器时保留', async () => {
  await assertNotInspected([
    block('one', slot(image(preview))) + block('two', slot(image(blob))),
    block('one', slot(image(blob)) + slot(image(preview))),
    block('one', slot(image(blob))).replace('data-block-id=', 'data-record-id="ra" data-block-id=') +
      block('one', slot(image(preview))).replace('data-block-id=', 'data-record-id="rb" data-block-id='),
  ]);
});

test('画板、嵌入、两个预览地址、冲突图注或替代文字时原样保留', async () => {
  await assertNotInspected([
    '<section data-block-type="whiteboard">' + layers + '</section>',
    '<section class="docx-board-block">' + layers + '</section>',
    '<section data-block-type="isv">' + layers + '</section>',
    block('one', slot(image(preview) + image(blob) + image(preview.replace('Example11', 'Example22')))),
    block('one', slot(image(preview)), '说明 A') + block('one', slot(image(blob)), '说明 B'),
    block('one', slot(image(preview, 'A') + image(blob, 'B'))),
  ]);
});

test('临时图中任意一个仍可读取，整组原样保留', async () => {
  const html = block('one', slot(image(preview) + image(blob) + image(blob + '-active')));
  assert.equal(await prepareFeishuImageBlocks(html, async url => url === blob), html);
});

test('出现异常时整篇原样返回，即使前面的块已完成判断', async () => {
  const html = layers + block('two', slot(image(preview) + image(blob + '-other')));
  let calls = 0;
  const result = await prepareFeishuImageBlocks(html, async () => {
    if (++calls === 2) throw new Error('读取中断');
    return true;
  });
  assert.equal(calls, 2);
  assert.equal(result, html);
});

test('超过时限时结束补充检查、取消请求并保留原文', async () => {
  let aborted = false;
  const result = await prepareFeishuImageBlocks(layers, (_url, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { aborted = true; resolve(true); }, { once: true });
  }), 15);
  assert.equal(aborted, true);
  assert.equal(result, layers);
});

test('即使临时地址无法重新获取，已显示或正在加载的图片仍保留', async t => {
  const element = { currentSrc: blob, complete: true, naturalWidth: 1600, naturalHeight: 900 };
  setBrowser(t, [element], async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(await prepareFeishuImageBlocks(layers), layers);
  Object.assign(element, { complete: false, naturalWidth: 0, naturalHeight: 0 });
  assert.equal(await prepareFeishuImageBlocks(layers), layers);
});

test('同源临时地址已失效，且找不到已显示像素时，保留预览图和图注', async t => {
  setBrowser(t, [], async () => { throw new TypeError('Failed to fetch'); });
  assert.deepEqual(sources(await prepareFeishuImageBlocks(layers)), [preview]);
});

test('其他来源的临时地址无法判定是否失效，保留原状', async t => {
  let calls = 0;
  setBrowser(t, [], async () => { calls++; throw new TypeError('Failed to fetch'); });
  const html = layers.replace('blob:https://example.feishu.cn/', 'blob:https://another.feishu.cn/');
  assert.equal(await prepareFeishuImageBlocks(html), html);
  assert.equal(calls, 0);
});

test('临时响应可访问或返回未知状态时，不移除图层', async t => {
  let status = 200;
  setBrowser(t, [], async () => new Response('body', { status }));
  for (status of [200, 403, 500]) assert.equal(await prepareFeishuImageBlocks(layers), layers);
});
