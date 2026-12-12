import test from 'node:test'
import assert from 'node:assert/strict'
import {pendingLinkedInJdCandidates} from './linkedin-pending-jd.js'
import {readLinkedInMasterPoolSnapshot,writeLinkedInMasterPool} from './linkedin-master-pool-cache.js'
import {searchLinkedInProfile} from './linkedin-profile-search.js'
import {readFileSync} from 'node:fs'

function memoryStorage(){
  const data=new Map()
  return {get length(){return data.size},key:index=>[...data.keys()][index]??null,
    getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)}
}
const time='2026-12-12T12:00:00Z'
const candidate=(id,publishedAt='2026-12-11T09:00:00Z')=>({jobId:id,title:'IT Project Manager',company:'Falck',location:'Copenhagen',url:`https://www.linkedin.com/jobs/view/${id}/`,publishedAt})
const direction={version:'union-search-plan-v1',directions:[{key:'it-project-manager',role:'IT Project Manager',tier:'primary',origin:'cv',cvSlots:[1]}]}
const card=id=>`<li><a href="https://www.linkedin.com/jobs/view/${id}/"></a><h3 class="base-search-card__title">IT Project Manager</h3><h4 class="base-search-card__subtitle">Falck</h4><span class="job-search-card__location">Copenhagen</span><time datetime="2026-12-11T09:00:00Z"></time></li>`
const description='Lead enterprise IT projects from planning through implementation and go-live. Own scope, risks, dependencies, steering committees, stakeholders and delivery outcomes. '.repeat(7)
const detail=()=>`<html><script type="application/ld+json">${JSON.stringify({'@type':'JobPosting',title:'IT Project Manager',datePosted:'2026-12-11',validThrough:'2027-01-31',hiringOrganization:{name:'Falck'},jobLocation:{'@type':'Place',address:{addressLocality:'Copenhagen',addressCountry:'Denmark'}},description})}</script><body><div class="show-more-less-html__markup">${description}</div></body></html>`

test('Failed JD is retained, visible as Pending JD, never assigned a fit score, and disappears after recovery',async()=>{
  const storage=memoryStorage()
  const failFetch=async url=>{
    if(url.includes('/seeMoreJobPostings/search'))return card('4498708103')
    throw new Error('Simulated JD fetch failure')
  }
  const first=await searchLinkedInProfile({freshnessDays:5,unionSearchPlan:direction,fetcher:failFetch,now:new Date(time)})
  assert.equal(first.jobs.length,0)
  assert.equal(first.stats.detailFailures,1)
  assert.equal(first.audit.some(row=>row.jobId==='4498708103'&&row.stage==='DETAIL_FETCH_FAILED'&&row.decision==='UNVERIFIED'),true)
  const saved=writeLinkedInMasterPool({storage,fingerprint:'profile-a',candidates:first.masterCandidates,verifiedJobs:first.masterVerifiedJobs,now:new Date(time)})
  assert.equal(pendingLinkedInJdCandidates(saved).length,1)
  assert.equal('evaluation' in pendingLinkedInJdCandidates(saved)[0],false)
  const rehydrated=readLinkedInMasterPoolSnapshot({storage,fingerprint:'profile-a',now:new Date(time)})
  assert.equal(pendingLinkedInJdCandidates(rehydrated)[0].title,'IT Project Manager')
  const recovered=await searchLinkedInProfile({
    freshnessDays:5,unionSearchPlan:direction,
    previousCandidates:rehydrated.candidates,previousVerifiedJobs:rehydrated.verifiedJobs,
    fetcher:async url=>url.includes('/seeMoreJobPostings/search')?'':detail(),
    now:new Date(time)
  })
  assert.equal(recovered.stats.fullJdVerified,1)
  const updated=writeLinkedInMasterPool({storage,fingerprint:'profile-a',candidates:recovered.masterCandidates,verifiedJobs:recovered.masterVerifiedJobs,now:new Date(time)})
  assert.deepEqual(pendingLinkedInJdCandidates(updated),[])
})

test('Unverified candidates are deduplicated and are not confused with verified-but-rejected jobs',()=>{
  const snapshot={candidates:[candidate('100'),candidate('100'),candidate('200')],verifiedJobs:[{sourceJobId:'200',publishedAt:'2026-12-11T09:00:00Z'}]}
  const pending=pendingLinkedInJdCandidates(snapshot)
  assert.deepEqual(pending.map(c=>c.jobId),['100'])
  assert.match(pending[0].url,/linkedin\.com\/jobs\/view\/100/)
})

test('Undated failed candidates persist for ten days from first discovery without resetting TTL on retry',()=>{
  const storage=memoryStorage(),fingerprint='undated'
  const first=new Date('2026-12-01T10:00:00Z')
  const initial=writeLinkedInMasterPool({storage,fingerprint,candidates:[candidate('900',null)],now:first})
  assert.equal(pendingLinkedInJdCandidates(initial).length,1)
  assert.equal(initial.candidates[0].publishedAt,null)
  assert.equal(initial.candidates[0].firstSeenAt,first.toISOString())
  const second=new Date('2026-12-03T10:00:00Z')
  writeLinkedInMasterPool({storage,fingerprint,candidates:[candidate('900',null)],now:second})
  const restored=readLinkedInMasterPoolSnapshot({storage,fingerprint,now:second})
  assert.equal(restored.candidates[0].firstSeenAt,first.toISOString())
  assert.equal(pendingLinkedInJdCandidates(restored)[0].publishedAt,null)
  assert.deepEqual(readLinkedInMasterPoolSnapshot({storage,fingerprint,now:new Date('2026-12-11T10:00:01Z')}).candidates,[])
})

test('Pending JD is separate from scored matches and is restored from Master Pool in LIVE',()=>{
  const src=readFileSync(new URL('../main-search-base.js',import.meta.url),'utf8')
  assert.match(src,/pendingLinkedInJdCandidates\(snapshot\)/)
  assert.match(src,/setPendingLinkedInJds\(pendingLinkedInJdCandidates\(retained\)\)/)
  assert.match(src,/Pending JD/)
  assert.match(src,/pendingJdsForDisplay\.map\(candidate/)
  assert.match(src,/const mergedJobs=mergeSourceItems\(successful\.map/)
  assert.match(src,/publishLiveMatches\(mergedJobs\)/)
})
