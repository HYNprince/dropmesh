import {GALLERY_BUCKET,readObjectName,sealGallery,openGallery,objectName,GALLERY_MAX_FILE,GALLERY_UI_CAP,supportedGalleryMime} from './cloudCrypto';
const endpoint=(import.meta.env.VITE_SUPABASE_URL||'').replace(/\/$/,'');
const publicKey=import.meta.env.VITE_SUPABASE_ANON_KEY||'';
export const galleryConfigured=/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(endpoint)&&!!publicKey;
export type CloudSession={uid:string;token:string;key:CryptoKey;name:string;expires:number};
export type CloudItem=Awaited<ReturnType<typeof readObjectName>>;
async function request(path:string,token:string,options:RequestInit={}){
 if(!galleryConfigured)throw Error('Cloud gallery is not configured.');
 const response=await fetch(endpoint+path,{...options,cache:'no-store',headers:{apikey:publicKey,Authorization:'Bearer '+token,...options.headers}});
 if(!response.ok){
   let code='';try{const body=await response.json();code=String(body.error_code||body.code||'');}catch{}
   if(path.startsWith('/auth/v1/token')&&(response.status===400||response.status===401))throw Error(code==='email_not_confirmed'?'Gallery creation is incomplete. Contact the project owner.':'Gallery ID or secret not recognized. If you have not successfully created an ID, choose Create ID first.');
   throw Error(response.status===401?'Session expired. Exit and reopen the gallery.':response.status===429?'Too many requests. Try again later.':'Cloud request failed ('+response.status+').');
 }
 return response;
}
export async function cloudSignIn(alias:string,password:string,key:CryptoKey,name:string){
 const r=await request('/auth/v1/token?grant_type=password',publicKey,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'dm-'+alias.slice(0,48)+'@dropmesh.invalid',password})});const data=await r.json();
 if(typeof data.access_token!=='string'||!(/^[a-f0-9-]{36}$/.test(data.user?.id||''))||!Number.isFinite(data.expires_in))throw Error('Invalid cloud session');
 return {uid:data.user.id as string,token:data.access_token as string,key,name,expires:Date.now()+data.expires_in*1000};
}
export async function cloudCreate(alias:string,password:string){
 const r=await fetch(endpoint+'/functions/v1/gallery-create',{method:'POST',headers:{'Content-Type':'application/json',apikey:publicKey,Authorization:'Bearer '+publicKey},body:JSON.stringify({alias,password}),cache:'no-store'});
 if(!r.ok){let message='Gallery creation failed. Try Access gallery if you already created it.';try{const body=await r.json();if(typeof body.error==='string')message=body.error;}catch{}throw Error(message);}
}
function storagePath(s:CloudSession,path:string){return GALLERY_BUCKET+'/'+s.uid+'/'+encodeURIComponent(path);}
export async function cloudList(s:CloudSession):Promise<CloudItem[]>{
 const r=await request('/storage/v1/object/list/'+GALLERY_BUCKET,s.token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefix:s.uid,limit:200,offset:0,sortBy:{column:'created_at',order:'desc'}})});
 const rows=await r.json();if(!Array.isArray(rows))throw Error('Invalid gallery list');
 const out:CloudItem[]=[];for(const row of rows){if(typeof row.name!=='string')continue;try{out.push(await readObjectName(s.key,row.name));}catch{}}
 return out;
}
export async function cloudUpload(s:CloudSession,file:File){
 if(!supportedGalleryMime(file.type)||file.size<1||file.size>GALLERY_MAX_FILE)throw Error('Supported photos/videos only, up to 25 MiB per file.');
 const current=await cloudList(s);if(current.length>=200||current.reduce((n,f)=>n+f.size,0)+file.size>GALLERY_UI_CAP)throw Error('Gallery app limit reached (100 MiB or 200 items).');
 const id=crypto.randomUUID(),path=await objectName(s.key,id,file.name,file.type,file.size);
 const cipher=await sealGallery(s.key,await file.arrayBuffer(),'file:'+id);
 await request('/storage/v1/object/'+storagePath(s,path),s.token,{method:'POST',headers:{'Content-Type':'application/octet-stream','x-upsert':'false','cache-control':'no-store'},body:cipher});
}
export async function cloudRead(s:CloudSession,item:CloudItem){
 const r=await request('/storage/v1/object/authenticated/'+storagePath(s,item.path),s.token);
 const encrypted=await r.arrayBuffer();if(encrypted.byteLength!==item.size+28)throw Error('Encrypted file size mismatch');
 const original=await openGallery(s.key,new Uint8Array(encrypted),'file:'+item.id);return new Blob([original],{type:item.mime});
}
export async function cloudDelete(s:CloudSession,item:CloudItem){await request('/storage/v1/object/'+storagePath(s,item.path),s.token,{method:'DELETE'});}
export async function cloudLogout(s:CloudSession){try{await request('/auth/v1/logout?scope=local',s.token,{method:'POST'});}catch{}}
