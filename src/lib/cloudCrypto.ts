const enc=new TextEncoder(),dec=new TextDecoder();
export const GALLERY_MAX_FILE=25*1024*1024;
export const GALLERY_UI_CAP=100*1024*1024;
export const GALLERY_BUCKET='dropmesh-private';
const hex=(a:Uint8Array)=>Array.from(a,b=>b.toString(16).padStart(2,'0')).join('');
const digest=async(text:string)=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(text)));
export function normalizeUsername(v:string){const name=v.trim().toLowerCase();if(!/^[a-z0-9_-]{3,32}$/.test(name))throw Error('Username must have 3–32 letters, numbers, underscores or hyphens.');return name;}
export function normalizeSecret(v:string){const code=v.trim().toLowerCase().replace(/-/g,'');if(!/^[0-9a-f]{32}$/.test(code))throw Error('Enter the complete 32-character generated access code.');return code;}
export function newGallerySecret(){return hex(crypto.getRandomValues(new Uint8Array(16)));}
export async function galleryKeys(username:string,secret:string){
 const name=normalizeUsername(username),code=normalizeSecret(secret);
 const alias=hex(await digest('dropmesh-gallery-user-v1:'+name));
 const password=hex(await digest('dropmesh-gallery-auth-v1:'+name+':'+code));
 const key=await crypto.subtle.importKey('raw',await digest('dropmesh-gallery-encryption-v1:'+name+':'+code),{name:'AES-GCM'},false,['encrypt','decrypt']);
 return {name,alias,password,key};
}
function b64(a:Uint8Array){let s='';for(const x of a)s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function unb64(s:string){if(!/^[A-Za-z0-9_-]+$/.test(s)||s.length>1300)throw Error('Invalid encrypted filename');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));}
export async function sealGallery(key:CryptoKey,plain:ArrayBuffer,aad:string){
 const iv=crypto.getRandomValues(new Uint8Array(12));const data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(aad)},key,plain));const out=new Uint8Array(12+data.length);out.set(iv);out.set(data,12);return out;
}
export async function openGallery(key:CryptoKey,bytes:Uint8Array,aad:string){
 if(bytes.length<28)throw Error('Invalid encrypted media');return crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:enc.encode(aad)},key,bytes.slice(12));
}
export function supportedGalleryMime(m:string){return /^(image\/(jpeg|png|webp|gif|avif|heic|heif)|video\/(mp4|webm|quicktime))$/.test(m);}
export async function objectName(key:CryptoKey,id:string,name:string,mime:string,size:number){
 const safe=name.replace(/[\\/\x00-\x1f\x7f]/g,'_').slice(0,120)||'media';
 const meta=enc.encode(JSON.stringify({name:safe,mime,size}));const encrypted=await sealGallery(key,meta.buffer,'meta:'+id);
 const out=id+'~'+b64(encrypted);if(out.length>900)throw Error('Filename too long');return out;
}
export async function readObjectName(key:CryptoKey,path:string){
 const [id,payload,...extra]=path.split('~');if(extra.length||!(/^[a-f0-9-]{36}$/).test(id)||!payload)throw Error('Unknown gallery object');
 const meta=JSON.parse(dec.decode(await openGallery(key,unb64(payload),'meta:'+id)));
 if(typeof meta.name!=='string'||!meta.name||meta.name.length>120||/[\\/\x00-\x1f\x7f]/.test(meta.name)||!supportedGalleryMime(meta.mime)||!Number.isSafeInteger(meta.size)||meta.size<1||meta.size>GALLERY_MAX_FILE)throw Error('Invalid media metadata');
 return {id,path,name:meta.name as string,mime:meta.mime as string,size:meta.size as number};
}
