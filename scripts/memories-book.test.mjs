// Run with node scripts/memories-book.test.mjs. Only synthetic records are evaluated.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

// HTML parsing normalizes CRLF and CR before the browser hashes inline content.
const html = fs.readFileSync(new URL('../website/static/memories-book.html',import.meta.url),'utf8').replace(/\r\n?/g, '\n');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
assert.ok(!/innerHTML|fetch\(|XMLHttpRequest/.test(script));
class Element {
  children = [];
  textContent = '';
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  get text() { return [this.textContent,...this.children.map(child=>child.text)].join(' '); }
}
const nodes = {};
const el = id => nodes[id] ||= new Element();
const scope = vm.createContext({location:{protocol:'file:'},document:{getElementById:el,createElement:()=>new Element()}});
vm.runInContext(script,scope);
assert.equal(el('book').children.length,3);
const row = {id:0,chat_id:0,date_utc:'2020-01-01T00:00:00Z',sender_name:'Rae',sender_handle:null,is_from_me:false,type:'text',text:'<img src=x>',event_text:null,service:'SMS',is_reaction:false,attachments:[]};
const rows = [
  {...row,id:1,date_utc:null,text:'missing date'},
  {...row,id:2,date_utc:'2020-01-01T00:00:00.000003Z',is_from_me:true,text:'outgoing'},
  {...row,id:3,date_utc:'2020-01-01T00:00:00.000001Z',text:'incoming'},
  row,
  {...row,id:4,chat_id:1,text:'other thread'}
];
async function open(text) {
  el('file').files=[{size:text.length,text:async()=>text}];
  await el('file').onchange();
}
await open(rows.map(r=>JSON.stringify(r)).join('\r\n'));
assert.match(el('book').text,/Rae · 00:00:00 UTC <img src=x>.*incoming.*You · 00:00:00 UTC outgoing.*Undated.*missing date/);
assert.doesNotMatch(el('book').text,/other thread/);
el('from').value=el('to').value='2020-01-01';
el('to').onchange();
assert.match(el('status').text,/3 of 4/);
el('from').value='2020-01-02';
el('from').onchange();
assert.equal(el('print').disabled,true);
assert.equal(el('book').children.length,0);
el('thread').value='1';
el('thread').onchange();
assert.match(el('book').text,/other thread/);
assert.doesNotMatch(el('book').text,/incoming/);
for (const invalid of ['{',JSON.stringify({...row,date_utc:'2022-02-29T00:00:00Z'}),JSON.stringify({...row,is_from_me:'false'})]) {
  await open(invalid);
  assert.match(el('status').text,/line 1/);
  assert.equal(el('print').disabled,true);
}
console.log('Memories synthetic tests passed');
import {createHash} from 'node:crypto';
for (const tag of ['script','style']) {
  const data=html.split('<'+tag+'>')[1].split('</'+tag+'>')[0];
  assert.ok(html.includes(tag+"-src 'sha256-"+createHash('sha256').update(data).digest('base64')+"'"));
}
assert.match(html,/default-src 'none'/);
assert.doesNotMatch(html,/unsafe-inline|<script src|localStorage|sessionStorage|sendBeacon|indexedDB/);
await open(rows.map(r=>JSON.stringify(r)).join('\n'));
const chapter = el('book').children[1];
const entries=chapter.children.filter(x=>x.text.includes('Omit'));
assert.equal(entries.length,3);
entries[0].children.at(-1).onclick();
assert.match(el('status').text,/3 of 4/);
assert.equal(el('restore').hidden,false);
el('aliases').checked=true;
el('aliases').onchange();
assert.doesNotMatch(el('book').text,/Rae/);
assert.match(el('book').text,/Sender 1/);
el('restore').onclick();
assert.match(el('status').text,/4 of 4/);
assert.equal(el('restore').hidden,true);
el('sample').onclick();
assert.doesNotMatch(el('book').text,/missing date/);
console.log('Memories privacy, CSP and omission checks passed');
scope.document.querySelector = (s) => el('book').children[0].children[s === '.cover h2' ? 1 : 2];
el('title').value = '<b>Summer</b>';
el('title').oninput();
el('dedication').value = 'For our friends';
el('dedication').oninput();
assert.match(el('book').text, /<b>Summer<\/b> For our friends/);
scope.location.protocol = 'https:';
await open(JSON.stringify(row));
assert.doesNotMatch(el('book').text, /<img src=x>/);
const htmlPage=fs.readFileSync(new URL('../website/static/memories.html',import.meta.url),'utf8');
assert.match(htmlPage,/href="\/memories-book"[^>]*download="OpenExtract-Memories.html"/);
console.log('Memories cover, download and online read guard passed');
scope.location.protocol = 'file:';
async function csv(text) {
  el('file').files=[{name:'Messages.CSV',size:text.length,text:async()=>text}];
  await el('file').onchange();
}
const header='\uFEFFDate,Sender,Text,Is From Me,Has Attachments\r\n';
await csv(header+'2025-12-31T23:40:00.123456-08:00,Rae,"He said ""yes"",\r\nreally",False,False\r\n,Me,Undated entry,1,0\r\n');
assert.match(el('book').text,/January 1, 2026.*Rae · 07:40:00 UTC He said "yes",\r\nreally.*Undated entry/s);
await csv('Date,Conversation,Direction,Sender,Text,Is From Me,Has Attachments\n2026-01-01T01:00:00Z,Weekend,Sent,Me,Bring coffee,True,False\n2026-01-01T02:00:00Z,Other,Received,Rae,Bread,False,False');
assert.match(el('book').text,/Bring coffee/);
assert.doesNotMatch(el('book').text,/Bread/);
el('thread').value='2';
el('thread').onchange();
assert.match(el('book').text,/Bread/);
assert.doesNotMatch(el('book').text,/Bring coffee/);
for(const invalid of ['Bad,CSV',header+'2025-02-29T20:00:00Z,Rae,Bad date,0,0',header+',Rae,"Unclosed,0,0',header+',Rae,Bad flag,yes,0']){
  await csv(invalid);
  assert.equal(el('book').children.length,0);
  assert.equal(el('print').disabled,true);
}
console.log('Memories single and merged CSV checks passed');
