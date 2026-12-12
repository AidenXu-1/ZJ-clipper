import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(path.join(root,'package.json'));
const {build}=createRequire(require.resolve('wxt'))('esbuild');
const original=await readFile(path.join(root,'utils/extractors/feishu.ts'),'utf8');
const tmp=await mkdtemp(path.join(tmpdir(),'clipper-format-regression-'));
const output=path.join(tmp,'functions.cjs');
after(()=>rm(tmp,{recursive:true,force:true}));
await build({stdin:{contents:original+'\nexport {groupInlineImages,alignInlineImageCaptions,dedupeImagesByGlobalUrl,feishuHtmlToMarkdown,htmlToMarkdown};',resolveDir:path.join(root,'utils/extractors'),loader:'ts'},bundle:true,platform:'node',format:'cjs',alias:{'@':root},outfile:output,logLevel:'silent'});
const u=require(output);
const names=['豆包','Kimi','千问','Grok'];
const body='# 原文标题\n\n'+names.map((name,i)=>`![${name}|155](https://fixture.invalid/${i}.png)`).join(' ')+'\n*豆包*  *豆包*  *Kimi*  *千问*  *Grok*  *Kimi*  *千问*  *Grok*\n\n## 其他正文\n\n==原有高亮==与[原链接](https://example.com/)保持。';
const row=(names)=>names.map((name,i)=>`![${name}|155](https://fixture.invalid/${i}.png)`).join(' ');

test('实录错误结构回归：四张图各归自己的图注，其余正文逐字节不变',()=>{
 const before='*豆包*  *豆包*  *Kimi*  *千问*  *Grok*  *Kimi*  *千问*  *Grok*';
 const expected=body.replace(before,'*豆包*  *Kimi*  *千问*  *Grok*');
 assert.notEqual(expected,body,'Test must contain the actual old failure');
 assert.equal(u.groupInlineImages(body),expected);
});
test('正常并排图连同原有空白间距保持原样',()=>{
 const md=row(['甲','乙'])+'\n\n*甲*    *乙*\n\n后续正文';assert.equal(u.groupInlineImages(md),md);
});
test('两张不同的图可以合法使用同一个图注',()=>{
 const md=row(['产品','产品'])+'\n*产品*  *产品*';assert.equal(u.groupInlineImages(md),md);
});
test('同名图注重复抓取时仍保留两张图的两个同名图注',()=>{
 const md=row(['产品','产品'])+'\n*产品*  *产品*  *产品*';
 assert.equal(u.groupInlineImages(md),row(['产品','产品'])+'\n*产品*  *产品*');
});
test('缺失某张图说明时不猜测补字，也不改原内容',()=>{
 const md=row(['甲','乙'])+'\n*甲*';assert.equal(u.groupInlineImages(md),md);
});
test('说明不属于图片本身时不重新分配',()=>{
 const md=row(['甲','乙'])+'\n*说明一*  *说明二*  *说明一*';assert.equal(u.groupInlineImages(md),md);
});
test('图片与图注之间的普通正文不被吞掉',()=>{
 const md=row(['甲','乙'])+'\n\n正文也可以写甲和乙\n\n*甲*  *甲*  *乙*';assert.equal(u.groupInlineImages(md),md);
});
test('单图及其说明不进入并排图修复',()=>{
 const md='![甲](https://fixture.invalid/a.png)\n\n*甲*  *甲*';assert.equal(u.groupInlineImages(md),md);
});
test('普通段落中的两张图不进入整行图片修复',()=>{
 const md='文字 '+row(['甲','乙'])+'\n*甲*  *甲*  *乙*';assert.equal(u.groupInlineImages(md),md);
});
test('代码示例里的图片和图注原样保留',()=>{
 for(const fence of ['```','~~~~']){
  const md=fence+'markdown\n'+row(['甲','乙'])+'\n*甲*  *甲*  *乙*\n'+fence;
  assert.equal(u.groupInlineImages(md),md);
 }
 const indented='    '+row(['甲','乙'])+'\n    *甲*  *甲*  *乙*';assert.equal(u.groupInlineImages(indented),indented);
});
test('新增图注关联不改变已冻结的表格、图片和正文样本',async()=>{
 const p=JSON.parse(await readFile(new URL('./fixtures/feishu-format.json',import.meta.url),'utf8'));
 assert.equal(u.alignInlineImageCaptions(p.body),p.body);
});

test('单表情后的标题仍是原等级标题，表情留在同一行',()=>{
 assert.equal(u.htmlToMarkdown('<blockquote data-obsidian-callout="note"><p>🤯</p><h3>原三级标题</h3><p>正文</p></blockquote>'),'> [!note]\n> ### 🤯 原三级标题\n> 正文');
});
test('不改变其他标题级别',()=>{
 for(const n of [1,2,4,5,6])assert.equal(u.htmlToMarkdown(`<blockquote data-obsidian-callout="note"><p>💡</p><h${n}>原标题</h${n}></blockquote>`),'> [!note]\n> '+'#'.repeat(n)+' 💡 原标题');
});
test('家庭表情原先正常的提示框保持字节一致',()=>{
 assert.equal(u.htmlToMarkdown('<blockquote data-obsidian-callout="note"><p>👨👧👦</p><h3>标题</h3><p>正文</p></blockquote>'),'> [!note]\n> 👨👧👦\n> ### 标题\n> 正文');
});
test('普通表情提示文字继续合在同一行',()=>{
 assert.equal(u.htmlToMarkdown('<blockquote data-obsidian-callout="note"><p>💡</p><p>普通提示文字</p></blockquote>'),'> [!note]\n> 💡 普通提示文字');
});
test('普通井号内容不会被删改',()=>{
 assert.equal(u.htmlToMarkdown('<blockquote data-obsidian-callout="note"><p>💡</p><p>C# 与 #标签</p></blockquote>'),'> [!note]\n> 💡 C# 与 #标签');
});
test('代码块里的井号保持原样',()=>{
 assert.equal(u.htmlToMarkdown('<pre><code># comment\n### literal\nprint(1)</code></pre>'),'```\n# comment\n### literal\nprint(1)\n```');
});
