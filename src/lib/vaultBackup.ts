type EncryptedRow={id:string;iv:Uint8Array;data:ArrayBuffer};
const MAX=155*1024**2;
const magic=new TextEncoder().encode('DMVAULT1');
export function packVault(rows:ReadonlyArray<EncryptedRow>):Blob{
 if(rows.length<1||rows.length>1000||!rows.some(x=>x.id==='config'))throw Error('Invalid vault records');
 const chunks:BlobPart[]=[magic];const count=new Uint8Array(4);new DataView(count.buffer).setUint32(0,rows.length);chunks.push(count);let total=12;
 for(const row of rows){const id=new TextEncoder().encode(row.id);if(!/^(config|[a-f0-9-]{36})$/.test(row.id)||row.iv.length!==(row.id==='config'?16:12))throw Error('Invalid vault record');const h=new Uint8Array(8);const d=new DataView(h.buffer);d.setUint16(0,id.length);d.setUint16(2,row.iv.length);d.setUint32(4,row.data.byteLength);total+=8+id.length+row.iv.length+row.data.byteLength;if(total>MAX)throw Error('Vault backup exceeds limit');chunks.push(h,id,new Uint8Array(row.iv),row.data);}
 return new Blob(chunks,{type:'application/octet-stream'});
}
export async function unpackVault(file:Blob):Promise<EncryptedRow[]>{
 if(file.size>MAX||file.size<12)throw Error('Invalid backup size');const bytes=new Uint8Array(await file.arrayBuffer()),d=new DataView(bytes.buffer);if(magic.some((b,i)=>b!==bytes[i]))throw Error('Invalid backup format');const count=d.getUint32(8);if(!count||count>1000)throw Error('Invalid record count');const out:EncryptedRow[]=[];const ids=new Set<string>();let p=12;
 for(let i=0;i<count;i++){if(p+8>bytes.length)throw Error('Truncated backup');const n=d.getUint16(p),iv=d.getUint16(p+2),size=d.getUint32(p+4);p+=8;if(n>36||size<16||p+n+iv+size>bytes.length)throw Error('Invalid record length');const id=new TextDecoder().decode(bytes.subarray(p,p+n));p+=n;if(!/^(config|[a-f0-9-]{36})$/.test(id)||ids.has(id)||iv!==(id==='config'?16:12))throw Error('Invalid record identity');ids.add(id);const nonce=bytes.slice(p,p+iv);p+=iv;const data=bytes.slice(p,p+size).buffer;p+=size;out.push({id,iv:nonce,data});}
 if(p!==bytes.length||!ids.has('config'))throw Error('Invalid backup ending');return out;
}
