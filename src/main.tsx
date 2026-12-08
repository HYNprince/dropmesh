import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import QRCode from 'qrcode';
import {
  ArrowRight, ArrowDownRight, AlertTriangle, BadgeCheck, Check, CheckCircle2, ChevronDown, Clock3, Copy, Download, FileUp, FolderOpen,
  Link2, LockKeyhole, QrCode, ScanLine, Send, ShieldCheck, Smartphone, Radio, Clipboard, MousePointerClick, Sparkles, Star, X, Zap,
} from 'lucide-react';
import {
  CHUNK_SIZE, MAX_BUFFERED, MAX_BATCH_BYTES, MAX_BATCH_FILES, LEGACY_ROOM_LENGTH, codeFromHash,
  humanSize, isValidCode, pairingUrl, parseMeta, sanitizeFileName, fileDigest, verifyReceivedParts, validateFileSelection, appendSelection,
  MEMORY_FILE_LIMIT, MEMORY_SESSION_LIMIT, BLOCK_SIZE,
  type FileMeta,
} from './lib/protocol';
import { DiskSink } from './lib/disk';
import {encodePair,parsePair,gatherIce,type PairPacket} from './lib/manualPair';
import {writeZip} from './lib/zip';
import {jpegPrivacy} from './lib/shield';
import { Vault } from './Vault';
import { CloudGallery } from './CloudGallery';
import { CameraLink } from './CameraLink';
import { QrScanner } from './QrScanner';
import { makeSpaceKey, validSpaceKey, spaceId, spaceProof, equalProof } from './lib/space';
import {devicePair,signDevice,verifyDevice} from './lib/deviceIdentity';
import { DEFAULT_ICE, loadIceServers, orderedLocalSignals } from './lib/connection';
import './style.css';

type Status = 'idle' | 'connecting' | 'waiting' | 'pairing' | 'connected' | 'disconnected';
type Transfer = '' | 'hashing' | 'offered' | 'sending' | 'receiving' | 'verifying' | 'awaiting' | 'complete';
type Signal = { type: 'offer' | 'answer' | 'candidate'; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
type ServerMessage = { type: string; room?: string; initiator?: boolean; data?: Signal; message?: string; challenge?: string };
type Control = { type: string; id?: string } & Record<string, unknown>;
type Outbound = { meta: FileMeta; file: File; started: boolean; index: number; acked?: number; waitingFor?: number; sentBytes?:number; waitingVerified?:boolean };
type QueueStage = 'queued' | 'hashing' | 'offered' | 'sending' | 'awaiting' | 'verified' | 'duplicate' | 'rejected' | 'failed';
type QueueItem = { name: string; size: number; stage: QueueStage; progress: number };
type Batch = { files: File[]; next: number; busy: boolean; done:Set<number> };
type ReceivedItem = { id: string; name: string; url: string; sha256: string; size: number; mime: string; blockHash: boolean; diskBacked: boolean };
type Inbound = { meta: FileMeta; approved: boolean; parts: BlobPart[]; bytes: number; verifying: boolean; disk?: DiskSink; writing?: boolean };

// Never silently connect a publicly deployed page to the visitor's own localhost.
// Local development still works without a .env file.
const SIGNAL_URL = import.meta.env.VITE_SIGNAL_URL || (import.meta.env.DEV ? 'ws://localhost:8787/signal' : '');
function validateSignalUrl(): string | null {
  if (!SIGNAL_URL) return 'dropmess signaling is not configured. Set VITE_SIGNAL_URL to your hosted WSS endpoint and redeploy.';
  try {
    const parsed = new URL(SIGNAL_URL);
    if (parsed.pathname !== '/signal' || parsed.search || parsed.hash) return 'Signaling URL must end with /signal and have no query or fragment.';
    if (import.meta.env.PROD && parsed.protocol !== 'wss:') return 'Production signaling must use wss:// (encrypted WebSocket).';
    if (!['ws:', 'wss:'].includes(parsed.protocol)) return 'Signaling URL must begin with ws:// or wss://.';
    return null;
  } catch { return 'Signaling URL is invalid.'; }
}

function MediaThumb({file}:{file:File}){
  const [url,setUrl]=useState('');
  const preview=/^image\/(jpeg|png|gif|webp|avif|bmp)$/.test(file.type);
  useEffect(()=>{if(!preview){setUrl('');return;}const src=URL.createObjectURL(file);setUrl(src);return()=>URL.revokeObjectURL(src);},[file,preview]);
  return url?<img className="media-thumb" src={url} alt="" loading="lazy"/>:<span className="media-thumb media-placeholder" aria-hidden="true">{file.type.startsWith('video/')?'VID':'FILE'}</span>;
}
function App() {
  const [view, setView] = useState<'transfer' | 'vault'>('transfer');
  const [zipBusy,setZipBusy]=useState(false);
  const [shieldBusy,setShieldBusy]=useState(false);
  const [manual,setManual]=useState<'host'|'guest'|''>('');
  const [manualIn,setManualIn]=useState(''),[manualOut,setManualOut]=useState(''),[manualBusy,setManualBusy]=useState(false);
  const manualRef=useRef<{id:string;expires:number;role:'host'|'guest'}|null>(null);
  const [cleanNote,setCleanNote]=useState('');
  const [shieldNote,setShieldNote]=useState('');
  const [history,setHistory]=useState<{name:string;size:number;at:number;direction:string}[]>([]);
  const [rememberHistory,setRememberHistory]=useState(()=>{try{return localStorage.getItem('dropmesh-history-enabled')==='yes'}catch{return false}});
  const rememberRef=useRef(rememberHistory);
  useEffect(()=>{if(rememberRef.current){try{const data=JSON.parse(localStorage.getItem('dropmesh-history-v1')||'[]');if(Array.isArray(data))setHistory(data.filter(x=>x&&typeof x.name==='string'&&typeof x.size==='number'&&typeof x.at==='number'&&['sent','received'].includes(x.direction)).slice(0,100));}catch{}}},[]);
  const [pulse,setPulse]=useState<{rtt:number|null;path:string;buffer:number}|null>(null);
  const folderInput=useRef<HTMLInputElement|null>(null);
  const [spaceKey,setSpaceKey]=useState('');
  const [spaceMode,setSpaceMode]=useState<'host'|'guest'|''>('');
  const [spaceVerified,setSpaceVerified]=useState(false);
  const [deviceIdentity,setDeviceIdentity]=useState<{scope:string;id:string}|null>(null);
  const [trusted,setTrusted]=useState(false);
  const trustedAuto=useRef(false);
  const [preview,setPreview]=useState<{id:string;src:string}|null>(null);
  const [previewPending,setPreviewPending]=useState('');
  const previewRequest=useRef('');
  const previewBusy=useRef(false);
  const [catalog,setCatalog]=useState<{id:string;name:string;size:number}[]>([]);
  const spaceAuth=useRef<{key:string;role:'host'|'guest';verified:boolean;pending?:string;checking?:boolean;sent?:boolean;remoteReady?:boolean;announced?:boolean}|null>(null);
  const hostFiles=useRef(new Map<string,File>());
  const cameraHandler=useRef<((message:Record<string,unknown>)=>void)|null>(null);
  const spacePicker=useRef<HTMLInputElement|null>(null);
  const [hostCount,setHostCount]=useState(0);
  const [tapState,setTapState]=useState<'off'|'arming'|'armed'|'match'|'confirmed'>('off');
  const [challenge,setChallenge]=useState('');
  const [peerName,setPeerName]=useState('');
  const [localName,setLocalName]=useState(()=>/Android/i.test(navigator.userAgent)?'Android':/iPhone|iPad/i.test(navigator.userAgent)?'iPhone / iPad':/Mac/i.test(navigator.userAgent)?'Mac':/Windows/i.test(navigator.userAgent)?'Windows':'This device');
  const [clipboardText,setClipboardText]=useState('');
  const [peerText,setPeerText]=useState('');
  const [requestText,setRequestText]=useState('');
  const [peerRequest,setPeerRequest]=useState('');
  const [sessionConsent,setSessionConsent]=useState(false);
  const sessionConsentRef=useRef(false);
  const peerDisk=useRef(false);
  const mediaInput=useRef<HTMLInputElement|null>(null);
  const videoInput=useRef<HTMLInputElement|null>(null);
  const [skipDuplicates,setSkipDuplicates]=useState(true);
  const batchDigests=useRef(new Set<string>());
  const [verifiedRows,setVerifiedRows]=useState<{name:string;size:number;digest:string}[]>([]);
  const tapEnabled=useRef(false);
  const tapDeadline=useRef<ReturnType<typeof setTimeout>|null>(null);
  const lastMotion=useRef(0);
  const motionBaseline=useRef<number|null>(null);
  const nameRef=useRef(localName);
  nameRef.current=localName;
  const [room, setRoom] = useState('');
  const [input, setInput] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [paused,setPaused]=useState(false);
  const pauseRef=useRef(false);
  const [rate,setRate]=useState<{bytesPerSecond:number;remaining:number}|null>(null);
  const rateClock=useRef({time:0,bytes:0});
  const [retryFiles,setRetryFiles]=useState<File[]>([]);
  const [transfer, setTransfer] = useState<Transfer>('');
  const [incoming, setIncoming] = useState<FileMeta | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<ReceivedItem[]>([]);
  const [selected, setSelected] = useState<File[]>([]);
  const [queueRows, setQueueRows] = useState<QueueItem[]>([]);
  const [qr, setQr] = useState('');
  const [pairLink, setPairLink] = useState('');
  const [verifiedDigest, setVerifiedDigest] = useState('');
  const ws = useRef<WebSocket | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const dc = useRef<RTCDataChannel | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const candidates = useRef<RTCIceCandidateInit[]>([]);
  const localSignals = useRef(new WeakMap<RTCPeerConnection, ReturnType<typeof orderedLocalSignals<Signal>>>());
  const outbound = useRef<Outbound | null>(null);
  const inbound = useRef<Inbound | null>(null);
  const cancelled = useRef(false);
  const downloadUrls = useRef<string[]>([]);
  const receivedBytes = useRef(0);
  const memoryBytes = useRef(0);
  const diskFiles = useRef(new Map<string,DiskSink>());
  const batch = useRef<Batch | null>(null);
  const connectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalGeneration = useRef(0);
  const [signalNote,setSignalNote]=useState('');
  const peerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function recordHistory(name:string,size:number,direction:string){
    if(!rememberRef.current)return;
    setHistory(prev=>{const next=[{name,size,direction,at:Date.now()},...prev].slice(0,100);try{localStorage.setItem('dropmesh-history-v1',JSON.stringify(next));}catch{}return next;});
  }
  function setHistoryEnabled(on:boolean){
    rememberRef.current=on;setRememberHistory(on);try{if(on)localStorage.setItem('dropmesh-history-enabled','yes');else localStorage.removeItem('dropmesh-history-enabled');}catch{}
    if(on){try{const data=JSON.parse(localStorage.getItem('dropmesh-history-v1')||'[]');if(Array.isArray(data))setHistory(data.filter(x=>x&&typeof x.name==='string'&&typeof x.size==='number'&&typeof x.at==='number'&&['sent','received'].includes(x.direction)).slice(0,100));}catch{}}
    else{setHistory([]);try{localStorage.removeItem('dropmesh-history-v1');}catch{}}
  }
  useEffect(()=>{
    if(status!=='connected'){setPulse(null);return;}
    let active=true;
    async function sample(){const p=pc.current;if(!p)return;try{const stats=await p.getStats();let pair:any;stats.forEach(r=>{if(r.type==='transport'&&r.selectedCandidatePairId)pair=stats.get(r.selectedCandidatePairId);});if(!pair)stats.forEach(r=>{if(r.type==='candidate-pair'&&r.nominated&&r.state==='succeeded')pair=r;});const a=pair&&stats.get(pair.localCandidateId),b=pair&&stats.get(pair.remoteCandidateId);const path=a?.candidateType==='relay'||b?.candidateType==='relay'?'Relayed':pair?'Direct / ICE':'Negotiating';if(active)setPulse({rtt:typeof pair?.currentRoundTripTime==='number'?Math.round(pair.currentRoundTripTime*1000):null,path,buffer:dc.current?.bufferedAmount||0});}catch{}}
    void sample();const t=setInterval(()=>void sample(),2000);return()=>{active=false;clearInterval(t)};
  },[status]);
  async function downloadAll(){
    if(zipBusy||!receivedFiles.length)return;
    const total=receivedFiles.reduce((n,f)=>n+f.size,0);
    if(total>2*1024**3){setError('ZIP limit is 2 GiB. Download larger files individually.');return;}
    const picker=(window as Window&{showSaveFilePicker?:(options:unknown)=>Promise<FileSystemFileHandle>}).showSaveFilePicker;
    let writer:FileSystemWritableFileStream|undefined;
    setZipBusy(true);try{
      if(picker){const handle=await picker.call(window,{suggestedName:'dropmesh-files.zip',types:[{description:'ZIP archive',accept:{'application/zip':['.zip']}}]});writer=await handle.createWritable();}
      else if(total>150*1024**2)throw Error('This browser limits bulk ZIP downloads to 150 MiB. Use individual downloads or a supported desktop browser.');
      const files=await Promise.all(receivedFiles.map(async f=>({name:f.name,blob:diskFiles.current.has(f.id)?await diskFiles.current.get(f.id)!.file():await(await fetch(f.url)).blob()})));
      const parts:BlobPart[]=[];await writeZip(files,async bytes=>{if(writer)await writer.write(bytes);else parts.push(bytes);});
      if(writer)await writer.close();else{const url=URL.createObjectURL(new Blob(parts,{type:'application/zip'}));const a=document.createElement('a');a.href=url;a.download='dropmesh-files.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
    }catch(e){if(writer)await writer.abort().catch(()=>{});if(!(e instanceof Error&&e.name==='AbortError'))setError(e instanceof Error?e.message:'ZIP export failed');}finally{setZipBusy(false);}
  }
  async function scanDuplicates(){
    if(shieldBusy||batch.current||outbound.current||inbound.current)return;setShieldBusy(true);setCleanNote('');
    try{const snapshot=[...selected],seen=new Set<string>(),unique:File[]=[];let bytes=0,count=0;for(const f of snapshot){const digest=f.size+':'+await fileDigest(f);if(seen.has(digest)){count++;bytes+=f.size;}else{seen.add(digest);unique.push(f);}}setCleanNote(count+' identical selected copies · '+humanSize(bytes)+' avoidable transfer data.');if(count&&window.confirm('Remove '+count+' duplicate copies from this selection only? Original files are untouched.'))setSelected(prev=>prev.length===snapshot.length&&prev.every((f,i)=>f===snapshot[i])?unique:prev);}
    catch(e){setCleanNote(e instanceof Error?e.message:'Scan failed');}finally{setShieldBusy(false);}
  }
  async function scanPrivacy(strip:boolean){
    if(shieldBusy||batch.current||outbound.current||inbound.current)return;
    setShieldBusy(true);setShieldNote('');try{let count=0,unsupported=0;const next:File[]=[];
      for(const f of selected){if(!(/image\/jpeg/i.test(f.type)||/\.jpe?g$/i.test(f.name))||f.size>25*1024**2){unsupported++;next.push(f);continue;}
        const result=jpegPrivacy(new Uint8Array(await f.arrayBuffer()));if(result.removed)count++;next.push(strip&&result.removed?new File([result.bytes],f.name,{type:'image/jpeg',lastModified:f.lastModified}):f);}
      if(strip)setSelected(next);setShieldNote(count+' JPEG files '+(strip?'cleaned of pre-scan APP1/APP13 segments':'contain APP1/APP13 metadata')+'. '+unsupported+' files not inspected. This is not a complete privacy guarantee.');
    }catch(e){setShieldNote(e instanceof Error?e.message:'Could not inspect files');}finally{setShieldBusy(false);}
  }
  function clearTimers() {
    if(tapDeadline.current)clearTimeout(tapDeadline.current);
    tapDeadline.current=null;
    tapEnabled.current=false;
    signalGeneration.current++;
    if(retryTimer.current)clearTimeout(retryTimer.current);
    retryTimer.current=null;
    if (connectionTimer.current) clearTimeout(connectionTimer.current);
    if (peerTimer.current) clearTimeout(peerTimer.current);
    connectionTimer.current = null;
    peerTimer.current = null;
  }
  function clearReceived() {
    for (const url of downloadUrls.current) URL.revokeObjectURL(url);
    downloadUrls.current = [];
    receivedBytes.current = 0;
    memoryBytes.current = 0;
    for (const disk of diskFiles.current.values()) void disk.dispose();
    diskFiles.current.clear();
    setReceivedFiles([]);
    setVerifiedDigest('');
  }
  function removeReceived(file:ReceivedItem){
    if(zipBusy)return;
    URL.revokeObjectURL(file.url);
    downloadUrls.current=downloadUrls.current.filter(url=>url!==file.url);
    receivedBytes.current=Math.max(0,receivedBytes.current-file.size);
    if(file.diskBacked){const disk=diskFiles.current.get(file.id);diskFiles.current.delete(file.id);if(disk)void disk.dispose();}
    else memoryBytes.current=Math.max(0,memoryBytes.current-file.size);
    setReceivedFiles(prev=>prev.filter(x=>x.id!==file.id));
  }
  function exportReceipt(){
    const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,note:'Receiver-reported verification only; confirm downloaded originals independently before deleting any source file.',files:verifiedRows},null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='dropmesh-transfer-receipt.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function markQueue(index: number, stage: QueueStage, progress?: number) {
    setQueueRows(rows => rows.map((item, i) => i === index
      ? { ...item, stage, progress: progress ?? item.progress }
      : item));
  }
  function stopBatch() {
    const current=batch.current;
    if(current)setRetryFiles(current.files.filter((_,i)=>!current.done.has(i)));
    batch.current = null;
    pauseRef.current=false;setPaused(false);setRate(null);
    setQueueRows(rows => rows.map(item =>
      ['queued', 'hashing', 'offered', 'sending', 'awaiting'].includes(item.stage)
        ? { ...item, stage: 'failed' as const }
        : item));
  }
  function resetTransfer() {
    cancelled.current = true;
    stopBatch();
    outbound.current = null;
    if (inbound.current?.disk) void inbound.current.disk.dispose();
    inbound.current = null;
    setIncoming(null);
    setTransfer('');
    setProgress(0);setRate(null);pauseRef.current=false;setPaused(false);
  }
  function resetIdentity(){trustedAuto.current=false;setTrusted(false);setDeviceIdentity(null);setPreview(null);setPreviewPending('');previewRequest.current='';}
  function cleanup() {
    manualRef.current=null;setManual('');setManualIn('');setManualOut('');setManualBusy(false);
    setSignalNote('');resetIdentity();spaceAuth.current=null;setSpaceMode('');setSpaceVerified(false);setCatalog([]);hostFiles.current.clear();setHostCount(0);
    peerDisk.current=false;
    setTapState('off');setChallenge('');setPeerName('');setPeerText('');setPeerRequest('');sessionConsentRef.current=false;setSessionConsent(false);
    clearTimers();
    resetTransfer();
    dc.current?.close();
    pc.current?.close();
    ws.current?.close();
    dc.current = null;
    pc.current = null;
    ws.current = null;
  }
  useEffect(() => {
    const code = codeFromHash(location.hash);
    if (code) {
      setInput(code);
      window.history.replaceState(null, '', location.pathname + location.search);
    }
    return () => {
      cancelled.current = true;
      clearTimers();
      dc.current?.close();
      pc.current?.close();
      ws.current?.close();
      for (const url of downloadUrls.current) URL.revokeObjectURL(url);
    };
  }, []);
  useEffect(() => {
    if (!isValidCode(room)) { setQr(''); setPairLink(''); return; }
    const link = pairingUrl(location.href, room);
    setPairLink(link);
    let active = true;
    QRCode.toDataURL(link, { width: 208, margin: 2, errorCorrectionLevel: 'Q', color: { dark: '#10232B', light: '#FFFFFF' } })
      .then(src => { if (active) setQr(src); })
      .catch(() => { if (active) setError('Could not generate QR code; copy the pairing link instead.'); });
    return () => { active = false; };
  }, [room]);

  function sendControl(message: object) {
    if (dc.current?.readyState === 'open') dc.current.send(JSON.stringify(message));
  }
  function signal(data: Signal) {
    if (ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: 'signal', data }));
    }
  }
  function manualExpiry(peer:RTCPeerConnection,expires:number){
    if(peerTimer.current)clearTimeout(peerTimer.current);
    peerTimer.current=setTimeout(()=>{if(pc.current===peer&&dc.current?.readyState!=='open'){cleanup();setStatus('idle');setError('Direct pairing expired. Create a fresh invitation.');}},Math.max(0,expires-Date.now()));
  }
  async function manualHost(){
    if(status!=='idle')return;cleanup();setRoom('');setError('');setManual('host');setManualBusy(true);setStatus('pairing');
    const session={id:crypto.randomUUID(),expires:Date.now()+300000,role:'host' as const};manualRef.current=session;
    try{const peer=initializePeer();await configureIce(peer);if(manualRef.current!==session||pc.current!==peer)return;configureChannel(peer.createDataChannel('dropmesh-v2',{ordered:true}));manualExpiry(peer,session.expires);await peer.setLocalDescription(await peer.createOffer());await gatherIce(peer);if(manualRef.current!==session||pc.current!==peer)return;if(!peer.localDescription)throw Error('Could not create invitation');setManualOut(encodePair({version:1,id:session.id,expires:session.expires,type:'offer',sdp:peer.localDescription.sdp}));setStatus('waiting');}
    catch(e){if(manualRef.current===session){cleanup();setStatus('idle');setError(e instanceof Error?e.message:'Direct pairing failed');}}finally{if(manualRef.current===session)setManualBusy(false);}
  }
  async function manualJoin(){
    if(status!=='idle')return;let packet:PairPacket;try{packet=parsePair(manualIn,'offer')}catch(e){setError((e as Error).message);return;}
    cleanup();setRoom('');setError('');setManual('guest');setManualBusy(true);setStatus('pairing');
    const session={id:packet.id,expires:packet.expires,role:'guest' as const};manualRef.current=session;
    try{const peer=initializePeer();await configureIce(peer);if(manualRef.current!==session||pc.current!==peer)return;manualExpiry(peer,session.expires);await peer.setRemoteDescription({type:'offer',sdp:packet.sdp});await peer.setLocalDescription(await peer.createAnswer());await gatherIce(peer);if(manualRef.current!==session||pc.current!==peer)return;if(!peer.localDescription)throw Error('Could not create response');setManualOut(encodePair({version:1,id:session.id,expires:session.expires,type:'answer',sdp:peer.localDescription.sdp}));}
    catch(e){if(manualRef.current===session){cleanup();setStatus('idle');setError(e instanceof Error?e.message:'Direct pairing failed');}}finally{if(manualRef.current===session)setManualBusy(false);}
  }
  async function manualFinish(){
    const session=manualRef.current,peer=pc.current;if(!session||session.role!=='host'||!peer||manualBusy)return;setManualBusy(true);
    try{const p=parsePair(manualIn,'answer');if(p.id!==session.id||p.expires!==session.expires)throw Error('Response belongs to another invitation');await peer.setRemoteDescription({type:'answer',sdp:p.sdp});if(manualRef.current===session&&dc.current?.readyState!=='open'){setStatus('pairing');setManualIn('');setManualOut('');}}
    catch(e){setError(e instanceof Error?e.message:'Invalid response');}finally{if(manualRef.current===session)setManualBusy(false);}
  }
  async function configureIce(peer: RTCPeerConnection) {
    const iceServers = await loadIceServers(import.meta.env.VITE_ICE_CONFIG_URL);
    if (pc.current === peer && peer.signalingState !== 'closed') peer.setConfiguration({ iceServers });
  }
  function publishDescription(peer: RTCPeerConnection) {
    const description = peer.localDescription;
    if (pc.current === peer && description && (description.type === 'offer' || description.type === 'answer')) {
      localSignals.current.get(peer)?.description({ type: description.type, sdp: description.toJSON() });
    }
  }
  function initializePeer(): RTCPeerConnection {
    const oldPeer = pc.current, oldChannel = dc.current;
    pc.current = null; dc.current = null;
    oldChannel?.close(); oldPeer?.close();
    const peer = new RTCPeerConnection({ iceServers: DEFAULT_ICE });
    pc.current = peer;
    const ordered = orderedLocalSignals<Signal>(data => { if (pc.current === peer) signal(data); });
    localSignals.current.set(peer, ordered);
    let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
    function lost() {
      if (pc.current !== peer) return;
      dc.current?.close();
      setStatus('disconnected');
      resetTransfer();
      setError('Peer connection lost. Create a fresh room or try another network.');
    }
    peer.onicecandidate = e => {
      if (pc.current === peer && e.candidate && !manualRef.current) ordered.candidate({ type: 'candidate', candidate: e.candidate.toJSON() });
    };
    peer.onconnectionstatechange = () => {
      if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = undefined; }
      if (peer !== pc.current) return;
      if (peer.connectionState === 'failed') lost();
      else if (peer.connectionState === 'disconnected') {
        disconnectTimer = setTimeout(() => {
          if (peer.connectionState === 'disconnected') lost();
        }, 12000);
      }
    };
    peer.ondatachannel = e => { if (pc.current === peer) configureChannel(e.channel); else e.channel.close(); };
    return peer;
  }
  async function finishIncoming(record: Inbound) {
    if (inbound.current !== record || !record.approved || record.verifying) return;
    record.verifying = true;
    setRate(null);setTransfer('verifying');
    try {
      const blob = record.disk ? await record.disk.finish() : await verifyReceivedParts(record.parts, record.meta);
      if (record.disk && (blob.size !== record.meta.size || await fileDigest(blob) !== record.meta.sha256)) throw new Error('Large-file block digest or size mismatch');
      const actual = record.meta.sha256;
      if (inbound.current !== record) return;
      record.parts = [];
      inbound.current = null;
      setIncoming(null);
      const url = URL.createObjectURL(blob.type===record.meta.mime?blob:blob.slice(0,blob.size,record.meta.mime));
      downloadUrls.current.push(url);
      receivedBytes.current += blob.size;
      if (record.disk) diskFiles.current.set(record.meta.id,record.disk); else memoryBytes.current += blob.size;
      setReceivedFiles(previous => [...previous, {
        id: record.meta.id, name: record.meta.name, url, sha256: actual, size: blob.size, mime: record.meta.mime, blockHash: !!record.meta.hashMode, diskBacked:!!record.disk,
      }]);
      recordHistory(record.meta.name,record.meta.size,'received');
      setVerifiedDigest(actual);
      setTransfer('complete');
      setProgress(100);
      sendControl({ type: 'verified', id: record.meta.id });
      void offerNextFile();
    } catch (err) {
      if (inbound.current === record) {
        if (record.disk) void record.disk.dispose();
        inbound.current = null;
        setIncoming(null);
        setTransfer('');
        setError(err instanceof Error ? err.message : 'Could not verify the received file');
        sendControl({ type: 'integrity-failed', id: record.meta.id });
        void offerNextFile();
      }
    }
  }
  function updateRate(bytes:number,total:number){
    const now=performance.now(),elapsed=(now-rateClock.current.time)/1000;
    if(elapsed<0.6)return;
    const speed=Math.max(0,(bytes-rateClock.current.bytes)/elapsed);
    setRate({bytesPerSecond:speed,remaining:speed>0?Math.max(0,(total-bytes)/speed):0});
    rateClock.current={time:now,bytes};
  }
  async function transmit(record: Outbound) {
    const channel = dc.current;
    if (!channel || channel.readyState !== 'open' || outbound.current !== record) return;
    setTransfer('sending');
    markQueue(record.index, 'sending', 0);
    setProgress(0);setRate(null);rateClock.current={time:performance.now(),bytes:0};record.sentBytes=0;
    try {
      let offset = 0;
      let lastPct = -1;
      while (offset < record.file.size) {
        if (outbound.current !== record || cancelled.current || channel.readyState !== 'open') throw new Error('Transfer interrupted');
        if(pauseRef.current){await new Promise(resolve=>setTimeout(resolve,120));rateClock.current={time:performance.now(),bytes:offset};continue;}
        if (channel.bufferedAmount > MAX_BUFFERED) {
          await new Promise<void>((resolve, reject) => {
            let timeout: ReturnType<typeof setTimeout>;
            const resume = () => { clearTimeout(timeout); channel.removeEventListener('bufferedamountlow', resume); resolve(); };
            timeout = setTimeout(() => { channel.removeEventListener('bufferedamountlow', resume); reject(new Error('Transfer stalled')); }, 20_000);
            channel.addEventListener('bufferedamountlow', resume, { once: true });
            if (channel.bufferedAmount <= channel.bufferedAmountLowThreshold) resume();
          });
          continue;
        }
        const next = Math.min(offset + CHUNK_SIZE, record.file.size);
        const buffer = await record.file.slice(offset, next).arrayBuffer();
        if (outbound.current !== record || channel.readyState !== 'open') throw new Error('Transfer interrupted');
        if ((record.meta.hashMode || record.meta.storageMode) && (next % BLOCK_SIZE === 0 || next === record.file.size)) record.waitingFor = next;
        channel.send(buffer);
        offset = next;record.sentBytes=offset;updateRate(offset,record.file.size);
        const pct = Math.round(100 * offset / record.file.size);
        if (pct !== lastPct) { lastPct = pct; setProgress(pct); markQueue(record.index, 'sending', pct); }
        if (record.waitingFor === offset) {
          const deadline = Date.now() + 60_000;
          while ((record.acked || 0) < offset) {
            if (outbound.current !== record || channel.readyState !== 'open' || Date.now() >= deadline) throw new Error('Disk transfer acknowledgement timed out');
            await new Promise(resolve => setTimeout(resolve, 40));
          }
          record.waitingFor = undefined;
        }
      }
      if (outbound.current === record) {
        record.waitingVerified=true;pauseRef.current=false;setPaused(false);setRate(null);
        setTransfer('awaiting');
        markQueue(record.index, 'awaiting', 100);
      }
    } catch (err) {
      if (outbound.current === record) {
        outbound.current = null;
        markQueue(record.index, 'failed');
        stopBatch();
        setTransfer('');
        setError(err instanceof Error ? err.message : 'Transfer failed');
        channel.close();
      }
    }
  }
  function publishCatalog(){
    sendControl({type:'space-list',items:[...hostFiles.current].map(([id,f])=>({id,name:sanitizeFileName(f.name).slice(0,80),size:f.size}))});
  }
  async function announceIdentity(){
    const auth=spaceAuth.current,p=pc.current,ch=dc.current;if(!auth?.announced||!p?.localDescription||!p.remoteDescription||!ch)return;
    try{const scope=await spaceId(auth.key),pair=await devicePair(),signed=await signDevice(pair,scope,p.localDescription.sdp,p.remoteDescription.sdp);if(spaceAuth.current===auth&&dc.current===ch&&ch.readyState==='open')sendControl({type:'device-identity',...signed});}catch{}
  }
  async function receiveIdentity(message:Control){
    const auth=spaceAuth.current,p=pc.current,ch=dc.current;if(!auth?.announced||!p?.localDescription||!p.remoteDescription||!ch)return;
    try{const scope=await spaceId(auth.key),id=await verifyDevice(message.publicKey,message.signature,scope,p.remoteDescription.sdp,p.localDescription.sdp);if(!id||spaceAuth.current!==auth||dc.current!==ch||ch.readyState!=='open')return;let saved=false;try{saved=localStorage.getItem('dropmesh-trust:'+scope+':'+id)==='yes'}catch{}trustedAuto.current=saved;setTrusted(saved);setDeviceIdentity({scope,id});}catch{}
  }
  function toggleTrust(){if(!deviceIdentity||!spaceAuth.current?.announced)return;const next=!trusted;if(next&&!window.confirm('Remember this cryptographically identified device and automatically accept files from it in future personal-space sessions on this browser?'))return;try{const k='dropmesh-trust:'+deviceIdentity.scope+':'+deviceIdentity.id;if(next)localStorage.setItem(k,'yes');else localStorage.removeItem(k);trustedAuto.current=next;setTrusted(next);}catch{setError('Browser storage is unavailable. Device trust was not saved.');}}
  async function sendPreview(id:string){
    if(previewBusy.current||!spaceAuth.current?.announced)return;const f=hostFiles.current.get(id),channel=dc.current;if(!f||!(/^image\/(jpeg|png|webp|gif|avif)$/i.test(f.type))||f.size>20*1024**2){sendControl({type:'space-preview-unavailable',id});return;}
    previewBusy.current=true;let bitmap:ImageBitmap|undefined;try{bitmap=await createImageBitmap(f);const canvas=document.createElement('canvas'),scale=Math.min(1,240/Math.max(bitmap.width,bitmap.height));canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));const ctx=canvas.getContext('2d');if(!ctx)throw Error('Preview unavailable');ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);const src=canvas.toDataURL('image/jpeg',0.65);if(dc.current!==channel||!spaceAuth.current?.announced||hostFiles.current.get(id)!==f)return;if(src.length>20000)throw Error('Preview too large');sendControl({type:'space-preview',id,src});}catch{if(dc.current===channel)sendControl({type:'space-preview-unavailable',id});}finally{bitmap?.close();previewBusy.current=false;}
  }
  function announceSpace(){
    const auth=spaceAuth.current;
    if(!auth?.verified||!auth.remoteReady||auth.announced)return;
    auth.announced=true;
    sendControl({type:'hello',name:nameRef.current,diskBlocks:!!navigator.storage?.getDirectory});
    if(auth.role==='host')publishCatalog();
    setSpaceVerified(true);setStatus('connected');setError('');void announceIdentity();
  }
  async function verifySpace(message:string){
    const auth=spaceAuth.current,peer=pc.current,channel=dc.current;
    if(!auth||auth.verified||auth.checking||!peer||!channel)return;
    if(!auth.sent||!peer.localDescription||!peer.remoteDescription){auth.pending=message;return;}
    auth.checking=true;
    try{
      const expected=await spaceProof(auth.key,peer.localDescription.sdp,peer.remoteDescription.sdp,auth.role==='host'?'guest':'host');
      if(spaceAuth.current!==auth||dc.current!==channel)return;
      if(!equalProof(expected,message))throw Error('Personal key verification failed');
      auth.verified=true;sendControl({type:'space-ready'});announceSpace();
    }catch(e){if(spaceAuth.current===auth){setError(e instanceof Error?e.message:'Personal space verification failed');channel.close();}}
    finally{auth.checking=false;}
  }
  function handleControl(message: Control) {
    if(message.type==='space-ready'&&spaceAuth.current){spaceAuth.current.remoteReady=true;announceSpace();return;}
    if(spaceAuth.current && !spaceAuth.current.announced){
      if(message.type==='space-proof'&&typeof message.proof==='string')void verifySpace(message.proof);
      return;
    }
    if(message.type==='device-identity'){void receiveIdentity(message);return;}
    if(message.type==='space-preview-request'&&spaceAuth.current?.role==='host'&&typeof message.id==='string'){void sendPreview(message.id);return;}
    if((message.type==='space-preview'||message.type==='space-preview-unavailable')&&spaceAuth.current?.role==='guest'&&typeof message.id==='string'&&message.id===previewRequest.current){setPreviewPending('');previewRequest.current='';if(typeof message.src==='string'&&message.src.length<=20000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(message.src))setPreview({id:message.id,src:message.src});else setError('Preview unavailable; use Request download for the original.');return;}
    if(typeof message.type==='string'&&message.type.startsWith('camera-')){cameraHandler.current?.(message);return;}
    if(message.type==='space-list'&&spaceAuth.current?.role==='guest'&&Array.isArray(message.items)){
      const items=message.items.slice(0,50).filter(x=>x&&typeof x==='object'&&typeof x.id==='string'&&/^[0-9a-f-]{36}$/.test(x.id)&&typeof x.name==='string'&&x.name.length<=80&&Number.isSafeInteger(x.size)&&x.size>=0);
      setCatalog(items);return;
    }
    if(message.type==='space-get'&&spaceAuth.current?.role==='host'&&typeof message.id==='string'){
      const file=hostFiles.current.get(message.id);
      if(!file||batch.current||outbound.current||inbound.current){sendControl({type:'space-busy'});return;}
      beginBatch([file]);return;
    }
    if(message.type==='space-busy'){setError('Personal device is busy or file is unavailable. Try again.');return;}
    if(message.type==='hello' && typeof message.name==='string'){peerDisk.current=message.diskBlocks===true;setPeerName(message.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,40)||'Connected device');return;}
    if(message.type==='file-request' && typeof message.text==='string' && message.text.length<=500){setPeerRequest(message.text);return;}
    if(message.type==='clipboard' && typeof message.text==='string' && message.text.length<=2000){setPeerText(message.text);return;}
    if (message.type === 'meta') {
      const meta = parseMeta(message);
      if (!meta) { setError('Rejected invalid file metadata'); return; }
      if (inbound.current || outbound.current ||
          downloadUrls.current.length >= MAX_BATCH_FILES ||
          receivedBytes.current + meta.size > MAX_BATCH_BYTES ||
          (!meta.hashMode && !meta.storageMode && memoryBytes.current + meta.size > MEMORY_SESSION_LIMIT)) {
        sendControl({ type: 'reject', id: meta.id }); return;
      }
      inbound.current = { meta, approved: false, parts: [], bytes: 0, verifying: false };
      setIncoming(meta);
      setTransfer('');
      setProgress(0);
      if(sessionConsentRef.current||trustedAuto.current) void approve();
      return;
    }
    const id = message.id;
    if (typeof id !== 'string') return;
    const out = outbound.current;
    if (message.type === 'block-ack' && out?.meta.id === id && out.started && (out.meta.hashMode || out.meta.storageMode) && typeof message.bytes === 'number' && message.bytes === out.waitingFor) { out.acked = message.bytes; return; }
    if (message.type === 'accept' && out?.meta.id === id) {
      if (out.started) return;
      out.started = true;
      void transmit(out);
    } else if (message.type === 'reject' && out?.meta.id === id && !out.started) {
      outbound.current = null;
      markQueue(out.index, 'rejected');
      setTransfer('');
      setError('Receiver declined ' + out.meta.name + '. Continuing with the next file.');
      void offerNextFile();
    } else if (message.type === 'verified' && out?.meta.id === id && out.started && out.sentBytes===out.meta.size) {
      outbound.current = null;
      markQueue(out.index, 'verified', 100);
      recordHistory(out.meta.name,out.meta.size,'sent');
      batch.current?.done.add(out.index);setRate(null);
      batchDigests.current.add(out.meta.sha256+':'+out.meta.size);
      setVerifiedRows(prev=>[...prev,{name:out.meta.name,size:out.meta.size,digest:out.meta.sha256}]);
      setProgress(100);
      setTransfer('complete');
      setVerifiedDigest(out.meta.sha256);
      void offerNextFile();
    } else if (message.type === 'integrity-failed' && out?.meta.id === id) {
      outbound.current = null;
      markQueue(out.index, 'failed');
      stopBatch();
      setTransfer('');
      setError('Receiver reported a integrity mismatch. Batch stopped.');
    }
  }
  function handleBinary(data: ArrayBuffer) {
    const record = inbound.current;
    if (!record || !record.approved || record.verifying || record.writing || data.byteLength === 0 || data.byteLength > CHUNK_SIZE || record.bytes + data.byteLength > record.meta.size || ((record.meta.hashMode || record.meta.storageMode) && !record.disk)) {
      setError('Unexpected file data; closed the connection.');
      dc.current?.close();
      return;
    }
    if (record.disk && Math.floor(record.bytes / BLOCK_SIZE) !== Math.floor((record.bytes + data.byteLength - 1) / BLOCK_SIZE)) { setError('Invalid block boundary'); dc.current?.close(); return; }
    record.parts.push(data);
    record.bytes += data.byteLength;
    setProgress(record.meta.size ? Math.round(100 * record.bytes / record.meta.size) : 100);updateRate(record.bytes,record.meta.size);
    if (record.disk && (record.bytes % BLOCK_SIZE === 0 || record.bytes === record.meta.size)) {
      record.writing = true;
      const parts = record.parts; record.parts = [];
      void record.disk.write(parts).then(() => {
        if (inbound.current !== record) return;
        record.writing = false;
        sendControl({type:'block-ack',id:record.meta.id,bytes:record.bytes});
        if (record.bytes === record.meta.size) void finishIncoming(record);
      }).catch(() => { if(inbound.current === record) { setError('Could not write to temporary storage. Check free space.'); dc.current?.close(); } });
    } else if (!record.disk && record.bytes === record.meta.size) void finishIncoming(record);
  }
  function configureChannel(channel: RTCDataChannel) {
    dc.current = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 64 * 1024;
    channel.onopen = async () => {
      if (channel !== dc.current) return;
      if (peerTimer.current) clearTimeout(peerTimer.current);
      peerTimer.current = null;
      setTapState('off');
      const auth=spaceAuth.current;
      if(auth){
        try{
          const peer=pc.current;
          if(!peer?.localDescription||!peer.remoteDescription)throw Error('Missing peer fingerprint');
          const proof=await spaceProof(auth.key,peer.localDescription.sdp,peer.remoteDescription.sdp,auth.role);
          if(spaceAuth.current!==auth||dc.current!==channel||channel.readyState!=='open')return;
          channel.send(JSON.stringify({type:'space-proof',proof}));auth.sent=true;
          if(auth.pending)void verifySpace(auth.pending);
          if(!auth.announced)peerTimer.current=setTimeout(()=>{if(spaceAuth.current===auth&&!auth.announced){setError('Personal key verification timed out');channel.close();setStatus('disconnected');}},15000);
        }catch{setError('Could not authenticate personal device');channel.close();}
        return;
      }
      setManualIn('');setManualOut('');setManualBusy(false);
      setStatus('connected');
      channel.send(JSON.stringify({type:'hello',name:nameRef.current,diskBlocks:!!navigator.storage?.getDirectory}));
      setError('');
    };
    channel.onclose = () => {
      if (channel !== dc.current) return;
      resetTransfer();
      resetIdentity();peerDisk.current=false;sessionConsentRef.current=false;setSessionConsent(false);if(spaceAuth.current){Object.assign(spaceAuth.current,{verified:false,sent:false,remoteReady:false,announced:false,pending:undefined,checking:false});setSpaceVerified(false);setCatalog([]);}
      setStatus(s => s === 'connected' ? 'disconnected' : s);
    };
    channel.onerror = () => setError('Data channel error');
    channel.onmessage = e => {
      if(channel!==dc.current)return;
      if (typeof e.data === 'string') {
        if (e.data.length > 32000) return;
        try { const parsed: unknown = JSON.parse(e.data); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) handleControl(parsed as Control); }
        catch { setError('Ignored invalid control message'); }
      } else if (e.data instanceof ArrayBuffer) handleBinary(e.data);
    };
  }
  function start(mode: 'create' | 'join' | 'tap' | 'space-host' | 'space-join', code?: string, personalKey?:string) {
    setScanOpen(false);setScanned(false);
    const configError = validateSignalUrl();
    if (configError) { setError(configError); setStatus('idle'); return; }
    if (mode === 'join' && (!code || !isValidCode(code))) { setError('Enter a valid 8-character pairing code (12-character legacy codes accepted).'); return; }
    cleanup();
    if(personalKey&&(mode==='space-host'||mode==='space-join')){const role=mode==='space-host'?'host':'guest';spaceAuth.current={key:personalKey,role,verified:false};setSpaceMode(role);}
    cancelled.current = false;
    clearReceived();
    setQueueRows([]);
    setVerifiedRows([]);
    setRoom('');
    setError('');
    setStatus('connecting');
    if(mode==='tap')setTapState('arming');
    if (mode === 'join') setRoom(code!);
    const generation=signalGeneration.current,deadline=Date.now()+95000;
    let attempt=0;
    function connect(){
      if(signalGeneration.current!==generation)return;
      attempt++;
      setSignalNote(attempt===1?'Connecting to your existing signaling service…':'Reconnecting to your existing service (attempt '+attempt+')…');
      let socket:WebSocket;
      try{socket=new WebSocket(SIGNAL_URL);}catch{setSignalNote('');setStatus('idle');setError('The configured signaling URL is invalid.');return;}
      ws.current=socket;
      let opened=false;
      const current=()=>signalGeneration.current===generation&&ws.current===socket;
      connectionTimer.current=setTimeout(()=>{if(current()&&!opened)socket.close();},Math.min(40000,Math.max(1000,deadline-Date.now())));
      socket.onopen=()=>{
        if(!current()){socket.close();return;}
        opened=true;setSignalNote('');
        if(connectionTimer.current)clearTimeout(connectionTimer.current);
        connectionTimer.current=setTimeout(()=>{if(current()){cleanup();setStatus('idle');setError('The existing server did not respond to pairing. Try ordinary room pairing; newer modes require the server upgrade.');}},15000);
        socket.send(JSON.stringify(mode==='space-host'||mode==='space-join'?{type:mode,space:code}:mode==='tap'?{type:'tap-arm'}:mode==='create'?{type:'create'}:{type:'join',room:code}));
      };
      socket.onerror=()=>{if(current()&&!opened)setSignalNote('Existing signaling service is not responding yet. Retrying automatically…');};
      socket.onclose=()=>{
        if(!current())return;
        if(connectionTimer.current)clearTimeout(connectionTimer.current);
        connectionTimer.current=null;
        if(!opened&&attempt<5&&Date.now()+3000<deadline){
          ws.current=null;retryTimer.current=setTimeout(connect,3000);return;
        }
        setSignalNote('');
        if(!opened){cleanup();setStatus('idle');setError('Room server unavailable. Use Direct pairing below Create room to exchange an invitation and response.');return;}
        setStatus(s=>s==='connected'?s:'idle');
        setError(previous=>previous||'Signaling disconnected; restart pairing if needed.');
      };
    let messageQueue = Promise.resolve();
    socket.onmessage = e => { messageQueue = messageQueue.then(async () => {
      if (!current()) return;
      let message: ServerMessage;
      try { message = JSON.parse(e.data); } catch { return; }
      if(connectionTimer.current){clearTimeout(connectionTimer.current);connectionTimer.current=null;}
      try {
        if(message.type==='space-hosted'||message.type==='space-joined'){setStatus('waiting');}
        else if(message.type==='tap-armed'){
          setTapState('armed');setStatus('waiting');tapEnabled.current=true;motionBaseline.current=null;lastMotion.current=0;
          tapDeadline.current=setTimeout(()=>{if(ws.current===socket){cleanup();setStatus('idle');setError('DropTap timed out. Try again or use QR pairing.');}},30000);
        }else if(message.type==='tap-match' && message.challenge){
          tapEnabled.current=false;if(tapDeadline.current)clearTimeout(tapDeadline.current);
          setChallenge(message.challenge);setTapState('match');
          tapDeadline.current=setTimeout(()=>{if(ws.current===socket){cleanup();setStatus('idle');setError('DropTap confirmation expired.');}},26000);
        }else if(message.type==='tap-cancelled'){
          cleanup();setStatus('idle');setError('DropTap cancelled or expired.');
        }else if (message.type === 'error') {
          if(dc.current?.readyState!=='open'){cleanup();setStatus('idle');}
          const advanced=mode==='tap'||mode==='space-host'||mode==='space-join';
          setError((message.message||'Server error')+(advanced?' — If unsupported by the existing server, use Create room or Join instead.':''));
        } else if (message.type === 'room-created' && message.room && isValidCode(message.room)) {
          if(tapDeadline.current)clearTimeout(tapDeadline.current);setTapState('off');
          setRoom(message.room);
          setStatus('waiting');
        } else if (message.type === 'joined') {
          if(tapDeadline.current)clearTimeout(tapDeadline.current);setTapState('off');
          if(message.room && isValidCode(message.room))setRoom(message.room);
          setStatus('waiting');
        } else if (message.type === 'room-expired' || message.type === 'host-left') {
          cleanup();
          setStatus('idle');
          setRoom('');
          setError('Room expired or host left. Create or join a new room.');
        } else if (message.type === 'peer-left') {
          if (peerTimer.current) clearTimeout(peerTimer.current);
          peerTimer.current = null;
          pc.current?.close();
          dc.current = null;
          pc.current = null;
          resetTransfer();
          resetIdentity();setPeerName('');setPeerText('');setPeerRequest('');sessionConsentRef.current=false;setSessionConsent(false);
          if(spaceAuth.current){Object.assign(spaceAuth.current,{verified:false,sent:false,remoteReady:false,announced:false,pending:undefined,checking:false});setSpaceVerified(false);setCatalog([]);}
          setStatus('waiting');
          setError('Other device disconnected. You can wait for another device.');
        } else if (message.type === 'peer-ready') {
          const peer = initializePeer();
          candidates.current = [];
          if (peerTimer.current) clearTimeout(peerTimer.current);
          peerTimer.current = setTimeout(() => {
            if (pc.current === peer && dc.current?.readyState !== 'open') {
              peer.close();
              setStatus('disconnected');
              setError('Peer connection timed out. Try a different network or a TURN relay.');
            }
          }, 30_000);
          setStatus('pairing');
          await configureIce(peer);
          if (!current() || pc.current !== peer) return;
          if (message.initiator) {
            configureChannel(peer.createDataChannel('dropmesh-v2', { ordered: true }));
            await peer.setLocalDescription(await peer.createOffer());
            publishDescription(peer);
          }
        } else if (message.type === 'signal' && message.data && pc.current) {
          const peer = pc.current;
          if (message.data.type === 'offer' && message.data.sdp) {
            await peer.setRemoteDescription(message.data.sdp);
            if (!current() || pc.current !== peer) return;
            await peer.setLocalDescription(await peer.createAnswer());
            publishDescription(peer);
          } else if (message.data.type === 'answer' && message.data.sdp) {
            await peer.setRemoteDescription(message.data.sdp);
          } else if (message.data.type === 'candidate' && message.data.candidate) {
            if (peer.remoteDescription) await peer.addIceCandidate(message.data.candidate);
            else candidates.current.push(message.data.candidate);
          }
          if (current() && pc.current === peer && peer.remoteDescription) {
            for (const candidate of candidates.current.splice(0)) await peer.addIceCandidate(candidate);
          }
        }
      } catch {
        if (current()) setError('Connection negotiation failed. Try a fresh room.');
      }
    }).catch(() => { if (current()) setError('Connection negotiation failed. Try a fresh room.'); }); };
    }
    connect();
  }
  useEffect(()=>{
    function motion(e:DeviceMotionEvent){
      if(!tapEnabled.current)return;
      const a=e.accelerationIncludingGravity;
      if(!a||a.x===null||a.y===null||a.z===null)return;
      const magnitude=Math.hypot(a.x,a.y,a.z);
      const previous=motionBaseline.current;motionBaseline.current=magnitude;
      if(previous!==null && Math.abs(magnitude-previous)>3 && Date.now()-lastMotion.current>900){
        lastMotion.current=Date.now();
        if(ws.current?.readyState===WebSocket.OPEN)ws.current.send(JSON.stringify({type:'tap-pulse'}));
      }
    }
    window.addEventListener('devicemotion',motion);
    return()=>window.removeEventListener('devicemotion',motion);
  },[]);
  async function beginTap(){
    if(!('DeviceMotionEvent' in window)){setError('Motion sensors are unavailable. Use QR pairing.');return;}
    try{
      const motion=DeviceMotionEvent as typeof DeviceMotionEvent & {requestPermission?:()=>Promise<string>};
      if(motion.requestPermission && await motion.requestPermission()!=='granted'){setError('Motion permission denied. Use QR pairing.');return;}
      start('tap');
    }catch{setError('Motion permission unavailable. Use QR pairing.');}
  }
  function confirmPhysicalTap(){
    if(tapState!=='match'||!challenge)return;
    ws.current?.send(JSON.stringify({type:'tap-confirm',challenge}));setTapState('confirmed');
  }
  function leave() {
    cleanup();
    clearReceived();
    setStatus('idle');
    setRoom('');
    setSelected([]);
    setQueueRows([]);
    setError('');
  }
  async function connectSpace(role:'host'|'guest'){
    if(status!=='idle')return;
    const key=spaceKey.trim().toLowerCase();
    if(!validSpaceKey(key)){setError('Enter your full 64-character personal key.');return;}
    try{start(role==='host'?'space-host':'space-join',await spaceId(key),key);setSpaceKey('');}catch{setError('Could not initialize personal space');}
  }
  function chooseHostFiles(files:File[]){
    const merged=[...hostFiles.current.values(),...files];
    if(merged.length>50||validateFileSelection(merged)){setError('Personal device catalog accepts up to 50 files within transfer limits.');return;}
    for(const file of files)hostFiles.current.set(crypto.randomUUID(),file);
    setHostCount(hostFiles.current.size);
    if(spaceAuth.current?.verified)publishCatalog();
  }
  function chooseFiles(files: File[]) {
    if (shieldBusy||batch.current || outbound.current || inbound.current) {
      setError('Finish the active transfer before changing the selected files.');
      return;
    }
    if (!files.length) return;
    const merged = appendSelection(selected,files);
    if (merged.error) { setError(merged.error); return; }
    setSelected(merged.files);
    setQueueRows([]);
    setError('');
  }
  async function offerNextFile() {
    const current = batch.current;
    if (!current || current.busy || outbound.current || inbound.current || dc.current?.readyState !== 'open') return;
    if (current.next >= current.files.length) {
      setRetryFiles(current.files.filter((_,i)=>!current.done.has(i)));
      batch.current = null;
      setTransfer('complete');
      return;
    }
    current.busy = true;
    const index = current.next;
    const file = current.files[index];
    setTransfer('hashing');
    markQueue(index, 'hashing', 0);
    setError('');
    try {
      const sha256 = await fileDigest(file);
      if (cancelled.current || batch.current !== current || dc.current?.readyState !== 'open') return;
      if (outbound.current || inbound.current) {return;}
      if(skipDuplicates && batchDigests.current.has(sha256+':'+file.size)){
        markQueue(index,'duplicate',0);current.done.add(index);current.next++;current.busy=false;
        setError('Skipped an identical file already verified in this batch: '+file.name);
        queueMicrotask(()=>void offerNextFile());return;
      }
      const meta: FileMeta = {
        type: 'meta',
        id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join(''),
        name: sanitizeFileName(file.name), size: file.size,
        mime: (file.type || 'application/octet-stream').slice(0, 120), sha256,
        ...(file.size > MEMORY_FILE_LIMIT ? {hashMode:'sha256-blocks-v1' as const} : {}),
        ...(peerDisk.current && file.size>0 && file.size<=MEMORY_FILE_LIMIT ? {storageMode:'disk-blocks-v1' as const} : {}),
      };
      outbound.current = { meta, file, started: false, index };
      current.next += 1;
      setTransfer('offered');
      markQueue(index, 'offered', 0);
      sendControl(meta);
    } catch (err) {
      if (batch.current === current) {
        markQueue(index, 'failed');
        stopBatch();
        setTransfer('');
        setError(err instanceof Error ? err.message : 'Could not hash the file');
      }
    } finally {
      current.busy = false;
      if (batch.current === current && !outbound.current && !inbound.current && dc.current?.readyState === 'open') queueMicrotask(()=>void offerNextFile());
    }
  }
  function offerFiles(){if(status==='connected')beginBatch(selected);}
  function beginBatch(files:File[]) {
    if (!files.length || shieldBusy || batch.current || outbound.current || inbound.current || dc.current?.readyState !== 'open' || (spaceAuth.current&&!spaceAuth.current.announced)) return;
    const problem = validateFileSelection(files);
    if (problem) { setError(problem); return; }
    cancelled.current = false;
    setError('');
    setVerifiedDigest('');
    batchDigests.current.clear();setVerifiedRows([]);
    setQueueRows(files.map(file => ({
      name: file.name, size: file.size, stage: 'queued' as const, progress: 0,
    })));
    setRetryFiles([]);pauseRef.current=false;setPaused(false);setRate(null);
    batch.current = { files: [...files], next: 0, busy: false,done:new Set() };
    void offerNextFile();
  }
  async function approve() {
    const record = inbound.current;
    if (!record || record.approved) return;
    record.approved = true;
    rateClock.current={time:performance.now(),bytes:0};setRate(null);
    setIncoming(null);
    setTransfer('receiving');
    if (record.meta.hashMode || record.meta.storageMode) {
      try {
        const disk = await DiskSink.open();
        if(inbound.current !== record) { void disk.dispose(); return; }
        record.disk = disk;
      } catch(err) { if(inbound.current === record) { inbound.current=null; setTransfer(''); setError(err instanceof Error?err.message:'Cannot open temporary storage'); sendControl({type:'reject',id:record.meta.id}); void offerNextFile(); } return; }
    }
    sendControl({ type: 'accept', id: record.meta.id });
    if (record.meta.size === 0) void finishIncoming(record);
  }
  function decline() {
    const record = inbound.current;
    if (!record) return;
    inbound.current = null;
    setIncoming(null);
    setTransfer('');
    sendControl({ type: 'reject', id: record.meta.id });
    void offerNextFile();
  }
  const statusLabels: Record<Status, string> = {
    idle: 'Not connected', connecting: 'Connecting to pairing service', waiting: 'Waiting for another device',
    pairing: 'Establishing encrypted channel', connected: 'Encrypted data channel active', disconnected: 'Peer disconnected',
  };
  const transferLabels: Record<Exclude<Transfer, ''>, string> = {
    hashing: 'Computing file integrity digest', offered: 'Waiting for receiver approval', sending: 'Sending file data',
    receiving: 'Receiving file data', verifying: 'Verifying file integrity', awaiting: 'Waiting for receiver integrity check',
    complete: 'Integrity verified — transfer complete',
  };
  const canOffer = !shieldBusy && status === 'connected' && selected.length > 0 && !batch.current && !outbound.current && !inbound.current && !['hashing','sending','verifying','awaiting','offered'].includes(transfer);
  async function shareInvite() {
    if (!pairLink) return;
    if (navigator.share) {
      try { await navigator.share({title:'Dropmess invite',text:'Join my private transfer room',url:pairLink}); return; }
      catch(err) { if(err instanceof Error && err.name === 'AbortError') return; }
    }
    await copyValue(pairLink,'link');
  }
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [scanOpen,setScanOpen]=useState(false);
  const [scanned,setScanned]=useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const uploadBusy = ['hashing', 'offered', 'sending', 'receiving', 'verifying', 'awaiting'].includes(transfer);
  async function copyValue(value: string, item: 'code' | 'link') {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(item);
      window.setTimeout(() => setCopied(previous => previous === item ? null : previous), 2200);
    } catch {
      setError('Could not copy automatically. Select the code or link and copy it manually.');
    }
  }
  useEffect(() => {
    if (!qrOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setQrOpen(false); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [qrOpen]);

  return <div className="app comic-app">
    <div className="page-confetti" aria-hidden="true"><i/><i/><i/><i/><i/><i/></div>
    <header className="top">
      <a className="brand" href="/" aria-label="DropMesh home">
        <span className="brandmark"><Link2 size={27} strokeWidth={3}/></span>
        <span className="wordmark">drop<span>mesh</span><small>PEER TO PEER · ZERO FLUFF</small></span>
      </a>
      <nav className="topright" aria-label="Main navigation">
        <button className={"view-tab "+(view==='transfer'?'active-tab':'')} onClick={()=>setView('transfer')}>Transfers</button><button className={"view-tab "+(view==='vault'?'active-tab':'')} onClick={()=>setView('vault')}>Private gallery</button>
        <span className="version">V1.0 <Star size={13} fill="currentColor"/></span>
      </nav>
    </header>

    <main>
      {view==='vault' && <section className="vault-workspace"><span className="eyebrow">PRIVATE MEDIA</span><h1>Your private gallery.</h1><CloudGallery received={receivedFiles}/><details className="legacy-vault"><summary>Advanced: local-only vault and backup restore</summary><p className="vault-note">This is your previous browser-only vault. Use the Cloud Gallery above for cross-device access. Existing local media is not deleted.</p><Vault received={receivedFiles}/></details></section>}
      <div hidden={view!=='transfer'}>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <span className="eyebrow"><Zap size={15} fill="currentColor"/> YOUR CROSS-DEVICE WORKSPACE <Sparkles size={15}/></span>
          <h1 id="hero-title">YOUR FILES.<br/><span className="title-outline">YOUR RULES.</span><span className="hero-period">✦</span></h1>
          <p>Move original-quality photos, videos and files between devices. Pair with a QR code or try DropTap. No account required.</p>
          <div className="hero-actions">
            <a className="hero-cta" href="#transfer-desk">START SHARING <ArrowDownRight size={19} strokeWidth={3}/></a>
            <span className="hero-side"><ShieldCheck size={19}/> Integrity verified</span>
          </div>
          <div className="scribble" aria-hidden="true">DIRECT TRANSFER <span>↗</span></div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="art-spark one">✦</div><div className="art-spark two">✳</div>
          <span className="comic-bubble bubble-up">4K! <i>⚡</i></span>
          <div className="art-device laptop"><div className="laptop-bar"><b/><b/><b/></div><div className="laptop-inner"><FolderOpen size={54} strokeWidth={2.3}/><span>ORIGINAL QUALITY</span></div></div>
          <div className="art-trail"><span>•</span><span>•</span><span>•</span><span>➜</span></div>
          <div className="art-device phone"><span className="phone-notch"/><div className="phone-inner"><CheckCircle2 size={44} strokeWidth={2.8}/><span>GOT IT!</span></div><span className="phone-home"/></div>
          <span className="comic-bubble bubble-down">DROP!</span>
          <div className="art-sticker">4K<small>ORIGINAL FILES</small></div>
        </div>
      </section>

      <div className="comic-ticker" aria-hidden="true"><span>✳ SCAN IT</span><span>✦ SEND IT</span><span>★ VERIFY IT</span><span>✳ NO SIGN-UP</span><span>✦ SCAN IT</span><span>★ SEND IT</span></div>

      <section className="device-radar personal-space"><div className="radar-head"><div><span className="micro-label">PERSONAL DEVICE SPACE</span><h2>Your own devices. One key.</h2><p>Access selected files on your online device. No account or remote cloud storage.</p></div><LockKeyhole size={26}/></div>
        {status==='idle'&&<><div className="space-key-row"><input type="password" aria-label="Permanent personal access key" autoComplete="off" value={spaceKey} onChange={e=>setSpaceKey(e.target.value)} placeholder="Enter permanent personal key"/><button className="mini-action" onClick={()=>setSpaceKey(makeSpaceKey())}>Generate key</button><button className="mini-action" disabled={!validSpaceKey(spaceKey)} onClick={()=>void navigator.clipboard.writeText(spaceKey).catch(()=>setError('Copy failed.'))}>Copy key</button></div><p className="vault-note">Back up your key somewhere safe before connecting. This is a separate 256-bit key, not the short room code. No key recovery.</p><div className="selection-tools media-tools"><button className="mini-action" disabled={!validSpaceKey(spaceKey)} onClick={()=>void connectSpace('host')}>Host my device</button><button className="mini-action" disabled={!validSpaceKey(spaceKey)} onClick={()=>void connectSpace('guest')}>Access my device</button></div></>}
        {spaceMode==='host'&&<><p>{spaceVerified?'Personal device authenticated.':'Keep this host tab open. Waiting for your other device.'}</p><input ref={spacePicker} type="file" multiple hidden onChange={e=>{chooseHostFiles(Array.from(e.target.files||[]));e.target.value=''}}/><div className="media-tools"><button className="mini-action" onClick={()=>spacePicker.current?.click()}>Choose files for remote access ({hostCount})</button><button className="mini-action" onClick={()=>{hostFiles.current.clear();setHostCount(0);if(spaceVerified)publishCatalog()}}>Stop sharing catalog</button></div></>}
        {spaceMode==='guest'&&<><p>{spaceVerified?'Personal device authenticated.':'Connecting to your online device…'}</p>{spaceVerified&&catalog.length===0&&<p>No files have been shared by the host.</p>}{catalog.map(f=><div className="batch-row" key={f.id}><span>{f.name} · {humanSize(f.size)}{preview?.id===f.id&&<img className="remote-preview" src={preview.src} alt="Remote photo preview"/>}</span><button className="mini-action" onClick={()=>{previewRequest.current=f.id;setPreviewPending(f.id);setPreview(null);sendControl({type:'space-preview-request',id:f.id});setTimeout(()=>{if(previewRequest.current===f.id){previewRequest.current='';setPreviewPending('');}},10000)}}>{previewPending===f.id?'Loading…':'Preview photo'}</button><button className="mini-action" disabled={!!inbound.current||!!outbound.current||!!batch.current} onClick={()=>sendControl({type:'space-get',id:f.id})}>Request download</button></div>)}</>}
        <p className="vault-note">Host must stay online. Only selected files are accessible; this is not always-online cloud storage. Requires updated signaling backend.</p>
      </section>
      <section className="desk" id="transfer-desk" aria-label="Transfer desk">
        <div className="desk-heading">
          <div><span className="micro-label">YOUR TRANSFER WORKSPACE</span><h2>Make a <em>drop.</em></h2></div>
          <div className={'desk-state ' + (status === 'connected' ? 'desk-state-live' : '')}><span className="statusdot"/>{status === 'connected' ? 'PEER CONNECTED' : status === 'idle' ? 'AWAITING CONNECTION' : statusLabels[status].toUpperCase()}</div>
        </div>
        <div className="workspace">
          <section className="panel primary" aria-label="Connect devices">
            <div className="panel-topline"><span className="num">01 / CONNECTION</span><span className="panel-doodle">✳</span></div>
            <div className="paneltitle"><div><h3>Connect a device<span className="heading-dot">.</span></h3><p>Create a temporary room or join an existing one.</p></div><div className="icon-burst"><QrCode size={29}/></div></div>
        <div className="pairing-options"><label>Device name <input maxLength={40} value={localName} onChange={e=>{setLocalName(e.target.value);if(status==='connected')sendControl({type:'hello',name:e.target.value,diskBlocks:!!navigator.storage?.getDirectory});}}/></label><button disabled={status!=='idle'} onClick={()=>void beginTap()}><Radio size={17}/> DropTap (experimental)</button></div>
        {tapState!=='off'&&<div className="tap-box" role="status">{tapState==='arming'?'Connecting to pairing service…':tapState==='armed'?'On both phones, enable DropTap and gently touch them together. Matching is experimental.':<><strong>Compare this code on both screens: {challenge}</strong><p>Only confirm if you recognize the other device and the codes match. This is not cryptographic identity verification.</p><button disabled={tapState==='confirmed'} onClick={confirmPhysicalTap}>{tapState==='confirmed'?'Waiting for other device…':'Codes match — connect'}</button></>}<button onClick={leave}>Cancel</button></div>}
            {status === 'idle' ? <div className="connect">
              <button className="mainbtn comic-button" onClick={() => start('create')}><span><Zap size={18} fill="currentColor"/> Create room</span><ArrowRight size={22}/></button>
              <div className="or"><span/> Join with a code <span/></div>
              <form className="join" onSubmit={e => { e.preventDefault(); if (isValidCode(input)) start('join', input); }}>
                <input aria-label="8-character pairing code" placeholder="Enter pairing code" value={input} maxLength={LEGACY_ROOM_LENGTH} onChange={e => {setScanned(false);setInput(e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, ''));}} spellCheck={false} autoComplete="off"/>
                <button className="join-btn" type="submit" aria-label="Join room" disabled={!isValidCode(input)}><ArrowRight size={21}/></button>
              </form>
              <button className="scan-join" type="button" onClick={()=>setScanOpen(true)}><ScanLine size={19}/> Scan QR code</button>{scanned&&<p className="scan-confirm" role="status">QR scanned. Check the room code and tap Join.</p>}
              <div className="little-note"><LockKeyhole size={16}/> Keep your room code private. Treat it like a one-time password.</div><details className="direct-pair"><summary>Direct pairing / server unavailable</summary><p>Exchange private invitation and response text using a trusted messaging channel. Both devices must be online. This does not bypass network restrictions.</p><button className="mini-action" onClick={()=>void manualHost()}>Create direct invitation</button><textarea aria-label="Paste direct invitation" placeholder="Paste invitation from your other device" value={manualIn} maxLength={40000} onChange={e=>setManualIn(e.target.value)}/><button className="mini-action" disabled={!manualIn.trim()} onClick={()=>void manualJoin()}>Create response</button></details>
            </div> : <div className="active">
              {room && <><div className="roomlabel">YOUR SECRET ROOM CODE <span>DON'T SHARE PUBLICLY</span></div>
                <div className="roomcode"><span>{room}</span><button aria-label="Copy pairing code" title="Copy pairing code" onClick={() => void copyValue(room, 'code')}>{copied === 'code' ? <Check size={22}/> : <Copy size={22}/>}</button></div>
                <div className="secret-hint"><Clock3 size={15}/> {room.length===12?'Existing server: 10-minute room expiry.':'New server: 5-minute room expiry.'}</div></>}
              {room && qr && <div className="qr-pair">
                <button className="qr-image-button" type="button" onClick={() => setQrOpen(true)} aria-label="Enlarge the pairing QR code"><img src={qr} alt="dropmess pairing QR code" width="144" height="144"/><span><ScanLine size={14}/> ENLARGE</span></button>
                <div className="qr-instructions"><span className="qr-sticker">PAIRING QR</span><strong><Smartphone size={16}/> Add your second device</strong><p>Scan the QR to fill the code, then tap Join. For phones, you'll need a deployed HTTPS URL.</p><button className="copy-link" onClick={() => void shareInvite()}>{copied === 'link' ? <Check size={15}/> : <Copy size={15}/>} {copied === 'link' ? 'COPIED!' : 'SHARE INVITE'}</button></div>
              </div>}
              <div className={'connection ' + (status === 'connected' ? 'connected' : '')}><span className="statusdot"/><div><strong>{status === 'connected' ? (peerName ? 'Connected to '+peerName : 'Devices connected') : statusLabels[status]}</strong><small>{status === 'connected' ? 'Your peer-to-peer channel is ready to send.' : 'Keep this tab open while pairing.'}</small></div></div>
              {manual&&status!=='connected'&&<div className="direct-pair"><p>{manualBusy?'Preparing direct connection…':manual==='host'?'Copy the invitation to your other device, then paste its response below.':'Copy your response to the device that created the invitation.'} Invitation expires after five minutes.</p>{manualOut&&<><textarea readOnly aria-label="Direct pairing packet" value={manualOut}/><button className="mini-action" onClick={()=>void navigator.clipboard.writeText(manualOut).catch(()=>setError('Select the text and copy manually.'))}>Copy {manual==='host'?'invitation':'response'}</button></>}{manual==='host'&&manualOut&&<><textarea aria-label="Paste direct response" placeholder="Paste response" value={manualIn} maxLength={40000} onChange={e=>setManualIn(e.target.value)}/><button className="mini-action" disabled={manualBusy||!manualIn.trim()} onClick={()=>void manualFinish()}>Connect directly</button></>}</div>}
              {signalNote&&<p className="file-hint" role="status">{signalNote}</p>}<button className="textbtn" onClick={leave}><X size={16}/> {status==='connecting'?'CANCEL CONNECTION':'LEAVE ROOM'}</button>
            </div>}
          </section>

          <section className="panel upload-panel" aria-label="Send a file">
            <div className="panel-topline"><span className="num">02 / FILE SELECTION</span><span className="panel-doodle">✦</span></div>
            <div className="paneltitle"><div><h3>Choose your files<span className="heading-dot">!</span></h3><p>Add up to 100 photos, videos or files. Receiver controls approval.</p></div><div className="icon-burst upload-burst"><FileUp size={28}/></div></div>
            <div className={'drop ' + (dragActive ? 'drag-active ' : '') + (status === 'connected' ? 'enabled' : '')}
              onDragEnter={e => { e.preventDefault(); setDragActive(true); }}
              onDragOver={e => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={e => { e.preventDefault(); if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragActive(false); }}
              onDrop={e => {e.preventDefault();setDragActive(false);chooseFiles(Array.from(e.dataTransfer.files));}}
              onClick={() => {if(!uploadBusy&&!shieldBusy&&!batch.current)mediaInput.current?.click()}} role="button" tabIndex={0}
              onKeyDown={e => {if (e.key === 'Enter' || e.key === ' ') { e.preventDefault();if(!uploadBusy&&!shieldBusy&&!batch.current)mediaInput.current?.click(); }}}
              aria-label={selected.length ? `${selected.length} selected files, click to add more` : 'Choose photos to send'}>
              <input ref={fileInput} type="file" multiple hidden onClick={e=>e.stopPropagation()} onChange={e => {
                chooseFiles(Array.from(e.target.files || []));
                e.target.value = '';
              }}/>
              <div className="drop-illustration"><span className="drop-rays">✳</span><FolderOpen size={44} strokeWidth={2}/><span className="drop-plus">+</span></div>
              {selected.length ? <><strong className="filename">{selected.length} FILES SELECTED</strong><span className="drop-sub">{humanSize(selected.reduce((sum, file) => sum + file.size, 0))} · CLICK TO ADD MORE</span></> : <><strong>{dragActive ? 'Release to add files' : 'Drag files here'}</strong><span className="drop-sub">or click to select multiple photos</span></>}
            </div>
            <div className="selection-tools media-tools"><input ref={el=>{folderInput.current=el;if(el)el.setAttribute('webkitdirectory','')}} type="file" multiple hidden onChange={e=>{chooseFiles(Array.from(e.target.files||[]));e.target.value=''}}/><button type="button" className="mini-action" disabled={uploadBusy||shieldBusy||!!batch.current} onClick={()=>folderInput.current?.click()}>+ Folder files</button><input ref={mediaInput} type="file" accept="image/*" multiple hidden onChange={e=>{chooseFiles(Array.from(e.target.files||[]));e.target.value=''}}/><button type="button" className="mini-action" disabled={uploadBusy||!!batch.current} onClick={()=>mediaInput.current?.click()}>+ Photos</button><input ref={videoInput} type="file" accept="video/*" multiple hidden onChange={e=>{chooseFiles(Array.from(e.target.files||[]));e.target.value=''}}/><button type="button" className="mini-action" disabled={uploadBusy||shieldBusy||!!batch.current} onClick={()=>videoInput.current?.click()}>+ Videos</button><button type="button" className="mini-action" disabled={uploadBusy||!!batch.current} onClick={()=>fileInput.current?.click()}>+ Any files</button></div>
            {selected.length > 0 && <div className="batch-selected" aria-label="Files ready to send">
              {selected.map((file, index) => <div key={index}><span className="selected-file"><MediaThumb file={file}/><span>{index + 1}. {file.name}</span></span><span>{humanSize(file.size)} <button type="button" className="mini-action" disabled={uploadBusy||shieldBusy||!!batch.current||!!inbound.current} aria-label={'Remove '+file.name} onClick={()=>setSelected(prev=>prev.filter((_,i)=>i!==index))}><X size={15}/></button></span></div>)}
              <div className="selection-tools"><button type="button" className="mini-action" disabled={uploadBusy||!!batch.current} onClick={()=>mediaInput.current?.click()}>+ Add more photos</button><button type="button" className="mini-action" disabled={uploadBusy||shieldBusy||!!batch.current} onClick={()=>videoInput.current?.click()}>+ Add more videos</button><button type="button" className="mini-action" disabled={uploadBusy||shieldBusy||!!batch.current} onClick={()=>setSelected([])}>Clear selection</button></div>
            </div>}
            {selected.length>1&&<div className="privacy-tools"><strong>DropClean / Duplicate scan</strong><p>Compare selected file content, then remove repeated selections only. Never deletes originals.</p><button className="mini-action" disabled={shieldBusy||uploadBusy||!!batch.current} onClick={()=>void scanDuplicates()}>Scan identical files</button>{cleanNote&&<p role="status">{cleanNote}</p>}</div>}
            {selected.length>0&&<div className="privacy-tools"><strong>DropShield / JPEG privacy</strong><p>Inspect JPEG metadata or remove EXIF/XMP/IPTC segments before sharing. No pixel re-encoding; orientation may change. Other formats are not inspected. Folder selection sends individual files, not directory structure.</p><button className="mini-action" disabled={shieldBusy||uploadBusy||!!batch.current} onClick={()=>void scanPrivacy(false)}>Inspect metadata</button><button className="mini-action" disabled={shieldBusy||uploadBusy||!!batch.current} onClick={()=>{if(window.confirm('Remove JPEG metadata from selected copies? Original files will not change. Orientation may change.'))void scanPrivacy(true)}}>Clean selected JPEGs</button>{shieldNote&&<p role="status">{shieldNote}</p>}</div>}
            <label className="option-line"><input type="checkbox" checked={skipDuplicates} disabled={uploadBusy||!!batch.current} onChange={e=>setSkipDuplicates(e.target.checked)}/> Skip identical files already verified in this batch</label>
            <div className="filebottom"><span><ShieldCheck size={17}/> Integrity digest per file</span><span>Up to 100 files · browser storage limits apply</span></div>
            <button className="sendbtn comic-button" onClick={offerFiles} disabled={!canOffer}><span><Send size={19}/> {uploadBusy || batch.current ? 'BATCH IN PROGRESS…' : 'Send files'}</span><ArrowRight size={21}/></button>
            {queueRows.length > 0 && <div className="batch-results" aria-label="File transfer queue">
              <strong>TRANSFER QUEUE — {queueRows.filter(row => row.stage === 'verified').length}/{queueRows.length} VERIFIED</strong>
              {queueRows.map((row, index) => <div className="batch-row" key={index}>
                <span className="batch-name">{row.name}</span>
                <span>{row.stage.toUpperCase()} {row.progress ? row.progress + '%' : ''}</span>
              </div>)}
            </div>}
            {retryFiles.length>0&&<div className="retry-box"><strong>{retryFiles.length} unfinished files available to retry</strong><p>Reconnect to the same recipient and retry. Completed files are skipped; an interrupted file restarts from its beginning.</p><button className="mini-action" disabled={status!=='connected'||uploadBusy||!!batch.current||!!inbound.current} onClick={()=>beginBatch(retryFiles)}>Retry unfinished files</button><button className="mini-action" onClick={()=>setRetryFiles([])}>Dismiss</button></div>}
            {status !== 'connected' && <p className="file-hint">Connect a device to begin your transfer.</p>}
          </section>
        </div>
        {status==='connected'&&<><section className="notice clipboard-panel"><h3>DropPulse / Network diagnostics</h3><p>Path: {pulse?.path||'Measuring'} · Round-trip latency: {pulse?.rtt==null?'Unavailable':pulse.rtt+' ms'} · Queued data: {humanSize(pulse?.buffer||0)}</p><p>These are browser-reported measurements, not a Wi-Fi speed test. Some networks require a relay.</p></section><CameraLink handler={cameraHandler} send={sendControl}/></>}
        {status==='connected'&&<section className="notice clipboard-panel"><h3>File requests & receiving</h3><p>Request photos or documents from your connected device. No remote file access is granted.</p><input aria-label="File request" className="request-input" maxLength={500} value={requestText} onChange={e=>setRequestText(e.target.value)} placeholder="e.g. Send me today's photos"/><button disabled={!requestText.trim()} onClick={()=>{sendControl({type:'file-request',text:requestText});setRequestText('')}}>Request files</button>{peerRequest&&<p><strong>Peer requests:</strong> {peerRequest} <button onClick={()=>{setPeerRequest('');fileInput.current?.click()}}>Choose files</button></p>}<label className="option-line"><input type="checkbox" checked={sessionConsent} onChange={e=>{sessionConsentRef.current=e.target.checked;setSessionConsent(e.target.checked)}}/> Accept files automatically from this connected device until disconnect</label><p>Only enable for a device you recognize. This is session consent, not permanent identity authentication.</p>{deviceIdentity&&<div className="trust-device"><p>Authenticated personal device · fingerprint {deviceIdentity.id.slice(0,12)}…</p><button className="mini-action" onClick={toggleTrust}>{trusted?'Forget trusted device / stop auto-accept':'Remember this device and auto-accept'}</button><p>Trust is saved only on this browser and scoped to your personal key. Forget it here or clear site data to revoke.</p></div>}</section>}
        {status==='connected'&&<section className="notice clipboard-panel"><h3><Clipboard size={19}/> Universal clipboard</h3><p>Send text or a link to your connected peer. Nothing is copied automatically.</p><textarea aria-label="Text to share" maxLength={2000} value={clipboardText} onChange={e=>setClipboardText(e.target.value)}/><button disabled={!clipboardText.trim()} onClick={()=>sendControl({type:'clipboard',text:clipboardText})}>Send text</button>{peerText&&<div className="peer-text"><p>{peerText}</p><button onClick={()=>void navigator.clipboard.writeText(peerText).catch(()=>setError('Copy failed; select and copy the text manually.'))}>Copy received text</button></div>}</section>}
        {incoming && <section className="notice incoming" role="status"><div className="notice-icon"><FileUp size={25}/></div><div className="notice-copy"><span className="micro-label">Incoming transfer</span><strong>{incoming.name}</strong><p>{humanSize(incoming.size)} · Sender-provided digest: {incoming.sha256.slice(0, 16)}…</p></div><div className="notice-actions"><button className="accept" onClick={approve}><Check size={18}/> ACCEPT</button><button className="decline" aria-label="Decline file" onClick={decline}><X size={19}/></button></div></section>}
        {transfer && <section className={'notice progress ' + (transfer === 'complete' ? 'is-complete' : '')} role="status" aria-live="polite">
          <div className="progressHead"><div><span className="micro-label">{transfer === 'complete' ? 'TRANSFER COMPLETE' : 'TRANSFER STATUS'}</span><strong>{transferLabels[transfer]}</strong></div><span className="progressNum">{progress}%</span></div>
          <div className="progressBar" role="progressbar" aria-label="Transfer progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><i style={{ width: progress + '%' }}/></div>
          {(transfer==='sending'||transfer==='receiving')&&rate&&!paused&&<p className="transfer-rate">{humanSize(rate.bytesPerSecond)}/s · {Math.ceil(rate.remaining)} seconds estimated remaining</p>}
          {transfer==='sending'&&<button className="mini-action" onClick={()=>{pauseRef.current=!pauseRef.current;setPaused(pauseRef.current);setRate(null)}}>{paused?'Resume transfer':'Pause transfer'}</button>}
          {verifiedDigest && <p className="digest">Integrity digest <code>{verifiedDigest}</code></p>}

        </section>}
        {receivedFiles.length > 0 && <section className="batch-results received-results" aria-label="Verified received files">
          <strong>VERIFIED DOWNLOADS — {receivedFiles.length} FILE{receivedFiles.length === 1 ? '' : 'S'}</strong><div className="media-tools"><button className="mini-action" disabled={zipBusy} onClick={()=>void downloadAll()}>{zipBusy?'Creating ZIP…':'Download all as ZIP'}</button></div>
          {receivedFiles.map(file => <div className="batch-row" key={file.id}>
            <span className="batch-name">{file.name} ({humanSize(file.size)}) · {file.blockHash ? 'Block digest' : 'SHA-256'}</span>
            <span className="receive-actions"><a href={file.url} download={file.name} className="batch-download"><Download size={16}/> Download</a><button className="mini-action" disabled={zipBusy} onClick={()=>removeReceived(file)} title="Remove temporary copy after saving">Remove</button></span>
          </div>)}
          <p>Small files use SHA-256; large files use an ordered SHA-256 block digest. Both include a size check. Save downloads before removing temporary copies. Fallback memory-backed files: {humanSize(memoryBytes.current)} / 200 MiB.</p>
        </section>}
        {verifiedRows.length>0&&<section className="batch-results received-results"><strong>DROP SPACE / TRANSFER RECEIPT</strong><p>{verifiedRows.length} receiver-verified files · {humanSize(verifiedRows.reduce((n,f)=>n+f.size,0))} reported transferred. Confirm files are saved on your other device before manually deleting originals.</p><button className="mini-action" onClick={exportReceipt}>Export verification receipt</button></section>}
        <section className="batch-results received-results"><strong>TRANSFER HISTORY</strong><label className="option-line"><input type="checkbox" checked={rememberHistory} onChange={e=>setHistoryEnabled(e.target.checked)}/> Keep file names, sizes and dates on this browser</label><p>Optional local history only. No file contents or secret keys are stored. Turn off to erase saved history.</p>{rememberHistory&&history.map((f,i)=><div className="batch-row" key={i}><span>{f.name} · {humanSize(f.size)}</span><span>{f.direction} · {new Date(f.at).toLocaleString()}</span></div>)}</section>
        {error && <div className="error" role="alert"><AlertTriangle size={20}/><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={18}/></button></div>}
        <div className="safety-line"><ShieldCheck size={17}/><span>Built for file integrity, not identity verification. Share only with someone you trust.</span><button type="button" onClick={() => setShowHelp(!showHelp)} aria-expanded={showHelp}>HOW SAFE IS IT? <ChevronDown size={15}/></button></div>
        {showHelp && <div className="safety-extra">WebRTC encrypts the data channel; SHA-256 detects changes relative to the hash supplied by the sender. Room codes are bearer secrets, not identity proof. There is currently no TURN relay, so some networks cannot connect. Never use this beta for sensitive files.</div>}
      </section>

      <section className="features" aria-label="Features">
        <div className="feature-card lime"><ShieldCheck size={27}/><strong>INTEGRITY CHECKED</strong><p>Small files use SHA-256; large files use verified block digests.</p><span>✦</span></div>
        <div className="feature-card pink"><Link2 size={27}/><strong>DIRECT CHANNEL</strong><p>Files travel over the peer connection, not our app server.</p><span>✳</span></div>
        <div className="feature-card blue"><QrCode size={27}/><strong>QUICK PAIRING</strong><p>Pair with QR, a room code or experimental DropTap.</p><span>★</span></div>
      </section>

      <section className="how" aria-label="How it works"><div className="how-head"><span className="eyebrow">HOW IT WORKS</span><h2>Three steps. <span>One connection.</span></h2></div>
        <div className="steps">
          <div><span className="step-tag">01</span><QrCode size={31}/><h3>SCAN THE CODE</h3><p>Open a temporary room and invite your other device.</p></div>
          <div><span className="step-tag">02</span><MousePointerClick size={31}/><h3>SAY YES</h3><p>The receiver must approve before file data is sent.</p></div>
          <div><span className="step-tag">03</span><BadgeCheck size={31}/><h3>CHECK THE BYTES</h3><p>Download only after the received file passes verification.</p></div>
        </div>
      </section>
      </div>
    </main>
    <footer><span className="footer-brand">DROP<span>MESH</span> <span className="footer-star">✳</span></span><span>MADE TO MOVE FILES, NOT COLLECT THEM.</span><span>v1.0 · BETA · PRIVATE GALLERY</span></footer>
    {scanOpen&&status==='idle'&&<QrScanner onClose={()=>setScanOpen(false)} onScan={code=>{setInput(code);setScanned(true);setScanOpen(false);setError('')}}/>}
    {qrOpen && qr && <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setQrOpen(false); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Enlarged QR pairing code"><div className="modal-header"><span>Pair your device</span><button onClick={() => setQrOpen(false)} aria-label="Close QR code"><X size={21}/></button></div><img src={qr} alt="Large QR code for pairing"/><p>Anyone with this code can attempt to join. Only share privately.</p><button className="mainbtn comic-button" onClick={() => void copyValue(pairLink, 'link')}>{copied === 'link' ? <Check size={19}/> : <Copy size={19}/>} {copied === 'link' ? 'LINK COPIED!' : 'COPY INVITE LINK'}</button></div>
    </div>}
  </div>;
}

if(import.meta.env.PROD&&'serviceWorker' in navigator)window.addEventListener('load',()=>{void navigator.serviceWorker.register('/sw.js').catch(()=>{})});
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
