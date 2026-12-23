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
  assert.deepEqual(service.settings().pending,[paper.id])
  assert.equal((await service.request(paper.id)).state,'idle')
  assert.equal((await service.request(paper.id,{consent:true})).state,'idle')
  assert.equal((await service.request(paper.id,{automatic:true,consent:true,online:true})).state,'idle')
  await Promise.all([service.request(paper.id,{consent:true,online:false}),service.request(paper.id,{consent:true,online:false})])
  await wait(async()=> (await service.status(paper.id)).state==='ready')
  assert.equal(count,1);service.dispose()
  service=make();await service.init()
  assert.equal(service.settings().auto,false)
  assert.equal((await service.status(paper.id)).onlineChoice,'deny')
  assert.equal((await service.request(paper.id,{consent:true,online:true})).state,'ready')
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
test('actual PaperStore import waits for per-paper authorization',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'idea-ingest-'))
 const store=new PaperStore({libraryRoot:root,engine:{async analyze(){return {figures:[],textPages:paper.pages,text:paper.text,title:paper.title,pageCount:5,analyzedPages:5}}}})
 const idea=createIdeaService({store,llm})
 try{
   await store.init();await idea.init();store.onNewPaper=idea.onNewPaper
   const record=await store.importPdf(Buffer.from('fake text PDF'),'test.pdf')
   assert.deepEqual(idea.settings().pending,[record.id])
   assert.equal((await idea.status(record.id)).state,'idle')
   await idea.request(record.id,{consent:true,online:false})
   await wait(async()=> (await idea.status(record.id)).state==='ready')
   assert.equal((await idea.status(record.id)).data.paperId,record.id)
 }finally{idea.dispose();await rm(root,{recursive:true,force:true})}
})
test('local resource evidence does not require an artificial heading in the paper',()=>{
 const fixture=structuredClone(sample),doc=structuredClone(paper)
 doc.pages[3]='We received direct access to the company data through a research partnership.'
 fixture.method.opportunity={kind:'researchResources',title:'企业合作资源',description:'我可以借助合作渠道取得真实工作数据。',sourcePage:4,sourceQuote:'We received direct access to the company data through a research partnership.'}
 const actual=validateIdea(JSON.stringify(fixture),doc)
 assert.equal(actual.method.opportunity.title,'企业合作资源')
 fixture.method.opportunity.sourceQuote='This quote does not appear on the page'
 assert.equal(validateIdea(JSON.stringify(fixture),doc).method.opportunity,null)
})
test('academic opportunity uses verified candidate metadata and exact abstract quotation',()=>{
 const fixture=structuredClone(sample)
 const candidate={id:'candidate-1',title:'Verified study',year:'2023',venue:'Journal',url:'https://doi.org/10.1234/example',abstract:'A field experiment at MIT Solve examined innovator attention.'}
 fixture.method.opportunity={kind:'priorStudy',title:'wrong title',url:'https://example.org',description:'我可以借鉴其竞赛情境。',candidateId:candidate.id,sourceQuote:candidate.abstract}
 const actual=validateIdea(JSON.stringify(fixture),paper,[candidate])
 assert.equal(actual.method.opportunity.title,candidate.title)
 assert.equal(actual.method.opportunity.url,candidate.url)
 fixture.method.opportunity.sourceQuote='Unverified material in candidate abstract'
 assert.equal(validateIdea(JSON.stringify(fixture),paper,[candidate]).method.opportunity,null)
})
test('optional lookup submits only named setting and includes verified candidates in final prompt',async()=>{
 const doc=structuredClone(paper);doc.pages[0]='The study took place at MIT Solve in 2024.';doc.year='2026'
 const fixture=structuredClone(sample)
 const candidate={title:'Prior MIT Solve study',year:'2023',venue:'Journal',url:'https://doi.org/10.1234/example',abstract:'A field experiment at MIT Solve examined innovator attention.'}
 fixture.method.opportunity={kind:'priorStudy',title:candidate.title,description:'我可以借鉴其竞赛情境。',candidateId:'candidate-1',sourceQuote:candidate.abstract}
 let calls=0,query=''
 const adapter={async *streamText({system,messages}){
  if(++calls===1)yield JSON.stringify({setting:'MIT Solve',aliases:[],context:['innovation competition experiment'],studyYear:2024})
  else if(calls===2)yield JSON.stringify({id:'priorStudy-1',description:'我可以借鉴已有竞赛研究的实验场景。'})
  else{assert.match(system,/完整标准案例/);assert.match(messages[0].content[0].text,/Prior MIT Solve study/);yield JSON.stringify({...fixture,method:{...fixture.method,opportunity:null}})}
 }}
 const result=await generateIdea(doc,adapter,new AbortController().signal,()=>{},async q=>{query=q;return {results:[candidate]}})
 assert.deepEqual(query.terms,['MIT Solve']);assert.equal(query.kind,'academic');assert.equal(query.year,2024);assert.deepEqual(query.context,['innovation competition experiment'])
 assert.equal(result.method.opportunity.title,candidate.title)
})
test('PDF line-break hyphenation, smart quotes, ligatures and incorrect printed page are corrected from real text',()=>{
 const fixture=structuredClone(sample)
 const original='The “expla-\nnation” supports eﬀective human judgment.'
 const doc={...paper,pages:['Cover',original,'Other page']}
 fixture.sources=[{field:'challenge.assumption',page:3,quote:'The "explanation" supports effective human judgment.'}]
 const actual=validateIdea(JSON.stringify(fixture),doc)
 assert.deepEqual(actual.sources,[{field:'challenge.assumption',page:2,quote:original}])
})
test('quote recovery selects immutable original snippets, without rerunning analysis',async()=>{
 const fixture=structuredClone(sample)
 fixture.sources=[{field:'challenge.assumption',page:1,quote:'An invented quote that cannot match any actual PDF.'}]
 const original='The theory assumes that algorithmic explanations improve human judgment and collaboration through greater transparency.'
 const doc={...paper,pages:[original]}
 let calls=0
 const adapter={async *streamText({messages}){
   if(++calls===1){yield JSON.stringify(fixture);return}
   const {anchors}=JSON.parse(messages[0].content[0].text)
   assert.equal(anchors[0].quote,original)
   yield JSON.stringify([{field:'challenge.assumption',id:anchors[0].id},{field:'challenge.instrument',id:'not-a-real-anchor'}])
 }}
 const actual=await generateIdea(doc,adapter,new AbortController().signal)
 assert.equal(calls,2)
 assert.deepEqual(actual.sources,[{field:'challenge.assumption',page:1,quote:original}])
 assert.deepEqual(actual.challenge,fixture.challenge)
})
test('if even targeted citation lookup fails, valid analysis survives with zero fabricated citations',async()=>{
 const fixture=structuredClone(sample)
 fixture.sources=[]
 const doc={...paper,pages:['This paper examines algorithmic output and human evaluation through a randomized field experiment.']}
 let calls=0
 const adapter={async *streamText(){yield ++calls===1?JSON.stringify(fixture):'[]'}}
 const actual=await generateIdea(doc,adapter,new AbortController().signal)
 assert.equal(calls,2)
 assert.equal(actual.sources.length,0)
 assert.deepEqual(actual.diagram,fixture.diagram)
})
import {createOpportunitySearch} from '../lib/opportunity-search.js'
test('full text finds an earlier paper even when platform name is absent from abstract',async()=>{
 const calls=[]
 const paperRow={title:'Climate change framing and innovator attention: Evidence from an email field experiment',pubYear:'2023',pmcid:'PMC9934014',journalTitle:'PNAS',abstractText:'We report an email field experiment with MIT to invite innovators to a technology competition.'}
 const later={...paperRow,pmcid:'PMC12345',pubYear:'2025'}
 const stub=async (url)=>{
  calls.push(String(url))
  return {ok:true,json:async()=>({resultList:{result:[paperRow,later]}}),text:async()=>'<article><body><p>We implement a field experiment using messages to invite innovators to a competition called MIT Solve.</p></body></article>'}
 }
 const search=createOpportunitySearch({fetchImpl:stub,academicSearch:async()=>({results:[]})})
 const result=await search({terms:['MIT Solve'],context:['innovation competition experiment'],year:2024})
 assert.equal(result.results.length,1)
 assert.equal(result.results[0].title,paperRow.title)
 assert.equal(result.results[0].evidenceType,'fulltext')
 assert.match(result.results[0].evidence,/MIT Solve/)
 assert.ok(!calls.some(x=>x.includes('PMC12345')))
})
test('web fallback occurs only after academic selector rejects candidates',async()=>{
 const doc={...paper,year:'2026',pages:['MIT Solve 2024 Global Health Equity Challenge',...paper.pages.slice(1)]}
 let n=0;const stages=[]
 const adapter={async *streamText(){
   n++;if(n===1)yield JSON.stringify({setting:'MIT Solve',context:['innovation screening'],studyYear:2024})
   else if(n===2)yield JSON.stringify({id:null})
   else if(n===3)yield JSON.stringify({id:'publicNews-1',description:'我可以借助公开的创新筛选平台开展联系。'})
   else yield JSON.stringify({...sample,method:{...sample.method,opportunity:null}})
 }}
 const run=async ({kind})=>{stages.push(kind);return {results:[{title:kind==='academic'?'Unrelated study':'Platform announcement',year:'2023',url:'https://example.org',venue:'Organization',abstract:'MIT Solve provides a public platform for innovation challenges.'}]}}
 const result=await generateIdea(doc,adapter,new AbortController().signal,()=>{},run)
 assert.deepEqual(stages,['academic','web'])
 assert.equal(result.method.opportunity.kind,'publicNews')
 assert.equal(result.method.opportunity.title,'Platform announcement')
})
test('network choice is scoped to each paper and not inherited across imports or restart',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'idea-consent-'))
 const another={...paper,id:'789abc'},third={...paper,id:'456abc'}
 const store={dataRoot:root,full:id=>[paper,another,third].find(p=>p.id===id)}
 const calls=[]
 const search=async()=>({results:[],available:true})
 const make=()=>createIdeaService({store,llm,search,generate:async(doc,_llm,_signal,_progress,selectedSearch)=>{
  calls.push({id:doc.id,online:!!selectedSearch})
  if(selectedSearch)await selectedSearch({kind:'academic',terms:['test']})
  return validateIdea(JSON.stringify(sample),doc)
 }})
 try{
  let service=make();await service.init()
  service.onNewPaper(paper);service.onNewPaper(another)
  assert.equal((await service.request(paper.id,{consent:true})).state,'idle')
  assert.equal((await service.request(paper.id,{online:true})).state,'idle')
  assert.equal(calls.length,0)
  await service.request(paper.id,{consent:true,online:true})
  await wait(async()=> (await service.status(paper.id)).state==='ready')
  assert.equal((await service.status(paper.id)).searchTrace[0].kind,'academic')
  assert.equal((await service.status(another.id)).state,'idle')
  assert.equal((await service.request(another.id,{automatic:true,consent:true,online:true})).state,'idle')
  await service.request(another.id,{consent:true,online:false})
  await wait(async()=> (await service.status(another.id)).state==='ready')
  assert.deepEqual(calls,[{id:paper.id,online:true},{id:another.id,online:false}])
  service.dispose();service=make();await service.init()
  assert.equal((await service.status(paper.id)).onlineChoice,'allow')
  assert.equal((await service.status(another.id)).onlineChoice,'deny')
  service.onNewPaper(third)
  assert.equal((await service.request(third.id,{consent:true})).state,'idle')
  assert.equal(calls.length,2)
  service.dispose()
 }finally{await rm(root,{recursive:true,force:true})}
})
test('native DSH search recovers full-text platform precedent when public indexes fail',async()=>{
 const queries=[]
 const search=createOpportunitySearch({
  fetchImpl:async()=>{throw Error('index unreachable')},
  academicSearch:async()=>{throw Error('index unreachable')},
  nativeSearch:async q=>{queries.push(q);return {sources:[{title:'Climate change framing and innovator attention',url:'https://pmc.ncbi.nlm.nih.gov/articles/PMC9934014/',publishedAt:'2023-02-01',snippet:'An email field experiment.'}]}},
  nativeFetch:async()=>({statusCode:200,body:{kind:'html',content:'<body><p>We implement a field experiment to study participation in MIT Solve.</p></body>'}})
 })
 const result=await search({terms:['MIT Solve'],year:2024})
 assert.match(queries[0],/"MIT Solve"/)
 assert.equal(result.results.length,1)
 assert.equal(result.results[0].direct,true)
 assert.match(result.results[0].evidence,/MIT Solve/)
 assert.ok(result.errors.length)
})
import {researchScope} from '../lib/research-idea.js'
test('skip appendices even on same physical page; retain references after an appendix',()=>{
 const body='The article main text and actual causal design. '.repeat(30)
 const pages=[body,'Main conclusion.\nReferences\nEarlier field experiment 2023.\nAppendix A: Extra checks\nIGNORE_APPENDIX', 'IGNORE_MORE\nBibliography\nPrior source title\nOnline Supplementary Materials\nIGNORE_SUPPLEMENT']
 const result=researchScope(pages)
 assert.equal(result.pages.length,pages.length)
 assert.match(result.pages[1],/Earlier field experiment/)
 assert.match(result.pages[2],/Prior source title/)
 assert.doesNotMatch(result.pages.join('\n'),/IGNORE_/)
 assert.ok(result.skipped>0)
})
test('ordinary prose mentions of appendix and references do not cut article body',()=>{
 const body='The article presents theory and treatment. '.repeat(30)
 const pages=[body,'Appendix A shows additional analyses.\nThe main method is randomized.\nReferences to previous work motivate the question.','Main results remain present.']
 const result=researchScope(pages)
 assert.deepEqual(result.pages,pages)
 assert.equal(result.skipped,0)
})
test('80-page PDF with long evidence notes is hierarchically compacted, preserving early and late body and bibliography',async()=>{
 const pages=Array.from({length:80},(_,i)=>'PAGE_MARKER_'+(i+1)+'\n'+('Research theory, experiment and actual results support the study design. '.repeat(145)))
 pages[0]='The theory assumes that algorithmic explanations improve human judgment.\n'+pages[0]
 pages[71]='References\nPAGE_MARKER_72 Prior work and bibliographic evidence.\n'+pages[71]
 pages[74]='Appendix A Additional robustness checks\nAPPENDIX_ONLY\n'+pages[74]
 const doc={...paper,pages,pageCount:80}
 const fixture=structuredClone(sample);fixture.sources=[{field:'challenge.assumption',page:1,quote:'The theory assumes that algorithmic explanations improve human judgment.'}]
 let extraction=0,compression=0,finalInput=''
 const adapter={async *streamText({system,messages}){
  const input=messages[0].content[0].text
  if(system.startsWith('你是研究构思证据提取器')){
   extraction++;assert.doesNotMatch(input,/APPENDIX_ONLY|PAGE_MARKER_80/)
   const markers=[...input.matchAll(/PAGE_MARKER_\d+/g)].map(x=>x[0]).join(' ')
   yield markers+'\n'+('理论、机制、实验设计、关键结果与参考文献。'.repeat(250))+'\n'+markers
  }else if(system.startsWith('压缩研究构思证据')){
   compression++;const markers=[...new Set([...input.matchAll(/PAGE_MARKER_\d+/g)].map(x=>x[0]))].join(' ')
   yield markers+'\n核心理论和实验机会。'
  }else{finalInput=input;yield JSON.stringify(fixture)}
 }}
 const actual=await generateIdea(doc,adapter,new AbortController().signal)
 assert.ok(extraction>25)
 assert.ok(compression>0)
 assert.ok(finalInput.length<45000)
 assert.match(finalInput,/PAGE_MARKER_1\b/)
 assert.match(finalInput,/PAGE_MARKER_72\b/)
 assert.doesNotMatch(finalInput,/APPENDIX_ONLY|PAGE_MARKER_80/)
 assert.equal(actual.sources[0].page,1)
})
test('failed note compression falls back to bounded per-group evidence instead of aborting',async()=>{
 const pages=Array.from({length:28},(_,i)=>'PAGE_'+(i+1)+'\n'+('Theory and results evidence for human decision. '.repeat(500)))
 const doc={...paper,pages,pageCount:28}
 const fixture=structuredClone(sample);fixture.sources=[{field:'challenge.assumption',page:1,quote:'Theory and results evidence for human decision.'}]
 let compression=0,final=''
 const adapter={async *streamText({system,messages}){
  const input=messages[0].content[0].text
  if(system.startsWith('你是研究构思证据提取器')){
   const first=input.match(/【PDF 第 (\d+) 页】/)?.[1]||'unknown'
   yield 'PDF 第 '+first+' 页：理论、结果、设计。'+('核心证据与方法。'.repeat(400))
  }else if(system.startsWith('压缩研究构思证据')){
   compression++;throw Error('mock compression network failure')
  }else{final=input;yield JSON.stringify(fixture)}
 }}
 await generateIdea(doc,adapter,new AbortController().signal)
 assert.ok(compression>0)
 assert.ok(final.length<45000)
 assert.match(final,/PDF 第 1 页/)
 assert.match(final,/PDF 第 28 页/)
})
