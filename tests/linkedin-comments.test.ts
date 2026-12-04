/** Saved comments served page by page / by thread, and the compact view of a big comment read (unit tests). */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pageComments,sameCommentId,nameMatches} from '../lib/linkedin-comments.ts';
import {assistantView} from '../lib/linkedin-reactions.ts';

type O=Record<string,unknown>;
const top=(n:number,author:string,o:O={})=>({key:'k'+n,commentId:`urn:li:comment:(activity:7534187042025480192,75342000000000${1000+n})`,author,text:`Commentaire ${n} (fixture).`,isReply:false,...o});
const rep=(n:number,parent:O,author:string)=>({key:'k'+n,commentId:`urn:li:comment:(activity:7534187042025480192,75342000000000${1000+n})`,author,text:`Réponse ${n} (fixture).`,isReply:true,parentKey:parent.key,parentId:parent.commentId,parentAuthor:parent.author});
const th=top(1,'Thierry Fautier',{replyCount:8,repliesRead:8});
const others=Array.from({length:40},(_,i)=>top(100+i,'Personne '+i));
const replies=Array.from({length:8},(_,i)=>rep(11+i,th,'Réponse '+(i+1)));
const saved={status:'ok',postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7534187042025480192/',post:{author:'Arthur Mensch',contextActor:'Alfonso Villegas',commentCount:49},
 comments:[th,...replies,...others],displayedCount:49,complete:true,checks:{countMatches:true,textsClean:true,threadsComplete:true,authorVerified:true},reportUrl:'https://seo.cammicgo.com/r/x'};

test('saved comments: pages with nextOffset, without a new extraction', ()=>{
  const p1=pageComments(saved,{offset:0,limit:20}) as O&{comments:O[]};
  assert.equal(p1.status,'ok');
  assert.equal(p1.savedTotal,49);
  assert.equal(p1.returned,20);
  assert.equal(p1.nextOffset,20);
  const p3=pageComments(saved,{offset:40,limit:20}) as O;
  assert.equal(p3.returned,9);
  assert.equal(p3.nextOffset,null);
  assert.equal((p1.post as O).author,'Arthur Mensch');
});

test('saved comments: one thread by author name or comment id, checked against its reply count', ()=>{
  for(const thread of ['thierry fautier','753420000000001001',th.commentId as string]){
    const t=pageComments(saved,{thread}) as O&{comments:O[];thread:O};
    assert.equal(t.status,'ok',thread);
    assert.equal(t.comments.length,9);
    assert.equal(t.comments[0].author,'Thierry Fautier');
    assert.deepEqual([t.thread.declaredReplies,t.thread.repliesRead,t.thread.complete],[8,8,true]);
  }
  const missing={...saved,comments:[th,...replies.slice(0,6),...others]};
  const t=pageComments(missing,{thread:'Thierry Fautier'}) as O&{thread:O};
  assert.equal(t.thread.complete,false);
  assert.match(String(t.thread.note),/8 replies; 6 were read/);
  const nf=pageComments(saved,{thread:'Inconnu Total'}) as O;
  assert.equal(nf.status,'thread_not_found');
});

test('saved comments: full extraction shape (comments.comments) and author filter', ()=>{
  const full={status:'ok',post:{author:'Arthur Mensch'},comments:{status:'ok',comments:saved.comments,displayedCount:49,complete:true},reactions:{people:[]}};
  const r=pageComments(full,{author:'Personne 3'}) as O&{comments:O[]};
  assert.equal(r.matching,1);
  assert.equal(r.comments[0].author,'Personne 3');
  assert.equal(pageComments({status:'ok'}).status,'no_saved_comments');
  assert.equal(sameCommentId('7534200000000001001','urn:li:comment:(activity:1,7534200000000001001)'),true);
  assert.equal(nameMatches('Thierry Fautier, PhD','thierry  FAUTIER'),true);
});

test('compact view of a big comment read keeps the comments (was comments: null)', ()=>{
  const big={...saved,comments:saved.comments.map(c=>({...c,text:String(c.text).repeat(60)}))};
  const v=assistantView(big) as O&{comments:O&{comments:O[]}};
  assert.equal(v.compact,true);
  assert.ok(v.comments,'comments kept');
  assert.equal(v.comments.comments.length,49);
  assert.equal(v.comments.complete,true);
  assert.deepEqual(v.comments.checks,saved.checks);
  assert.equal(v.comments.comments[0].replyCount,8);
  assert.equal((v.post as O).author,'Arthur Mensch');
  assert.equal((v.post as O).contextActor,'Alfonso Villegas');
});

test('reply target located by author in saved reads of the same post (never another post)', async ()=>{
  const {locateSavedComment,postIdOf}=await import('../lib/linkedin-comments.ts');
  assert.equal(postIdOf('https://www.linkedin.com/posts/arthur-mensch_x-activity-7534187042025480192-AbCd'),'7534187042025480192');
  const other={id:'j-other',result:{...saved,postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7111111111111111111/'}};
  const rows=[other,{id:'j1',result:saved}];
  const f=locateSavedComment(rows,'https://www.linkedin.com/feed/update/urn:li:activity:7534187042025480192/',{author:'Thierry Fautier'});
  assert.equal(f.status,'found');
  assert.equal(f.jobId,'j1');
  assert.equal((f as {comment:O}).comment.commentId,th.commentId);
  const r=locateSavedComment(rows,'https://www.linkedin.com/feed/update/urn:li:activity:7534187042025480192/',{author:'Réponse 3'});
  assert.equal(r.status,'found','a reply can be targeted too');
  assert.equal((r as {comment:O}).comment.isReply,true);
  const two={id:'j2',result:{...saved,comments:[th,top(2,'Thierry Fautier'),...replies]}};
  assert.equal(locateSavedComment([two],saved.postUrl,{author:'Thierry Fautier'}).status,'ambiguous');
  assert.equal(locateSavedComment(rows,'https://www.linkedin.com/feed/update/urn:li:activity:7999999999999999999/',{author:'Thierry Fautier'}).status,'not_found');
  assert.equal(locateSavedComment(rows,saved.postUrl,{id:'753420000000001001'}).status,'found');
});

test('report (live 20:13): 29 comments of 221 with no completeness known is never "Complet"; counters with coverage; LinkedIn limit shown', async ()=>{
  const {reportPayload,reportStatus,reportHtml}=await import('../lib/linkedin-reactions.ts');
  const B='https://seo.cammicgo.com';
  const comments=Array.from({length:29},(_,i)=>({commentId:'c'+i,author:'P'+i,authorProfileUrl:'https://www.linkedin.com/in/p'+i+'/',text:'t'+i}));
  const people=Array.from({length:30},(_,i)=>({name:'R'+i,profileUrl:'https://www.linkedin.com/in/r'+i+'/',reaction:'like'}));
  const p=reportPayload({status:'ok',uiLang:'fr',postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7534187042025480192/',post:{author:'Arthur Mensch',commentCount:221},comments:{comments,complete:null},reactions:{people,expectedTotal:4889,complete:false,inaccessible:4859,limitNote:'LinkedIn gives at most about 3 000 people per reaction list.'}},B)!;
  assert.equal(reportStatus(p),'partial');
  const html=reportHtml(p,B);
  assert.match(html,/29 \/ 221 \(13,1 %\)/);
  assert.match(html,/30 \/ 4889 \(0,6 %\)/);
  assert.match(html,/at most about 3 000 people/);
  assert.doesNotMatch(html,/<span class="stp complete">/);
});

test('report: reposts and each reaction type against LinkedIn totals from the page data', async ()=>{
  const {reportPayload,reportHtml}=await import('../lib/linkedin-reactions.ts');
  const B='https://seo.cammicgo.com';
  const people=[...Array.from({length:20},(_,i)=>({name:'L'+i,profileUrl:'https://www.linkedin.com/in/l'+i+'/',reaction:'like'})),...Array.from({length:3},(_,i)=>({name:'C'+i,profileUrl:'https://www.linkedin.com/in/c'+i+'/',reaction:'celebrate'}))];
  const p=reportPayload({status:'ok',uiLang:'fr',post:{author:'Arthur Mensch',repostCount:57,reactionTypeCounts:{like:40,celebrate:3}},reactions:{people,expectedTotal:43,complete:false}},B)!;
  const html=reportHtml(p,B);
  assert.match(html,/<b>57<\/b><span>Republications<\/span>/);
  assert.match(html,/J’aime 20 \/ 40 \(50 %\)/);
  assert.match(html,/Bravo 3 \/ 3 \(100 %\)/);
});
