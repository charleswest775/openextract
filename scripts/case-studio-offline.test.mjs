import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash,webcrypto} from 'node:crypto';
import {runInNewContext} from 'node:vm';
const read = name => readFileSync(new URL('../website/static/'+name,import.meta.url),'utf8');
// HTML parsing normalizes CRLF and CR before the browser hashes inline content.
const html = read('downloads/Case-Studio.html').replace(/\r\n?/g, '\n');
const source = tag => html.split('<'+tag+'>')[1].split('</'+tag+'>')[0];
function fixture(protocol='file:') {
  const elements = {};
  const element = () => ({children:[], value:'', textContent:'', append(node){this.children.push(node);},
    replaceChildren(){this.children=[];}});
  for (const m of html.matchAll(/ id="([^"]+)"/g)) elements[m[1]]=element();
  const document = {getElementById:id=>elements[id], createElement:element,querySelector:element};
  const window = {addEventListener() {}};
  runInNewContext(source('script'),{document, window, location:{protocol},crypto:webcrypto, TextDecoder});
  elements.importFiles = async files => {
    elements.files.files = Object.entries(files).map(([name,text])=>({name,size:Buffer.byteLength(text),
      arrayBuffer:async()=>Buffer.from(text)}));
    await elements.load.onclick();
  };
  return elements;
}
const header='Date,Sender,Text,Is From Me,Has Attachments';
const messages=header+'\r\n2026-04-07T08:30:00.012345-07:00,Taylor,"Hi, ""there""\r\n<img src=x>",False,True\r\n';
const calls='Date,Contact Name,Phone/Email,Direction,Status,Duration (s),App/Service\n2026-04-07T14:00:00Z,Sam,111,Incoming,Answered,45,Phone';
test('download is offline only and content hashes match',()=>{
  assert.match(read('case-studio.html'),/download="Case-Studio.html" href="\/downloads\/Case-Studio"/);
  assert.match(html,/default-src 'none'; connect-src 'none'/);
  for (const tag of ['script','style']) {
    const hash=createHash('sha256').update(source(tag)).digest('base64');
    assert.ok(html.includes(tag+"-src 'sha256-"+hash+"'"));
  }
  assert.doesNotMatch(source('script'),/innerHTML|fetch\(|localStorage|XMLHttpRequest|sendBeacon/);
  assert.ok(fixture('https:').files.disabled);
});
test('merges quoted multiline messages and calls, renders UTC in order and keeps original byte hashes',async()=>{
  const f=fixture();
  await f.importFiles({'test.csv':messages,'calls.csv':calls});
  assert.equal(f.error.textContent,'');
  assert.ok(f.source.textContent.includes(createHash('sha256').update(messages).digest('hex')));
  assert.equal(f.list.children.length,2);
  for(const row of f.list.children.reverse()){ const box=row.children[0]; box.checked=true; box.onchange(); }
  const [first,last]=f.exhibits.children;
  assert.equal(first.children[0].textContent,'Exhibit 001');
  assert.match(first.children[2].textContent,/Call/);
  assert.equal(last.children[1].textContent,'2026-04-07 15:30:00.012345 UTC');
  assert.equal(last.children[3].textContent,'Hi, "there"\r\n<img src=x>\n[Attachments excluded]');
  f.term.value='Taylor';f.term.oninput();
  assert.equal(f.list.children.length,1);
  assert.equal(f.exhibits.children.length,2);
  f.title.value='Repair';f.title.oninput();assert.equal(f.heading.textContent,'Repair');
  f.clear.onclick();assert.equal(f.exhibits.children.length,0);assert.equal(f.source.textContent,'');
  assert.equal(f.print.disabled,true);assert.equal(f.heading.textContent,'Selected chronology');
});
test('supports merged messages, rejects bad dates and malformed quoting without replacing the report',async()=>{
  const f=fixture();
  await f.importFiles({'all.csv':'Date,Conversation,Direction,Sender,Text,Is From Me,Has Attachments\n,Alex,Sent,Me,OK,1,0'});
  assert.equal(f.error.textContent,'');
  assert.match(f.list.children[0].children[1].children[1].textContent,/Conversation: Alex/);
  for(const text of [messages.replace('2026-04-07','2026-02-30'),header+'\n"unfinished','wrong header']){
    await f.importFiles({'bad.csv':text});assert.match(f.error.textContent,/Import canceled/);
    assert.match(f.source.textContent,/all.csv/);
  }
});
test('bundle records stay linked to source lines, manifest version is checked and clear cancels reads',async()=>{
  const f=fixture();
  const bundle={'calls.jsonl':JSON.stringify({id:'42',date_utc:null,address:null,contact_name:'Sam',
    direction:'outgoing',status:'answered',duration:11,app:'Phone',source:'call_history'}),
    'manifest.json':JSON.stringify({format:'openextract-bundle',schema_version:'0.1'})};
  await f.importFiles(bundle);
  assert.equal(f.error.textContent,'');
  assert.match(f.list.children[0].children[1].children[3].textContent,/line 1 · ID 42/);
  await f.importFiles({...bundle,'manifest.json':'{}'});assert.match(f.error.textContent,/bundle version/);
  const pending=f.importFiles(bundle);f.clear.onclick();await pending;
  assert.equal(f.list.children.length,0);
});
