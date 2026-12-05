/**
 * Comments already read by the phone and kept with the job (post extractions are kept 24 hours): served page by
 * page, or one thread at a time, without running the Android extraction again.
 */
type Obj=Record<string,unknown>;
const str=(v:unknown)=>typeof v==='string'?v:'';
const norm=(s:unknown)=>str(s).normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
/** Every word of the wanted name is a word of the name ("thierry fautier" matches "Thierry Fautier, PhD"). */
export function nameMatches(name:unknown,want:string){const w=norm(want).split(' ').filter(Boolean),n=norm(name).split(' ');return w.length>0&&w.every(x=>n.includes(x));}
/** Same comment id, or the same final number ("7534…" alone matches "urn:li:comment:(activity:…,7534…)"). */
export function sameCommentId(a:unknown,b:unknown){
 const last=(x:unknown)=>(str(x).match(/(\d{8,22})\D*$/)??[])[1]??'';
 return !!str(a)&&!!str(b)&&(a===b||(!!last(a)&&last(a)===last(b)));
}
/** The comments object of a saved result: a comment read (comments array) or a full extraction (comments.comments). */
export function commentsOf(result:unknown):{box:Obj;list:Obj[]}|null{
 if(!result||typeof result!=='object'||Array.isArray(result))return null;
 const r=result as Obj;
 if(Array.isArray(r.comments))return {box:r,list:r.comments as Obj[]};
 if(r.comments&&typeof r.comments==='object'&&Array.isArray((r.comments as Obj).comments))return {box:r.comments as Obj,list:(r.comments as Obj).comments as Obj[]};
 return null;
}
const KEEP=['commentId','parentId','parentAuthor','author','authorProfileUrl','authorHeadline','isPostAuthor','isReply','time','reactionCount','replyCount','repliesRead','imageUrl'] as const;
const slim=(c:Obj,maxText:number)=>({...Object.fromEntries(KEEP.filter(k=>c[k]!=null&&c[k]!=='').map(k=>[k,c[k]])),text:str(c.text).length>maxText?str(c.text).slice(0,maxText)+'…':str(c.text)});
export type PageOpts={offset?:number;limit?:number;author?:string;thread?:string;maxText?:number};
/**
 * One page of saved comments. thread = a top-level comment (author name or comment id): that comment and all
 * its replies, checked against the reply count LinkedIn showed. author = only that person's comments.
 */
export function pageComments(result:unknown,o:PageOpts={}){
 const c=commentsOf(result);
 if(!c)return {status:'no_saved_comments' as const,note:'This saved result holds no comments.'};
 const {box,list}=c;
 const r=result as Obj;
 const post=(r.post&&typeof r.post==='object'?r.post:box.post) as Obj|undefined;
 let rows=list, thread:Obj|undefined;
 if(o.thread){
  const tops=list.filter(x=>!x.isReply&&(sameCommentId(x.commentId,o.thread)||nameMatches(x.author,o.thread!)));
  if(!tops.length)return {status:'thread_not_found' as const,note:`No top-level comment by "${o.thread}" in the saved result.`,topLevelAuthors:list.filter(x=>!x.isReply).slice(0,60).map(x=>({author:x.author,commentId:x.commentId,replyCount:x.replyCount??null}))};
  const top=tops[0];
  const replies=list.filter(x=>x.isReply&&((top.key!=null&&x.parentKey===top.key)||(top.commentId!=null&&x.parentId===top.commentId)));
  const declared=typeof top.replyCount==='number'?top.replyCount:null;
  const texts=[top,...replies].every(x=>str(x.text).trim()&&!/^[\d\s.,•·|]*$/.test(str(x.text)));
  thread={commentId:top.commentId??null,author:top.author??null,declaredReplies:declared,repliesRead:replies.length,otherMatches:tops.length-1,
   complete:declared==null?null:replies.length>=declared&&texts,
   note:declared==null?'LinkedIn showed no reply count for this comment: completeness cannot be checked.':replies.length>=declared?(texts?`All ${declared} replies were read.`:'Every reply was found but some texts are missing.'):`LinkedIn showed ${declared} replies; ${replies.length} were read.`};
  rows=[top,...replies];
 }
 if(o.author)rows=rows.filter(x=>nameMatches(x.author,o.author!));
 const limit=Math.min(200,Math.max(1,o.limit??50)), offset=Math.max(0,o.offset??0);
 const page=rows.slice(offset,offset+limit);
 return {
  status:'ok' as const,
  post:post?Object.fromEntries(['author','authorProfileUrl','postUrl','time','commentCount','reactionCount','contextActor','authorCheck'].filter(k=>post[k]!=null).map(k=>[k,post[k]])):null,
  postUrl:r.postUrl??box.postUrl??null,
  displayedCount:box.displayedCount??null,complete:box.complete??null,checks:box.checks??null,incompleteReasons:box.incompleteReasons??null,
  savedTotal:list.length,matching:rows.length,offset,limit,returned:page.length,
  nextOffset:offset+page.length<rows.length?offset+page.length:null,
  thread,
  comments:page.map(x=>slim(x,o.maxText??3000)),
 };
}

/** The post's numeric id in a LinkedIn post URL or URN ("…urn:li:activity:7534…/" or "…-activity-7534…-x"). */
export function postIdOf(v:unknown){const m=str(v).match(/(?:activity|ugcPost|share)(?::|%3A|-)(\d{8,22})/i);return m?m[1]:'';}
/**
 * A comment to reply to, located in saved reads of the same post (newest first): by comment id, or by author
 * (a top-level comment first, then a reply). Several comments by that author → ambiguous, listed.
 */
export function locateSavedComment(results:Array<{id:string;result:unknown}>,postUrl:string,want:{author?:string;id?:string}){
 const pid=postIdOf(postUrl);
 for(const row of results){
  const c=commentsOf(row.result);if(!c)continue;
  const r=row.result as Obj, post=(r.post&&typeof r.post==='object'?r.post:c.box.post) as Obj|undefined;
  const rid=postIdOf(r.postUrl)||postIdOf(c.box.postUrl)||postIdOf(post?.urn)||postIdOf(post?.postUrl);
  if(!pid||rid!==pid)continue;
  const hits=c.list.filter(x=>want.id?sameCommentId(x.commentId,want.id):nameMatches(x.author,want.author??''));
  const tops=hits.filter(x=>!x.isReply), pick=want.id?hits:(tops.length?tops:hits);
  if(!pick.length)continue;
  const desc=(x:Obj)=>({commentId:x.commentId??null,author:x.author??null,isReply:!!x.isReply,parentAuthor:x.parentAuthor??null,text:str(x.text).slice(0,280)});
  if(pick.length>1)return {status:'ambiguous' as const,jobId:row.id,candidates:pick.slice(0,10).map(desc)};
  if(!pick[0].commentId)return {status:'no_comment_id' as const,jobId:row.id,comment:desc(pick[0])};
  return {status:'found' as const,jobId:row.id,comment:desc(pick[0])};
 }
 return {status:'not_found' as const};
}

/**
 * One person once (live 5 Dec: 300 of the 314 people read on the page were also read through LinkedIn's data
 * service under another link, /in/ACoA… instead of /in/name, and counted twice, without photo). Same name and the
 * same or a shorter headline: one entry, the photo of whichever has one, the readable link kept.
 */
export function dedupePeople(people:Obj[]):Obj[]{
 const nk=(v:unknown)=>String(v??'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
 const isUrn=(u:unknown)=>/\/in\/ACoA/i.test(String(u??''));
 const byName=new Map<string,Obj[]>();
 const out:Obj[]=[];
 for(const p of people){
  const n=nk(p.name);
  const twins=n?byName.get(n)||[]:[];
  const h=nk(p.headline);
  const twin=twins.find(t=>{const th=nk(t.headline);return isUrn(t.profileUrl)!==isUrn(p.profileUrl)&&(!h||!th||th.startsWith(h.slice(0,40))||h.startsWith(th.slice(0,40)));});
  if(twin){
   for(const k of ['imageUrl','photoUrl','linkedinPhotoUrl','headline','reaction','reactionLabel','reactionIconUrl'])if(!twin[k]&&p[k])twin[k]=p[k];
   if(isUrn(twin.profileUrl)&&!isUrn(p.profileUrl)&&p.profileUrl)twin.profileUrl=p.profileUrl;
   if(String(p.headline??'').length>String(twin.headline??'').length)twin.headline=p.headline;
   continue;
  }
  out.push(p);
  if(n){twins.push(p);byName.set(n,twins);}
 }
 return out;
}
