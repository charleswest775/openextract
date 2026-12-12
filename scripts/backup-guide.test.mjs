import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTs} from './test-helpers/load-ts.mjs';
const {guide}=loadTs('src/lib/backupGuide.ts');
const message={id:'message:1',type:'message',timestamp:'2026-01-02T09:00:00Z',contactName:'Sam',contactIdentifier:null,message:{conversationName:'Sam',text:'Meet me at the lake'}};
const ctx={data:[{id:'people',label:'People'},{id:'messages',label:'Messages'}],index:{loading:false,entries:[message,{...message,id:'message:2',contactName:'Eve',message:{text:'at the park'}}],errors:{}}};
const ask=(q,c=ctx)=>guide(q,c,new AbortController().signal);
test('suggestions immediately give real destinations',async()=>{
 assert.equal((await ask('What should I do next?')).actions[0].tab,'people');
 assert.equal((await ask('What should I do next?',{...ctx,unfinished:true})).actions[0].tab,'dashboard');
 assert.match((await ask('What’s in this backup?')).text,/People, Messages/);
 assert.equal((await ask('How do I save messages as a PDF?')).actions[0].tab,'messages');
});
test('source matching, empty results, incomplete indexes and local counts',async()=>{
 const found=await ask('Find messages from Sam about the lake');
 assert.equal(found.actions.length,1);
 assert.equal(found.actions[0].entry,message);
 assert.match((await ask('How many messages do I have?')).text,/2 matching/);
 assert.match((await ask('Find messages from Dana')).text,/No matches/);
 assert.equal((await ask('Sam',{...ctx,index:{...ctx.index,loading:true}})).partial,true);
});
test('no stale results after cancellation',async()=>{
 const abort=new AbortController(); abort.abort();
 await assert.rejects(guide('Sam',ctx,abort.signal),/Cancelled/);
});
