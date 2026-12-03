// Server-only registration. No service-role key reaches the Vite bundle.
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 const origin=req.headers.origin;
 const allowed=new Set(['https://dropmesh-hyn9.vercel.app','https://dropmesh-eight.vercel.app']);
 if(!allowed.has(origin))return res.status(403).json({error:'Origin not allowed'});
 const url=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!key)return res.status(503).json({error:'Cloud gallery setup is not connected yet.'});
 let body=req.body;try{if(typeof body==='string')body=JSON.parse(body);}catch{return res.status(400).json({error:'Invalid request'});}
 const {alias,password}=body||{};
 if(typeof alias!=='string'||typeof password!=='string'||!/^[a-f0-9]{64}$/.test(alias)||!/^[a-f0-9]{64}$/.test(password))return res.status(400).json({error:'Invalid gallery credentials'});
 const headers={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
 try{
 const reservation=await fetch(url+'/rest/v1/rpc/dropmesh_reserve_gallery',{method:'POST',headers,body:JSON.stringify({p_alias:alias})});
 if(!reservation.ok)return res.status(503).json({error:'Gallery registration unavailable.'});
 if(await reservation.json()!==true)return res.status(409).json({error:'Username already reserved or registration capacity reached. If you already created a gallery, use Access gallery.'});
 const r=await fetch(url+'/auth/v1/admin/users',{method:'POST',headers,body:JSON.stringify({email:'dm-'+alias.slice(0,48)+'@dropmesh.invalid',password,email_confirm:true,app_metadata:{dropmesh_gallery:true}})});
 if(!r.ok){return res.status(409).json({error:'Could not create gallery. Try Access gallery; contact the project owner if registration failed.'});}
 return res.status(201).json({ok:true});
 }catch{return res.status(503).json({error:'Cloud service unavailable. Try again later.'});}
}
