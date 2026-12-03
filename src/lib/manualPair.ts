export type PairPacket={version:1;id:string;expires:number;type:'offer'|'answer';sdp:string};
export function encodePair(p:PairPacket){return JSON.stringify(p);}
export function parsePair(text:string,type:'offer'|'answer',now=Date.now()):PairPacket{
 if(text.length>40000)throw Error('Pairing packet is too large');
 let p:PairPacket;try{p=JSON.parse(text)}catch{throw Error('Paste the full pairing packet');}
 if(!p||p.version!==1||p.type!==type||typeof p.id!=='string'||!/^[a-f0-9-]{36}$/.test(p.id)||!Number.isSafeInteger(p.expires)||p.expires<=now||p.expires>now+310000||typeof p.sdp!=='string'||p.sdp.length>32000||!p.sdp.startsWith('v=0')||!p.sdp.includes('m=application')||!p.sdp.includes('a=fingerprint:sha-256'))throw Error('Invalid or expired pairing packet');
 return p;
}
export async function gatherIce(peer:RTCPeerConnection){if(peer.iceGatheringState==='complete')return;await new Promise<void>(resolve=>{const finish=()=>{clearTimeout(t);peer.removeEventListener('icegatheringstatechange',check);resolve()};const check=()=>{if(peer.iceGatheringState==='complete')finish()};const t=setTimeout(finish,12000);peer.addEventListener('icegatheringstatechange',check);check()});}
