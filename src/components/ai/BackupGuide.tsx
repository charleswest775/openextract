import { useEffect, useRef, useState } from 'react';
import type { ExploreContext } from '../explore/sections';
import { useAskAi } from '../../hooks/useAskAi';
import { askAiShown, openAskAi } from '../../lib/askAi';
import { guide, type GuideAnswer } from '../../lib/backupGuide';
import { AskAiIcon } from '../shared/Icons';

type Turn = GuideAnswer & { question:string; generated?:boolean; fallback?:boolean };

export default function BackupGuide({ctx}:{ctx:ExploreContext}) {
  const state = useAskAi();
  const [draft,setDraft] = useState('');
  const [turns,setTurns] = useState<Turn[]>([]);
  const [busy,setBusy] = useState(false);
  const [collapsed,setCollapsed] = useState(false);
  const field=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    const focus=()=>{setCollapsed(false);requestAnimationFrame(()=>field.current?.focus());};
    window.addEventListener('openextract:focus-guide',focus);
    return ()=>window.removeEventListener('openextract:focus-guide',focus);
  },[]);
  const pending = useRef<AbortController|null>(null);
  const history = useRef<HTMLDivElement>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{
    if(history.current) history.current.scrollTop=history.current.scrollHeight;
  },[turns,busy]);
  if(!state?.enabled || !state.available || state.hidden) return null;
  function stop(){
    pending.current?.abort();
    pending.current=null;
    setBusy(false);
  }
  async function ask(value:string) {
    const question=value.trim().slice(0,500);
    if(!question || pending.current) return;
    const controller=new AbortController();
    pending.current=controller;
    setBusy(true);
    setDraft('');
    try {
      const result=await guide(question,ctx,controller.signal);
      if(controller.signal.aborted) return;
      const evidence=result.actions.flatMap(({entry})=>{
        if(!entry) return [];
        const content=entry.message || entry.whatsapp;
        const detail=content?.text || entry.voicemail?.transcript || entry.note?.body || entry.photo?.filename || entry.call?.direction || entry.browser?.title;
        return [[entry.timestamp,content?.isFromMe?'You':content?.sender||entry.contactName,detail].filter(Boolean).join(' · ').slice(0,550)];
      });
      const useModel=window.openextract.platform==='darwin' && evidence.length>0 && !/^how many/i.test(question);
      const answer=useModel ? await window.openextract.askAi.guide({question,evidence}).catch(()=>null) : null;
      if(controller.signal.aborted) return;
      setTurns(old=>[...old.slice(-9),{...result,question,text:answer||result.text,generated:!!answer,fallback:useModel&&!answer}]);
    } catch {
      if(!controller.signal.aborted) {
        setDraft(question);
        setTurns(old=>[...old.slice(-9),{question,text:'I couldn’t search right now. Try again or open the timeline.',actions:[{label:'Timeline',tab:'timeline'}]}]);
      }
    } finally {
      if(pending.current===controller) stop();
    }
  }
  return <section className="hearth-card p-5" aria-label="Backup guide">
    <div className="flex items-center gap-3">
      <span className="text-accent"><AskAiIcon size={24}/></span>
      <h2 className="text-xl text-text-primary flex-1">{ctx.unfinished?'Explore this partial backup':'What would you like to do?'}</h2>
      {turns.length>0 && <button className="text-xs text-text-secondary" onClick={()=>{stop();setTurns([]);setDraft('');}}>Clear chat</button>}
      <button className="text-sm text-text-secondary" aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'Show guide':'Minimize'}</button>
    </div>
    {!collapsed && <>
      <p className="text-sm text-text-secondary my-2">Ask about this backup. Questions and results stay on this computer. Leaving this page clears the chat.</p>
      <div ref={history} role="log" aria-label="Conversation" aria-live="polite" className="overflow-y-auto max-h-72">
        {turns.map((turn,i)=><div key={i} className="py-2 text-sm">
          <p className="ml-auto w-fit max-w-[85%] bg-accent-wash rounded-2xl px-4 py-2 break-words">{turn.question}</p>
          <p className="mt-3 text-xs text-text-secondary">{turn.generated?'On-device AI · Check the sources below':turn.fallback?'Local search · On-device AI is unavailable':'Local guide'}</p>
          <p className="text-text-primary mt-1 whitespace-pre-wrap break-words">{turn.text}</p>
          {turn.partial && <p className="text-xs mt-1 text-text-secondary">Results may be incomplete. Some records are missing or still loading.</p>}
          <div className="flex flex-wrap gap-2 mt-2">
            {turn.actions.map((action,j)=><button key={j} aria-label={action.label} className="text-accent text-left text-sm p-2 rounded-lg bg-accent-wash break-words max-w-full"
              onClick={()=>ctx.openTab(action.tab,action.entry?{select:action.entry}:undefined)}>{action.entry?'['+(j+1)+'] ':''}{action.label} →</button>)}
          </div>
        </div>)}
        {busy && <p role="status" className="text-sm py-3 text-text-secondary">Looking through this backup…</p>}
      </div>
      {!turns.length && <div className="flex gap-2 flex-wrap my-3">
        {['What should I do next?', 'What’s in this backup?', ctx.data.some(s=>s.id==='messages')?'How do I save messages as a PDF?':'How do I export my data?'].map(text=>
          <button disabled={busy} key={text} className="hearth-ghost-btn text-sm" onClick={()=>ask(text)}>{text}</button>)}
      </div>}
      <form onSubmit={e=>{e.preventDefault();void ask(draft);}} className="mt-3 flex gap-2">
        <input ref={field} type="text" aria-label="Ask about this backup" placeholder="Find messages from Sam about the lake…" className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-surface text-text-primary px-4 py-2"
          maxLength={500} autoComplete="off" spellCheck={false} value={draft} onChange={e=>setDraft(e.target.value)}/>
        {busy ? <button type="button" className="hearth-ghost-btn" onClick={stop}>Stop</button> :
          <button type="submit" className="hearth-primary-btn disabled:opacity-50" disabled={!draft.trim()}>Ask</button>}
      </form>
      {askAiShown(state) && <details className="mt-3 text-xs text-text-secondary">
        <summary className="cursor-pointer">Use ChatGPT or Claude instead</summary>
        <p className="my-2">External apps can send backup records to their providers. The add-on has separate pricing.</p>
        <button className="text-accent underline" onClick={openAskAi}>Manage connections</button>
      </details>}
    </>}
  </section>;
}
