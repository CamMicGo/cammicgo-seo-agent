/* eslint-disable @typescript-eslint/no-explicit-any -- jsdom windows and the injected reader are untyped */
/**
 * FIXTURE tests of the LinkedIn reader shipped in the Android app
 * (android-kamiko/app/src/main/assets/linkedin/cmg-li.js). They run the exact shipped script on saved,
 * fictional LinkedIn-like pages in jsdom. They are NOT live tests: they prove the logic on known layouts,
 * not that LinkedIn currently serves these layouts. Live checks are in tests/live/linkedin-live.md.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

const plain=(v:unknown)=>JSON.parse(JSON.stringify(v));
const LIB=readFileSync(new URL('../android-kamiko/app/src/main/assets/linkedin/cmg-li.js',import.meta.url),'utf8');
const fixture=(name:string)=>readFileSync(new URL('./fixtures/linkedin/'+name,import.meta.url),'utf8');
const BLOCK=/^(DIV|P|LI|UL|OL|H[1-6]|SECTION|ARTICLE|HEADER|FOOTER|MAIN|NAV|ASIDE|TABLE|TR|FORM|BLOCKQUOTE)$/;

type Li={[k:string]:any};
function page(name:string,url:string,opts:{html?:string;before?:(w:any)=>void}={}){
  const dom=new JSDOM(opts.html??fixture(name),{url,runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w:any){
    w.__cmgLiNoLayout=true;w.__cmgLiDelayScale=0.02;
    // jsdom has no layout, so no innerText: approximate it (block elements start new lines, hidden ones are skipped).
    const it=(n:any):string=>{if(n.nodeType===3)return n.data;if(n.nodeType!==1)return '';if(n.hidden||/display:\s*none/.test(n.getAttribute('style')||''))return '';if(/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName))return '';if(n.tagName==='BR')return '\n';const s=[...n.childNodes].map(it).join('');return BLOCK.test(n.tagName)?'\n'+s+'\n':s;};
    Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return it(this).replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n+/g,'\n').trim();}});
    opts.before?.(w);
  }});
  const w=dom.window as any;
  w.eval(LIB);
  return {w,li:w.__cmgLi as Li};
}
const noForbiddenClicks=(w:any)=>{
  assert.equal(w.__overflowClicked,undefined,'an overflow (three dots) menu was clicked');
  assert.equal(w.__likeClicked,undefined,'a reaction button was clicked');
};

// ------------------------------------------------------------------ click safety (unit)
test('unit: overflow menus are recognised in several languages and layouts', ()=>{
  const {w,li}=page('search-no-results.html','https://www.linkedin.com/search/results/content/?keywords=x');
  const make=(html:string)=>{const d=w.document.createElement('div');d.innerHTML=html;w.document.body.appendChild(d);return d.firstElementChild;};
  for(const html of [
    '<button>More options for comment</button>',
    '<button aria-label="See more options for comment by Tom Ricard">x</button>',
    '<button aria-label="Plus d’options pour le commentaire de Sara">⋯</button>',
    '<button aria-label="Ouvrir le menu de commandes pour la publication">x</button>',
    '<button aria-haspopup="true">Voir</button>',
    '<button><svg data-test-icon="overflow-web-ios-small"></svg></button>',
    '<button>…</button>',
    '<button class="comment-options-trigger">x</button>',
  ])assert.equal(li._test.isOverflow(make(html)),true,html);
  for(const html of ['<button>Load more comments</button>','<button>Voir 2 réponses</button>','<button>Afficher plus de commentaires</button>','<button aria-label="14 réactions">14</button>','<button aria-label="Commenter">Commenter</button>'])
    assert.equal(li._test.isOverflow(make(html)),false,html);
  assert.equal(li._test.refusal(make('<button aria-label="Réagir avec J’aime" aria-pressed="false">J’aime</button>'),'open_reactions'),'reaction_toggle');
  assert.equal(li._test.refusal(make('<button>Supprimer</button>'),'expand_comments'),'unsafe_action');
});

test('unit: reaction types from labels, SVG traits and LinkedIn internal names (6 types, FR/EN)', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const c=li._test.classifyReaction;
  for(const [s,t] of [['Like','like'],['J’aime','like'],['Celebrate','celebrate'],['Bravo','celebrate'],['praise-consumption-small','celebrate'],['Support','support'],['Soutien','support'],['appreciation-consumption-small','support'],['Love','love'],['J’adore','love'],['empathy-consumption-small','love'],['Insightful','insightful'],['Instructif','insightful'],['interest-consumption-small','insightful'],['Funny','funny'],['Drôle','funny'],['entertainment-consumption-small','funny']])
    assert.equal(c(s),t,s);
  assert.equal(li._test.reactionTotal({getAttribute:(n:string)=>n==='aria-label'?'Tom Ricard et 13 autres personnes':'',innerText:''}),14);
  assert.equal(li._test.parseCount('1 234 réactions'),1234);
  assert.equal(li._test.parseCount('1,2 k'),1200);
  assert.equal(li._test.parseCount('Tous les 1 267 1 267'),1267,'a label read twice is not one big number');
  assert.equal(li._test.parseCount('1 118'),1118);
  assert.equal(li._test.parseCount('2609'),2609);
  assert.equal(li._test.parseCount('1,267 reactions'),1267);
  assert.equal(li._test.urnFromString('https://www.linkedin.com/posts/carla-dupont_design-activity-7311111111111111111-AbCd'),'urn:li:activity:7311111111111111111');
});

// ------------------------------------------------------------------ search
test('fixture: post search on the new layout finds posts without data-urn, filters by author, ranks keywords', async ()=>{
  const {w,li}=page('search-sdui-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  const r=await li.searchPosts({keywords:'graphismes ray tracing PBR 4K',author:'Alice Martin',limit:10,scrolls:0});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.unfiltered,3,'three posts on the page');
  assert.equal(r.posts.length,2,'two posts by the author');
  const top=r.posts[0];
  assert.equal(top.author,'Alice Martin');
  assert.equal(top.authorProfileUrl,'https://www.linkedin.com/in/alice-martin-123/');
  assert.match(top.authorPhotoUrl,/profile-displayphoto/);
  assert.equal(top.authorHeadline,'Développeuse moteur 3D chez Studio Nord');
  assert.match(top.text,/ray tracing, rendu PBR/);
  assert.equal(top.imageCount,4);
  assert.equal(top.reactionCount,14);
  assert.equal(top.commentCount,3);
  assert.ok(top.match.score>r.posts[1].match.score);
  assert.equal(top.postUrl,'https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000001/','URN of the text block (tracking scope) attached to the whole post');
  assert.equal(top.time,'3 j');
  assert.ok(!/Développeuse/.test(top.text),'headline not mixed into the text');
  assert.equal(r.posts[1].postUrl,'','no URN anywhere: no URL invented');
  noForbiddenClicks(w);
});

const videoPost=(timer:string,body=true,author='Mistral AI',text='Découvrez Mistral Studio, notre nouvelle plateforme pour créer des agents en production.')=>`
  <div role="listitem" class="x9f2a">
   <div class="a1b2"><a href="https://www.linkedin.com/company/mistralai/"><img src="https://media.licdn.com/dms/image/v2/m/company-logo_100_100/0.jpg" alt="${author}"></a>
    <div><a href="https://www.linkedin.com/company/mistralai/"><div><span>${author}</span></div></a><div>1 024 567 abonnés</div><div>3 sem •</div></div></div>
   ${body?`<div><span dir="ltr">${text}</span></div>`:''}
   <div class="video-js vjs-paused" data-vjs-player><video src="blob:x"></video>
    <div class="vjs-control-bar"><button class="vjs-play-control"><span dir="ltr">Play</span></button><button><span dir="ltr">Pause</span></button>
     <div class="vjs-current-time"><span dir="ltr">${timer}</span></div><div class="vjs-remaining-time">Remaining time -1:02</div><div>Loaded: 45%</div>
     <button><span dir="ltr">Unmute</span></button><button><span dir="ltr">Fullscreen</span></button></div></div>
   <div><button aria-label="1 267 réactions">1 267</button><button aria-label="88 commentaires">88 commentaires</button></div>
   <div><button aria-label="Réagir avec J’aime" aria-pressed="false" onclick="window.__likeClicked=true">J’aime</button><button aria-label="Commenter">Commenter</button><button>Republier</button><button>Envoyer</button></div>
  </div>`;
const searchPage=(items:string)=>`<!doctype html><html lang="fr"><body><header><nav><a href="https://www.linkedin.com/in/me-user/">Vous</a></nav></header><main><div role="list">${items}</div></main></body></html>`;

test('fixture: a video post keeps its text, not the player controls', async ()=>{
  const {w,li}=page('','https://www.linkedin.com/search/results/content/?keywords=mistral%20studio',{html:searchPage(videoPost('0:05 / 1:30'))});
  const r=await li.searchPosts({keywords:'Mistral Studio',author:'Mistral AI',scrolls:0});
  assert.equal(r.posts.length,1);
  const p=r.posts[0];
  assert.match(p.text,/Découvrez Mistral Studio/);
  assert.ok(!/Play|Pause|Fullscreen|Unmute|Loaded|0:05/.test(p.text),p.text);
  assert.equal(p.reactionCount,1267);
  assert.equal(p.video,true);
  noForbiddenClicks(w);
});

test('fixture: the same video post seen with different player times is one post, and is read without ambiguity', async ()=>{
  const html=searchPage(videoPost('0:05 / 1:30')+videoPost('0:41 / 1:30')+videoPost('1:12 / 1:30',false)+videoPost('1:20 / 1:30',false));
  const {li}=page('','https://www.linkedin.com/search/results/content/?keywords=mistral%20studio',{html});
  const r=await li.searchPosts({keywords:'Mistral Studio',author:'Mistral AI',scrolls:0});
  assert.equal(r.posts.length,1,JSON.stringify(r.posts.map((x:Li)=>x.text)));
  assert.ok(r.posts[0].duplicatesMerged>=1);
  const m=li.markTarget({keywords:'Mistral Studio',author:'Mistral AI'});
  assert.equal(m.marked,true,JSON.stringify(m.candidates));
});

test('fixture: two different posts of the same author stay two posts', async ()=>{
  const html=searchPage(videoPost('0:05 / 1:30')+videoPost('0:10 / 2:00',true,'Mistral AI','Mistral Medium 3 est disponible dans Le Chat et sur La Plateforme dès aujourd’hui.'));
  const {li}=page('','https://www.linkedin.com/search/results/content/?keywords=mistral',{html});
  const r=await li.searchPosts({keywords:'Mistral',author:'Mistral AI',scrolls:0});
  assert.equal(r.posts.length,2);
});

test('unit: player lines are dropped only from video posts', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  assert.equal(li._test.cleanPostText('Bonjour\nPlay\n0:12 / 1:30\nFullscreen\nLoaded: 45%',true),'Bonjour');
  assert.equal(li._test.cleanPostText('Play\nLe jeu',false),'Play\nLe jeu');
  assert.equal(li._test.postKey({author:'A',text:'Texte 0:05'}),li._test.postKey({author:'A',text:'Texte 0:41'}));
});

test('fixture: post URN read from any attribute (componentkey)', async ()=>{
  const {li}=page('search-sdui-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  const r=await li.searchPosts({keywords:'conférence',author:'Bruno',scrolls:0});
  assert.equal(r.posts.length,1);
  assert.equal(r.posts[0].postUrl,'https://www.linkedin.com/feed/update/urn:li:activity:7300000000000000002/');
});

test('fixture: "no results" and "extraction failure" are told apart', async ()=>{
  const a=page('search-no-results.html','https://www.linkedin.com/search/results/content/?keywords=zzz');
  const none=await a.li.searchPosts({keywords:'zzz',scrolls:0,firstWait:50});
  assert.equal(none.status,'no_results');
  const b=page('unrecognized-layout.html','https://www.linkedin.com/search/results/content/?keywords=zzz');
  const broken=await b.li.searchPosts({keywords:'zzz',scrolls:0,firstWait:50});
  assert.equal(broken.status,'extraction_failed');
  assert.ok(broken.diagnostics.dom,'structure diagnostics returned for a layout change');
  assert.ok(broken.diagnostics.page.bodyLength>1000);
});

test('fixture: no matching author is reported with the authors that were seen', async ()=>{
  const {li}=page('search-sdui-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  const r=await li.searchPosts({keywords:'graphismes',author:'Personne Inconnue',scrolls:0});
  assert.equal(r.status,'no_matching_post');
  assert.ok(r.authorsOnPage.some((a:string)=>a.startsWith('Alice Martin')));
});

// ------------------------------------------------------------------ feed
test('fixture: mobile feed extraction (plain buttons, slug permalinks, reshare, suggestion card ignored)', async ()=>{
  const {li}=page('feed-mobile-en.html','https://www.linkedin.com/feed/');
  const r=await li.collectPosts({limit:20,scrolls:0});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.deepEqual(plain(r.posts.map((p:Li)=>p.author)),['Carla Dupont','Acme Tools','Eva Lind','Farid K.']);
  assert.equal(r.posts[0].postUrl,'https://www.linkedin.com/feed/update/urn:li:activity:7311111111111111111/');
  assert.equal(r.posts[0].reactionCount,12);
  assert.equal(r.posts[0].commentCount,4);
  assert.equal(r.posts[2].postUrl,'https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222299/');
  assert.match(r.posts[3].text,/remote work/);
});

// ------------------------------------------------------------------ comments
test('fixture: comments on a desktop post — expansion, nested replies, Author badge, photos, no menu click', async ()=>{
  const {w,li}=page('post-comments-desktop-en.html','https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/');
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/'});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.opened,'already_open');
  const by=(n:string)=>r.comments.find((c:Li)=>c.author===n);
  assert.deepEqual(plain(r.comments.map((c:Li)=>c.author)),['Tom Ricard','Sara Benali','Alice Martin','Jules Moreau','Nina Perez','Marc Olivier','Léa Fontaine']);
  assert.equal(r.displayedCount,7);
  assert.equal(r.complete,true);
  assert.equal(by('Tom Ricard').text,'Great breakdown, the PBR part is spot on.');
  assert.equal(by('Tom Ricard').authorProfileUrl,'https://www.linkedin.com/in/tom-ricard/');
  assert.match(by('Tom Ricard').authorPhotoUrl,/tom\/profile-displayphoto/);
  assert.equal(by('Tom Ricard').authorHeadline,'Lead developer');
  assert.equal(by('Tom Ricard').time,'2h');
  assert.equal(by('Tom Ricard').reactionCount,2);
  assert.equal(by('Tom Ricard').commentId,'urn:li:comment:(activity:7322222222222222222,7400000000000000001)');
  assert.match(by('Sara Benali').text,/2 MB constant buffers/);
  const reply=by('Alice Martin');
  assert.equal(reply.isReply,true);
  assert.equal(reply.parentAuthor,'Sara Benali');
  assert.equal(reply.parentId,by('Sara Benali').commentId);
  assert.equal(reply.isPostAuthor,true,'Author badge kept as a flag');
  assert.equal(reply.author,'Alice Martin','badge never replaces the name');
  assert.equal(by('Nina Perez').parentAuthor,'Jules Moreau','collapsed reply opened and threaded');
  assert.equal(by('Sara Benali').isPostAuthor,false,'a mention of the author in the text is not the badge');
  assert.ok(r.expandClicks>=2);
  noForbiddenClicks(w);
  assert.ok(!li._test.clickLog.some((c:Li)=>/options|menu/i.test(c.label)&&!c.refused),'no menu click attempted');
});

test('fixture: comment sheet open over search results is read in place (no navigation, no menu click)', async ()=>{
  const {w,li}=page('search-comment-sheet-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  assert.equal(li.targetOpen({}).open,true,'caller must not navigate away');
  const r=await li.readComments({});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.scope,'open_panel');
  assert.deepEqual(plain(r.comments.map((c:Li)=>[c.author,c.isReply,c.parentAuthor])),[['Tarik Mezza',false,null],['Sara Benali',false,null],['Alice Martin',true,'Sara Benali']]);
  const alice=r.comments[2];
  assert.equal(alice.isPostAuthor,true);
  assert.equal(alice.authorHeadline,'Développeuse moteur 3D');
  assert.equal(alice.reactionCount,1);
  assert.equal(r.comments[0].reactionCount,3);
  assert.equal(r.comments[0].text,'Impressionnant, surtout les reflets en temps réel.');
  noForbiddenClicks(w);
});

test('fixture: comments are opened with the comment control of the right post, never a menu', async ()=>{
  // Same page with the sheet closed: the reader must click "Commenter" (or the counter) of the matching post.
  const html=fixture('search-comment-sheet-fr.html').replace('<div role="dialog" aria-modal="true" class="sheet">','<div id="sheet" role="dialog" aria-modal="true" class="sheet" hidden>')
    .replace('</body>','<script>document.querySelectorAll("#results .r")[0].querySelectorAll("button")[1].onclick=function(){document.getElementById("sheet").hidden=false};document.querySelectorAll("#results .r")[1].querySelectorAll("button")[1].onclick=function(){window.__wrongPost=true};</script></body>');
  const {w,li}=page('','https://www.linkedin.com/search/results/content/?keywords=graphismes',{html});
  const r=await li.readComments({keywords:'graphismes ray tracing',author:'Alice Martin'});
  assert.equal(r.status,'ok',JSON.stringify(r));
  assert.equal(r.opened,'clicked_comment');
  assert.equal(w.__wrongPost,undefined);
  assert.equal(r.comments.length,3);
  noForbiddenClicks(w);
});

// ------------------------------------------------------------------ reactions
test('fixture: reactions — count control (not Like), 6 categories, lazy loading, dedup, complete', async ()=>{
  const {w,li}=page('post-reactions-fr.html','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/');
  const r=await li.readReactions({});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.expectedTotal,14);
  assert.equal(r.retrieved,14,'14 unique people despite reading every tab');
  assert.deepEqual(plain(r.byType),{like:8,celebrate:2,support:1,love:1,insightful:1,funny:1});
  assert.equal(r.complete,true);
  assert.equal(r.missing.length,0);
  const p=r.people.find((x:Li)=>x.name==='Personne 9');
  assert.equal(p.profileUrl,'https://www.linkedin.com/in/person-9/');
  assert.match(p.photoUrl,/person-9\/profile-displayphoto/);
  assert.equal(p.headline,'Métier numéro 9');
  assert.equal(p.reaction,'celebrate');
  assert.equal(p.reactionFromIcon,'celebrate','SVG trait classification agrees with the tab');
  assert.equal(r.people.find((x:Li)=>x.name==='Personne 1').reactionIconUrl,'https://static.licdn.com/aero-v1/sc/h/8ekq8gho1ruaf8i7f86vd1ftt','LinkedIn reaction picture kept');
  assert.equal(r.reactionIcons.like,'https://static.licdn.com/aero-v1/sc/h/8ekq8gho1ruaf8i7f86vd1ftt');
  assert.equal(r.categories.length,7);
  noForbiddenClicks(w);
});

const bgPost=`<main><div componentkey="urn:li:activity:7344444444444444444"><div><a href="https://www.linkedin.com/company/mistralai/">Mistral AI</a></div><div><span dir="ltr">Découvrez Mistral Studio.</span></div><div><button aria-label="5 réactions">5</button></div></div></main>`;
const LIKE='<img alt="like" src="https://static.licdn.com/aero-v1/sc/h/8ekq8gho1ruaf8i7f86vd1ftt" width="16">';
const linkRow=(i:number)=>`<li><a href="https://www.linkedin.com/in/p-${i}/"><img src="https://media.licdn.com/dms/image/v2/p${i}/profile-displayphoto/0.jpg" alt="Voir le profil de Personne ${i}"></a><div><a href="https://www.linkedin.com/in/p-${i}/"><span>Personne ${i}</span></a><div>Métier ${i}</div></div>${LIKE}</li>`;
const photoRow=(i:number)=>`<div class="r"><div class="av"><img src="https://media.licdn.com/dms/image/v2/p${i}/profile-displayphoto/0.jpg" alt=""></div><div><div>Personne ${i}</div><div>Métier ${i}</div></div>${LIKE}</div>`;

test('fixture: a reaction list in a native <dialog> sheet is read', async ()=>{
  const html=`<!doctype html><html lang="fr"><body>${bgPost}<dialog open><header><h2>Réactions</h2><button aria-label="Fermer">×</button></header>
   <div><button>Tous les 5</button><button aria-label="4 J’aime">${LIKE}4</button><button aria-haspopup="true" onclick="window.__overflowClicked=true">Plus</button></div><ul>${[1,2,3,4,5].map(linkRow).join('')}</ul></dialog></body></html>`;
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7344444444444444444/',{html});
  const r=await li.readReactions({close:false});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.retrieved,5);
  assert.equal(r.expectedTotal,5);
  assert.equal(r.people[0].profileUrl,'https://www.linkedin.com/in/p-1/');
  noForbiddenClicks(w);
});

test('fixture: a mobile sheet titled "Réactions" without dialog role or profile links is read by name', async ()=>{
  const html=`<!doctype html><html lang="fr"><body>${bgPost}<div class="sheet"><div class="hd"><div>Réactions</div><button aria-label="Fermer">×</button></div>
   <div><button>Tous les 3</button><button aria-label="3 J’aime">${LIKE}3</button></div><div class="list">${[1,2,3].map(photoRow).join('')}</div></div></body></html>`;
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7344444444444444444/',{html});
  const r=await li.readReactions({close:false});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.deepEqual(plain(r.people.map((p:Li)=>p.name)).sort(),['Personne 1','Personne 2','Personne 3']);
  assert.equal(r.people[0].profileUrl,null);
  assert.match(r.people[0].photoUrl,/profile-displayphoto/);
  assert.equal(r.people[0].reaction,'like');
  noForbiddenClicks(w);
});

test('unit: mobile name lines lose badges, degree and open-to-work notes', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const c=li._test.cleanName;
  assert.equal(c('Ivan Pakhomov Vérifié Profil 3e et +'),'Ivan Pakhomov');
  assert.equal(c('Kavya Sri 3e et +'),'Kavya Sri');
  assert.equal(c('Damon Wild Premium Profil 3e et +'),'Damon Wild');
  assert.equal(c('Gaetan Duchateau, À l’écoute de nouvelles opportunités Premium Profil 3e et +'),'Gaetan Duchateau');
  assert.equal(c('Sysmind GmbH'),'Sysmind GmbH');
  assert.equal(c('Matteo Leo, Ph.D.'),'Matteo Leo, Ph.D.');
  assert.equal(c('Lien graphique pour voir le cadre de Alex Zhang, a réagi par : LIKE, visuel'),'Alex Zhang');
  assert.equal(c('Graphic link to view the profile of Nadine Adjami, reacted with LIKE'),'Nadine Adjami');
});

test('fixture: mobile comment cards with the text inside the author link keep their text and headline', async ()=>{
  const card=(slug:string,name:string,head:string,txt:string)=>`<article class="cm" data-id="urn:li:comment:(ugcPost:7524136070750429185,75317055515299${slug.charCodeAt(0)})"><a href="https://www.linkedin.com/in/${slug}/"><img src="https://media.licdn.com/dms/image/v2/${slug}/profile-displayphoto/0.jpg" alt=""><div><span>${name}</span> <span>Vérifié</span> <span>Profil</span> <span>3e et +</span></div><div>${head}</div><div>1 j</div><div><span dir="ltr">${txt}</span></div></a><div><button aria-label="Réagir avec J’aime" onclick="window.__likeClicked=true">J’aime</button><span>1</span><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7344444444444444444"><div><a href="https://www.linkedin.com/company/mistralai/">Mistral AI</a></div><div><span dir="ltr">Découvrez Mistral Studio.</span></div><div><button aria-label="2 commentaires">2 commentaires</button></div>
   <section>${card('kavya','Kavya Sri','Corporate trainer AWS','Great platform for agents!')}${card('ivanp','Ivan Pakhomov','CTO at Example','Does it run on-premises?')}</section></div></main></body></html>`;
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7344444444444444444/',{html});
  const r=await li.readComments({});
  assert.equal(r.comments.length,2,JSON.stringify(r.diagnostics));
  const k=r.comments.find((c:Li)=>/kavya/.test(c.authorProfileUrl));
  assert.equal(k.author,'Kavya Sri');
  assert.equal(k.text,'Great platform for agents!');
  assert.equal(k.authorHeadline,'Corporate trainer AWS');
  assert.equal(r.comments.find((c:Li)=>/ivanp/.test(c.authorProfileUrl)).text,'Does it run on-premises?');
  noForbiddenClicks(w);
});

test('fixture: mobile reaction rows give the job title, not "Name • 3e et +"', async ()=>{
  const row=(i:number)=>`<li><a href="https://www.linkedin.com/in/p-${i}/"><img src="https://media.licdn.com/dms/image/v2/p${i}/profile-displayphoto/0.jpg" alt=""><div><div>Personne ${i} • 3e et +</div><div>Studium Elektrotechnik ${i}</div></div></a>${LIKE}<button>+ Suivre</button></li>`;
  const html=`<!doctype html><html lang="fr"><body>${bgPost}<dialog open><h2>Réactions</h2><div><button>Tous les 2</button></div><ul>${row(1)}${row(2)}</ul></dialog></body></html>`;
  const {li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7344444444444444444/',{html});
  const r=await li.readReactions({close:false});
  assert.equal(r.people[0].name,'Personne 1');
  assert.equal(r.people[0].headline,'Studium Elektrotechnik 1');
  assert.match(r.diagnostics.rowLayout,/^li\{a\[in\]/,'row shape kept for diagnosis, without text');
  assert.ok(!/Personne|Studium/.test(r.diagnostics.rowLayout));
});

test('fixture: a LinkedIn error pop-up over the page is closed, a full error page is reported', async ()=>{
  const pop=`<div role="dialog"><h2>Cette page est introuvable</h2><p>This page could not be found.</p><button aria-label="Fermer" onclick="this.closest('[role=dialog]').remove();window.__closed=true">×</button></div>`;
  const html=fixture('search-sdui-fr.html').replace('</body>',pop+'</body>');
  const a=page('','https://www.linkedin.com/company/mistralai/posts/',{html});
  const r=await a.li.collectPosts({scrolls:0});
  assert.equal(a.w.__closed,true,'the pop-up was closed');
  assert.ok(r.posts.length>0);
  noForbiddenClicks(a.w);
  const b=page('','https://www.linkedin.com/company/mistralai/posts/',{html:'<!doctype html><html><body><main><h1>Cette page est introuvable</h1><p>Vérifiez l’adresse.</p><a href="/feed/">Accueil</a></main></body></html>'});
  const r2=await b.li.collectPosts({scrolls:0,firstWait:300});
  assert.equal(r2.status,'error_page');
  assert.equal(r2.diagnostics.page.errorPage,true);
});

test('unit: reaction addresses probed by the app come from the post ids only', ()=>{
  const html='<!doctype html><html><body><main><article data-id="urn:li:comment:(ugcPost:7530931808280948736,7531672486694932481)">x</article></main></body></html>';
  const {li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7530931811674181633/',{html});
  const p=li._test.reactionProbes({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7530931811674181633/'});
  assert.ok(p.length>=2&&p.length<=6);
  assert.ok(p.every((u:string)=>u.startsWith('https://www.linkedin.com/voyager/api/')&&/[?&]start=0/.test(u)&&/[?&]count=10/.test(u)));
  assert.ok(p.some((u:string)=>u.includes(encodeURIComponent('urn:li:activity:7530931811674181633'))));
  assert.ok(p.some((u:string)=>u.includes(encodeURIComponent('urn:li:ugcPost:7530931808280948736'))));
});

test('fixture: comments still missing → the comment counter is clicked once and the rest of the list is read', async ()=>{
  const extra=`<article id="hid2" hidden class="comments-comment-entity" data-id="urn:li:comment:(activity:7322222222222222222,7499999999999999998)"><a href="https://www.linkedin.com/in/zoe-late/"><img src="https://media.licdn.com/dms/image/v2/zoe/profile-displayphoto/0.jpg" alt="View Zoe Late’s profile"></a><div class="comments-comment-meta"><a href="https://www.linkedin.com/in/zoe-late/"><span>Zoe Late</span></a><div>Analyst</div><time>1h</time></div><div class="comments-comment-item__main-content" dir="ltr">Shown after the counter.</div><div><button aria-label="React Like to Zoe’s comment">Like</button><button aria-label="Reply to Zoe’s comment">Reply</button></div></article>`;
  const html=fixture('post-comments-desktop-en.html').replace('<button aria-label="7 comments on Alice Martin’s post">7 comments</button>','<button aria-label="8 comments on Alice Martin’s post" onclick="document.getElementById(\'hid2\').hidden=false">8 comments</button>').replace('<div id="more-slot"></div>','<div id="more-slot"></div>'+extra);
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/',{html});
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/'});
  assert.ok(r.comments.some((c:Li)=>c.author==='Zoe Late'),JSON.stringify(r.comments.map((c:Li)=>c.author)));
  assert.equal(r.comments.length,8);
  noForbiddenClicks(w);
});

test('fixture: the faces under the post (facepile with a hidden "Réactions" title) are not the reaction list', async ()=>{
  const face=`<section class="social-details-reactors-facepile"><h2 class="visually-hidden">Réactions</h2><ul>${[1,2,3,4,5].map(i=>`<li><a href="https://www.linkedin.com/in/face-${i}/" aria-label="Lien graphique pour voir le cadre de Face ${i}, a réagi par : LIKE, visuel"><img src="https://media.licdn.com/dms/image/v2/f${i}/profile-displayphoto/0.jpg" alt=""></a></li>`).join('')}</ul></section>`;
  const html=fixture('post-reactions-fr.html').replace('<button>3 commentaires</button>',face+'<button>3 commentaires</button>');
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/',{html});
  const r=await li.readReactions({});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.retrieved,14,'the real list was opened and read, not the 5 faces');
  assert.ok(!r.people.some((x:Li)=>/face-/.test(x.profileUrl)));
  noForbiddenClicks(w);
});

test('fixture: reactions never claim completeness when LinkedIn lists fewer people than it counts', async ()=>{
  const {li}=page('post-reactions-fr.html','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/',{before:w=>{w.__hiddenReactors=1;}});
  const r=await li.readReactions({});
  assert.equal(r.expectedTotal,15);
  assert.equal(r.retrieved,14);
  assert.equal(r.complete,false);
  assert.deepEqual(plain(r.missing.map((m:Li)=>[m.tab,m.missing])),[['all',1],['like',1]]);
});

test('fixture: ambiguous reaction counters on a list page are refused with diagnostics', async ()=>{
  const {w,li}=page('search-sdui-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  const r=await li.readReactions({});
  assert.equal(r.status,'ambiguous_post');
  assert.ok(r.candidates.length>=2);
  noForbiddenClicks(w);
});

// ------------------------------------------------------------------ independence of the steps
test('fixture: a reaction failure keeps the comments already read', async ()=>{
  const {w,li}=page('search-comment-sheet-fr.html','https://www.linkedin.com/search/results/content/?keywords=graphismes');
  const r=await li.readPostFull({});
  assert.equal(r.comments.status,'ok');
  assert.equal(r.comments.comments.length,3);
  assert.notEqual(r.reactions.status,'ok');
  assert.equal(r.status,'partial');
  noForbiddenClicks(w);
});

test('fixture: full extraction on a post page returns comments, reactions and the consistency check', async ()=>{
  const html=fixture('post-reactions-fr.html').replace('<button>3 commentaires</button>','<button>1 commentaire</button>')
    .replace('</main>','<div class="cm"><div><a href="https://www.linkedin.com/in/tom-ricard/"><img src="https://media.licdn.com/dms/image/v2/tom/profile-displayphoto/0.jpg" alt="Tom Ricard"></a><a href="https://www.linkedin.com/in/tom-ricard/">Tom Ricard</a><div>Lead</div><div>2 h</div></div><p>Bravo pour l’analyse.</p><div><button>J’aime</button><button>Répondre</button></div></div></main>');
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/',{html});
  const r=await li.readPostFull({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/'});
  assert.equal(r.status,'ok',JSON.stringify({c:r.comments.status,r:r.reactions.status,d:r.reactions.diagnostics,e:r.reactions.error}).slice(0,2500));
  assert.equal(r.comments.comments.length,1);
  assert.equal(r.reactions.retrieved,14);
  assert.deepEqual(plain(r.consistency),{commentsDisplayed:1,commentsRead:1,commentsComplete:true,reactionsDisplayed:14,reactionsRead:14,reactionsComplete:true});
  assert.equal(r.post.reactionCount,14,'the post shows the reaction list total, never a comment counter');
  const all=r.reactions.perCategory.find((x:Li)=>x.tab==='all');
  assert.equal(all.end,'reached');assert.equal(typeof all.seconds,'number');assert.equal(all.total,14);
  noForbiddenClicks(w);
});

test('fixture: stop on request keeps what was read, marks it partial and stopped (never complete)', async ()=>{
  const {w,li}=page('post-reactions-fr.html','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/');
  let calls=0;
  const r=await li.readReactions({},(p:Li)=>{calls++;if(p.reactionsRead>=1)w.__cmgLiStop=true;});
  assert.ok(calls>0);
  assert.equal(r.stopped,true);assert.equal(r.complete,false);assert.equal(r.partial,true);
  assert.ok(r.retrieved>=1&&r.retrieved<=14);
  assert.equal(r.expectedTotal,14,'the counter LinkedIn shows is kept for "read / shown"');
  const html=fixture('post-reactions-fr.html').replace('<button>3 commentaires</button>','<button>1 commentaire</button>')
    .replace('</main>','<div class="cm"><div><a href="https://www.linkedin.com/in/tom-ricard/"><img src="https://media.licdn.com/dms/image/v2/tom/profile-displayphoto/0.jpg" alt="Tom Ricard"></a><a href="https://www.linkedin.com/in/tom-ricard/">Tom Ricard</a><div>Lead</div><div>2 h</div></div><p>Bravo pour l’analyse.</p><div><button>J’aime</button><button>Répondre</button></div></div></main>');
  const p2=page('','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/',{html});
  // Stopped once the comments are read: the comments are kept, the reactions are skipped, status partial.
  const full=await p2.li.readPostFull({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/'},(p:Li)=>{if(p.stage==='reactions')p2.w.__cmgLiStop=true;});
  assert.equal(full.status,'partial');assert.equal(full.stoppedByUser,true);assert.equal(full.reactions.stopped,true);
  assert.equal(full.comments.comments.length,1);
  const p3=page('post-reactions-fr.html','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/');
  p3.w.__cmgLiStop=true;
  const none=await p3.li.readPostFull({});
  assert.equal(none.status,'failed','stopped before anything was read: nothing to keep');
  noForbiddenClicks(w);
});
test('fixture: comments read in "Most relevant" then "Most recent" through the sort dropdown (never a menu), merged; reaction tabs not re-read when the pictures already give every type', async ()=>{
  const html=fixture('post-reactions-fr.html').replace('<button>3 commentaires</button>','<button>2 commentaires</button>')
    .replace('</main>','<div class="cm"><div><a href="https://www.linkedin.com/in/tom-ricard/"><img src="https://media.licdn.com/dms/image/v2/tom/profile-displayphoto/0.jpg" alt="Tom Ricard"></a><a href="https://www.linkedin.com/in/tom-ricard/">Tom Ricard</a><div>Lead</div><div>2 h</div></div><p>Bravo pour l’analyse.</p><div><button>J’aime</button><button>Répondre</button></div></div></main>');
  const sortUi='<button id="srt" aria-haspopup="true">Les plus pertinents</button><ul id="mnu" style="display:none"><li role="option">Les plus pertinents</li><li role="option" id="rec">Les plus récents</li></ul>';
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/',{html:html.replace('</main>',sortUi+'</main>')});
  w.document.getElementById('srt').addEventListener('click',()=>{w.document.getElementById('mnu').setAttribute('style','');});
  w.document.getElementById('rec').addEventListener('click',()=>{w.__sortedRecent=true;w.document.getElementById('srt').textContent='Les plus récents';
    // A comment hidden from "Most relevant" shows up in "Most recent".
    const cm=w.document.querySelector('.cm');const extra=cm.cloneNode(true) as HTMLElement;extra.innerHTML=extra.innerHTML.replace(/tom-ricard/g,'lea-dupont').replace(/Tom Ricard/g,'Léa Dupont').replace('Bravo pour l’analyse.','Commentaire masqué des plus pertinents.');cm.after(extra);});
  const r=await li.readPostFull({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/'});
  assert.equal(w.__sortedRecent,true,'"Les plus récents" was chosen: '+JSON.stringify({sort:r.comments.post&&r.comments.post.commentSort,clicks:r.comments.diagnostics}).slice(0,1500));
  assert.equal(r.comments.comments.length,2,'both sorts merged');
  assert.equal(r.comments.post.commentSort,'both');
  assert.deepEqual(plain(r.comments.post.commentPasses.map((x:Li)=>x.sort)),['relevant','recent']);
  assert.equal(r.comments.post.commentPasses[1].added,1);
  assert.equal(r.reactions.retrieved,14);
  noForbiddenClicks(w);
});
test('fixture: people read are kept in the page memory and a new run on the same post continues from them', async ()=>{
  const {w,li}=page('post-reactions-fr.html','https://www.linkedin.com/feed/update/urn:li:activity:7333333333333333333/');
  const first=await li.readReactions({},(p:Li)=>{if(p.reactionsRead>=3)w.__cmgLiStop=true;});
  assert.equal(first.complete,false);
  const saved=JSON.parse(w.localStorage.getItem('cmgLiPeople:7333333333333333333')||'null');
  assert.ok(saved&&Object.keys(saved.p).length>=3,'kept in the page memory');
  w.__cmgLiStop=false;
  const second=await li.readReactions({});
  assert.ok(second.restoredFromMemory>=3,'continued from memory');
  assert.equal(second.retrieved,14);assert.equal(second.complete,true);
  assert.equal(w.localStorage.getItem('cmgLiPeople:7333333333333333333'),null,'memory cleared once complete');
  noForbiddenClicks(w);
});
test('unit: a big full extraction sheds reacting people (already saved in batches) before any comment photo or text', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const photo='https://media.licdn.com/dms/image/v2/'+'x'.repeat(200);
  const res={status:'ok',comments:{comments:Array.from({length:50},(_,i)=>({author:'C'+i,authorPhotoUrl:photo,text:'t'.repeat(800)}))},reactions:{people:Array.from({length:2000},(_,i)=>({name:'P'+i,profileUrl:'https://www.linkedin.com/in/p'+i+'/',photoUrl:photo,headline:'h'.repeat(80)}))}};
  const out=li.fit(res);
  assert.ok(JSON.stringify(out).length<=230000);
  assert.equal(out.reactions.peopleInBatches,true);
  assert.ok(out.reactions.people.length<2000);
  assert.equal(out.comments.comments.length,50);
  assert.ok(out.comments.comments.every((c:Li)=>c.authorPhotoUrl===photo&&c.text.length===800),'comments untouched');
});
test('fixture: comment list nested far away from the post card on a post page is still read', async ()=>{
  const deep=(html:string,n:number)=>'<div>'.repeat(n)+html+'</div>'.repeat(n);
  const post='<div class="card">'+deep('<a href="https://www.linkedin.com/in/alice-martin-123/">Alice Martin</a><div>Dev</div><div>1 j</div>',3)+deep('<p>Les graphismes temps réel, parlons-en deux minutes avec ray tracing.</p>',2)+deep('<button aria-label="14 réactions">14</button><button aria-label="2 commentaires sur le post de Alice Martin">2 commentaires</button>',2)+deep('<button>J’aime</button><button>Commenter</button><button>Republier</button><button>Envoyer</button>',2)+'</div>';
  const cm=(slug:string,name:string,text:string)=>'<article><div><a href="https://www.linkedin.com/in/'+slug+'/"><img src="https://media.licdn.com/dms/image/v2/'+slug+'/profile-displayphoto/0.jpg" alt="'+name+'"></a><a href="https://www.linkedin.com/in/'+slug+'/">'+name+'</a><div>3e et +</div><div>Métier</div><div>2 h</div></div><p>'+text+'</p><div><button>J’aime</button><button>Répondre</button><button aria-label="Plus d’options" onclick="window.__overflowClicked=true">⋯</button></div></article>';
  const html='<html><body><main>'+deep(deep(post,6)+deep('<section>'+cm('tom-ricard','Tom Ricard','Très clair.')+cm('sara-benali','Sara Benali','Merci !')+'</section>',9),3)+'</main></body></html>';
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7530000000000000001/',{html});
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7530000000000000001/'});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.deepEqual(plain(r.comments.map((c:Li)=>[c.author,c.authorHeadline,c.text])),[['Tom Ricard','Métier','Très clair.'],['Sara Benali','Métier','Merci !']]);
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture: on a post page, comments are found even when something else between looks like a post', async ()=>{
  const deep=(html:string,n:number)=>'<div>'.repeat(n)+html+'</div>'.repeat(n);
  const card=(slug:string,name:string,text:string,n:string)=>'<div class="card"><div><a href="https://www.linkedin.com/in/'+slug+'/">'+name+'</a><div>Titre</div></div><p>'+text+'</p><div><button aria-label="'+n+' commentaires sur le post de '+name+'">'+n+' commentaires</button></div><div><button>J’aime</button><button>Commenter</button><button>Republier</button><button>Envoyer</button></div></div>';
  const cm='<article><div><a href="https://www.linkedin.com/in/tom-ricard/">Tom Ricard</a><div>2 h</div></div><p>Très clair, merci.</p><div><button>J’aime</button><button>Répondre</button></div></article>';
  // A "more posts" strip between the post and its comments.
  const html='<html><body><main>'+deep(deep(card('alice-martin-123','Alice Martin','La publication principale avec assez de texte pour compter.','1'),4)+deep(card('bruno-lefevre','Bruno Lefèvre','Une autre publication suggérée au milieu de la page.','0'),2)+deep(cm,5),2)+'</main></body></html>';
  const {li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7530000000000000009/',{html});
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7530000000000000009/'});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.deepEqual(plain(r.comments.map((c:Li)=>c.author)),['Tom Ricard']);
});

// ------------------------------------------------------------------ people search (Java string, unchanged code path)
test('fixture: profile search script shipped in MainActivity reads people cards', ()=>{
  const java=readFileSync(new URL('../android-kamiko/app/src/main/java/com/cammicgo/kamikoseo/MainActivity.java',import.meta.url),'utf8');
  const start=java.indexOf('private void extractLinkedInPeople');
  const decl=java.indexOf('String js = ',start);
  const end=java.indexOf(';\n',decl);
  const pieces=[...java.slice(decl+'String js = '.length,end).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m=>JSON.parse('"'+m[1].replace(/\\'/g,"'")+'"'));
  const js=pieces.join('');
  const html='<html><body><header><a href="https://www.linkedin.com/in/me-user/">Me</a></header><main><ul><li><a href="https://www.linkedin.com/in/alice-martin-123/?mini=1"><img src="https://media.licdn.com/a.jpg" alt="Alice Martin"><div>Alice Martin</div></a><div>Développeuse 3D</div></li><li><a href="https://fr.linkedin.com/in/bruno-lefevre"><div>Bruno Lefèvre</div></a><div>DA</div></li></ul></main></body></html>';
  const {w}=page('',' https://www.linkedin.com/search/results/people/?keywords=x'.trim(),{html});
  const out=JSON.parse(w.eval(js));
  assert.deepEqual(plain(out.profiles).map((p:Li)=>[p.name,p.profileUrl]),[['Alice Martin','https://www.linkedin.com/in/alice-martin-123/'],['Bruno Lefèvre','https://www.linkedin.com/in/bruno-lefevre/']]);
});

test('fixture: a big comment list with a "see more" in every comment is read in full (texts unfolded together, one load-more per round)', async ()=>{
  const paged=`function loadMore(b){window.__page=(window.__page||0)+1;var h='';for(var i=0;i<5;i++){var n=window.__page*5+i;h+=comment('74100000000000'+String(n).padStart(5,'0'),'person-'+n,'Person '+n,'Role '+n,'Long text '+n+' <button>…see more</button>');}
document.getElementById('more-slot').insertAdjacentHTML('beforebegin',h);if(window.__page>=12)b.remove();}`;
  const html=fixture('post-comments-desktop-en.html').replace('7 comments on','65 comments on').replace('>7 comments<','>65 comments<').replace(/function loadMore\(b\)\{[^\n]*\n/,paged+'\n');
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/',{html});
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/'});
  assert.equal(r.displayedCount,65);
  assert.equal(r.comments.length,65,JSON.stringify({n:r.comments.length,clicks:r.expandClicks}));
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('unit: progress hands people over once, in small pieces, and the final answer waits for the queue', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const R:Li={k:{done:false}};
  const people=Array.from({length:700},(_,i)=>({name:'P'+i,profileUrl:'https://www.linkedin.com/in/p'+i+'/',reaction:i%2?'like':null,reactionIconUrl:'data:image/svg+xml;base64,AAAA'}));
  li.runProgress(R.k,{reactionsRead:700},{status:'partial',comments:{comments:[{text:'x'}]},reactions:{people}});
  li.runProgress(R.k,{reactionsRead:700},{status:'partial',reactions:{people}});
  assert.equal(R.k.snapshot.reactions.people.length,0,'the snapshot never carries the people');
  assert.equal(R.k.snapshot.reactions.retrieved,700);
  const a=JSON.parse(li.runPoll(R,'k',300));
  assert.equal(a.fresh.length,300);assert.equal(a.queued,400);assert.equal(a.fresh[0].reactionIconUrl,undefined,'no picture per person');
  people[0].reaction='love';
  li.runProgress(R.k,{},{reactions:{people}});
  R.k.done=true;R.k.result={ok:1};
  const b=JSON.parse(li.runPoll(R,'k',300));assert.equal(b.done,false,'queue first');assert.equal(b.fresh.length,300);
  const c=JSON.parse(li.runPoll(R,'k',300));assert.equal(c.done,true);assert.equal(c.fresh.length,101,'the updated person is sent again');
  assert.equal(c.fresh.at(-1).reaction,'love');
  assert.equal(R.k,undefined);
});

test('unit: a pause in the reader also ends when the app checks the page (frozen page timers)', async ()=>{
  const {w,li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  // Freeze the page's timers, as Android does for a page it thinks is hidden.
  const real=w.setTimeout;w.setTimeout=()=>0;
  const R:Li={k:{done:false}};
  let ended=false;
  const pending=li.readComments({firstWait:2000}).then(()=>{ended=true;});
  for(let i=0;i<400&&!ended;i++){await new Promise(r=>setTimeout(r,5));li.runPoll(R,'k',10);}
  w.setTimeout=real;
  await pending;
  assert.equal(ended,true,'the reader finished with frozen timers, driven by the checks alone');
});

test('unit: fast read (opt-in) reads people from both shapes of LinkedIn reaction answers', ()=>{
  const {li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const img={attributes:[{detailData:{nonEntityProfilePicture:{vectorImage:{rootUrl:'https://media.licdn.com/dms/image/v2/abc/',artifacts:[{width:100,fileIdentifyingUrlPathSegment:'100.jpg'},{width:200,fileIdentifyingUrlPathSegment:'200.jpg'}]}}}}]};
  const newer={data:{},included:[
    {$type:'com.linkedin.voyager.dash.social.Reaction',reactionType:'PRAISE',reactorLockup:{title:{text:'Ana Silva'},subtitle:{text:'CTO at Example'},navigationUrl:'https://www.linkedin.com/in/ACoAAA1/?miniProfileUrn=x',image:img}},
    {$type:'com.linkedin.voyager.dash.social.Reaction',reactionType:'LIKE',reactorLockup:{title:{text:'Bo Chen'},subtitle:{text:'Student'},navigationUrl:'https://www.linkedin.com/in/ACoAAA2'}},
  ]};
  const a=li._test.apiPeople(newer);
  assert.equal(a.length,2);
  assert.equal(a[0].name,'Ana Silva');assert.equal(a[0].reaction,'celebrate');assert.equal(a[0].headline,'CTO at Example');
  assert.equal(a[0].photoUrl,'https://media.licdn.com/dms/image/v2/abc/200.jpg');
  assert.match(a[0].profileUrl,/\/in\/ACoAAA1\/$/);
  const older={included:[
    {entityUrn:'urn:li:fs_miniProfile:1',firstName:'Cy',lastName:'Dee',occupation:'Designer',publicIdentifier:'cy-dee'},
    {reactionType:'EMPATHY','*actor':'urn:li:fs_miniProfile:1'},
  ]};
  const b=li._test.apiPeople(older);
  assert.equal(b.length,1);assert.equal(b[0].name,'Cy Dee');assert.equal(b[0].reaction,'love');assert.equal(b[0].profileUrl,'https://www.linkedin.com/in/cy-dee/');
});

test('unit: fast read pages like the site (same piece size, pauses), stops at the first error, keeps a daily cap', async ()=>{
  const {w,li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const calls:string[]=[];
  const person=(i:number)=>({reactionType:'LIKE',reactorLockup:{title:{text:'P'+i},navigationUrl:'https://www.linkedin.com/in/p'+i+'/'}});
  w.__cmgLiTap={fetch:async(url:string)=>{calls.push(url);const s=+url.match(/start:(\d+)/)![1];if(s>=40)return {ok:false,status:429,headers:{get:()=>'application/json'}};return {ok:true,headers:{get:()=>'application/json'},json:async()=>({included:Array.from({length:10},(_,i)=>person(s+i))})};},
    reactions:{url:'https://www.linkedin.com/voyager/api/graphql?variables=(count:10,start:10,threadUrn:urn%3Ali%3Aactivity%3A1)&queryId=voyagerSocialDashReactions.abc',headers:{'csrf-token':'ajax:1'}}};
  const people:Li={};
  const r=await li._test.apiReadReactions(people,100,null);
  assert.equal(r.used,true);assert.equal(r.reason,'http_429');assert.equal(r.pieceSize,10);
  assert.equal(Object.keys(people).length,40);
  assert.deepEqual(calls.map(u=>+u.match(/start:(\d+)/)![1]),[0,10,20,30,40]);
  w.localStorage.setItem('cmgLiApiDay',JSON.stringify({d:new Date().toISOString().slice(0,10),posts:99,people:0}));
  const capped=await li._test.apiReadReactions({},100,null);
  assert.equal(capped.used,false);assert.equal(capped.reason,'daily_cap');
});

test('unit: fast read gives up on a request that never answers (one retry), so page reading can take over', async ()=>{
  const {w,li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  let n=0;
  w.__cmgLiTap={fetch:(url:string)=>{n++;const s=+url.match(/start:(\d+)/)![1];if(s>=10)return new Promise(()=>{});return Promise.resolve({ok:true,headers:{get:()=>'application/json'},json:async()=>({included:[{reactionType:'LIKE',reactorLockup:{title:{text:'A'},navigationUrl:'https://www.linkedin.com/in/a/'}}]})});},
    reactions:{url:'https://www.linkedin.com/voyager/api/graphql?variables=(count:10,start:0)&queryId=x',headers:{}}};
  const r=await li._test.apiReadReactions({},100,null);
  assert.equal(r.reason,'timeout');assert.equal(r.added,1);assert.equal(n,3,'first page, then the hanging one tried twice');
});

test('fixture: mobile note "select Most recent" under the list is used to switch the sort, then the hidden comments are read', async ()=>{
  const extra=`<article id="hid" hidden class="comments-comment-entity" data-id="urn:li:comment:(activity:7322222222222222222,7499999999999999999)"><a href="https://www.linkedin.com/in/zoe-hidden/"><img src="https://media.licdn.com/dms/image/v2/zoe/profile-displayphoto/0.jpg" alt="View Zoe Hidden’s profile"></a><div class="comments-comment-meta"><a href="https://www.linkedin.com/in/zoe-hidden/"><span>Zoe Hidden</span></a><div>Analyst</div><time>1h</time></div><div class="comments-comment-item__main-content" dir="ltr">Only in most recent.</div><div><button aria-label="React Like to Zoe’s comment">Like</button><button aria-label="Reply to Zoe’s comment">Reply</button></div></article>`;
  const note=`<p>Some comments may not appear in <b>Most relevant</b>. To see them, select <a href="#" onclick="document.getElementById('hid').hidden=false;this.closest('p').remove();return false;">Most recent</a>.</p>`;
  const html=fixture('post-comments-desktop-en.html').replace('7 comments on','8 comments on').replace('>7 comments<','>8 comments<').replace('<div id="more-slot"></div>','<div id="more-slot"></div>'+extra).replace('</main>',note+'</main>');
  const {w,li}=page('','https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/',{html});
  const r=await li.readComments({postUrl:'https://www.linkedin.com/feed/update/urn:li:activity:7322222222222222222/'});
  assert.equal(r.post.commentSort,'both');
  assert.equal(r.post.commentPasses[1].sort,'recent');
  assert.ok(r.comments.some((c:Li)=>c.author==='Zoe Hidden'),JSON.stringify(r.comments.map((c:Li)=>c.author)));
  assert.equal(r.comments.length,8);
  noForbiddenClicks(w);
});

// ------------------------------------------------------------------ real case: post 7534187042025480192 (Arthur Mensch, Thierry Fautier's thread)
const MENSCH='https://www.linkedin.com/feed/update/urn:li:activity:7534187042025480192/';
test('fixture (real case): the "Alfonso Villegas a commenté ce post" line is not the author; texts are not reaction counters; every page of comments and replies is opened', async ()=>{
  const {w,li}=page('post-thread-fr.html',MENSCH);
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.post.author,'Arthur Mensch','author read from the post container, not from the context line');
  assert.equal(r.post.authorProfileUrl,'https://www.linkedin.com/in/arthur-mensch/');
  assert.equal(r.post.contextActor,'Alfonso Villegas','the person of the context line is kept apart');
  assert.equal(r.displayedCount,14);
  assert.equal(r.retrieved,14,JSON.stringify(r.comments.map((c:Li)=>c.author)));
  for(const c of r.comments){
    assert.doesNotMatch(c.text,/^[\d\s.,]*$/,`${c.author}: text is a counter (${c.text})`);
    assert.match(c.text,/fixture/,`${c.author}: real text read`);
  }
  const th=r.comments.find((c:Li)=>c.author==='Thierry Fautier');
  assert.equal(th.reactionCount,12,'the counter goes to reactionCount');
  assert.equal(th.replyCount,8);
  assert.equal(th.repliesRead,8);
  assert.equal(th.text,'Commentaire de Thierry Fautier (fixture) : plusieurs phrases sur le modèle annoncé.');
  assert.equal(th.authorHeadline,'Media technology consultant');
  const replies=r.comments.filter((c:Li)=>c.isReply);
  assert.equal(replies.length,8);
  assert.ok(replies.every((c:Li)=>c.parentAuthor==='Thierry Fautier'&&c.parentId===th.commentId),'every reply, nested one included, under Thierry Fautier');
  assert.equal(replies.find((c:Li)=>c.author==='Arthur Mensch').isPostAuthor,true);
  assert.equal(r.complete,true);
  assert.deepEqual(plain(r.checks),{countMatches:true,textsClean:true,threadsComplete:true,authorVerified:true});
  assert.ok(r.expandClicks>=6,'two-line load-more controls are clicked (was 0)');
  noForbiddenClicks(w);
});

test('fixture (real case): targeted read of Thierry Fautier\'s comment returns it with its 8 replies, expanding only that thread', async ()=>{
  const {w,li}=page('post-thread-fr.html',MENSCH);
  const r=await li.readComments({postUrl:MENSCH,threadAuthor:'thierry fautier',expectedAuthor:'Arthur Mensch'});
  assert.equal(r.status,'ok');
  assert.equal(r.thread.comment.author,'Thierry Fautier');
  assert.equal(r.thread.declaredReplies,8);
  assert.equal(r.thread.repliesRead,8);
  assert.equal(r.thread.complete,true);
  assert.deepEqual(plain(r.comments.map((c:Li)=>c.author)),['Thierry Fautier','Réponse Un','Réponse Deux','Réponse Trois','Arthur Mensch','Réponse Cinq','Réponse Huit','Réponse Six','Réponse Sept']);
  assert.equal(r.complete,true);
  assert.ok(w.document.getElementById('more-comments'),'the other comments were not loaded for a targeted read');
  // By comment id (its final number is enough).
  const {li:li2}=page('post-thread-fr.html',MENSCH);
  const byId=await li2.readComments({postUrl:MENSCH,threadCommentId:'753420000000001001'});
  assert.equal(byId.thread.comment.author,'Thierry Fautier');
  assert.equal(byId.thread.repliesRead,8);
  noForbiddenClicks(w);
});

test('fixture (real case): wrong expected author or unknown thread author is reported, never read under another name', async ()=>{
  const {li}=page('post-thread-fr.html',MENSCH);
  const r=await li.readComments({postUrl:MENSCH,expectedAuthor:'Alfonso Villegas'});
  assert.equal(r.status,'author_mismatch');
  assert.equal(r.comments.length,0);
  assert.equal(r.post.author,'Arthur Mensch');
  const {li:li2}=page('post-thread-fr.html',MENSCH);
  const t=await li2.readComments({postUrl:MENSCH,threadAuthor:'Personne Inconnue'});
  assert.equal(t.status,'thread_not_found');
  assert.equal(t.complete,false);
  assert.ok(t.threadCandidates.some((c:Li)=>c.author==='Thierry Fautier'));
});

test('fixture (real case): a thread with replies LinkedIn did not load is never complete', async ()=>{
  const html=fixture('post-thread-fr.html').replace("function more3(b){add('th-replies',[6,7]);b.remove();}","function more3(b){b.remove();}");
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  const th=r.comments.find((c:Li)=>c.author==='Thierry Fautier');
  assert.equal(th.repliesRead,6);
  assert.equal(r.complete,false);
  assert.equal(r.checks.threadsComplete,false);
  assert.deepEqual(plain(r.incompleteThreads.map((x:Li)=>[x.author,x.declared,x.read])),[['Thierry Fautier',8,6]]);
  assert.ok(r.incompleteReasons.includes('threads_with_missing_replies'));
  const t=await (page('',MENSCH,{html}).li).readComments({postUrl:MENSCH,threadAuthor:'Thierry Fautier'});
  assert.equal(t.thread.complete,false);
  assert.match(t.thread.note,/8 replies but only 6/);
});

test('unit: load-more labels in several languages, on one or two lines; reply totals; counter lines', ()=>{
  const {w,li}=page('search-no-results.html','https://www.linkedin.com/feed/');
  const make=(html:string)=>{const d=w.document.createElement('div');d.innerHTML=html;w.document.body.appendChild(d);return d.firstElementChild;};
  for(const html of ['<button><span>Afficher</span><div>les réponses</div></button>','<button><span>Charger</span><div>plus de commentaires</div></button>','<button>Voir les réponses précédentes</button>','<button>Réponses précédentes</button>','<button>8 réponses</button>','<button>Voir les 8 réponses</button>','<button>Load more comments</button>','<button>View 3 more replies</button>','<button>See previous replies</button>','<button>Cargar más comentarios</button>','<button>Ver más respuestas</button>','<button>Weitere Kommentare laden</button>','<button>Mehr Antworten anzeigen</button>','<button>Carica altri commenti</button>','<button>Mostra altre risposte</button>','<button>Carregar mais comentários</button>','<button>Ver mais respostas</button>','<button aria-label="Charger plus de réponses"><svg></svg></button>','<button>Jean Dupont et 7 autres ont répondu</button>'])
    assert.equal(li._test.isLoadMore(make(html)),true,html);
  for(const html of ['<button>Répondre</button>','<button>J’aime</button>','<button>14 commentaires</button>','<button>12 réactions</button>'])
    assert.equal(li._test.isLoadMore(make(html)),false,html);
  assert.equal(li._test.replyTotalOf('8 réponses'),8);
  assert.equal(li._test.replyTotalOf('Voir les 8 réponses'),8);
  assert.equal(li._test.replyTotalOf('View all 12 replies'),12);
  assert.equal(li._test.replyTotalOf('3 more replies'),null,'a page, not the total');
  assert.equal(li._test.replyTotalOf('Réponse 8, réponse à la réponse 5'),null,'a comment text is not a counter');
  assert.equal(li._test.cleanCommentText('Super post !\n12\n· 3 réponses\n4 réactions'),'Super post !');
  assert.equal(li._test.cleanCommentText('12'),'');
  assert.equal(li._test.sameCommentId('urn:li:comment:(activity:7534187042025480192,7534200000000001001)','7534200000000001001'),true);
});

test('fixture (live, 4 Dec): comments drawn only after scrolling, counter split over spans, comment ids naming the post — all 14 read, the post never taken from a comment', async ()=>{
  const html=fixture('post-thread-fr.html')
    // Counter as plain text over nested spans (no control): displayedCount stayed null live.
    .replace('<button aria-label="14 commentaires">14 commentaires</button>','<span class="counts"><span>14</span> commentaires</span>')
    // "Commenter" only opens the writing box on this layout.
    .replace('<button aria-label="Commenter">Commenter</button>','<button aria-label="Commenter" onclick="document.getElementById(\'composer\').hidden=false;document.getElementById(\'composer\').focus()">Commenter</button><textarea id="composer" hidden aria-label="Ajouter un commentaire"></textarea>')
    // Comment containers carry an id that also names the post (urn:li:fsd_comment:(…,urn:li:activity:…)).
    .replace("return '<article class=\"cm\" data-id=","return '<article class=\"cm\" data-testid=\"comment-urn:li:fsd_comment:(75342000000000'+(1000+n)+',urn:li:activity:7534187042025480192)\" data-id=")
    // Nothing is drawn until the page is scrolled.
    .replace("var C=document.getElementById('comments');\nC.innerHTML=","var C=document.getElementById('comments');window.__drawn=0;window.scrollBy=function(){if(window.__drawn++)return;C.innerHTML=__first;};var __first=");
  assert.match(html,/__first=card\(1/,'fixture rewrite applied');
  const {w,li}=page('',MENSCH,{html});
  assert.equal(w.document.querySelectorAll('article.cm').length,0,'no comment before scrolling');
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.status,'ok',JSON.stringify(r.diagnostics));
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.scope,'urn');
  assert.equal(r.post.author,'Arthur Mensch','the post, not a comment carrying the post id');
  assert.match(r.post.text,/annonce/);
  assert.equal(r.post.commentCount,14,'counter split over spans');
  assert.equal(r.opened,'after_scroll','comments reached by scrolling, "Commenter" not clicked');
  assert.equal(w.document.getElementById('composer').hidden,true,'writing box never opened');
  assert.equal(r.retrieved,14);
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture: reply target found by comment id written differently (final number only)', async ()=>{
  const {w,li}=page('post-thread-fr.html',MENSCH);
  const r=await li.readComments({postUrl:MENSCH,targetCommentId:'753420000000001016'});
  assert.equal(r.targetFound,true,'reply 6 (loaded on the 3rd page of replies) is marked');
  const marked=w.document.querySelectorAll('[data-cmg-reply-target]');
  assert.equal(marked.length,1);
  assert.match(marked[0].textContent,/Réponse 6 \(fixture\)/);
  noForbiddenClicks(w);
});

test('fixture (live layout, 4 Dec): comment text wrapped in a role=button and controls as div[role=button] — texts read, counters kept apart', async ()=>{
  const html=fixture('post-thread-fr.html')
    .replace(`+'<div class="cm-body"><span>'+text+'</span></div>'`,`+'<div><div role="button" tabindex="0" class="cm-body"><div><span dir="ltr">'+text+'</span></div></div></div>'`)
    .replace(`+'<span>|</span><button>Répondre</button>'`,`+'<span>|</span><div role="button" tabindex="0">Répondre</div>'`);
  assert.match(html,/role="button" tabindex="0" class="cm-body"/);
  const {w,li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.retrieved,14,JSON.stringify(r.badTexts));
  for(const c of r.comments)assert.match(c.text,/fixture\)/,`${c.author}: ${c.text}`);
  assert.equal(r.comments.find((c:Li)=>c.author==='Thierry Fautier').reactionCount,12);
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture (live, 13:25): "Suivre" not in texts, load-more drawn as plain text clicked, list found again after the sort redraw', async ()=>{
  const html=fixture('post-thread-fr.html')
    .replace(`+'<div class="cm-body"><span>'+text+'</span></div>'`,`+'<div><button>Suivre</button></div><div class="cm-body"><span>'+text+'</span></div>'`)
    // Reply loader as a plain div with a handler on its parent (no button, no role).
    .replace(`'<ul class="replies" id="th-replies"></ul><button id="th-open" onclick="openReplies(this)"><span>Afficher</span><div>les réponses</div></button>'`,`'<ul class="replies" id="th-replies"></ul><div onclick="openReplies(this)" id="th-open"><div>Voir les 8 réponses</div></div>'`);
  assert.match(html,/<div onclick="openReplies/);
  const {w,li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.ok(r.comments.every((c:Li)=>!/Suivre/.test(c.text)),JSON.stringify(r.comments.map((c:Li)=>c.text)));
  const th=r.comments.find((c:Li)=>c.author==='Thierry Fautier');
  assert.equal(th.repliesRead,8);
  assert.equal(th.replyCount,8);
  assert.equal(r.retrieved,14);
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture (live, 14:14): "Les plus pertinents" shows a few comments; after switching to "Les plus récents" the new list is drawn outside the post card only once scrolled — all read', async ()=>{
  const html=fixture('post-thread-fr.html')
    .replace('<section class="comments" id="comments"></section>','<div><button id="sort" onclick="openSort()">Les plus pertinents</button></div><section class="comments" id="comments"></section>')
    .replace('</main>','</main><div id="sortmenu" hidden><div role="option" onclick="toRecent()">Les plus récents</div></div><div id="outside"></div>')
    .replace("var C=document.getElementById('comments');\nC.innerHTML=","function openSort(){document.getElementById('sortmenu').hidden=false;}\nfunction toRecent(){document.getElementById('sortmenu').hidden=true;document.getElementById('comments').remove();document.getElementById('sort').textContent='Les plus récents';window.scrollBy=function(){if(window.__recent)return;window.__recent=1;var s=document.createElement('section');s.id='comments';s.className='comments';s.innerHTML=__all;document.getElementById('outside').appendChild(s);C=s;};}\nvar C=document.getElementById('comments');var __all=")
    .replace("+'<button id=\"more-comments\" onclick=\"moreComments(this)\">","+'<button id=\"more-comments\" onclick=\"moreComments(this)\">");
  // Relevant view: two comments, no load-more; the recent view gets the full list (with its load-more controls).
  const relevant=`;C.innerHTML=card(1,'thierry-fautier','Thierry Fautier','Media technology consultant','Commentaire de Thierry Fautier (fixture) : plusieurs phrases sur le modèle annoncé.',{r:12})+card(2,'camille-roux','Camille Roux','Data scientist','Deuxième commentaire (fixture).',{r:3});`;
  const html2=html.replace("\nfunction moreComments(b)",relevant+"\nfunction moreComments(b)");
  assert.match(html2,/var __all=card\(1/);
  const {w,li}=page('',MENSCH,{html:html2});
  assert.equal(w.document.querySelectorAll('article.cm').length,2);
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.deepEqual(plain(r.post.commentPasses.map((p:Li)=>p.sort)),['relevant','recent']);
  assert.equal(r.retrieved,14,JSON.stringify({passes:r.post.commentPasses,afterSort:r.afterSort}));
  assert.equal(r.comments.find((c:Li)=>c.author==='Thierry Fautier').repliesRead,8);
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture (live, 15:00): comments loaded 10 by 10 when the last one is scrolled into view (the page scrolls inside <main>, not the window); counter outside the post card — all 30 read', async ()=>{
  const card=(n:number)=>`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,75342000000000${2000+n})"><a href="https://www.linkedin.com/in/p${n}/"><img src="https://media.licdn.com/dms/image/v2/p${n}/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/p${n}/"><span>Personne ${n}</span></a></div><div>Titre ${n}</div><div>3 h</div><div><span>Commentaire numéro ${n} (fixture).</span></div><div><button aria-label="Réagir avec J’aime" onclick="window.__likeClicked=true">J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main tabindex="-1"><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div><div><button aria-label="4 782 réactions">4 782</button></div><div><button aria-label="Commenter">Commenter</button><button>Republier</button></div></div>
   <div class="social"><span aria-label="30 commentaires"><svg></svg>30</span></div><section id="list">${[1,2,3,4,5,6,7,8,9,10].map(card).join('')}</section></main>
   <script>var shown=10;window.scrollBy=function(){};var CARD=${JSON.stringify(card(0))};
   HTMLElement.prototype.scrollIntoView=function(o){if(this.classList&&this.classList.contains('cm')&&o&&o.block==='end'&&this===document.querySelector('#list article:last-child')&&shown<30){var h='';for(var i=shown+1;i<=shown+10;i++)h+=CARD.split('p0/').join('p'+i+'/').replace('Personne 0','Personne '+i).replace('Titre 0','Titre '+i).replace('numéro 0','numéro '+i).replace('753420000000002000','75342000000000'+(2000+i));shown+=10;document.getElementById('list').insertAdjacentHTML('beforeend',h);}};</script></body></html>`;
  const {w,li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.post.commentCount,30,'counter read outside the post card');
  assert.equal(r.retrieved,30,JSON.stringify({dom:w.document.querySelectorAll("article.cm").length,a:r.comments.map((c:Li)=>c.author+"|"+c.commentId)}));
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

// Live 15:30 (reader -6): « Voir 9 autres réponses » clicked under Thierry Fautier, 1 reply read, thread called complete.
const thread9=(onclick:string)=>{
  const extra=`function nine(){var h='';for(var i=1;i<=9;i++)h+=reply(100+i,'later-'+i,'Plus Tard '+i,'Réponse tardive '+i+' (fixture).');return h;}\n${onclick}\n`;
  return fixture('post-thread-fr.html')
    .replace("{r:12,rc:8,after:'<ul class=\"replies\" id=\"th-replies\"></ul><button id=\"th-open\" onclick=\"openReplies(this)\"><span>Afficher</span><div>les réponses</div></button>'}",
      "{r:12,after:'<ul class=\"replies\" id=\"th-replies\">'+reply(11,'martin-prins','Martin Prins','Semi-conductors? (fixture)')+'</ul><button id=\"th-nine\" onclick=\"loadNine(this)\">Voir 9 autres réponses</button>'}")
    .replace('var C=document.getElementById','\n'+extra+'var C=document.getElementById');
};
test('fixture (live, 15:30): replies arriving slowly after « Voir 9 autres réponses » are all read; the announced count is kept', async ()=>{
  const html=thread9("function loadNine(b){b.remove();setTimeout(function(){document.getElementById('th-replies').insertAdjacentHTML('beforeend',nine());},180);}");
  assert.match(html,/Voir 9 autres réponses/);
  const {w,li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH,threadAuthor:'Thierry Fautier'});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.thread.repliesRead,10,JSON.stringify(r.clickTraces));
  assert.equal(r.thread.declaredAtLeast,10,'1 shown + 9 announced');
  assert.equal(r.thread.complete,null,'exact total not shown by LinkedIn: never called complete');
  assert.notEqual(r.checks.threadsComplete,true);
  assert.equal(r.complete,false);
  assert.ok(r.clickTraces.some((t:Li)=>/9 autres/.test(t.label)&&t.newComments===9));
  noForbiddenClicks(w);
});
test('fixture (live, 15:30): a reply view replacing the list (parent gone) keeps the replies under Thierry Fautier', async ()=>{
  const html=thread9("function loadNine(b){setTimeout(function(){var c=document.getElementById('comments');c.innerHTML='<div>Réponses</div><ul>'+nine()+'</ul>';},120);}");
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH,threadAuthor:'Thierry Fautier'});
  assert.equal(r.thread.comment.author,'Thierry Fautier');
  assert.equal(r.thread.repliesRead,10,JSON.stringify(r.clickTraces));
  assert.ok(r.thread.replies.filter((c:Li)=>c.adoptedParent).length>=9);
  assert.ok(r.thread.replies.every((c:Li)=>c.parentAuthor==='Thierry Fautier'));
});
test('fixture (live, 15:30): replies that never come → thread incomplete with "at least 10", never complete', async ()=>{
  const html=thread9("function loadNine(b){b.remove();}");
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH,threadAuthor:'Thierry Fautier'});
  assert.equal(r.thread.repliesRead,1);
  assert.equal(r.thread.declaredAtLeast,10);
  assert.equal(r.thread.complete,false);
  assert.equal(r.checks.threadsComplete,false);
  assert.equal(r.checks.countMatches,false);
  assert.match(r.thread.note,/at least 10/);
  assert.equal(r.complete,false);
});

test('fixture: the comment to answer is marked again by id right before replying (mark lost after a redraw)', async ()=>{
  const {w,li}=page('post-thread-fr.html',MENSCH);
  const r=await li.readComments({postUrl:MENSCH,targetCommentId:'urn:li:comment:(activity:7534187042025480192,753420000000001001)'});
  assert.equal(r.targetFound,true);
  w.document.querySelectorAll('[data-cmg-reply-target]').forEach((e:any)=>e.removeAttribute('data-cmg-reply-target'));
  assert.equal(li.markReply('urn:li:comment:(activity:7534187042025480192,753420000000001001)'),true);
  const m=w.document.querySelectorAll('[data-cmg-reply-target]');
  assert.equal(m.length,1);
  assert.match(m[0].textContent,/Commentaire de Thierry Fautier/);
  const b=w.document.querySelectorAll('[data-cmg-reply-button]');
  assert.equal(b.length,1);
  assert.ok(m[0].contains(b[0]));
  assert.equal(b[0].textContent.trim(),'Répondre');
  assert.ok(!b[0].closest('ul.replies'),'the comment own control, not a reply of a reply');
});

test('fixture (live, 20:13): no comment counter on the page — the total is read from the data LinkedIn sent to the page, near the post id', async ()=>{
  const html=fixture('post-thread-fr.html')
    .replace('<button aria-label="14 commentaires">14 commentaires</button>','')
    .replace('</main>','</main><code style="display:none">{"entityUrn":"urn:li:fsd_socialActivityCounts:urn:li:activity:7534187042025480192","numComments":14,"numLikes":152}</code>');
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.post.commentCount,14);
  assert.equal(r.post.commentCountSource,'page_data');
  assert.equal(r.displayedCount,14);
  assert.equal(r.retrieved,14);
  assert.equal(r.complete,true);
  const {li:li2}=page('',MENSCH,{html:html.replace('"numComments":14','"numComments":221')});
  const r2=await li2.readComments({postUrl:MENSCH});
  assert.equal(r2.displayedCount,221);
  assert.equal(r2.complete,false,'14 read of 221: never complete');
  assert.ok(r2.api && Array.isArray(r2.api.requests));
});

test('fixture: reposts and each reaction type total read from the data LinkedIn sent to the page', async ()=>{
  const html=fixture('post-thread-fr.html')
    .replace('</main>','</main><code style="display:none">{"entityUrn":"urn:li:fsd_socialActivityCounts:urn:li:activity:7534187042025480192","numComments":14,"numShares":57,"numLikes":152,"reactionTypeCounts":[{"count":140,"reactionType":"LIKE"},{"count":12,"reactionType":"PRAISE"}]}</code>');
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.post.repostCount,57);
  assert.equal(r.post.repostCountSource,'page_data');
  assert.deepEqual(plain(r.post.reactionTypeCounts),{like:140,celebrate:12});
});

test('fixture (live 21:27, LinkedIn SDUI): a page of comments arriving slowly after the scroll is waited for (request in flight), and the total comes from LinkedIn answer text', async ()=>{
  // Comments 1-10 drawn; scrolling the last one into view starts a slow "pagedComments" request that brings 10 more.
  const card=(n:number)=>`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,75342000000000${3000+n})"><a href="https://www.linkedin.com/in/q${n}/"><img src="https://media.licdn.com/dms/image/v2/q${n}/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q${n}/"><span>Membre ${n}</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire ${n} (fixture).</span></div><div><button aria-label="Réagir avec J’aime" onclick="window.__likeClicked=true">J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div><div><button aria-label="4 938 réactions">4 938</button></div><div><button aria-label="Commenter">Commenter</button><button>Republier</button></div></div><section id="list">${Array.from({length:10},(_,i)=>card(i+1)).join('')}</section></main>
  <script>var asked=0;var CARDS=${JSON.stringify(Array.from({length:10},(_,i)=>card(i+11)).join(''))};
  HTMLElement.prototype.scrollIntoView=function(o){if(asked||!this.classList.contains('cm'))return;asked=1;
    fetch('/flagship-web/rsc-action/actions/pagination?sduiid=com.linkedin.sdui.pagers.feed.pagedComments').then(function(r){return r.text();}).then(function(){document.getElementById('list').insertAdjacentHTML('beforeend',CARDS);});};
  </script></body></html>`;
  const {w,li}=page("",MENSCH,{html,before(win:any){
    // LinkedIn's slow answer (scaled): it contains the counter text "20 commentaires".
    win.fetch=()=>new Promise(res=>setTimeout(()=>res({ok:true,status:200,headers:{get:()=>'text/plain'},text:()=>Promise.resolve('0:["$","x",{"text":"20 commentaires"}]'),clone(){return this;}}),400));
  }});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.readerVersion,'2026.12.05-18');
  assert.equal(r.retrieved,20,JSON.stringify(r.api));
  assert.equal(r.displayedCount,20,'total from LinkedIn answer text');
  assert.equal(r.complete,true);
  noForbiddenClicks(w);
});

test('fixture (live 21:11, app in background): every comment and reply comes from LinkedIn data service, page by page, merged with the drawn ones', async ()=>{
  const card=(n:number)=>`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,75342000000000${3000+n})"><a href="https://www.linkedin.com/in/q${n}/"><img src="https://media.licdn.com/dms/image/v2/q${n}/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q${n}/"><span>Membre ${n}</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire ${n} (fixture).</span></div><div><button>J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div><div><button aria-label="Commenter">Commenter</button></div></div><section id="list">${card(1)}${card(2)}</section></main></body></html>`;
  const P='7534187042025480192';
  const cm=(n:number,parent?:number)=>({$type:'com.linkedin.voyager.dash.social.Comment',entityUrn:`urn:li:fsd_comment:(75342000000000${3000+n},urn:li:activity:${P})`,
    ...(parent?{parentCommentUrn:`urn:li:fsd_comment:(75342000000000${3000+parent},urn:li:activity:${P})`}:{}),
    commentary:{text:`Commentaire ${n} (service).`},commenter:{title:{text:`Membre ${n}`},subtitle:{text:'Titre'},navigationUrl:`https://www.linkedin.com/in/q${n}/`}});
  // 120 comments: 100 top-level, 20 replies; pages of 50.
  const all=[...Array.from({length:100},(_,i)=>cm(i+1)),...Array.from({length:20},(_,i)=>cm(i+101,1+i))];
  const asked:string[]=[];
  const {li}=page('',MENSCH,{html,before(win:any){
    win.document.cookie='JSESSIONID="ajax:123"';
    win.fetch=(u:string)=>{asked.push(String(u));const m=String(u).match(/voyagerSocialDashComments.*socialDetailUrn.*start=(\d+)/);
      const json=m?{data:{paging:{start:+m[1]}},included:[...all.slice(+m[1],+m[1]+50),...(+m[1]===0?[{$type:'com.linkedin.voyager.dash.feed.SocialActivityCounts',numComments:120}]:[])]}:null;
      return Promise.resolve(json?{ok:true,status:200,headers:{get:()=>'application/json'},json:()=>Promise.resolve(json),text:()=>Promise.resolve(''),clone(){return this;}}:{ok:false,status:404,headers:{get:()=>'text/html'},text:()=>Promise.resolve('nope'),clone(){return this;}});};
  }});
  const r=await li.readComments({postUrl:MENSCH,limit:2000});
  assert.equal(r.retrieved,120,JSON.stringify(r.api && r.api.service));
  assert.equal(r.displayedCount,120);
  assert.equal(r.replies,20);
  const reply=r.comments.find((c:any)=>c.text==='Commentaire 105 (service).');
  assert.equal(reply.parentAuthor,'Membre 5');
  // The drawn comment keeps the page version (with photo).
  assert.equal(r.comments.filter((c:any)=>/Commentaire 1 \(/.test(c.text)).length,1);
  assert.equal(r.api.service.used,true);
});

for (const labelled of [true,false]) test(`fixture (live 5 Dec screenshot): bare numbers next to icons give reactions 5 009, comments 223, reposts 154 (${labelled?'with':'without'} button labels)`, async ()=>{
  const b=(l:string,n:string)=>`<button${labelled?` aria-label="${l}"`:''}><svg width="16" height="16"><path d="M0 0"/></svg><span>${n}</span></button>`;
  const card=`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,7534200000000003001)"><a href="https://www.linkedin.com/in/q1/"><img src="https://media.licdn.com/dms/image/v2/q1/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q1/"><span>Membre 1</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire 1 (fixture).</span></div><div><button>J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div>
   <div class="bar">${b('Réagir','5 009')}${b('Commenter','223')}${b('Republier','154')}<button aria-label="Envoyer"><svg width="16" height="16"><path d="M1 1"/></svg></button></div></div><section id="list">${card}</section></main></body></html>`;
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.post.reactionCount,5009);
  assert.equal(r.post.commentCount,223);
  assert.equal(r.post.repostCount,154);
  assert.equal(r.displayedCount,223);
  assert.equal(r.complete,false);
});

test('fixture (live 5 Dec, deeper markup): numbers nested in spans, a bare "2" in the header before the bar, totals still read from the bar', async ()=>{
  const b=(n:string)=>`<div role="button" tabindex="0"><span><svg width="16" height="16"><path d="M0 0"/></svg></span><span><span>${n}</span></span></div>`;
  const card=`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,7534200000000003001)"><a href="https://www.linkedin.com/in/q1/"><img src="https://media.licdn.com/dms/image/v2/q1/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q1/"><span>Membre 1</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire 1 (fixture).</span></div><div><button>J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div><span><svg width="8" height="8"><path d="M0 0"/></svg><span>2</span></span></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div>
   <div class="bar"><div><img src="https://media.licdn.com/me.jpg" alt=""></div><button aria-label="Ouvrir le menu des réactions"><svg width="16" height="16"><path d="M0 0"/></svg><span>5 009</span></button>${b('223')}${b('154')}<div role="button"><svg width="16" height="16"><path d="M1 1"/></svg></div></div></div><section id="list">${card}</section></main></body></html>`;
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.post.reactionCount,5009);
  assert.equal(r.post.commentCount,223,JSON.stringify(r.post.counterBar));
  assert.equal(r.post.repostCount,154);
});

test('fixture (live 5 Dec 02:15): reaction total from a labelled link, comment and repost totals as bare text next to svg icons', async ()=>{
  const card=`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,7534200000000003001)"><a href="https://www.linkedin.com/in/q1/"><img src="https://media.licdn.com/dms/image/v2/q1/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q1/"><span>Membre 1</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire 1 (fixture).</span></div><div><button>J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div>
   <div><div><a tabindex="0" aria-label="Voir toutes les réactions : 5 023"><svg width="16" height="16"><path d="M0 0"/></svg> 5 023</a><div tabindex="0"><svg width="16" height="16"><path d="M1 0"/></svg>223</div><div tabindex="0"><svg width="16" height="16"><path d="M2 0"/></svg>154</div><div tabindex="0"><svg width="16" height="16"><path d="M3 0"/></svg></div></div></div></div><section id="list">${card}</section></main></body></html>`;
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.post.reactionCount,5023);
  assert.equal(r.post.commentCount,223,JSON.stringify(r.post.counterBar));
  assert.equal(r.post.repostCount,154);
});

test('fixture (live 5 Dec 02:28): the icon bar sits outside the post element; totals still read after the reaction total', async ()=>{
  const card=`<article class="cm" data-id="urn:li:comment:(activity:7534187042025480192,7534200000000003001)"><a href="https://www.linkedin.com/in/q1/"><img src="https://media.licdn.com/dms/image/v2/q1/profile-displayphoto/0.jpg" alt=""></a><div><a href="https://www.linkedin.com/in/q1/"><span>Membre 1</span></a></div><div>Titre</div><div>2 h</div><div><span>Commentaire 1 (fixture).</span></div><div><button>J’aime</button><button>Répondre</button></div></article>`;
  const html=`<!doctype html><html lang="fr"><body><main><div componentkey="urn:li:activity:7534187042025480192"><div><a href="https://www.linkedin.com/in/arthur-mensch/"><span>Arthur Mensch</span></a><div>CEO</div><div>1 j</div></div><div><span dir="ltr">Texte du post (fixture) assez long pour être un post.</span></div></div>
   <div class="outside"><a aria-label="Voir toutes les réactions"><svg width="16" height="16"><path d="M0 0"/></svg><span>5 024</span></a><div><svg width="16" height="16"><path d="M1 0"/></svg><span>223</span></div><div><svg width="16" height="16"><path d="M2 0"/></svg><span>154</span></div></div>
   <section id="list">${card}</section></main>
   <code style="display:none">{"entityUrn":"urn:li:fsd_socialActivityCounts:urn:li:activity:7534187042025480192","numLikes":5024}</code></body></html>`;
  const {li}=page('',MENSCH,{html});
  const r=await li.readComments({postUrl:MENSCH});
  assert.equal(r.post.reactionCount,5024);
  assert.equal(r.post.commentCount,223,JSON.stringify(r.post.barProbe));
  assert.equal(r.post.repostCount,154);
});
