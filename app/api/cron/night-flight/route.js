import {NextResponse} from 'next/server'
import {NIGHT_FLIGHT_EXECUTION_ENABLED} from '../../../lib/night-flight-execution.js'
import {createAdminSupabaseClient} from '../../../lib/supabase/admin.js'
import {runNightFlightScheduler} from '../../../lib/night-flight-scheduler.js'

export const dynamic='force-dynamic'
export const maxDuration=300

const clean=value=>String(value??'').trim()

export async function GET(request){
  const secret=clean(process.env.CRON_SECRET)
  const authorization=clean(request.headers.get('authorization'))
  if(!secret||authorization!==`Bearer ${secret}`){
    return NextResponse.json({error:'Unauthorized'},{status:401})
  }

  if(!NIGHT_FLIGHT_EXECUTION_ENABLED) return NextResponse.json({skipped:true,disabled:true,reason:'Night Flight is paused'})

  try{
    const supabase=createAdminSupabaseClient()
    const result=await runNightFlightScheduler({supabase,incremental:true})
    return NextResponse.json(result)
  }catch(error){
    console.error('[night-flight-cron] failed',clean(error?.message||error))
    return NextResponse.json({error:'Night Flight scheduler failed'},{status:500})
  }
}
