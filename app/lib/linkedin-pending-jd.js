// Pending JD is a discovery state, never a relevance evaluation or an Applied status.
// The parent Master Pool owns retention and profile scoping.
const clean=value=>String(value??'').trim()
export function pendingLinkedInJdCandidates(snapshot={}){
  const verified=new Set((Array.isArray(snapshot?.verifiedJobs)?snapshot.verifiedJobs:[])
    .map(job=>clean(job?.sourceJobId||job?.jobId).replace(/^linkedin:/,'')).filter(Boolean))
  const seen=new Set()
  const pending=[]
  for(const candidate of Array.isArray(snapshot?.candidates)?snapshot.candidates:[]){
    const jobId=clean(candidate?.jobId||candidate?.sourceJobId).replace(/^linkedin:/,'')
    if(!jobId||seen.has(jobId)||verified.has(jobId))continue
    seen.add(jobId)
    const sourceUrl=clean(candidate?.url)
    pending.push({
      jobId,
      title:clean(candidate?.title)||'LinkedIn vacancy',
      company:clean(candidate?.company)||'Company not confirmed',
      location:clean(candidate?.location)||'Location not confirmed',
      publishedAt:candidate?.publishedAt||null,
      url:/^https:\/\/(?:www\.)?linkedin\.com\/jobs\//i.test(sourceUrl)
        ?sourceUrl
        :`https://www.linkedin.com/jobs/view/${encodeURIComponent(jobId)}/`,
    })
  }
  return pending
}
