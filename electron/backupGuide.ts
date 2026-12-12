import { spawn } from 'child_process';
import * as path from 'path';

// The helper is built and signed with the app. No paths, commands or cloud endpoints from the renderer.
export function localAnswer(request: unknown): Promise<string|null> {
  const resources = (process as NodeJS.Process & {resourcesPath?:string}).resourcesPath;
  const input = request as {question:string; evidence:string[]};
  if (process.platform !== 'darwin' || !resources ||
      typeof input?.question !== 'string' || !input.question.trim() || input.question.length>500 ||
      !Array.isArray(input.evidence) || !input.evidence.length || input.evidence.length>6 ||
      input.evidence.some(x=>typeof x!=='string'||x.length>600)) return Promise.resolve(null);
  const data = JSON.stringify({question:input.question,evidence:input.evidence});
  return new Promise(resolve=>{
    const helper = spawn(path.join(resources,'backup-guide'),[],{
      stdio:['pipe','pipe','ignore'],timeout:25000,env:{PATH:'/usr/bin:/bin'}
    });
    let answer='';
    helper.stdout.setEncoding('utf8');
    helper.stdout.on('data',chunk=>{answer+=chunk; if(answer.length>6000) helper.kill();});
    helper.on('error',()=>resolve(null));
    helper.stdin.on('error',()=>resolve(null));
    helper.on('close',code=>{
      const text=answer.trim();
      resolve(code===0 && text && text!=='unavailable' && text.length<=6000 ? text : null);
    });
    helper.stdin.end(data);
  });
}
