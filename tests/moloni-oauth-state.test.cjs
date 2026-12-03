const test=require('node:test'),assert=require('node:assert/strict')
const {createLoader}=require('./helpers/load-typescript.cjs')
// The Moloni callback must only accept the browser that started the authorization (OAuth CSRF, RFC 6749 §10.12).
class Res{constructor(url){this.url=String(url);this.set={};this.deleted=[];this.cookies={set:(n,v,o)=>{this.set[n]={v,o}},delete:n=>this.deleted.push(n)}}}
function setup(){
 const saved=[]
 const load=createLoader({
  'next/server':{NextResponse:{redirect:u=>new Res(u)}},
  '@/lib/auth/context':{requireEmployee:async()=>({tenant_id:'t'})},
  '@/lib/supabase/server':{createAdminClient:()=>({})},
  '@/lib/moloni/moloni-client':{MoloniClient:{exchangeAuthCode:async()=>({refreshToken:'r',companies:[{company_id:1,name:'Linke'}]})}},
  '@/lib/moloni/app-credentials':{moloniAppCredentials:()=>({clientId:'518600300'}),moloniAppRedirectUri:(_e,o)=>`${o}/api/moloni/callback`},
  '@/lib/moloni/connection':{MOLONI_ENVIRONMENT_LABEL:{test:'Teste',live:'Produção'},parseMoloniEnvironment:v=>v==='live'||v==='test'?v:null,
   pickMoloniCompany:async(_d,_t,c)=>c[0],saveMoloniConnection:async(...a)=>saved.push(a)},
 })
 return {...load('lib/moloni/oauth-callback.ts'),saved}
}
const req=(url,cookie)=>({url,cookies:{get:n=>n==='moloni_oauth_state'&&cookie?{value:cookie}:undefined}})

test('Moloni OAuth: random single-use state bound to the starting browser',async()=>{
 const {startMoloniOAuth,handleMoloniOAuthCallback,saved}=setup()
 const start=await startMoloniOAuth(req('https://ops.example/api/moloni/authorize?environment=live'))
 const sent=new URL(start.url).searchParams.get('state'),cookie=start.set.moloni_oauth_state
 assert.match(sent,/^live\.[\w-]{32}$/)
 assert.equal(cookie.v,sent);assert.equal(cookie.o.httpOnly,true);assert.equal(cookie.o.maxAge,600)
 // A code delivered in someone else's link (no cookie, or the old "live" state) is refused before any exchange.
 for(const r of [req('https://ops.example/api/moloni/callback?code=x&state=live'),req(`https://ops.example/api/moloni/callback?code=x&state=${sent}`),req('https://ops.example/api/moloni/callback?code=x&state=live.forged',sent)]){
  const res=await handleMoloniOAuthCallback(r)
  assert.match(decodeURIComponent(res.url),/expirado ou iniciado noutro browser/)
 }
 assert.equal(saved.length,0)
 const ok=await handleMoloniOAuthCallback(req(`https://ops.example/api/moloni/callback?code=x&state=${sent}`,sent))
 assert.match(ok.url,/moloni_connected=true&environment=live/)
 assert.deepEqual(ok.deleted,['moloni_oauth_state'])
 assert.equal(saved.length,1);assert.equal(saved[0][2],'live')
})
