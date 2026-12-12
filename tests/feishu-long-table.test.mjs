
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire, Module } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { loadModules } from './bundle.mjs';

const root = process.cwd();
const requireRepo = createRequire(path.join(root, 'package.json'));
const requireWxt = createRequire(requireRepo.resolve('wxt'));
const { build } = requireWxt('esbuild');
const { parseHTML, DOMParser } = requireWxt('linkedom');
const { window: baseWindow } = parseHTML('<html><body></body></html>');
Object.assign(globalThis, { DOMParser, Node: baseWindow.Node, CSS: {escape: value => value} });

const filename = path.join(root, 'utils/extractors/feishu.ts');
const source = await readFile(filename, 'utf8');
const result = await build({
  stdin: {
    contents: source + '\nexport { captureFeishuFullContentOnce, feishuHtmlToMarkdown };',
    resolveDir: path.dirname(filename), loader: 'ts',
  },
  write: false, bundle: true, platform: 'node', format: 'cjs',
  alias: {'@': root}, logLevel: 'silent',
});
const entry = new Module('feishu-table-regression.cjs');
entry._compile(result.outputFiles[0].text, 'feishu-table-regression.cjs');
const clipper = entry.exports;
const { runClipSave, DEFAULT_SETTINGS } = await loadModules(root, ['./utils/clip-save','./utils/types']);

const uri = id => 'https://asset.feishu.cn/space/api/box/stream/download/preview/'+id+'?mount_node_token='+id+'&width=1280';
const text = (id, value) => '<div data-block-type="text" data-block-id="'+id+'"><div class="ace-line">'+value+'</div></div>';
const photo = (id, alt) => '<div data-block-type="image" data-block-id="'+id+'"><div class="image-block-container"><img src="'+uri(id)+'" alt="'+alt+'"></div></div>';
const units = body => '<div class="render-unit-wrapper">'+body+'</div>';
const hiddenChunk = '<div class="bear-virtual-renderUnit-placeholder" data-parent-id="fixture"><span></span></div>';
const cell = (id, body, attrs = '') => '<td data-block-type="table_cell" data-block-id="'+id+'" '+attrs+'>'+units(body)+'</td>';
const row = (index,cells) => '<tr data-index="'+index+'">'+cells.join('')+'</tr>';

function fixturePage() {
  const { window, document } = parseHTML('<html><body><div id="scroller"><div class="page-main-item editor"><div data-block-type="page" data-block-id="page"><div class="docx-table-block" data-block-type="table" data-block-id="table"><table><colgroup><col width="120"><col width="480"></colgroup><tbody></tbody></table></div></div></div></div></body></html>');
  const scroller = document.querySelector('#scroller');
  const tbody = document.querySelector('tbody');
  let top = 0;
  const head = text('head','开头的口播说明。'.repeat(100));
  const first = text('first','分段的开头');
  const middle = text('mid','分段的中间');
  const last = text('end','分段的结尾');
  const img = photo('p1','说明图');
  function screen() {
    const early = top < 900;
    const content = [
      row(0,[cell('r0c0',early ? head : hiddenChunk),cell('r0c1',text('r0c1text','有效空格对照'))]),
      row(1,[cell('r1c0',early ? first+middle+hiddenChunk : hiddenChunk+middle+last),cell('r1c1',early ? hiddenChunk : img+text('blank',''))]),
      row(2,[cell('r2c0',early ? hiddenChunk : text('tail','最后一行必须保留')),cell('r2c1','')]),
    ];
    tbody.innerHTML = content.join('');
  }
  Object.defineProperties(scroller,{
    clientHeight:{value:1000},scrollHeight:{value:3000},
    scrollTop:{get:()=>top,set:value=>{top=Math.max(0,Math.min(2000,value));screen();}},
  });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({top:0,bottom:10,width:10,height:10,left:0,right:10});
  window.scrollX=0;
  window.scrollY=0;
  window.scrollTo=()=>{};
  Object.assign(globalThis,{window,document,location:{origin:'https://asset.feishu.cn'},
    getComputedStyle: el=>({overflowY:el===scroller?'auto':'visible'})});
  screen();
  return { scroller, tableOwner: document.querySelector('.docx-table-block') };
}

test('长表格复用同一个外框时，跨屏合并同一格的文字和原位图片', async () => {
  fixturePage();
  const setTimeoutOriginal = globalThis.setTimeout;
  globalThis.setTimeout = fn=>{queueMicrotask(fn);return 0;};
  let capture;
  try { capture = await clipper.captureFeishuFullContentOnce('.page-main-item.editor'); }
  finally {globalThis.setTimeout=setTimeoutOriginal;}
  const md=clipper.feishuHtmlToMarkdown(capture.html,capture.boards,capture.codes);
  assert.match(md,/开头的口播说明/);
  assert.match(md,/分段的开头<br>分段的中间<br>分段的结尾/);
  assert.match(md,/最后一行必须保留/);
  const markup=md.match(/<table\b[\s\S]*?<\/table>/)?.[0];
  const table=new DOMParser().parseFromString(markup||'','text/html').querySelector('table');
  const cells=[...table.querySelectorAll('tr')].map(r=>[...r.querySelectorAll('td')]);
  assert.equal(cells[1][1].querySelectorAll('img').length,1);
  assert.equal((md.match(/说明图/g)||[]).length,1);
  assert.equal(cells[2][1].textContent,'');
});

test('去掉合并覆盖位置的隐藏格，原来的普通空格仍可用',()=>{
  const raw='<div class="docx-table-block" data-block-type="table"><table><tbody>'+
    row(0,[cell('rc1',text('x','纵向标题'),'rowspan="2"'),cell('rc2',text('y','横向标题'),'colspan="2"'),cell('rc3','','style="display:none"')])+
    row(1,[cell('rc4','','style="display:none"'),cell('rc5',text('z','下一行的第二列')),cell('rc6','')])+
    '</tbody></table></div>';
  const md=clipper.feishuHtmlToMarkdown(raw);
  const parsed=new DOMParser().parseFromString(md,'text/html');
  const rows=[...parsed.querySelectorAll('tr')];
  assert.deepEqual(rows.map(r=>[...r.querySelectorAll('td')].map(td=>td.textContent)),[['纵向标题','横向标题'],['下一行的第二列','']]);
});

test('每个停留位置只读取一次长表外框', async () => {
  const { tableOwner } = fixturePage();
  const original = globalThis.setTimeout;
  let reads = 0;
  tableOwner.getBoundingClientRect = () => {
    reads++;
    return { top: 0 };
  };
  globalThis.setTimeout = fn => { queueMicrotask(fn); return 0; };
  try {
    await clipper.captureFeishuFullContentOnce('.page-main-item.editor');
    assert.equal(reads, 7);
  } finally {
    globalThis.setTimeout = original;
  }
});

test('完整提取中断后回到网页原先的位置', async () => {
  const { scroller, tableOwner } = fixturePage();
  scroller.scrollTop = 960;
  const original = globalThis.setTimeout;
  globalThis.setTimeout = fn => { queueMicrotask(fn); return 0; };
  tableOwner.getBoundingClientRect = () => { throw new Error('页面停止加载'); };
  try {
    await assert.rejects(clipper.captureFeishuFullContentOnce('.page-main-item.editor'), /页面停止加载/);
    assert.equal(scroller.scrollTop, 960);
  } finally {
    globalThis.setTimeout = original;
  }
});

test('带空文字行的表内图片按原位写本地，旧表外图与文章内容保留', async()=>{
  const raw='<table><tbody>'+row(0,[cell('c',photo('g1','第一张')+text('blank',''))])+'</tbody></table>';
  const body=clipper.feishuHtmlToMarkdown(raw)+'\n\n原图注\n\n![文章图|155](https://example.invalid/ordinary.png)';
  const input={
    page:{url:'https://asset.feishu.cn/wiki/table',inlineImages:[]},
    settings:{...DEFAULT_SETTINGS,folderPerClip:false,attachmentsFolder:'剪藏附件/img'},
    props:{title:'表格',tags:[]}, profile:{vaultName:'测试',saveMethod:'rest',restBaseUrl:'http://fixture.invalid:27133',restApiKey:'isolated-only'},
    body, clipFolder:'文章/本周',filename:'表格',saveImagesLocal:true,
  };
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=','base64');
  const previous = globalThis.fetch;
  const writes=[];
  const images=[];
  globalThis.fetch=async (url, options={})=>{
    if(String(url).startsWith(input.profile.restBaseUrl)){
      if(options.method!=='PUT')return new Response('',{status:404});
      writes.push({body:options.body,path:decodeURIComponent(new URL(url).pathname)});
      return new Response('',{status:200});
    }
    images.push(String(url));
    return new Response(png,{headers:{'content-type':'image/png'}});
  };
  try{
    const saved=await runClipSave(input,()=>{},async()=>assert.fail('独立 REST 测试不打开 Obsidian'));
    assert.equal(saved.kind,'success');
  }finally{globalThis.fetch=previous;}
  assert.deepEqual(images,[uri('g1'),'https://example.invalid/ordinary.png']);
  assert.equal(writes.length,3);
  const final=writes.at(-1).body;
  const img=new DOMParser().parseFromString(final,'text/html').querySelector('table img');
  assert.equal(decodeURIComponent(img.getAttribute('src')),'../../剪藏附件/img/表格-01-第一张.png');
  assert.ok(final.includes('原图注'));
  assert.ok(final.includes('![[表格-02-文章图.png|155]]'));
});


test('写本地时忽略代码示例中的表内链接，两种写法共用同一附件', async () => {
  const packageImages = await loadModules(root, ['./utils/images']);
  const address=uri('shared');
  const raw='<table><tbody>'+row(0,[cell('c',photo('shared','表内'))])+'</tbody></table>';
  const table=clipper.feishuHtmlToMarkdown(raw);
  const example=table.replaceAll('shared','literal-only');
  const codeFence=String.fromCharCode(96).repeat(3);
  const body=codeFence+'html\n'+example+'\n'+codeFence+'\n\n'+table+'\n\n![原图|290]('+address+')';
  const previous=globalThis.fetch;
  const stored=[];
  const requested=[];
  globalThis.fetch=async (url,options={})=>{
    assert.ok(String(url).startsWith('http://fixture.invalid/'));
    if(options.method!=='PUT')return new Response('',{status:404});
    stored.push(url);
    return new Response('',{status:200});
  };
  let result;
  try{
    result=await packageImages.processNoteImages(body,'同图','笔记',{baseUrl:'http://fixture.invalid',apiKey:'fixture-only'},undefined,[],undefined,async url=>{
      requested.push(url);
      return {ok:true,base64:'AQID',mime:'image/png'};
    },'笔记');
  }finally{globalThis.fetch=previous;}
  assert.deepEqual(requested,[address]);
  assert.equal(stored.length,1);
  assert.ok(result.note.startsWith(codeFence+'html\n'+example+'\n'+codeFence));
  assert.ok(result.note.includes('![[同图-01-表内.png|290]]'));
  assert.equal((result.note.match(/data-zhaoji-table-image="true"/g)||[]).length,1);
});
