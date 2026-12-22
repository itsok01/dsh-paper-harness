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

import {createLlm} from '../lib/llm.js'
import {PaperStore} from '../lib/store.js'
test('reasoning-only stream retries with larger output budget, without changing ordinary chat',async()=>{
 const calls=[]
 const service={
   async resolveModelInfo(){return {reasoning:{efforts:[{id:'low'},{id:'high'}]}}},
   async *stream(options){
     calls.push(options)
     if(calls.length===1){yield {type:'reasoning-delta',text:'hidden'};yield {type:'finish',reason:{kind:'length'}}}
     else{yield {type:'text-delta',text:'正文'};yield {type:'finish',reason:{kind:'stop'}}}
   }
 }
 const adapter=createLlm({ctx:{get:k=>k==='llm'?service:{currentSelection:()=>({provider:'deepseek',model:'deepseek-flash'})}}})
 const chunks=[]
 for await(const d of adapter.streamText({system:'test',messages:[],maxTokens:1500,temperature:.2,analysis:true}))chunks.push(d)
 assert.deepEqual(chunks,['正文'])
 assert.equal(calls.length,2)
 assert.equal(calls[0].reasoningEffort,'low')
 assert.equal(calls[0].temperature,undefined)
 assert.ok(calls[1].maxTokens>=8000)
 assert.equal(calls[1].reasoningEffort,undefined)
})
test('empty response includes selected model, event types and finish diagnostics',async()=>{
 const service={async *stream(){yield {type:'reasoning-delta',text:'hidden'};yield {type:'finish',reason:{kind:'length'}}}}
 const adapter=createLlm({ctx:{get:k=>k==='llm'?service:{currentSelection:()=>({provider:'deepseek',model:'deepseek-flash'})}}})
 await assert.rejects(async()=>{
   for await(const d of adapter.streamText({system:'test',messages:[],analysis:true}))void d
 },/deepseek-flash.*reasoning-delta.*length/)
})
test('actual PaperStore import triggers background job when opted in',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'idea-ingest-'))
 const store=new PaperStore({libraryRoot:root,engine:{async analyze(){return {figures:[],textPages:paper.pages,text:paper.text,title:paper.title,pageCount:5,analyzedPages:5}}}})
 const idea=createIdeaService({store,llm})
 try{
   await store.init();await idea.init();store.onNewPaper=idea.onNewPaper
   await idea.setAuto(true,true)
   const record=await store.importPdf(Buffer.from('fake text PDF'),'test.pdf')
   await wait(async()=> (await idea.status(record.id)).state==='ready')
   assert.equal((await idea.status(record.id)).data.paperId,record.id)
 }finally{idea.dispose();await rm(root,{recursive:true,force:true})}
})
