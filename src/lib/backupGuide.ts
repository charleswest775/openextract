import type { ExploreContext, Tab } from '../components/explore/sections';
import type { TimelineEntry, TimelineEntryType } from '../types/timeline';
import { matchesTerms, parseQuery, searchText } from './search';

export type GuideAction = { label:string; tab:Tab; entry?:TimelineEntry };
export type GuideAnswer = { text:string; actions:GuideAction[]; partial?:boolean };
type Context = Pick<ExploreContext,'data'|'index'|'unfinished'>;
const tabs: Record<TimelineEntryType,Tab> = {
  message:'messages', whatsapp:'whatsapp', call:'calls', voicemail:'voicemail',
  note:'notes', photo:'photos', browser:'browser_history'
};
const sections: [RegExp,TimelineEntryType][] = [
  [/\bwhatsapp\b/i,'whatsapp'], [/\bvoicemails?\b/i,'voicemail'], [/\b(?:messages?|texts?|imessages?)\b/i,'message'],
  [/\b(?:photos?|pictures?|videos?)\b/i,'photo'], [/\bcalls?\b/i,'call'], [/\bnotes?\b/i,'note'],
  [/\b(?:safari|web history|browser history)\b/i,'browser']
];

export function excerpt(e:TimelineEntry) {
  const text = e.message?.text || e.whatsapp?.text || e.note?.title || e.voicemail?.transcript ||
    e.photo?.filename || e.call?.direction || e.browser?.title || e.type;
  return [e.contactName, new Date(e.timestamp).toLocaleDateString(), text.slice(0,110)].filter(Boolean).join(' · ');
}

export async function guide(question:string, ctx:Context, signal:AbortSignal):Promise<GuideAnswer> {
  const q = question.trim();
  const { data, index } = ctx;
  const partial = ctx.unfinished || index.loading || !!index.messageCap || !!index.whatsappCap || Object.keys(index.errors).length > 0;
  const open = (tab:Tab, label:string):GuideAction => ({tab,label});
  const save = open('export','Save to computer');
  const all = data.map(s=>open(s.id,s.label));
  const primary = all.filter(a=>['people','messages','photos','voicemail'].includes(a.tab));
  if (/^(?:what (?:do|should|can) i do(?: next| now)?|what.s next|where (?:do i|should i) start|help|start)[?!.]*$/i.test(q)) {
    if(ctx.unfinished) return {text:'This backup stopped early. Check its details before relying on the records you see here.', actions:[open('dashboard','Backup details')],partial};
    return {text: data.some(s=>s.id==='people') ?
      'Start with People to see conversations and calls together. For a copy you can keep, choose Save to computer. You can also ask me to find a name or phrase.' :
      'Browse the timeline to see what was saved, or choose Save to computer to export a copy. You can ask me to find a name or phrase.',
      actions:[...primary.slice(0,2),open('timeline','Timeline'),save],partial};
  }
  if (/^(?:what.s (?:in|here)|what (?:is in|was backed up|did you find|does .*contain)|show (?:my )?backup|overview)/i.test(q) && !/\b(messages?|photos?|calls?|notes?)\b/i.test(q)) {
    return {text:all.length ? 'You can browse '+all.map(a=>a.label).join(', ')+'. Choose a section below or open Backup details for the full breakdown.' : 'No sections are ready yet. Check Backup details for the status of this backup.',
      actions:[...primary,open('dashboard','Backup details')],partial};
  }
  const section = sections.find(([pattern])=>pattern.test(q));
  const kind = section?.[1];
  const tab = kind && tabs[kind];
  const source = all.find(a=>a.tab===tab);
  if (/\b(save|export|print|pdf|download)\b/i.test(q) && !/^(find|search)/i.test(q)) {
    return {text:kind==='message' && source ?
      'Open Messages, choose the conversation and use Save. Choose PDF for a printable copy or Spreadsheet for a CSV file.' :
      'Choose Save to computer, select the records and format you want, then pick a destination. Saving leaves your backup intact.',
      actions:source?[source,save]:[save],partial};
  }
  const quoted = q.match(/"[^"]+"/g);
  const terms = parseQuery(quoted ? quoted.join(' ') : q.replace(/^(?:please )?(?:show me|find|look for|search for|search|show|how many|when (?:was|did)|what did|where are|can you find|can you show me)\s+/i,'')
    .replace(section?.[0] ?? /$^/,' ').replace(/\b(?:my|our|the|are|there|do|did|have|i|me|from|with|in|about|say|mentioning|mention|latest|last|recent|to|a|this|backup|and|of|for|bring|what|we|should|was|at|on)\b/gi,' ').replace(/[?!]/g,'').trim());
  if (!terms.length && !kind) return {text:'Try a name, a quoted phrase, or a task such as “How do I save messages as a PDF?”',actions:[open('timeline','Timeline')]};
  const hits: TimelineEntry[]=[];
  let count=0;
  const counting=/^how many/i.test(q);
  for (let i=0;i<index.entries.length;i++) {
    if (i && i%3000===0) await new Promise(resolve=>setTimeout(resolve,0));
    if (signal.aborted) throw new Error('Cancelled');
    const entry=index.entries[i];
    if (kind && entry.type!==kind) continue;
    if (terms.length && !matchesTerms(searchText(entry),terms)) continue;
    count++;
    if(hits.length<4) hits.push(entry);
    if(!counting && count===4) break;
  }
  const actions=hits.map(entry=>({entry,tab:tabs[entry.type],label:excerpt(entry)}));
  return {text:!count ? 'No matches in the records I could search. Try a shorter phrase or check the backup date.' :
    counting ? 'I found '+count.toLocaleString()+' matching '+(count===1?'record':'records')+' in the current index.' :
    'Here are the most recent matches. Open one to check the original.',
    actions:actions.length?actions:source?[source]:[open('dashboard','Backup details')],partial};
}
