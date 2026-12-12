import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadModules } from './bundle.mjs';
const fixture=JSON.parse(await readFile(new URL('./fixtures/feishu-format.json',import.meta.url),'utf8'));
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=';
export async function formatResults(root) {
 const u=await loadModules(root,['./utils/frontmatter','./utils/images','./utils/types']);
 const output=[];
 for(const scenario of ['download-per-clip','reference-per-clip','shared-attachments','one-image-fails']){
  const writes=[];
  const oldFetch=globalThis.fetch, oldChrome=globalThis.chrome;
  globalThis.chrome={runtime:{sendMessage:async m=>scenario==='one-image-fails'&&m.url.endsWith('image-b.png')
    ?{ok:false,error:'HTTP 403'}:{ok:true,base64:png,mime:'image/png'}}};
  globalThis.fetch=async(url,o)=>{if(o.method!=='PUT')return new Response('',{status:404});writes.push({url,contentType:o.headers['Content-Type'],content:typeof o.body==='string'?o.body:Buffer.from(o.body).toString('base64')});return new Response('',{status:200});};
  try{
   const settings={...u.DEFAULT_SETTINGS,folderPerClip:scenario!=='shared-attachments'};
   const note=u.composeNote(fixture,fixture.body,settings);
   const images=await u.processNoteImages(note,fixture.title,settings.folderPerClip?'剪藏/飞书排版对照':'附件',
    {baseUrl:'http://fixture.invalid:27123',apiKey:'fake-key'},undefined,
    [{url:'blob:https://example.feishu.cn/board-fixture',base64:png,mime:'image/png'}],scenario==='reference-per-clip'?u.isUnreferenceable:undefined);
   const finalNote=u.inlineImageRowsToHtml(images.note,settings.folderPerClip);
   output.push({scenario,note:finalNote,noteSHA256:createHash('sha256').update(finalNote).digest('hex'),writes,saved:images.saved,total:images.total,lastError:images.lastError});
  }finally{globalThis.fetch=oldFetch;globalThis.chrome=oldChrome;}
 }
 return output;
}
