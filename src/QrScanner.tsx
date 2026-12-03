import {useEffect,useRef,useState} from 'react';
import jsQR from 'jsqr';
import {X,ScanLine,Camera,ImagePlus} from 'lucide-react';
import {codeFromScannedQr} from './lib/protocol';

type Props={onClose:()=>void;onScan:(code:string)=>void};
export function QrScanner({onClose,onScan}:Props){
 const video=useRef<HTMLVideoElement>(null),canvas=useRef<HTMLCanvasElement|null>(null),stream=useRef<MediaStream|null>(null);
 const generation=useRef(0),mounted=useRef(false),frame=useRef<number|null>(null),closeButton=useRef<HTMLButtonElement>(null);
 const [running,setRunning]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('Start the camera or choose a screenshot of the pairing QR.');
 const scanCallback=useRef(onScan);scanCallback.current=onScan;
 const closeCallback=useRef(onClose);closeCallback.current=onClose;
 function stop(){
   generation.current++;if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;
   stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;if(video.current)video.current.srcObject=null;
 }
 useEffect(()=>{mounted.current=true;closeButton.current?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape')closeCallback.current()};const hidden=()=>{if(document.hidden){stop();setRunning(false);setBusy(false);setNote('Camera paused. Start it again when ready.');}};document.addEventListener('keydown',key);document.addEventListener('visibilitychange',hidden);return()=>{mounted.current=false;stop();document.removeEventListener('keydown',key);document.removeEventListener('visibilitychange',hidden);};},[]);
 function decode(source:CanvasImageSource,width:number,height:number){
   if(!width||!height)return false;
   const c=canvas.current??(canvas.current=document.createElement('canvas'));const ratio=Math.min(1,1600/Math.max(width,height));c.width=Math.max(1,Math.round(width*ratio));c.height=Math.max(1,Math.round(height*ratio));
   const ctx=c.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('Image scanning is not supported in this browser.');
   ctx.drawImage(source,0,0,c.width,c.height);const image=ctx.getImageData(0,0,c.width,c.height);const result=jsQR(image.data,image.width,image.height,{inversionAttempts:'attemptBoth'});
   if(!result)return false;const code=codeFromScannedQr(result.data,location.origin);
   if(!code){setNote('Not a valid DropMesh pairing QR. Try the QR displayed on your other device.');return false;}
   stop();setRunning(false);setBusy(false);scanCallback.current(code);return true;
 }
 async function start(){
   stop();const token=generation.current;setBusy(true);setRunning(false);setNote('Waiting for camera permission…');
   try{
    if(!navigator.mediaDevices?.getUserMedia)throw Error('Camera scanning requires HTTPS and a supported browser. Try uploading a QR image.');
    const media=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});
    if(!mounted.current||generation.current!==token){media.getTracks().forEach(t=>t.stop());return;}
    stream.current=media;const el=video.current;if(!el)throw Error('Camera view unavailable');el.srcObject=media;await el.play();
    if(!mounted.current||generation.current!==token)return;
    setRunning(true);setBusy(false);setNote('Point the camera at the other device’s DropMesh QR code.');
    let last=0;const tick=(time:number)=>{if(!mounted.current||generation.current!==token)return;try{if(time-last>=180&&el.readyState>=2){last=time;if(decode(el,el.videoWidth,el.videoHeight))return;}}catch{stop();setRunning(false);setNote('Camera scanning failed. Upload a QR image instead.');return;}frame.current=requestAnimationFrame(tick);};frame.current=requestAnimationFrame(tick);
   }catch(e){if(mounted.current&&generation.current===token){stop();setRunning(false);setBusy(false);setNote(e instanceof Error&&e.name==='NotAllowedError'?'Camera permission denied. Allow camera access or upload a QR image.':e instanceof Error?e.message:'Camera unavailable. Upload a QR image.');}}
 }
 async function upload(file:File){
   stop();const token=generation.current;setRunning(false);setBusy(true);setNote('Reading QR image…');let url='';
   try{if(!file.type.startsWith('image/')||file.size>20*1024**2)throw Error('Choose an image of up to 20 MiB.');url=URL.createObjectURL(file);const image=new Image();await new Promise<void>((resolve,reject)=>{image.onload=()=>resolve();image.onerror=()=>reject(Error('Could not open this image.'));image.src=url;});if(!mounted.current||generation.current!==token)return;if(image.naturalWidth*image.naturalHeight>40_000_000)throw Error('Image too large. Crop around the QR code and retry.');if(!decode(image,image.naturalWidth,image.naturalHeight))setNote('No valid DropMesh QR found. Try a clear screenshot or enter the code manually.');}
   catch(e){if(mounted.current&&generation.current===token)setNote(e instanceof Error?e.message:'Image scanning failed.');}finally{if(url)URL.revokeObjectURL(url);if(mounted.current&&generation.current===token)setBusy(false);}
 }
 return <div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><div className="modal qr-scanner" role="dialog" aria-modal="true" aria-labelledby="scan-title"><div className="modal-header"><span id="scan-title">SCAN PAIRING QR</span><button ref={closeButton} onClick={onClose} aria-label="Close QR scanner"><X size={21}/></button></div><div className="scanner-view"><video ref={video} autoPlay playsInline muted hidden={!running}/>{running?<div className="scanner-target" aria-hidden="true"/>:<ScanLine size={66}/>}</div><p role="status">{note}</p><div className="scanner-actions"><button className="mainbtn comic-button" disabled={busy} onClick={()=>{if(running){stop();setRunning(false);setNote('Camera stopped.');}else void start()}}><Camera size={18}/>{running?'Stop camera':'Start camera'}</button><label className="mini-action scanner-upload"><ImagePlus size={17}/> Upload QR image<input type="file" accept="image/*" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void upload(f)}}/></label></div><p className="vault-note">Scanning happens on this device. Camera images are not uploaded. You confirm the room before joining.</p></div></div>;
}
