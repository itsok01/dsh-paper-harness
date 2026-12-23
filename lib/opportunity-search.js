/** Research opportunity retrieval. Academic discovery is cross-disciplinary;
 * full-text search supplements metadata indexes. A general web provider is
 * optional and only consulted after no suitable academic precedent.
 */
const ROOT='https://www.ebi.ac.uk/europepmc/webservices/rest'
const norm=s=>String(s||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase()
const strip=s=>String(s||'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/\s+/g,' ').trim()
const experiment=/experiment|randomiz|randomis|field study|field research|quasi.experimental|observational study|data from|we study|we examine|we exploit|we use/i
function extractEvidence(xml,terms) {
  const body=String(xml).match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1]||''
  const paragraphs=[...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>strip(m[1]))
  const matches=paragraphs.filter(p=>terms.some(t=>norm(p).includes(norm(t))))
  matches.sort((a,b)=>Number(experiment.test(b))-Number(experiment.test(a)))
  for(const p of matches){
    if(!experiment.test(p))continue
    const pos=Math.max(0,...terms.map(t=>norm(p).indexOf(norm(t))))
    // Actual contiguous excerpt, not a model-created quotation.
    const start=Math.max(0,pos-450)
    const end=Math.min(p.length,pos+850)
    return p.slice(start,end).trim()
  }
  return ''
}
export function createOpportunitySearch({academicSearch,nativeSearch,nativeFetch,webKey='',fetchImpl=globalThis.fetch,log=()=>{}}={}){
  async function read(url,signal,options={}){
    const timeout=AbortSignal.timeout(12000)
    const combined=signal?AbortSignal.any([signal,timeout]):timeout
    const r=await fetchImpl(url,{signal:combined,headers:{accept:options.xml?'application/xml':'application/json',...(options.headers||{})}})
    if(!r.ok)throw Error('HTTP '+r.status)
    return options.xml?r.text():r.json()
  }
  async function nativeRows(queries,terms,year,kind,signal){
    if(!nativeSearch)return {rows:[],errors:['DSH 网页检索服务未配置']}
    const settled=await Promise.allSettled(queries.slice(0,3).map(q=>nativeSearch(q,signal)))
    const errors=settled.filter(x=>x.status==='rejected').map(x=>'DSH 网页检索：'+String(x.reason?.message||x.reason).slice(0,130))
    const sourceRows=settled.flatMap(x=>x.status==='fulfilled'?(x.value?.sources||[]):[]).filter(x=>x.title&&/^https?:\/\//i.test(x.url||''))
    const unique=new Map()
    for(const row of sourceRows)if(!unique.has(row.url))unique.set(row.url,row)
    const rows=await Promise.allSettled([...unique.values()].slice(0,12).map(async x=>{
      const snippet=strip(x.snippet||x.summary||'')
      let pubYear=Number(String(x.publishedAt||'').slice(0,4))||0
      let evidence=snippet, title=strip(x.title),venue=''
      const id=(x.url.match(/PMC\d+/i)||[])[0]?.toUpperCase()
      if(kind==='academic'&&id){
        // Search engine can locate a paper that a metadata index misses. Reuse
        // the stable PMCID to verify the publication and body passage.
        try{
          const url=new URL(ROOT+'/search');url.searchParams.set('query','PMCID:'+id);url.searchParams.set('format','json');url.searchParams.set('resultType','core')
          const j=await read(url,signal)
          const meta=(j.resultList?.result||[]).find(a=>a.pmcid===id)
          if(meta){pubYear=Number(meta.pubYear)||pubYear;title=strip(meta.title||title);venue=meta.journalTitle||meta.journalInfo?.journal?.title||''}
          const xml=await read(ROOT+'/'+id+'/fullTextXML',signal,{xml:true})
          const excerpt=extractEvidence(xml,terms)
          if(excerpt)evidence=excerpt
        }catch(e){if(signal?.aborted)throw e}
      }
      const exact=()=>terms.some(t=>norm(evidence).includes(norm(t)))&&experiment.test(evidence)
      if(nativeFetch&&(!pubYear||kind==='academic')){
        try{
          const fetched=await nativeFetch(x.url,signal)
          if(fetched?.statusCode>=200&&fetched.statusCode<300){
            const raw=String(fetched.body?.content||'')
            const date=raw.match(/(?:citation_publication_date|citation_date|article:published_time)["'][^>]{0,60}content=["']((?:19|20)\d{2})/i)||
              strip(raw).match(/(?:publication date|published online|first published|published)\s*[:：]?\s*(?:[A-Za-z]+\s+|\d{1,2}[ /-]){0,3}((?:19|20)\d{2})/i)
            if(date)pubYear=Number(date[1])||pubYear
            const body=raw.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1]||raw
            const paragraphs=body.includes('<p')?[...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>strip(m[1])):raw.split(/\n{2,}/).map(strip)
            const hit=paragraphs.find(p=>terms.some(t=>norm(p).includes(norm(t)))&&experiment.test(p))
            if(hit)evidence=hit.slice(0,1600)
          }
        }catch(e){if(signal?.aborted)throw e}
      }
      if(!pubYear||year&&pubYear>=year||!evidence)return null
      const same=terms.some(t=>norm(title+' '+evidence).includes(norm(t)))
      if(kind==='academic'&&(!same||!experiment.test(evidence)))return null
      if(kind!=='academic'&&!same)return null
      return {title,url:x.url,year:String(pubYear),venue,abstract:snippet||evidence,evidence,evidenceType:'web',relationship:same?'samePlatform':'similarSetting',direct:kind==='academic'&&exact()&&/\bwe\s+(?:implement|conduct|run|perform|carry out|report|undertook|undertake|conducted|ran|performed)\b[\s\S]{0,140}\b(?:field\s+)?experiment\b/i.test(evidence),kind:kind==='academic'?'priorStudy':kind==='author'?'researchResources':'publicNews'}
    }))
    return {rows:rows.flatMap(x=>x.status==='fulfilled'&&x.value?[x.value]:[]),errors}
  }
  return async ({terms=[],context=[],year,kind='academic',authors=[],signal}={})=>{
    const prior=x=>Number(x.year)>0&&(!year||Number(x.year)<year)
    if(kind==='web'||kind==='author'){
      const queries=kind==='author'?authors.slice(0,2).flatMap(a=>terms.slice(0,1).map(t=>a+' '+t+' research collaboration')):terms.slice(0,2).map(t=>t+' research partnership data access announcement')
      const native=await nativeRows(queries,terms,year,kind,signal)
      if(native.rows.length)return {results:native.rows,available:true,errors:native.errors}
      if(!webKey)return {results:[],available:!!nativeSearch,errors:native.errors}
      const settled=await Promise.allSettled(queries.map(async q=>{
        const u=new URL('https://api.search.brave.com/res/v1/web/search');u.searchParams.set('q',q);u.searchParams.set('count','8');u.searchParams.set('text_decorations','false')
        if(year)u.searchParams.set('freshness','1990-01-01to'+(year-1)+'-12-31')
        const j=await read(u,signal,{headers:{'X-Subscription-Token':webKey}})
        return (j.web?.results||[]).map(x=>({title:strip(x.title),url:x.url,year:String(x.page_age||'').slice(0,4),venue:new URL(x.url).hostname,abstract:strip(x.description),kind:kind==='author'?'researchResources':'publicNews'}))
      }))
      return {available:true,results:settled.flatMap(x=>x.status==='fulfilled'?x.value:[]).filter(x=>x.title&&x.abstract&&/^https?:\/\//i.test(x.url)&&prior(x)&&terms.some(t=>norm(x.abstract+' '+x.title).includes(norm(t)))&&(kind!=='author'||authors.some(a=>norm(x.abstract+' '+x.title).includes(norm(a)))))}
    }
    const queries=[...new Set([...terms.slice(0,3),...terms.slice(0,1).map(t=>t+' experiment'),...context.slice(0,2)])]
    const metadata=academicSearch?Promise.allSettled(queries.map(q=>academicSearch(q))):Promise.resolve([])
    const fulltext=Promise.allSettled(terms.slice(0,3).flatMap(term=>['BODY:'+JSON.stringify(term)+' AND IN_PMC:Y',JSON.stringify(term)+' AND OPEN_ACCESS:Y']).map(async query=>{
      const url=new URL(ROOT+'/search');url.searchParams.set('query',query)
      url.searchParams.set('format','json');url.searchParams.set('resultType','core');url.searchParams.set('pageSize','35')
      const j=await read(url,signal)
      return j.resultList?.result||[]
    }))
    const nativeQueries=[...terms.slice(0,2).map(t=>JSON.stringify(t)+' field experiment academic research paper'+(year?' before:'+year+'-01-01':'')),...terms.slice(0,1).map(t=>JSON.stringify(t)+' field study research publication')]
    const native=nativeRows(nativeQueries,terms,year,'academic',signal)
    const [meta,full,web]=await Promise.all([metadata,fulltext,native])
    signal?.throwIfAborted()
    const seen=new Set()
    const rows=full.flatMap(x=>x.status==='fulfilled'?x.value:[]).filter(x=>{
      if(!/^PMC\d+$/.test(x.pmcid||'')||!prior({year:x.pubYear})||seen.has(x.pmcid))return false
      seen.add(x.pmcid);return true
    }).slice(0,12)
    const evidence=await Promise.allSettled(rows.map(async x=>{
      const xml=await read(ROOT+'/'+x.pmcid+'/fullTextXML',signal,{xml:true})
      const excerpt=extractEvidence(xml,terms)
      if(!excerpt)return null
      return {title:strip(x.title),year:x.pubYear,venue:x.journalTitle||x.journalInfo?.journal?.title||'',url:'https://europepmc.org/articles/'+x.pmcid,doi:x.doi,abstract:strip(x.abstractText),evidence:excerpt,evidenceType:'fulltext',relationship:'samePlatform',direct:/\bwe\s+(?:implement|conduct|run|perform|carry out|report|undertook|undertake|conducted|ran|performed)\b[\s\S]{0,140}\b(?:field\s+)?experiment\b/i.test(excerpt),kind:'priorStudy'}
    }))
    const exact=evidence.flatMap(x=>x.status==='fulfilled'&&x.value?[x.value]:[])
    const other=meta.flatMap(x=>x.status==='fulfilled'?(x.value?.results||[]):[]).filter(x=>prior(x)&&x.abstract&&x.title&&/^https?:\/\//i.test(x.url||'')).map(x=>({...x,evidence:x.abstract,evidenceType:'abstract',relationship:terms.some(t=>norm(x.title+' '+x.abstract).includes(norm(t)))?'samePlatform':'similarSetting',kind:'priorStudy'}))
    // Same-platform full text evidence outranks abstract hits and topic similarity.
    const unique=new Set()
    const results=[...exact,...web.rows,...other.sort((a,b)=>Number(b.relationship==='samePlatform')-Number(a.relationship==='samePlatform'))].filter(x=>{const key=norm(x.doi||x.title);if(!key||unique.has(key))return false;unique.add(key);return true}).slice(0,14)
    if(!results.length)log('research opportunity search: no verified candidates')
    const errors=[...web.errors,...evidence.filter(x=>x.status==='rejected').map(x=>'全文读取：'+String(x.reason?.message||x.reason).slice(0,100)),...full.filter(x=>x.status==='rejected').map(x=>'全文索引：'+String(x.reason?.message||x.reason).slice(0,100)),...meta.filter(x=>x.status==='rejected').map(x=>'学术索引：'+String(x.reason?.message||x.reason).slice(0,100))].slice(0,5)
    return {results,available:true,errors}
  }
}
