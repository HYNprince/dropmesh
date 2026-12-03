import {useEffect,useRef,useState} from 'react';
type Msg=Record<string,unknown>;
type Handler={current:((message:Msg)=>void)|null};
type Session={id:string;role:'sender'|'viewer';pc?:RTCPeerConnection;stream?:MediaStream;capturing?:boolean;timer?:ReturnType<typeof setTimeout>};
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f-]{36}$/.test(v);
function validSdp(v:unknown,type:'offer'|'answer'):v is RTCSessionDescriptionInit{return !!v&&typeof v==='object'&&(v as RTCSessionDescriptionInit).type===type&&typeof (v as RTCSessionDescriptionInit).sdp==='string'&&((v as RTCSessionDescriptionInit).sdp?.length||0)<22000;}
async function gather(pc:RTCPeerConnection){if(pc.iceGatheringState==='complete')return;await new Promise<void>(resolve=>{const end=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',check);resolve()};const check=()=>{if(pc.iceGatheringState==='complete')end()};const timer=setTimeout(end,8000);pc.addEventListener('icegatheringstatechange',check);check()});}
export function CameraLink({handler,send}:{handler:Handler;send:(message:object)=>void}){
  const [state,setState]=useState<'idle'|'requesting'|'invite'|'connecting'|'live'>('idle');
  const [note,setNote]=useState('');
  const [stream,setStream]=useState<MediaStream|null>(null);
  const session=useRef<Session|null>(null),video=useRef<HTMLVideoElement|null>(null),sendRef=useRef(send);
  sendRef.current=send;
  function stop(notify=true){const s=session.current;session.current=null;if(s){if(s.timer)clearTimeout(s.timer);s.stream?.getTracks().forEach(t=>t.stop());s.pc?.close();if(notify)sendRef.current({type:'camera-stop',id:s.id});}setStream(null);setState('idle');}
  function timeout(s:Session){s.timer=setTimeout(()=>{if(session.current===s){stop();setNote('Camera session timed out. Try again.');}},45000);}
  function setup(s:Session){const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});s.pc=pc;pc.onconnectionstatechange=()=>{if(session.current!==s)return;if(pc.connectionState==='connected'){if(s.timer)clearTimeout(s.timer);setState('live');setNote('Live peer-to-peer video · no audio');}if(pc.connectionState==='failed'||pc.connectionState==='closed'){stop();setNote('Camera connection closed.');}};return pc;}
  async function startCapture(s:Session){if(session.current!==s||s.capturing)return;s.capturing=true;setState('connecting');try{if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera unavailable in this browser');const local=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});if(session.current!==s){local.getTracks().forEach(t=>t.stop());return;}s.stream=local;setStream(local);for(const track of local.getTracks())track.onended=()=>{if(session.current===s)stop()};const pc=setup(s);for(const track of local.getVideoTracks())pc.addTrack(track,local);await pc.setLocalDescription(await pc.createOffer());await gather(pc);if(session.current===s&&pc.localDescription)sendRef.current({type:'camera-offer',id:s.id,sdp:pc.localDescription.toJSON()});}catch(e){if(session.current===s){stop();setNote(e instanceof Error?e.message:'Camera unavailable');}}}
  async function receive(m:Msg){
    const id=m.id;if(!validId(id))return;
    if(m.type==='camera-request'){if(session.current){sendRef.current({type:'camera-stop',id});return;}const s:Session={id,role:'viewer'};session.current=s;setState('invite');setNote('Your peer wants to share their camera. Accept to view.');timeout(s);return;}
    const s=session.current;if(!s||s.id!==id)return;
    if(m.type==='camera-stop'){stop(false);setNote('Camera session ended.');return;}
    if(m.type==='camera-accept'&&s.role==='sender'&&!s.pc&&!s.stream){if(s.timer)clearTimeout(s.timer);timeout(s);void startCapture(s);return;}
    if(m.type==='camera-offer'&&s.role==='viewer'&&s.pc&&!s.pc.remoteDescription&&validSdp(m.sdp,'offer')){try{await s.pc.setRemoteDescription(m.sdp);await s.pc.setLocalDescription(await s.pc.createAnswer());await gather(s.pc);if(session.current===s&&s.pc.localDescription)sendRef.current({type:'camera-answer',id,sdp:s.pc.localDescription.toJSON()});}catch{if(session.current===s){stop();setNote('Camera negotiation failed.');}}return;}
    if(m.type==='camera-answer'&&s.role==='sender'&&s.pc&&!s.pc.remoteDescription&&validSdp(m.sdp,'answer')){try{await s.pc.setRemoteDescription(m.sdp);}catch{if(session.current===s){stop();setNote('Camera negotiation failed.');}}}
  }
  function request(){if(session.current)return;const s:Session={id:crypto.randomUUID(),role:'sender'};session.current=s;setState('requesting');setNote('Waiting for the other device to accept. Camera is off.');timeout(s);sendRef.current({type:'camera-request',id:s.id});}
  function accept(){const s=session.current;if(!s||s.role!=='viewer'||s.pc)return;try{const pc=setup(s);pc.ontrack=e=>{if(session.current===s&&e.track.kind==='video'){setStream(e.streams[0]||new MediaStream([e.track]));}};if(s.timer)clearTimeout(s.timer);timeout(s);setState('connecting');setNote('Waiting for the sender to enable their camera.');sendRef.current({type:'camera-accept',id:s.id});}catch{stop();setNote('Unable to start camera viewer.');}}
  useEffect(()=>{handler.current=m=>void receive(m);return()=>{handler.current=null;const s=session.current;session.current=null;if(s){if(s.timer)clearTimeout(s.timer);s.stream?.getTracks().forEach(t=>t.stop());s.pc?.close();sendRef.current({type:'camera-stop',id:s.id});}}},[handler]);
  useEffect(()=>{if(video.current){video.current.srcObject=stream;void video.current.play().catch(()=>{});}},[stream]);
  return <section className="notice clipboard-panel camera-panel"><h3>Live camera / DropCam</h3><p>Use your phone as a live camera on your other device. Both sides must opt in. No audio, recording or background camera access.</p>{state==='idle'&&<button onClick={request}>Share this camera</button>}{state==='invite'&&<button onClick={accept}>Accept live view</button>}{state!=='idle'&&<button onClick={()=>{stop();setNote('Camera stopped.')}}>Stop / decline</button>}{stream&&<video ref={video} autoPlay playsInline muted controls/>}<p role="status">{note}</p></section>;
}
