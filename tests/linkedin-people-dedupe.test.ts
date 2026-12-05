import test from 'node:test';
import assert from 'node:assert/strict';
import {dedupePeople} from '../lib/linkedin-comments.ts';
test('a person read on the page (/in/name, no photo) and through the data service (/in/ACoA…, photo) counts once', ()=>{
  const out=dedupePeople([
    {name:'Jean Dupont',profileUrl:'https://www.linkedin.com/in/ACoAAAB1/',headline:'CTO at Acme | AI',imageUrl:'https://seo.cammicgo.com/p/1.jpg',reaction:'like'},
    {name:'Jean Dupont',profileUrl:'https://www.linkedin.com/in/jean-dupont/',headline:'CTO at Acme',reaction:'like'},
    {name:'Jean Dupont',profileUrl:'https://www.linkedin.com/in/ACoAAAB2/',headline:'Baker in Lyon',reaction:'love'},
    {name:'Marie Curie',profileUrl:'https://www.linkedin.com/in/marie/',reaction:'like'},
  ]);
  assert.equal(out.length,3);
  const j=out.find(p=>p.profileUrl==='https://www.linkedin.com/in/jean-dupont/')!;
  assert.equal(j.imageUrl,'https://seo.cammicgo.com/p/1.jpg');
  assert.ok(out.some(p=>p.headline==='Baker in Lyon'));
});
