import {parseDetailHtml} from './linkedin-search.js'
import {searchLinkedInShadow} from './linkedin-shadow-discovery.js'
import {createAuditRecord,updateAuditRecord,auditList} from './linkedin-search-audit.js'
import {isWithinLinkedInMasterPoolRetention} from './linkedin-master-pool-cache.js'

const LINKEDIN_JOB_DETAIL='https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/'
const WINDOWS=new Set([1,3,5,7,10,14])
const GENERIC_ROLE_WORDS=new Set(['senior','sr','junior','jr','principal','global','regional','international','experienced','manager','lead','specialist','consultant','coordinator'])

const clean=value=>String(value??'').toLowerCase().replace(/[–—_/&]+/g,' ').replace(/[^a-z0-9æøå+.# -]/g,' ').replace(/\s+/g,' ').trim()
const round1=value=>Math.round(value*10)/10

function canonicalRoleTokens(value=''){
  const text=clean(value)
    // Danish IT/project titles are role equivalents, not unrelated strings.
    .replace(/\bit[- ]projektledere?\b/g,'it project manager')
    .replace(/\bteknisk(?:e)?[- ]projektledere?\b/g,'technical project manager')
    .replace(/\bprojektledere?\b/g,'project manager')
    .replace(/\bprogramledere?\b/g,'program manager')
    .replace(/\bprogramme\b/g,'program')
    .replace(/\bquality assurance\b/g,'qa')
  const raw=text.split(' ').filter(Boolean)
  const tokens=[]
  const hasSoftware=raw.includes('software')
  const hasQuality=raw.includes('qa')||raw.includes('test')||raw.includes('testing')||raw.includes('quality')

  for(const token of raw){
    if(hasSoftware&&(token==='developer'||token==='engineer'||token==='engineering'||token==='programmer')){
      tokens.push('software-builder')
      continue
    }
    if(hasQuality&&(token==='qa'||token==='test'||token==='testing'||token==='quality')){
      tokens.push('quality-test')
      continue
    }
    tokens.push(token)
  }
  return [...new Set(tokens)]
}

function tokenWeight(token){return GENERIC_ROLE_WORDS.has(token)?.35:1}

function roleSimilarity(directionRole,title){
  const direction=canonicalRoleTokens(directionRole)
  const candidate=canonicalRoleTokens(title)
  if(!direction.length||!candidate.length) return {score:0,substantiveCommon:0}
  const candidateSet=new Set(candidate)
  const common=direction.filter(token=>candidateSet.has(token))
  const substantiveCommon=common.filter(token=>!GENERIC_ROLE_WORDS.has(token)).length
  const commonWeight=common.reduce((sum,token)=>sum+tokenWeight(token),0)
  const directionWeight=direction.reduce((sum,token)=>sum+tokenWeight(token),0)
  const candidateWeight=candidate.reduce((sum,token)=>sum+tokenWeight(token),0)
  // Score coverage of the approved role direction, not merely overlap with the
  // shorter title. This prevents a generic "Project Manager" title from looking
  // identical to a more specific "Senior IT Project Manager" direction.
  const denominator=directionWeight
  return {score:denominator?Math.min(1,commonWeight/denominator):0,substantiveCommon}
}

function jdSupport(directionRole,job){
  const direction=canonicalRoleTokens(directionRole).filter(token=>!GENERIC_ROLE_WORDS.has(token))
  if(!direction.length) return 0
  const textTokens=new Set(canonicalRoleTokens(`${job.title} ${job.description}`))
  return direction.filter(token=>textTokens.has(token)).length/direction.length
}

const ENTERPRISE_CONTEXT_CATEGORIES={
  enterprise_it:/\b(?:enterprise|corporate|group) it\b|\binformation technology\b|\bit systems?\b/i,
  software_platform:/\bsoftware\b|\bsaas\b|\b(?:digital|technology|data|cloud) platform\b/i,
  cloud_data:/\bcloud\b|\bazure\b|\baws\b|\bdata platform\b|\bdata warehouse\b|\bdwh\b/i,
  integration:/\bsystems? integration\b|\bapi(?:s)?\b|\bintegration platform\b/i,
  business_apps:/\benterprise applications?\b|\bbusiness applications?\b|\bbusiness systems?\b/i,
  cyber_it:/\bcybersecurity\b|\binformation security\b|\bit infrastructure\b|\bnetwork infrastructure\b/i,
}

const SPECIALIST_CONTEXT_CATEGORIES={
  erp:/\b(?:sap|s\/?4hana|d365|dynamics 365|oracle erp|erp)\b/i,
  payroll_hr:/\bpayroll\b|\bhuman resources\b|\bhr systems?\b/i,
  finance:/\bfinance transformation\b|\btax technology\b|\bbilling\b/i,
  industrial_power:/\bpower engineering\b|\bgrid consultancy\b|\bgrid\b|\bscada\b|\bot security\b|\bindustrial automation\b/i,
  physical_delivery:/\bhardware\b|\bconstruction\b|\bdata cent(?:er|re)\b|\bmanufacturing\b|\bmaterial handling\b|\bcomponent exchanges?\b|\boffshore\b|\bwind industry\b/i,
  r_and_d:/\bresearch\s*(?:&|and)\s*development\b|\br&d\b|\bprototypes?\b/i,
}

function matchedContextCategories(value,categories){
  const text=String(value??'')
  return Object.entries(categories).filter(([,rx])=>rx.test(text)).map(([name])=>name)
}

function domainContextModifier(job={}){
  const text=`${job?.title||''}\n${job?.description||''}`
  const specialist=matchedContextCategories(text,SPECIALIST_CONTEXT_CATEGORIES)
  if(!specialist.length) return {penalty:0,specialist,enterprise:[]}
  const enterprise=matchedContextCategories(text,ENTERPRISE_CONTEXT_CATEGORIES)
  // Context never rejects a vacancy. It only prevents a specialist/non-enterprise
  // title from receiving a top score based on title similarity alone.
  const penalty=enterprise.length>=2?.2:enterprise.length===1?.5:.9
  return {penalty,specialist,enterprise}
}


// Guard only clear non-IT deliverables. Technology tools mentioned as incidental
// dependencies do not turn store logistics or building work into IT delivery.
const ENTERPRISE_DELIVERY_OBJECT =
  /\b(?:lead|manage|own|deliver|implement|migrate|deploy|roll\s*out|transform)\b.{0,140}\b(?:enterprise it|corporate it|group it|it systems?|software (?:platform|systems?|applications?)|enterprise (?:software|applications?)|business applications?|cloud (?:platform|services?|infrastructure)|data platform|network infrastructure)\b|\b(?:enterprise it|corporate it|group it|it systems?|software (?:platform|systems?|applications?)|enterprise (?:software|applications?)|business applications?|cloud (?:platform|services?|infrastructure)|data platform|network infrastructure)\b.{0,140}\b(?:delivery|implementation|migration|deployment|rollout|go[- ]live|transition|transformation)\b/i

// Danish IT transformations must not be rejected just because the business
// context also contains Home Delivery, route planning or retail operations.
const DANISH_ENTERPRISE_DELIVERY_OBJECT =
  /\b(?:leder|driver|ejer|implementerer|implementering af|udrulning af|migrering af|ansvar for)\b.{0,140}\b(?:it[- ]platform(?:e)?|it[- ]systemer?|softwareplatform(?:e)?|forretningssystemer?|it[- ]infrastruktur|dataplatform(?:e)?|digitale platforme)\b|\b(?:it[- ]platform(?:e)?|it[- ]systemer?|softwareplatform(?:e)?|forretningssystemer?|it[- ]infrastruktur|dataplatform(?:e)?|digitale platforme)\b.{0,140}\b(?:implementering|migrering|integration|udrulning|go[- ]live|projektleverance)\b/i

function primaryDeliveryDomainRejection(job={}){
  const title=clean(job.title)
  const jd=clean(job.description)
  const ownsEnterpriseIt=ENTERPRISE_DELIVERY_OBJECT.test(jd)||DANISH_ENTERPRISE_DELIVERY_OBJECT.test(jd)
  const retailDeliveryTitle=/\b(?:home delivery|grocery delivery|store delivery|last[- ]mile delivery)\b/.test(title)
  const retailOperations=/\b(?:retail|store|supermarket|grocery|warehouse|picking|drivers?|customer orders?|fulfilment|fulfillment|last[- ]mile|shop(?:ping)?|detail(?:handel|virksomhed|koncept)|ruteplanlægning|kundeservice|driftsrutiner|deltidsmedarbejdere|medarbejderudvikling|varelevering|produktkvalitet|hd biler|butikscheferne)\b/.test(jd)
  if(retailDeliveryTitle&&retailOperations&&!ownsEnterpriseIt){
    return 'Primary delivery object is retail/order fulfilment, not IT project or technology delivery'
  }
  const buildingProjectTitle=/\b(?:mechanical construction|construction project|construction manager|mechanical project|hvac|mep)\b/.test(title)
  const buildingDelivery=/\b(?:construction|contractors?|subcontractors?|building design|hvac|mep|site works?|civil engineering|mechanical installations?|building commissioning)\b/.test(jd)
  if(buildingProjectTitle&&buildingDelivery&&!ownsEnterpriseIt){
    return 'Primary delivery object is construction/mechanical building works, not IT project delivery'
  }
  return null
}

// A technical programme may map to the approved Technical Project Manager role
// when the JD proves technology delivery; the saved Search Profile is untouched.
function technicalProgramEquivalence(job={}){
  const title=clean(job.title)
  if(!/\bprogram(?:me)? manager\b|\bprogramledere?\b/.test(title)) return false
  const jd=clean(job.description)
  // Incidental use of software is not proof that the programme delivers IT.
  const satcomDelivery=/\b(?:lead|own|deliver|implement|integrate|deploy)\b.{0,140}\b(?:satcom|satellite communications?|telecom(?:munications?)?|communications? systems?|communications? protocols?|network protocols?|systems? integration)\b|\b(?:satcom|satellite communications?|telecommunications?|communications? systems?|communications? protocols?)\b.{0,140}\b(?:systems? integration|implementation|delivery|deployment|acceptance|program(?:me)?s?)\b/.test(jd)
  return ENTERPRISE_DELIVERY_OBJECT.test(jd)||satcomDelivery
}


// Strategic cross-functional implementation is an approved enterprise delivery
// direction only when the verified JD proves post-merger integration ownership.
// Generic strategy analysis alone is not project/delivery management.
function strategicIntegrationDeliveryEvidence(job={}){
  const title=clean(job.title)
  const jd=clean(job.description)
  if(!/\bstrategic projects?\b/.test(title)||!/\bintegration\b/.test(title)) return false
  const pmi=/\bpost[- ]merger integration\b|\bmerger integration\b|\bpost[- ]acquisition integration\b/.test(jd)
  const ownsExecution=/\b(?:overall integration lead|lead integration|drive integration activities|own(?:s|ing)? (?:the )?execution)\b/.test(jd)
  const deliveryGovernance=/\b(?:governance|workstreams?|milestones|decision frameworks)\b/.test(jd)
  const crossFunctional=/\b(?:cross[- ]functional|stakeholders?|functions|dependencies|manage risks)\b/.test(jd)
  return pmi&&ownsExecution&&deliveryGovernance&&crossFunctional
}

function profileEvaluation(job,profileDirections=[]){
  let best=null
  const technicalProgram=technicalProgramEquivalence(job)
  const matchingTitle=technicalProgram?'Technical Project Manager':job.title
  // Evaluation must depend only on the verified JD + approved Search Profile.
  // Discovery provenance (candidate.foundBy) is intentionally excluded here so
  // the same job cannot change role direction or score based on which LinkedIn
  // query happened to surface it in a particular run.
  for(const direction of Array.isArray(profileDirections)?profileDirections:[]){
    const similarity=roleSimilarity(direction?.role,matchingTitle)
    const support=jdSupport(direction?.role,job)
    const relevant=similarity.substantiveCommon>0 && (similarity.score>=0.45||support>=0.65)
    if(!relevant) continue
    const tier=direction?.tier==='primary'?'primary':'adjacent'
    // Keep recall broad, but spread scores so weak/adjacent matches do not all look "High".
    // A primary role still gets a modest prior, while title/JD evidence must earn the rest.
    const base=tier==='primary'?5.5:5.0
    const context=domainContextModifier(job)
    const rawScore=base+similarity.score*2.8+support*1.3
    const score=Math.max(6.5,Math.min(technicalProgram?8.9:9.6,round1(rawScore-context.penalty)))
    const candidate={direction,tier,similarity:similarity.score,support,score,context,matchMethod:technicalProgram?'technical-program-equivalence':'title-and-jd'}
    if(!best||candidate.score>best.score) best=candidate
  }

  if(!best&&strategicIntegrationDeliveryEvidence(job)){
    const approved=(Array.isArray(profileDirections)?profileDirections:[])
      .find(direction=>clean(direction?.role)==='enterprise implementation manager')
      ||(Array.isArray(profileDirections)?profileDirections:[])
        .find(direction=>clean(direction?.role)==='implementation manager')
    if(approved){
      const tier=approved.tier==='primary'?'primary':'adjacent'
      best={
        direction:approved,tier,similarity:0,support:0,
        score:tier==='primary'?7.3:7.0,
        context:domainContextModifier(job),
        matchMethod:'strategic-integration-evidence',
        gaps:['M&A / post-merger integration experience must be verified against the Source CV'],
      }
    }
  }

  if(!best){
    return {pass:false,reason:'Vacancy does not confirm an approved Search Profile role direction',evaluation:null}
  }

  const verdict=best.score>=9?'Strong profile match':best.score>=8?'Profile match':'Possible profile match'
  const action=best.score>=7.5?'Consider':'Hold'
  return {
    pass:true,
    reason:null,
    evaluation:{
      score:best.score,
      verdict,
      action,
      match:[`${best.tier==='primary'?'Primary':'Adjacent'} role direction: ${best.direction.role}`],
      gaps:best.gaps||[],
      hardExclusion:false,
      breakdown:{
        roleDirection:best.direction.role,
        matchMethod:best.matchMethod,
        tier:best.tier,
        titleAlignment:Math.round(best.similarity*100),
        jdSupport:Math.round(best.support*100),
        domainContextPenalty:best.context?.penalty||0,
        specialistContext:best.context?.specialist||[],
        enterpriseContext:best.context?.enterprise||[],
      },
    },
  }
}

function phraseMatch(text,value){
  const haystack=clean(text)
  const needle=clean(value)
  return Boolean(needle&&haystack.includes(needle))
}

function requiredLanguage(description,value){
  const language=clean(value)
  if(!language) return false
  const sentences=String(description??'').split(/(?<=[.!?;])\s+|\n+/)
  return sentences.some(sentence=>{
    const normalized=clean(sentence)
    if(!normalized.includes(language)) return false
    if(/\b(preferred|advantage|nice to have|optional|beneficial|plus|desirable|not required|not mandatory)\b/.test(normalized)) return false
    return /\b(required|mandatory|must|fluent|fluency|proficient|proficiency|professional|native|kræves|påkrævet|flydende)\b/.test(normalized)
  })
}

function deterministicExclusion(job,rules=[]){
  for(const rule of Array.isArray(rules)?rules:[]){
    if(rule?.evaluation!=='deterministic') continue
    const operator=String(rule?.operator??'')
    if(!['exclude','exclude_if_required','avoid'].includes(operator)) continue
    const category=String(rule?.category??'')
    const value=String(rule?.value??'').trim()
    if(!value) continue

    let matched=false
    if(category==='company') matched=phraseMatch(job.company,value)
    else if(category==='role') matched=phraseMatch(job.title,value)
    else if(category==='domain') matched=phraseMatch(`${job.title} ${job.description}`,value)
    else if(category==='employment_type') matched=phraseMatch(job.employmentType,value)
    else if(category==='work_model') matched=phraseMatch(job.remoteType,value)
    else if(category==='location') matched=phraseMatch(job.location,value)
    else if(category==='language_requirement'&&operator==='exclude_if_required') matched=requiredLanguage(job.description,value)

    if(matched) return `Search Profile exclusion: ${rule.originalText||`${category} ${operator} ${value}`}`
  }
  return null
}

function denmarkDateKey(value){
  const date=value instanceof Date?value:new Date(value)
  if(!Number.isFinite(date.getTime())) return null
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Copenhagen',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date)
  const part=type=>parts.find(item=>item.type===type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

function withinFreshness(publishedAt,days,now){
  if(!publishedAt) return false
  const published=new Date(publishedAt)
  if(!Number.isFinite(published.getTime())) return false
  if(Number(days)===1){
    const ageMs=now.getTime()-published.getTime()
    return ageMs>=0&&ageMs<=2*86400000
  }
  const today=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())
  const posted=Date.UTC(published.getUTCFullYear(),published.getUTCMonth(),published.getUTCDate())
  const ageDays=Math.floor((today-posted)/86400000)
  return ageDays>=0&&ageDays<=days
}

async function mapLimit(items,limit,fn){
  const results=new Array(items.length)
  let next=0
  async function worker(){
    while(true){
      const index=next++
      if(index>=items.length) return
      try{results[index]={status:'fulfilled',value:await fn(items[index],index)}}
      catch(reason){results[index]={status:'rejected',reason,item:items[index]}}
    }
  }
  await Promise.all(Array.from({length:Math.min(limit,items.length)},worker))
  return results
}

function compactCandidate(candidate={}){
  const jobId=String(candidate?.jobId||'').trim()
  if(!jobId) return null
  return {
    jobId,
    url:String(candidate?.url||''),
    title:String(candidate?.title||''),
    company:String(candidate?.company||''),
    location:String(candidate?.location||''),
    publishedAt:candidate?.publishedAt||null,
    firstSeenAt:candidate?.firstSeenAt||null,
    foundBy:Array.isArray(candidate?.foundBy)?candidate.foundBy:[],
  }
}

function mergeDiscoveryCandidates(current=[],previous=[],now=new Date()){
  const byId=new Map()
  const add=(candidate,isCurrent=false)=>{
    const normalized=compactCandidate(candidate)
    if(!normalized) return
    if(!isCurrent&&!isWithinLinkedInMasterPoolRetention(normalized,now)) return
    const existing=byId.get(normalized.jobId)
    if(!existing){byId.set(normalized.jobId,normalized);return}
    byId.set(normalized.jobId,{
      ...existing,
      ...Object.fromEntries(Object.entries(normalized).filter(([,value])=>value!==''&&value!==null&&value!==undefined)),
      foundBy:[...(Array.isArray(existing.foundBy)?existing.foundBy:[]),...(Array.isArray(normalized.foundBy)?normalized.foundBy:[])],
    })
  }
  for(const candidate of Array.isArray(previous)?previous:[]) add(candidate,false)
  for(const candidate of Array.isArray(current)?current:[]) add(candidate,true)

  // Preserve current-discovery data precedence, but process fresh discovery first.
  // This keeps newly surfaced vacancies at the front of the detail-fetch queue
  // while cached-only master-pool entries follow afterwards.
  const currentIds=[]
  const seenCurrent=new Set()
  for(const candidate of Array.isArray(current)?current:[]){
    const id=String(candidate?.jobId||'').trim()
    if(id&&byId.has(id)&&!seenCurrent.has(id)){
      seenCurrent.add(id)
      currentIds.push(id)
    }
  }
  return [
    ...currentIds.map(id=>byId.get(id)),
    ...[...byId.entries()].filter(([id])=>!seenCurrent.has(id)).map(([,candidate])=>candidate),
  ]
}

function classifyDetailFailure(error){
  const message=String(error?.message||error||'').toLowerCase()
  if(/http 429/.test(message)) return '429'
  if(/timeout|aborted|aborterror/.test(message)) return 'timeout'
  if(/access wall|challenge|captcha|authwall/.test(message)) return 'challenge'
  if(/retry budget exhausted/.test(message)) return 'budget'
  return 'other'
}

export async function searchLinkedInProfile({freshnessDays=7,unionSearchPlan={},exclusionRules=[],previousCandidates=[],previousVerifiedJobs=[],fetcher,discoveryFetcher=fetcher,detailFetcher=fetcher,continuation=false,detailBatchStart=0,detailBatchSize=null,now=new Date()}={}){
  const days=WINDOWS.has(Number(freshnessDays))?Number(freshnessDays):7
  if((!continuation&&typeof discoveryFetcher!=='function')||typeof detailFetcher!=='function') throw new Error('Profile-driven LinkedIn fetchers are required.')
  if(!Array.isArray(unionSearchPlan?.directions)||unionSearchPlan.directions.length===0) throw new Error('Search Profile requires at least one role direction.')

  // Every user-selected freshness window performs a fresh LinkedIn discovery.
  // The persistent master pool retains only the rolling 10-day Search horizon:
  // fresh discovery finds deltas, while verified JDs are reused by stable job ID.
  const discovery=continuation
    ?{
      candidates:[],
      stats:{directions:unionSearchPlan.directions.length,primaryDirections:unionSearchPlan.directions.filter(item=>item?.tier==='primary').length,adjacentDirections:unionSearchPlan.directions.filter(item=>item?.tier!=='primary').length,searchRequests:0,searchFailures:0,searchRows:0,discovered:Array.isArray(previousCandidates)?previousCandidates.length:0,continuation:true,requestBudgetReached:false},
      coverage:{status:'SEARCHED',detail:null},
    }
    :await searchLinkedInShadow({freshnessDays:days,unionSearchPlan,fetcher:discoveryFetcher})
  const masterCandidates=mergeDiscoveryCandidates(discovery.candidates,previousCandidates,now)
  const batchStart=Math.max(0,Math.floor(Number(detailBatchStart)||0))
  const configuredBatchSize=Number(detailBatchSize)
  const batchSize=Number.isFinite(configuredBatchSize)&&configuredBatchSize>0?Math.max(1,Math.floor(configuredBatchSize)):masterCandidates.length
  const batchEnd=Math.min(masterCandidates.length,batchStart+batchSize)
  const auditMap=new Map(masterCandidates.map(candidate=>[String(candidate.jobId),createAuditRecord(candidate)]))
  let detailRequests=0
  let detailFailures=0
  let incompleteDetails=0
  let fullJdVerified=0
  let evaluated=0
  let cachedJdUsed=0
  let detail429Final=0
  let detailTimeouts=0
  let detailChallenges=0
  let detailBudgetFailures=0
  let detailOtherFailures=0
  const cachedById=new Map()
  for(const job of Array.isArray(previousVerifiedJobs)?previousVerifiedJobs:[]){
    const id=String(job?.sourceJobId||'').trim()
    if(id) cachedById.set(id,job)
  }

  const settled=await mapLimit(masterCandidates,4,async (candidate,index)=>{
    const cachedJob=cachedById.get(String(candidate.jobId))
    if(cachedJob){
      cachedJdUsed++
      return {candidate,job:cachedJob,cached:true,pending:false}
    }
    if(index<batchStart||index>=batchEnd) return {candidate,job:null,cached:false,pending:true}
    detailRequests++
    const html=await detailFetcher(LINKEDIN_JOB_DETAIL+candidate.jobId)
    const job=parseDetailHtml(candidate,html,now)
    return {candidate,job,cached:false,pending:false}
  })

  const jobs=[]
  const verifiedById=new Map()
  const detailErrors=[]
  for(const item of settled){
    if(item.status==='rejected'){
      detailFailures++
      const candidate=item.item||{}
      const failureKind=classifyDetailFailure(item.reason)
      if(failureKind==='429') detail429Final++
      else if(failureKind==='timeout') detailTimeouts++
      else if(failureKind==='challenge') detailChallenges++
      else if(failureKind==='budget') detailBudgetFailures++
      else detailOtherFailures++
      detailErrors.push(String(item.reason?.message||item.reason||'LinkedIn detail request failed'))
      updateAuditRecord(auditMap,candidate.jobId,{stage:'DETAIL_FETCH_FAILED',decision:'UNVERIFIED',reason:'Full Job Description could not be retrieved'})
      continue
    }

    const {candidate,job,pending}=item.value
    if(pending) continue
    if(!job){
      incompleteDetails++
      updateAuditRecord(auditMap,candidate.jobId,{stage:'FULL_JD_UNVERIFIED',decision:'REJECT',reason:'Full Job Description could not be verified'})
      continue
    }
    fullJdVerified++
    verifiedById.set(String(candidate.jobId),job)
    updateAuditRecord(auditMap,candidate.jobId,{title:job.title,company:job.company,stage:'FULL_JD_VERIFIED',decision:'PENDING'})

    if(job.vacancyStatus==='CLOSED'){
      updateAuditRecord(auditMap,candidate.jobId,{stage:'VACANCY_CLOSED',decision:'REJECT',reason:'Vacancy is closed or its explicit deadline has passed'})
      continue
    }
    if(!withinFreshness(job.publishedAt,days,now)){
      updateAuditRecord(auditMap,candidate.jobId,{stage:'FRESHNESS_REJECT',decision:'REJECT',reason:`Vacancy is outside the selected ${days}-day window`})
      continue
    }

    const exclusion=deterministicExclusion(job,exclusionRules)
    if(exclusion){
      updateAuditRecord(auditMap,candidate.jobId,{stage:'PROFILE_EXCLUSION_REJECT',decision:'REJECT',reason:exclusion})
      continue
    }

    const domainRejection=primaryDeliveryDomainRejection(job)
    if(domainRejection){
      updateAuditRecord(auditMap,candidate.jobId,{stage:'PROFILE_DOMAIN_REJECT',decision:'REJECT',reason:domainRejection})
      continue
    }

    evaluated++
    const result=profileEvaluation(job,unionSearchPlan.directions)
    if(!result.pass){
      updateAuditRecord(auditMap,candidate.jobId,{stage:'PROFILE_ROLE_REJECT',decision:'REJECT',reason:result.reason,score:0})
      continue
    }

    const evaluation=result.evaluation
    updateAuditRecord(auditMap,candidate.jobId,{stage:'KEPT',decision:'KEEP',reason:`Matched ${evaluation.breakdown.tier} Search Profile direction: ${evaluation.breakdown.roleDirection}${evaluation.breakdown.matchMethod==='technical-program-equivalence'?' (technical programme equivalence)':evaluation.breakdown.matchMethod==='strategic-integration-evidence'?' (strategic integration evidence; M&A experience to verify)':''}`,score:evaluation.score})
    jobs.push({job,evaluation})
  }

  jobs.sort((a,b)=>b.evaluation.score-a.evaluation.score||(new Date(b.job.publishedAt||0)-new Date(a.job.publishedAt||0)))
  const masterIds=new Set(masterCandidates.map(candidate=>String(candidate.jobId)))
  const masterVerifiedJobs=[...verifiedById.entries()].filter(([id])=>masterIds.has(id)).map(([,job])=>job)
  const inaccessible=Number(discovery.stats?.searchFailures||0)+detailFailures+incompleteDetails
  const status=inaccessible?'ACCESS LIMITED':jobs.length?'SEARCHED':'NO RELEVANT RESULTS'
  const detail=inaccessible?(discovery.coverage?.detail||detailErrors[0]||`${inaccessible} LinkedIn item(s) could not be fully verified`):null

  return {
    jobs,
    masterCandidates,
    masterVerifiedJobs,
    audit:auditList(auditMap),
    stats:{
      ...discovery.stats,
      detailRequests,
      cachedJdUsed,
      detailFailures,
      detail429Final,
      detailTimeouts,
      detailChallenges,
      detailBudgetFailures,
      detailOtherFailures,
      incompleteDetails,
      fullJdVerified,
      evaluated,
      masterPoolSize:masterCandidates.length,
      newlyDiscovered:Math.max(0,masterCandidates.length-(Array.isArray(previousCandidates)?previousCandidates.length:0)),
      returned:jobs.length,
      detailBatchStart:batchStart,
      detailBatchSize:batchSize,
      detailNextStart:batchEnd,
      detailPending:Math.max(0,masterCandidates.length-batchEnd),
      detailComplete:batchEnd>=masterCandidates.length,
    },
    coverage:{source:'LinkedIn Jobs',freshnessDays:days,status,detail},
  }
}
