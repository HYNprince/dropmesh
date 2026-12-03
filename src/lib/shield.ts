// Remove JPEG APP1 (EXIF/XMP) and APP13 (IPTC/Photoshop) before scan data.
// Does not decode or re-encode pixels. Orientation metadata may be lost.
export function jpegPrivacy(bytes:Uint8Array):{removed:number;bytes:Uint8Array<ArrayBuffer>}{
 if(bytes.length<4||bytes[0]!==255||bytes[1]!==216)throw Error('Not a valid JPEG');
 const parts:Uint8Array[]=[bytes.subarray(0,2)];let i=2,removed=0;
 while(i<bytes.length){const start=i;if(bytes[i++]!==255)throw Error('Malformed JPEG');while(i<bytes.length&&bytes[i]===255)i++;const marker=bytes[i++];if(marker===218||marker===217){parts.push(bytes.subarray(start));const size=parts.reduce((n,b)=>n+b.length,0);const result=new Uint8Array(size);let p=0;for(const b of parts){result.set(b,p);p+=b.length;}return {removed,bytes:result};}
 if(i+2>bytes.length)throw Error('Truncated JPEG metadata');const len=(bytes[i]<<8)|bytes[i+1];if(len<2||i+len>bytes.length)throw Error('Invalid JPEG segment');i+=len;if(marker===225||marker===237)removed++;else parts.push(bytes.subarray(start,i));}
 throw Error('JPEG has no image data');
}
