import test from 'node:test'
import assert from 'node:assert/strict'
import {searchLinkedInProfile} from './linkedin-profile-search.js'

const now=new Date('2026-12-12T12:00:00Z')
const directions=[
  ['Senior IT Project Manager','primary'],
  ['IT Delivery Manager','primary'],
  ['Enterprise Implementation Manager','primary'],
  ['Senior Delivery Manager','primary'],
  ['IT Project Manager','primary'],
  ['Technical Project Manager','primary'],
  ['Enterprise Delivery Consultant','primary'],
  ['Agile Delivery Manager','adjacent'],
  ['PMO Manager','adjacent'],
  ['Implementation Manager','adjacent'],
  ['Customer Delivery Manager','adjacent'],
].map(([role,tier])=>({key:role.toLowerCase(),role,tier,origin:'cv',cvSlots:[1]}))
const unionSearchPlan={version:'union-search-plan-v1',directions}
const card=(id,title,company)=>'<li><a href="https://www.linkedin.com/jobs/view/'+id+'/"></a><h3 class="base-search-card__title">'+title+'</h3><h4 class="base-search-card__subtitle">'+company+'</h4><span class="job-search-card__location">Copenhagen, Denmark</span><time datetime="2026-12-11"></time></li>'
function detail(title,company,body){
  const description=(body+' ').repeat(5)
  return '<html><script type="application/ld+json">'+JSON.stringify({
    '@type':'JobPosting',title,description,datePosted:'2026-12-11',
    validThrough:'2027-01-30',hiringOrganization:{name:company},
    jobLocation:{'@type':'Place',address:{addressLocality:'Copenhagen',addressCountry:'Denmark'}},
  })+'</script></html>'
}
async function run(id,title,company,body){
  const fetcher=async url=>url.includes('/seeMoreJobPostings/search')?card(id,title,company):detail(title,company,body)
  return searchLinkedInProfile({freshnessDays:5,unionSearchPlan,fetcher,now})
}
const hasKeep=(result,id)=>result.audit.some(row=>row.jobId===id&&row.decision==='KEEP')
const reject=(result,id,stage)=>result.audit.some(row=>row.jobId===id&&row.stage===stage&&row.decision==='REJECT')

test('Bilka-like retail Home Delivery ownership is a domain REJECT, not a Senior Delivery Manager KEEP',async()=>{
  const id='4500000001'
  const result=await run(id,'Team Leader – Home Delivery - Tilst','Bilka, Salling Group',
    'Lead daily home delivery operations at a retail store. Organize picking of customer orders, grocery drivers, staff shifts and warehouse fulfilment. Manage store service quality and customer deliveries.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_DOMAIN_REJECT'))
  assert.match(result.audit.find(row=>row.jobId===id).reason,/retail/)
})

test('Turner & Townsend-like mechanical construction PM is not treated as an IT project manager',async()=>{
  const id='4500000002'
  const result=await run(id,'Senior Mechanical Construction Project Manager (Mechanical OR)- Data Centres','Turner & Townsend',
    'Manage mechanical construction works for a data centre building. Coordinate HVAC and MEP contractors, construction site safety, equipment installation, commissioning and handover of the physical facility. Manage schedules, risks, stakeholders and budgets.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_DOMAIN_REJECT'))
})

test('Thales-like technical satcom Program Manager passes without editing the saved Search Profile',async()=>{
  const id='4500000003'
  const result=await run(id,'Program Manager','Thales Aerospace Communications',
    'Lead complex satellite communication systems integration and delivery programs from contract award through customer acceptance. Own technical project milestones, risks, budgets, stakeholders, communication protocols, testing and deployment with cross-functional engineering teams.')
  assert.ok(hasKeep(result,id))
  assert.equal(result.jobs.length,1)
  assert.equal(result.jobs[0].evaluation.breakdown.roleDirection,'Technical Project Manager')
  assert.equal(result.jobs[0].evaluation.breakdown.matchMethod,'technical-program-equivalence')
  assert.ok(result.jobs[0].evaluation.score<=8.9)
})

test('PET-like Danish IT-projektleder title passes professional role matching',async()=>{
  const id='4500000004'
  const result=await run(id,"Bliv IT-projektleder i PET's OSINT-afdeling",'Politiets Efterretningstjeneste (PET)',
    'Som IT-projektleder driver du IT-projekter om OSINT og teknologiske platforme fra plan til implementering. Du leder tekniske teams, koordinering, udvikling, data integration, sikkerhed, ressourcer, risici og interessenter.')
  assert.ok(hasKeep(result,id))
})

test('genuine enterprise IT project for retail Home Delivery remains eligible',async()=>{
  const id='4500000005'
  const result=await run(id,'Project Manager – Home Delivery IT Platform','Retail Technology Co',
    'Lead implementation of enterprise IT systems and a software platform for home delivery. Own data migration, systems integration, rollout, cutover, risks, stakeholder governance and software delivery across technology and business teams. Retail stores rely on this platform for customer orders and grocery picking.')
  assert.ok(hasKeep(result,id))
})

test('Falck-like digital transformation IT PM remains KEEP',async()=>{
  const id='4500000006'
  const result=await run(id,'Project Manager – Falck Technology & Digital Transformation','Falck',
    'Lead enterprise IT projects implementing business applications, digital transformation and platform migration. Own project delivery, scope, risks, dependencies, releases, integrations and go-live with IT stakeholders.')
  assert.ok(hasKeep(result,id))
})

test('WSA-like ERP Supply Chain project remains KEEP',async()=>{
  const id='4500000007'
  const result=await run(id,'Senior Project Manager, ERP Supply Chain Transformation','WSA',
    'Lead SAP S/4HANA ERP implementation, business process transformation and IT systems integration across supply chain. Own full project delivery, scope, milestones, risks, vendors and stakeholder governance through cutover and go-live.')
  assert.ok(hasKeep(result,id))
})

test('nontechnical retail programme is not reclassified as Technical Project Manager',async()=>{
  const id='4500000008'
  const result=await run(id,'Program Manager – Store Operations','Retail Co',
    'Lead store operational programs, customer service improvements, scheduling of staff and daily grocery order fulfilment. Manage retail budgets, customer outcomes, site operations and stakeholders.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_ROLE_REJECT'))
})


test('retail operations with incidental software use is not promoted into technical programme delivery',async()=>{
  const id='4500000009'
  const result=await run(id,'Program Manager – Store Operations','Retail Operations Co',
    'Manage retail store teams and customer service operations. Staff members use software scheduling tools and online order dashboards to plan grocery picking and shifts. Own budgets, store performance and retail customer outcomes.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_ROLE_REJECT'))
})

test('enterprise IT platform Programme Manager qualifies for a technical role comparison',async()=>{
  const id='4500000010'
  const result=await run(id,'Programme Manager – Digital Platform Migration','Enterprise IT Co',
    'Lead enterprise IT systems implementation and software platform migration. Own multi-stream programme delivery, integrations, cutover and go-live, budgets, risks and technology stakeholders.')
  assert.ok(hasKeep(result,id))
  assert.equal(result.jobs[0].evaluation.breakdown.matchMethod,'technical-program-equivalence')
})


test('actual Danish-style Bilka Home Delivery job is REJECT, not IT Delivery KEEP',async()=>{
  const id='4500000011'
  // Representative Danish duties from the Bilka Tilst vacancy published on Salling Group:
  // store operations, route planning, Home Delivery cars, staff hiring and customer service.
  const result=await run(id,'Team Leader – Home Delivery - Tilst','Bilka, Salling Group',
    'Som teamleder i en stor dansk detailvirksomhed tager du ansvar for den daglige drift og ledelse af Home Delivery medarbejdere. Du planlægger ruter for HD biler og følger op på kundeservice og kvalitet. Stillingen omfatter ansættelse og onboarding af deltidsmedarbejdere samt udvikling af medarbejdere. Du følger nøgletal og driftsrutiner sammen med de andre afdelinger. Du gennemfører forbedringer for kundeoplevelsen og arbejder sammen med butikscheferne. Jobbet handler om varelevering, personaleledelse og daglig drift, ikke IT systemimplementering.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_DOMAIN_REJECT'))
})

test('Danish IT Home Delivery platform programme remains eligible despite retail terminology',async()=>{
  const id='4500000012'
  const result=await run(id,'Project Manager – Home Delivery IT Platform','Nordic Digital Solutions',
    'Du leder implementering af en ny IT-platform og forretningssystemer til Home Delivery. Du har ansvar for migrering, systemintegration, test, go-live, risici, leverandører og tekniske teams. Platformen bruges af butikker til kundeordrer og ruteplanlægning, men projektets leverance er et IT-system og digital software, ikke transportdrift. Du gennemfører teknologisk forandring med udviklere og IT-arkitekter.')
  assert.ok(hasKeep(result,id))
})


const ambuStrategicIntegrationJd=
  'We are looking for a Senior Manager Strategic Projects & Integration in the Strategy Office. '+
  'You will drive post-merger integration activities and lead strategic transformation projects across an international business. '+
  'Act as the overall integration lead, bringing together functions, stakeholders and workstreams for successful execution. '+
  'Drive integration activities across Finance, Commercial, IT, Operations, Compliance, Regulatory Affairs, Quality and R&D. '+
  'Establish governance, workstreams, milestones and decision frameworks. Identify dependencies, manage risks and stakeholder alignment. '+
  'Lead selected cross-functional strategic initiatives, translating objectives into actionable plans and owning the execution. '+
  'Exposure to M&A or post-merger integration is valued. '

// Regression reproduces the real role family, not a company-name allowlist.
test('Ambu Strategic Projects & Integration is not auto-REJECT when JD demonstrates PMI leadership and implementation',async()=>{
  const id='4500976898'
  const result=await run(id,'Senior Manager Strategic Projects & Integration','Ambu',ambuStrategicIntegrationJd)
  assert.ok(hasKeep(result,id),'A verified cross-functional integration lead must reach profile review')
  assert.equal(result.jobs.length,1)
  assert.equal(result.jobs[0].evaluation.breakdown.roleDirection,'Enterprise Implementation Manager')
  assert.equal(result.jobs[0].evaluation.breakdown.matchMethod,'strategic-integration-evidence')
  assert.ok(result.jobs[0].evaluation.score<8,'Do not call it a strong CV fit without verifying M&A experience')
  assert.equal(result.jobs[0].evaluation.action,'Hold')
  assert.match(result.jobs[0].evaluation.gaps.join(' '),/M&A|post-merger/)
})

test('Ambu integration evidence matches the updated fourteen-direction Search Profile too',async()=>{
  const updated={...unionSearchPlan,directions:[
    ...unionSearchPlan.directions,
    ...['Technical Program Manager','IT Project lead','IT Program Lead'].map(role=>({role,key:role.toLowerCase(),tier:'adjacent',origin:'manual'})),
  ]}
  const id='4500983532'
  const title='Senior Manager Strategic Projects & Integration'
  const fetcher=async url=>url.includes('/seeMoreJobPostings/search')?card(id,title,'Ambu'):detail(title,'Ambu',ambuStrategicIntegrationJd)
  const result=await searchLinkedInProfile({freshnessDays:5,unionSearchPlan:updated,fetcher,now})
  assert.ok(hasKeep(result,id))
  assert.equal(result.jobs[0].evaluation.breakdown.roleDirection,'Enterprise Implementation Manager')
})

test('generic strategy advisor without integration execution is still not considered an approved implementation manager',async()=>{
  const id='4500983590'
  const result=await run(id,'Senior Manager Strategic Projects & Integration','Example Consulting',
    'Develop M&A market strategy and communicate acquisition opportunities to executives. Write slide decks, forecast market share, prepare financial analysis and produce strategic recommendations without implementation or delivery ownership.')
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_ROLE_REJECT'))
})

test('post-merger integration must not override absence of an approved implementation direction',async()=>{
  const id='4500983591'
  const title='Senior Manager Strategic Projects & Integration'
  const restricted={version:'union-search-plan-v1',directions:[{role:'Software Engineer',tier:'primary',key:'software-engineer'}]}
  const fetcher=async url=>url.includes('/seeMoreJobPostings/search')?card(id,title,'Ambu'):detail(title,'Ambu',ambuStrategicIntegrationJd)
  const result=await searchLinkedInProfile({freshnessDays:5,unionSearchPlan:restricted,fetcher,now})
  assert.equal(result.jobs.length,0)
  assert.ok(reject(result,id,'PROFILE_ROLE_REJECT'))
})
