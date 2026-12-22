import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFile,mkdtemp,rm} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {generateIdea,createIdeaService,validateIdea} from '../lib/research-idea.js'
const sample=JSON.parse(await readFile(new URL('../lib/research-idea/example.json',import.meta.url),'utf8'))
const paper={id:'123abc',title:'Test paper',pages:['Intro',sample.sources[0].quote,'Method','',sample.sources.slice(1).map(x=>x.quote).join(' ')],text:'Test paper'}
const llm={resolveModel:()=>({available:true}),async *streamText(){yield JSON.stringify(sample)}}
const wait=async fn=>{for(let i=0;i<100;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,20))}throw Error('timeout')}
test('validates actual quotes, replaces fixture metadata and drops unverified opportunity',async()=>{
 const v=await generateIdea(paper,llm,new AbortController().signal)
 assert.equal(v.paperId,paper.id);assert.equal(v.sources.length,3);assert.equal(v.method.opportunity,null)
 assert.throws(()=>validateIdea(JSON.stringify({...sample,sources:[{field:'challenge.assumption',page:1,quote:'invented sentence with enough characters'}]}),paper),/原文/)
})
test('opt-in, queue deduplication, persistence, cached reuse and content invalidation',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'idea-'))
 let count=0
 const current=structuredClone(paper)
 const store={dataRoot:root,full:id=>id===paper.id?current:null}
 const make=()=>createIdeaService({store,llm,generate:async(...args)=>{count++;return generateIdea(...args)}})
 try{
  let service=make();await service.init()
  assert.equal(service.settings().auto,false)
  service.onNewPaper(paper);assert.equal((await service.status(paper.id)).state,'idle')
  await assert.rejects(service.request(paper.id),/确认/)
  await assert.rejects(service.setAuto(true,false),/确认/)
  await service.setAuto(true,true)
  service.onNewPaper(paper)
  await Promise.all([service.request(paper.id,{consent:true}),service.request(paper.id,{consent:true})])
  await wait(async()=> (await service.status(paper.id)).state==='ready')
  assert.equal(count,1);service.dispose()
  service=make();await service.init()
  assert.equal(service.settings().auto,true)
  assert.equal((await service.request(paper.id,{consent:true})).state,'ready')
  assert.equal(count,1)
  current.pages.push('new content')
  assert.equal((await service.status(paper.id)).state,'idle')
  service.dispose()
 }finally{await rm(root,{recursive:true,force:true})}
})
