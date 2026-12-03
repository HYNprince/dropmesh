// ZIP32 store-only archive: no recompression, bounded chunks, UTF-8 names, CRC32.
const table=new Uint32Array(256);for(let i=0;i<256;i++){let n=i;for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1;table[i]=n>>>0;}
export function crcUpdate(crc:number,bytes:Uint8Array){for(const b of bytes)crc=table[(crc^b)&255]^(crc>>>8);return crc>>>0;}
function header(size:number){const bytes=new Uint8Array(size);return {bytes,d:new DataView(bytes.buffer)};}
export async function writeZip(files:ReadonlyArray<{name:string;blob:Blob}>,write:(bytes:Uint8Array<ArrayBuffer>)=>Promise<void>){
 if(!files.length||files.length>100||files.reduce((n,f)=>n+f.blob.size,0)>2*1024**3)throw Error('ZIP supports up to 100 files and 2 GiB total.');
 let pos=0;const central:Uint8Array<ArrayBuffer>[]=[];const names=new Set<string>();const emit=async(b:Uint8Array<ArrayBuffer>)=>{await write(b);pos+=b.byteLength;};
 for(const f of files){const base=f.name.replace(/[\\/\x00-\x1f\x7f]/g,'_').slice(0,160).replace(/^\.+$/,'file')||'file';let name=base,n=1;while(names.has(name))name=(n++)+'-'+base;names.add(name);const encoded=new TextEncoder().encode(name);const start=pos;
 const local=header(30);local.d.setUint32(0,0x04034b50,true);local.d.setUint16(4,20,true);local.d.setUint16(6,0x808,true);local.d.setUint16(12,33,true);local.d.setUint16(26,encoded.length,true);await emit(local.bytes);await emit(encoded);
 let crc=0xffffffff;for(let off=0;off<f.blob.size;off+=1024**2){const b=new Uint8Array(await f.blob.slice(off,off+1024**2).arrayBuffer());crc=crcUpdate(crc,b);await emit(b);}crc=(crc^0xffffffff)>>>0;
 const desc=header(16);desc.d.setUint32(0,0x08074b50,true);desc.d.setUint32(4,crc,true);desc.d.setUint32(8,f.blob.size,true);desc.d.setUint32(12,f.blob.size,true);await emit(desc.bytes);
 const h=header(46);h.d.setUint32(0,0x02014b50,true);h.d.setUint16(4,20,true);h.d.setUint16(6,20,true);h.d.setUint16(8,0x808,true);h.d.setUint16(14,33,true);h.d.setUint32(16,crc,true);h.d.setUint32(20,f.blob.size,true);h.d.setUint32(24,f.blob.size,true);h.d.setUint16(28,encoded.length,true);h.d.setUint32(42,start,true);central.push(h.bytes,encoded);
 }
 const start=pos;for(const c of central)await emit(c);const end=header(22);end.d.setUint32(0,0x06054b50,true);end.d.setUint16(8,files.length,true);end.d.setUint16(10,files.length,true);end.d.setUint32(12,pos-start,true);end.d.setUint32(16,start,true);await emit(end.bytes);
}
