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
