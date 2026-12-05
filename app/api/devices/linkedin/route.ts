import {NextRequest,NextResponse} from 'next/server';
import {deviceFromAuthorization,sb,touchDevice} from '@/lib/device-relay';
import {buildJobReport,claimLinkedIn,finishLinkedIn,saveLinkedInBatch,saveLinkedInProgress} from '@/lib/linkedin-relay';
export const runtime='nodejs';
// Finishing a big post builds its report (thumbnails, earlier reads united): it needs more than the default time
// (live 5 Dec 23:21: the report of a 3 600-reaction extraction was never written).
export const maxDuration=60;
export async function GET(req:NextRequest){
 try{
  const device=await deviceFromAuthorization(req.headers.get('authorization'));
  if(!device)return NextResponse.json({error:'Unauthorized'},{status:401});
  await touchDevice(device.id);
  // Only the LinkedIn control polls this route: it proves the app is open with the control allowed.
  await sb('/rest/v1/cmg_devices?id=eq.'+device.id,{method:'PATCH',body:JSON.stringify({linkedin_seen_at:new Date().toISOString()})}).catch(()=>{});
  const job=await claimLinkedIn(device.user_id,device.id);
  return NextResponse.json({job:job?{id:job.id,operation:job.operation,...job.payload}:null},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Unavailable'},{status:503});}
}
export async function POST(req:NextRequest){
 try{
  const device=await deviceFromAuthorization(req.headers.get('authorization'));
  if(!device)return NextResponse.json({error:'Unauthorized'},{status:401});
  const body=await req.text();
  // Big posts: 200+ comments with headlines and photo links weigh several hundred KB (live 4 Dec: 413, the job
  // stayed "running" forever). Vercel accepts up to 4.5 MB.
  if(body.length>4000000)return NextResponse.json({error:'Result too large ('+body.length+' characters)'},{status:413});
  const data=JSON.parse(body);
  if(typeof data.id!=='string'||(data.error!==undefined&&typeof data.error!=='string'))return NextResponse.json({error:'Invalid payload'},{status:400});
  if(data.progress===true){
   if(Array.isArray(data.batch))await saveLinkedInBatch(device.id,data.id,Number(data.seq),data.batch);
   // The reader's live counters (and the phone's own upload counters) travel with the saved progress.
   const counts=data.counts&&typeof data.counts==='object'&&!Array.isArray(data.counts)&&JSON.stringify(data.counts).length<4000?data.counts:undefined;
   const result=data.result&&typeof data.result==='object'&&counts?{...data.result,progress:counts}:data.result;
   return NextResponse.json(await saveLinkedInProgress(device.id,data.id,result));
  }
  const fin=await finishLinkedIn(device.id,data.id,data.result,data.error);
  const ok=fin!==false;
  // A post extraction gets its report now: the app shows the link (open, save as HTML).
  const rep=fin==='done'?await buildJobReport(device.user_id,data.id).catch(()=>undefined):undefined;
  return NextResponse.json({ok,...(rep?{reportUrl:rep.url,...(rep.file?{reportFile:rep.file}:{})}:{})},{status:ok?200:409});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:'Unavailable'},{status:503});}
}
