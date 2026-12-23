import { createHash } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { contestListSchema, contestOpenSchema, contestSubmissionSchema, contestSubmitSchema, contestViewSchema, desktopResultInputSchema, desktopResultResponseSchema, taskPackSchema, trialAccountSchema, trialModelSchema,
 type ContestOpen, type ContestSubmission, type ContestView, type LabFile, type DesktopResultInput, type DesktopResultResponse, type TaskPack, type TrialModel } from '@factoryze/protocol';

/** A task published by the service's administrators; its archive must match `sha256` exactly. */
export type HostedTask = TaskPack & { sha256: string; archiveBytes: number };
const maxHostedArchive = 20 * 1024 * 1024;

const messages: Record<string,string> = {
 invalid_or_expired_code: 'The code is incorrect or expired. Request a new code if needed.',
 rate_limited: 'Too many requests. Wait before trying again.',
 invalid_credit_request: 'The credit request could not be sent. Try again.',
 authentication_required: 'Your trial sign-in expired. Sign in again.', access_revoked: 'Your trial access was revoked. Sign in again or contact the owner.',
 trial_unavailable: 'Trial credit is unavailable. Check your remaining credit and its expiry.',
 email_login_not_configured: 'Email sign-in is not enabled on this trial service.',
 hosted_task_unavailable: 'This task is no longer published. Return to Home to see the current list.',
 hosted_task_corrupt: 'The downloaded task did not match the published version. Try again.',
 task_version_mismatch: 'This task changed on the service since you downloaded it, so the result was not sent. Start a new attempt to compete on the current version.',
 token_mismatch: 'The service could not match this attempt\'s token count or model with its own records, so the result was not counted.',
 result_exists: 'A different result was already sent for this attempt.',
 result_limit_reached: 'You have sent the maximum number of results for today. Try again tomorrow.',
 invalid_result: 'The service did not accept this result.',
 contest_not_found: 'This contest is no longer available.',
 contest_not_open: 'That is not possible at this point in the contest.',
 contest_not_joined: 'Join the contest first.',
 contest_name_taken: 'Another player already uses this name. Choose a different one.',
 contest_wrong_code: 'That access code is not right.',
 contest_full: 'This contest is full.',
 contest_already_solved: 'You already solved this problem.',
 contest_submission_pending: 'Your last submission is still being judged. Wait for its verdict.',
 contest_submission_limit: 'You have used all submissions for this problem.',
 contest_problem_not_opened: 'Open the problem from the contest before you submit it.',
 contest_player_removed: 'The organizer removed you from this contest.',
 contest_request_reused: 'Submit again to send your latest files.',
 contest_agent_running: 'The agent is still working. Wait for it to finish or press Stop, then submit.',
 contest_invalid_name: 'Use a name of 2 to 30 characters without an @ sign.',
 contest_invalid_files: 'The service did not accept these files. Keep the project under 200 files and 1.5 MB.'
};
export class TrialError extends Error { readonly code:string; readonly status?:number; constructor(code:string,status?:number) { super(messages[code] ?? 'The trial service is unavailable. Try again later.'); this.code=code; this.status=status; } }
/** Outcome of sending one hosted result. `unavailable` covers 404/503, other 5xx and network failures, which are shown quietly. */
export type ResultSubmission = { kind:'recorded'; response:DesktopResultResponse } | { kind:'unavailable' } | { kind:'sign_in' } | { kind:'rejected'; code:string; message:string };
export function trialOrigin(value: string): string {
 const url=new URL(value);
 if(url.username||url.password||url.search||url.hash||!['','/'].includes(url.pathname)||
  (url.protocol!=='https:' && !(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) throw new Error('Trial service must use HTTPS (loopback HTTP is allowed for development).');
 return url.origin;
}
function contestID(id:string):string{if(!/^[a-z][a-z0-9-]{2,59}$/.test(id))throw new TrialError('contest_not_found');return id;}
function contestLetter(letter:string):string{if(!/^[A-H]$/.test(letter))throw new TrialError('contest_not_found');return letter;}
export class TrialClient {
 readonly origin: string; private readonly fetcher:typeof fetch;
 constructor(origin:string,fetcher:typeof fetch=fetch){this.origin=trialOrigin(origin);this.fetcher=fetcher;}
 async call(path: string, token?: string, body?: unknown, signal?: AbortSignal, maxBytes = 65536, method?:'GET'|'POST'|'DELETE', timeoutMs = 15000): Promise<Record<string,any>> {
  const res=await this.fetcher(`${this.origin}/api/desktop${path}`,{method:method??(body===undefined?'GET':'POST'),redirect:'error',
   signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(timeoutMs)]),
   headers:{'X-Factoryze-Desktop':'1',...(token?{Authorization:`Bearer ${token}`} : {}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}).catch(()=>{throw new TrialError('service_unavailable');});
  const reader=res.body?.getReader();let raw='';let bytes=0;const decoder=new TextDecoder();
  try {if(reader)for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes)throw new TrialError('service_unavailable');raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}
  finally {await reader?.cancel().catch(()=>{});reader?.releaseLock();}
  let data:Record<string,any>;try{data=JSON.parse(raw);}catch{throw new TrialError('service_unavailable',res.status);}
  if(!res.ok){
   const code=typeof data.error?.code==='string'?data.error.code:'service_unavailable';
   throw new TrialError(res.status===401&&!['invalid_or_expired_code','access_revoked'].includes(code)?'authentication_required':code,res.status);
  }
  return data;
 }
 async account(token:string) {
  const r=await this.call('/account',token);
  const models:TrialModel[]=(Array.isArray(r.models)?r.models:[]).map((m:any)=>trialModelSchema.parse({id:m.id,maxInputTokens:m.maxInputTokens,maxOutputTokens:m.maxOutputTokens,outputParameter:m.outputParameter}));
  if(typeof r.inferenceEnabled!=='boolean'||typeof r.programEnabled!=='boolean'||!Number.isFinite(Date.parse(r.sessionExpiresAt)))throw new TrialError('service_unavailable');
  return {account:trialAccountSchema.parse(r.account),creditRequested:r.creditRequested===true,creditDeclined:r.creditDeclined===true,creditTooLow:r.creditTooLow===true,
   ...(typeof r.creditDeclineMessage==='string'&&r.creditDeclineMessage?{creditDeclineMessage:r.creditDeclineMessage.slice(0,1200)}:{}),models,sessionExpiresAt:r.sessionExpiresAt as string,inferenceEnabled:r.inferenceEnabled,programEnabled:r.programEnabled,
   maxRequestBytes:Math.min(65536,Number(r.maxRequestBytes)||65536),maxMessages:Math.min(128,Number(r.maxMessages)||128),maxTools:Math.min(32,Number(r.maxTools)||32)};
 }
 /** Contests, or null when this service does not offer them. Signed out, the public list has no `joined`. */
 async contests(token?:string) {
  const reply=await this.contestReply(()=>token?this.call('/contests',token,undefined,undefined,1_048_576):this.publicCatalog('/api/contests',1_048_576));
  return reply&&this.contestParse(contestListSchema,reply);
 }
 async contest(id:string,token?:string):Promise<ContestView> {
  const path=`/contests/${contestID(id)}`;
  if(token)return this.contestParse(contestViewSchema,await this.call(path,token,undefined,undefined,4_194_304));
  const [main,standings]=await Promise.all([this.publicCatalog(`/api${path}`,1_048_576),this.publicCatalog(`/api${path}/standings`,4_194_304)]).catch(error=>{
   throw error instanceof TrialError&&error.status===404?new TrialError('contest_not_found',404):error;});
  return this.contestParse(contestViewSchema,{...main,player:null,standings});
 }
 async joinContest(token:string,id:string,name:string,code:string):Promise<void> {await this.call(`/contests/${contestID(id)}/join`,token,{name,code},undefined,4_194_304);}
 async leaveContest(token:string,id:string):Promise<void> {await this.call(`/contests/${contestID(id)}/leave`,token,{},undefined,4_194_304);}
 async openContestProblem(token:string,id:string,letter:string):Promise<ContestOpen> {
  return this.contestParse(contestOpenSchema,await this.call(`/contests/${contestID(id)}/problems/${contestLetter(letter)}/open`,token,{},undefined,4_194_304,'POST',60000));
 }
 /** Safe to repeat: the service records one submission per request id. */
 async submitContest(token:string,id:string,letter:string,input:{requestId:string;files:LabFile[]},retryMs=1500):Promise<ContestSubmission> {
  const body=contestSubmitSchema.parse(input);
  for(let attempt=0;;attempt++){
   try{return this.contestParse(contestSubmissionSchema,(await this.call(`/contests/${contestID(id)}/problems/${contestLetter(letter)}/submit`,token,body,undefined,262_144,'POST',30000)).submission);}
   catch(error){if(attempt>=2||!(error instanceof TrialError)||(error.status!==undefined&&error.status<500))throw error;}
   await new Promise(resolve=>setTimeout(resolve,retryMs));
  }
 }
 async contestSubmission(token:string,id:string,submission:string):Promise<{submission:ContestSubmission;judgeOnline:boolean}> {
  if(!/^[a-f0-9]{24}$/.test(submission))throw new TrialError('contest_not_found');
  const reply=await this.call(`/contests/${contestID(id)}/submissions/${submission}`,token,undefined,undefined,262_144);
  return {submission:this.contestParse(contestSubmissionSchema,reply.submission),judgeOnline:reply.judgeOnline===true};
 }
 private async contestReply(load:()=>Promise<Record<string,any>>) {
  try{return await load();}catch(error){if(error instanceof TrialError&&error.status===404)return null;throw error;}
 }
 private contestParse<T>(schema:{safeParse(value:unknown):{success:true;data:T}|{success:false}},value:unknown):T {
  const parsed=schema.safeParse(value);if(!parsed.success)throw new TrialError('service_unavailable');return parsed.data;
 }
 /** Enabled hosted tasks for a signed-in account. Malformed entries are skipped rather than trusted. */
 async tasks(token:string):Promise<HostedTask[]> {
  return this.parseTasks(await this.call('/tasks',token,undefined,undefined,8_388_608));
 }
 /** Public catalog metadata is visible without a session; starting a hosted task still requires sign-in. */
 async publicTasks():Promise<HostedTask[]> {
  return this.parseTasks(await this.publicCatalog('/api/tasks',8_388_608));
 }
 async publicTasksPage(input:{query:string;topic:string;after:string;limit:number}):Promise<{tasks:HostedTask[];nextCursor:string}> {
  if(input.query.length>80||input.topic.length>40||input.after.length>100||!Number.isInteger(input.limit)||input.limit<1||input.limit>50)throw new TrialError('service_unavailable');
  const params=new URLSearchParams({limit:String(input.limit)});
  if(input.query)params.set('q',input.query);
  if(input.topic)params.set('topic',input.topic);
  if(input.after)params.set('after',input.after);
  const data=await this.publicCatalog(`/api/tasks/search?${params}`,2_097_152);
  if(!Array.isArray(data.tasks)||data.tasks.length>input.limit)throw new TrialError('service_unavailable');
  if(typeof data.nextCursor!=='string'||(data.nextCursor!==''&&!/^[a-z][a-z0-9-]{0,99}$/.test(data.nextCursor)))throw new TrialError('service_unavailable');
  return {tasks:this.parseTasks(data),nextCursor:data.nextCursor};
 }
 async publicTaskTopics():Promise<{id:string;count:number}[]> {
  const data=await this.publicCatalog('/api/tasks/topics',262_144);
  if(!Array.isArray(data.topics)||data.topics.length>1000||!data.topics.every((item:any)=>item&&
    typeof item.id==='string'&&(item.id==='__untagged'||/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(item.id))&&
    Number.isSafeInteger(item.count)&&item.count>0))throw new TrialError('service_unavailable');
  return data.topics;
 }
 async publicTask(id:string):Promise<HostedTask> {
  if(!/^[a-z][a-z0-9-]{0,99}$/.test(id))throw new TrialError('hosted_task_unavailable');
  const data=await this.publicCatalog(`/api/tasks/${encodeURIComponent(id)}`,65_536);
  const item=this.parseTasks({tasks:[data]})[0];
  if(!item||item.id!==id)throw new TrialError('hosted_task_unavailable');
  return item;
 }
 private async publicCatalog(path:string,maxBytes:number):Promise<Record<string,any>> {
  const response=await this.fetcher(`${this.origin}${path}`,{redirect:'error',signal:AbortSignal.timeout(15000)}).catch(()=>{throw new TrialError('service_unavailable');});
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw new TrialError(response.status===404?'hosted_task_unavailable':'service_unavailable',response.status);}
  const reader=response.body?.getReader(),decoder=new TextDecoder();let raw='',bytes=0;
  try{if(reader)for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes)throw new TrialError('service_unavailable');raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}
  finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}
  try{return JSON.parse(raw);}catch{throw new TrialError('service_unavailable');}
 }
 private parseTasks(r:Record<string,any>):HostedTask[] {
  const result:HostedTask[]=[];
  for(const item of Array.isArray(r.tasks)?r.tasks:[]){
   if(!item||typeof item!=='object')continue;
   const {sha256,archiveBytes,...pack}=item as Record<string,unknown>,parsed=taskPackSchema.safeParse(pack);
   if(parsed.success&&!parsed.data.retired&&typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)&&Number.isSafeInteger(archiveBytes)&&(archiveBytes as number)>0&&(archiveBytes as number)<=maxHostedArchive)
    result.push({...parsed.data,sha256,archiveBytes:archiveBytes as number});
  }
  return result;
 }
 /** Sends one self-reported result for a hosted attempt. Never throws for service or network conditions. */
 async submitResult(token:string,input:DesktopResultInput):Promise<ResultSubmission> {
  const body=desktopResultInputSchema.parse(input);
  try{
   const data=await this.call('/results',token,body,undefined,65536,'POST');
   const parsed=desktopResultResponseSchema.safeParse(data);
   return parsed.success?{kind:'recorded',response:parsed.data}:{kind:'unavailable'};
  }catch(error){
   if(!(error instanceof TrialError))return {kind:'unavailable'};
   if(error.status===401||error.code==='authentication_required'||error.code==='access_revoked')return {kind:'sign_in'};
   if(error.status===409||error.status===429||(error.status===400&&error.code==='invalid_result'))
    return {kind:'rejected',code:error.code,message:messages[error.code]??'The service did not accept this result.'};
   return {kind:'unavailable'};
  }
 }
 /** Downloads a hosted task's archive and writes it only if its size and SHA-256 match the catalog entry. */
 async downloadTask(token:string,task:HostedTask,destination:string,signal?:AbortSignal):Promise<void> {
  const res=await this.fetcher(`${this.origin}/api/desktop/tasks/${encodeURIComponent(task.id)}/archive`,{redirect:'error',
   signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(120000)]),headers:{'X-Factoryze-Desktop':'1',Authorization:`Bearer ${token}`}}).catch(()=>{throw new TrialError('service_unavailable');});
  if(!res.ok){await res.body?.cancel().catch(()=>{});throw new TrialError(res.status===401?'authentication_required':res.status===404?'hosted_task_unavailable':'service_unavailable');}
  const reader=res.body?.getReader(),chunks:Uint8Array[]=[],hash=createHash('sha256');let bytes=0;
  try{if(reader)for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>task.archiveBytes)throw new TrialError('hosted_task_corrupt');hash.update(value);chunks.push(value);}}
  finally{await reader?.cancel().catch(()=>{});reader?.releaseLock();}
  if(bytes!==task.archiveBytes||hash.digest('hex')!==task.sha256)throw new TrialError('hosted_task_corrupt');
  try{await writeFile(destination,Buffer.concat(chunks),{mode:0o600,flag:'wx'});}catch(error){await rm(destination,{force:true});throw error;}
 }
}
