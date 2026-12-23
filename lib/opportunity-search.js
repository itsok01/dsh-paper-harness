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
export function createOpportunitySearch({academicSearch,webKey='',fetchImpl=globalThis.fetch,log=()=>{}}={}){
  async function read(url,signal,options={}){
    const timeout=AbortSignal.timeout(12000)
    const combined=signal?AbortSignal.any([signal,timeout]):timeout
    const r=await fetchImpl(url,{signal:combined,headers:{accept:options.xml?'application/xml':'application/json',...(options.headers||{})}})
    if(!r.ok)throw Error('HTTP '+r.status)
    return options.xml?r.text():r.json()
  }
  return async ({terms=[],context=[],year,kind='academic',authors=[],signal}={})=>{
    const prior=x=>Number(x.year)>0&&(!year||Number(x.year)<year)
    if(kind==='web'||kind==='author'){
      if(!webKey)return {results:[],available:false}
      const queries=kind==='author'?authors.slice(0,2).flatMap(a=>terms.slice(0,1).map(t=>a+' '+t+' research collaboration')):terms.slice(0,2).map(t=>t+' research partnership data access announcement')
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
    const fulltext=Promise.allSettled(terms.slice(0,3).map(async term=>{
      const url=new URL(ROOT+'/search');url.searchParams.set('query','"'+term.replaceAll('"','')+'" AND OPEN_ACCESS:Y')
      url.searchParams.set('format','json');url.searchParams.set('resultType','core');url.searchParams.set('pageSize','35')
      const j=await read(url,signal)
      return j.resultList?.result||[]
    }))
    const [meta,full]=await Promise.all([metadata,fulltext])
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
    const results=[...exact,...other.sort((a,b)=>Number(b.relationship==='samePlatform')-Number(a.relationship==='samePlatform'))].filter(x=>{const key=norm(x.doi||x.title);if(!key||unique.has(key))return false;unique.add(key);return true}).slice(0,14)
    if(!results.length)log('research opportunity search: no verified candidates')
    return {results,available:true}
  }
}
