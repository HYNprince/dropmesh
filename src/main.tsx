import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import QRCode from 'qrcode';
import {
  ArrowRight, ArrowDownRight, AlertTriangle, BadgeCheck, Check, CheckCircle2, ChevronDown, Clock3, Copy, Download, FileUp, FolderOpen,
  Link2, LockKeyhole, MousePointerClick, QrCode, ScanLine, Send, ShieldCheck, Smartphone, Sparkles, Star, X, Zap,
} from 'lucide-react';
import {
  CHUNK_SIZE, MAX_BUFFERED, MAX_BATCH_BYTES, MAX_BATCH_FILES, ROOM_LENGTH, codeFromHash,
  humanSize, isValidCode, pairingUrl, parseMeta, sanitizeFileName, fileDigest, verifyReceivedParts, validateFileSelection,
  MEMORY_FILE_LIMIT, MEMORY_SESSION_LIMIT, BLOCK_SIZE,
  type FileMeta,
} from './lib/protocol';
import { DiskSink } from './lib/disk';
import './style.css';

type Status = 'idle' | 'connecting' | 'waiting' | 'pairing' | 'connected' | 'disconnected';
type Transfer = '' | 'hashing' | 'offered' | 'sending' | 'receiving' | 'verifying' | 'awaiting' | 'complete';
type Signal = { type: 'offer' | 'answer' | 'candidate'; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
type ServerMessage = { type: string; room?: string; initiator?: boolean; data?: Signal; message?: string };
type Control = { type: string; id?: string } & Record<string, unknown>;
type Outbound = { meta: FileMeta; file: File; started: boolean; index: number; acked?: number; waitingFor?: number };
type QueueStage = 'queued' | 'hashing' | 'offered' | 'sending' | 'awaiting' | 'verified' | 'rejected' | 'failed';
type QueueItem = { name: string; size: number; stage: QueueStage; progress: number };
type Batch = { files: File[]; next: number; busy: boolean };
type ReceivedItem = { id: string; name: string; url: string; sha256: string; size: number; mime: string; blockHash: boolean };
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

function App() {
  const [room, setRoom] = useState('');
  const [input, setInput] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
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
  const outbound = useRef<Outbound | null>(null);
  const inbound = useRef<Inbound | null>(null);
  const cancelled = useRef(false);
  const downloadUrls = useRef<string[]>([]);
  const receivedBytes = useRef(0);
  const memoryBytes = useRef(0);
  const diskFiles = useRef<DiskSink[]>([]);
  const batch = useRef<Batch | null>(null);
  const connectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearTimers() {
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
    for (const disk of diskFiles.current) void disk.dispose();
    diskFiles.current = [];
    setReceivedFiles([]);
    setVerifiedDigest('');
  }
  function markQueue(index: number, stage: QueueStage, progress?: number) {
    setQueueRows(rows => rows.map((item, i) => i === index
      ? { ...item, stage, progress: progress ?? item.progress }
      : item));
  }
  function stopBatch() {
    batch.current = null;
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
    setProgress(0);
  }
  function cleanup() {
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
      history.replaceState(null, '', location.pathname + location.search);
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
  function initializePeer(): RTCPeerConnection {
    pc.current?.close();
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    pc.current = peer;
    peer.onicecandidate = e => {
      if (e.candidate) signal({ type: 'candidate', candidate: e.candidate.toJSON() });
    };
    peer.onconnectionstatechange = () => {
      if (peer !== pc.current) return;
      if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
        setStatus('disconnected');
        resetTransfer();
        setError('Peer connection lost. Try another room or network.');
      }
    };
    peer.ondatachannel = e => configureChannel(e.channel);
    return peer;
  }
  async function finishIncoming(record: Inbound) {
    if (inbound.current !== record || !record.approved || record.verifying) return;
    record.verifying = true;
    setTransfer('verifying');
    try {
      const blob = record.disk ? await record.disk.finish() : await verifyReceivedParts(record.parts, record.meta);
      if (record.disk && (blob.size !== record.meta.size || await fileDigest(blob) !== record.meta.sha256)) throw new Error('Large-file block digest or size mismatch');
      const actual = record.meta.sha256;
      if (inbound.current !== record) return;
      record.parts = [];
      inbound.current = null;
      setIncoming(null);
      const url = URL.createObjectURL(blob);
      downloadUrls.current.push(url);
      receivedBytes.current += blob.size;
      if (record.disk) diskFiles.current.push(record.disk); else memoryBytes.current += blob.size;
      setReceivedFiles(previous => [...previous, {
        id: record.meta.id, name: record.meta.name, url, sha256: actual, size: blob.size, mime: record.meta.mime, blockHash: !!record.meta.hashMode,
      }]);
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
  async function transmit(record: Outbound) {
    const channel = dc.current;
    if (!channel || channel.readyState !== 'open' || outbound.current !== record) return;
    setTransfer('sending');
    markQueue(record.index, 'sending', 0);
    setProgress(0);
    try {
      let offset = 0;
      let lastPct = -1;
      while (offset < record.file.size) {
        if (outbound.current !== record || cancelled.current || channel.readyState !== 'open') throw new Error('Transfer interrupted');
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
        if (record.meta.hashMode && (next % BLOCK_SIZE === 0 || next === record.file.size)) record.waitingFor = next;
        channel.send(buffer);
        offset = next;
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
  function handleControl(message: Control) {
    if (message.type === 'meta') {
      const meta = parseMeta(message);
      if (!meta) { setError('Rejected invalid file metadata'); return; }
      if (inbound.current || outbound.current ||
          downloadUrls.current.length >= MAX_BATCH_FILES ||
          receivedBytes.current + meta.size > MAX_BATCH_BYTES ||
          (!meta.hashMode && memoryBytes.current + meta.size > MEMORY_SESSION_LIMIT)) {
        sendControl({ type: 'reject', id: meta.id }); return;
      }
      inbound.current = { meta, approved: false, parts: [], bytes: 0, verifying: false };
      setIncoming(meta);
      setTransfer('');
      setProgress(0);
      return;
    }
    const id = message.id;
    if (typeof id !== 'string') return;
    const out = outbound.current;
    if (message.type === 'block-ack' && out?.meta.id === id && out.started && out.meta.hashMode && typeof message.bytes === 'number' && message.bytes === out.waitingFor) { out.acked = message.bytes; return; }
    if (message.type === 'accept' && out?.meta.id === id) {
      if (out.started) return;
      out.started = true;
      void transmit(out);
    } else if (message.type === 'reject' && out?.meta.id === id) {
      outbound.current = null;
      markQueue(out.index, 'rejected');
      setTransfer('');
      setError('Receiver declined ' + out.meta.name + '. Continuing with the next file.');
      void offerNextFile();
    } else if (message.type === 'verified' && out?.meta.id === id && out.started) {
      outbound.current = null;
      markQueue(out.index, 'verified', 100);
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
    if (!record || !record.approved || record.verifying || record.writing || data.byteLength === 0 || data.byteLength > CHUNK_SIZE || record.bytes + data.byteLength > record.meta.size || (record.meta.hashMode && !record.disk)) {
      setError('Unexpected file data; closed the connection.');
      dc.current?.close();
      return;
    }
    if (record.disk && Math.floor(record.bytes / BLOCK_SIZE) !== Math.floor((record.bytes + data.byteLength - 1) / BLOCK_SIZE)) { setError('Invalid block boundary'); dc.current?.close(); return; }
    record.parts.push(data);
    record.bytes += data.byteLength;
    setProgress(record.meta.size ? Math.round(100 * record.bytes / record.meta.size) : 100);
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
    channel.onopen = () => {
      if (peerTimer.current) clearTimeout(peerTimer.current);
      peerTimer.current = null;
      setStatus('connected');
      setError('');
    };
    channel.onclose = () => {
      if (channel !== dc.current) return;
      resetTransfer();
      setStatus(s => s === 'connected' ? 'disconnected' : s);
    };
    channel.onerror = () => setError('Data channel error');
    channel.onmessage = e => {
      if (typeof e.data === 'string') {
        if (e.data.length > 4096) return;
        try { const parsed: unknown = JSON.parse(e.data); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) handleControl(parsed as Control); }
        catch { setError('Ignored invalid control message'); }
      } else if (e.data instanceof ArrayBuffer) handleBinary(e.data);
    };
  }
  function start(mode: 'create' | 'join', code?: string) {
    const configError = validateSignalUrl();
    if (configError) { setError(configError); setStatus('idle'); return; }
    if (mode === 'join' && (!code || !isValidCode(code))) { setError('Enter a valid 12-character pairing code.'); return; }
    cleanup();
    cancelled.current = false;
    clearReceived();
    setQueueRows([]);
    setRoom('');
    setError('');
    setStatus('connecting');
    if (mode === 'join') setRoom(code!);
    let socket: WebSocket;
    try { socket = new WebSocket(SIGNAL_URL); }
    catch { setStatus('idle'); setError('Invalid signaling server URL.'); return; }
    ws.current = socket;
    connectionTimer.current = setTimeout(() => {
      if (ws.current === socket && socket.readyState !== WebSocket.OPEN) {
        socket.close();
        setStatus('idle');
        setError('Signaling connection timed out.');
      }
    }, 15_000);
    socket.onopen = () => {
      if (connectionTimer.current) clearTimeout(connectionTimer.current);
      connectionTimer.current = null;
      socket.send(JSON.stringify(mode === 'create' ? { type: 'create' } : { type: 'join', room: code }));
    };
    socket.onerror = () => { if (socket === ws.current) setError('Cannot reach signaling server. Verify your server URL and network.'); };
    socket.onclose = () => {
      if (socket !== ws.current) return;
      if (connectionTimer.current) clearTimeout(connectionTimer.current);
      connectionTimer.current = null;
      setStatus(s => s === 'connected' ? s : 'idle');
      setError(previous => previous || 'Signaling disconnected; restart pairing if needed.');
    };
    socket.onmessage = async e => {
      if (socket !== ws.current) return;
      let message: ServerMessage;
      try { message = JSON.parse(e.data); } catch { return; }
      try {
        if (message.type === 'error') {
          setError(message.message || 'Server error');
          setStatus(current => current === 'connected' ? current : 'idle');
        } else if (message.type === 'room-created' && message.room && isValidCode(message.room)) {
          setRoom(message.room);
          setStatus('waiting');
        } else if (message.type === 'joined') {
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
          if (message.initiator) {
            configureChannel(peer.createDataChannel('dropmesh-v2', { ordered: true }));
            await peer.setLocalDescription(await peer.createOffer());
            if (peer.localDescription) signal({ type: 'offer', sdp: peer.localDescription });
          }
        } else if (message.type === 'signal' && message.data && pc.current) {
          const peer = pc.current;
          if (message.data.type === 'offer' && message.data.sdp) {
            await peer.setRemoteDescription(message.data.sdp);
            await peer.setLocalDescription(await peer.createAnswer());
            if (peer.localDescription) signal({ type: 'answer', sdp: peer.localDescription });
          } else if (message.data.type === 'answer' && message.data.sdp) {
            await peer.setRemoteDescription(message.data.sdp);
          } else if (message.data.type === 'candidate' && message.data.candidate) {
            if (peer.remoteDescription) await peer.addIceCandidate(message.data.candidate);
            else candidates.current.push(message.data.candidate);
          }
          if (peer.remoteDescription) {
            for (const candidate of candidates.current.splice(0)) await peer.addIceCandidate(candidate);
          }
        }
      } catch {
        setError('Connection negotiation failed. Try a fresh room.');
      }
    };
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
  function chooseFiles(files: File[]) {
    if (batch.current || outbound.current || inbound.current) {
      setError('Finish the active transfer before changing the selected files.');
      return;
    }
    if (!files.length) { setSelected([]); setQueueRows([]); return; }
    const problem = validateFileSelection(files);
    if (problem) { setError(problem); return; }
    setSelected(files);
    setQueueRows([]);
    setError('');
  }
  async function offerNextFile() {
    const current = batch.current;
    if (!current || current.busy || outbound.current || inbound.current || dc.current?.readyState !== 'open') return;
    if (current.next >= current.files.length) {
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
      if (outbound.current || inbound.current) return;
      const meta: FileMeta = {
        type: 'meta',
        id: [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join(''),
        name: sanitizeFileName(file.name), size: file.size,
        mime: (file.type || 'application/octet-stream').slice(0, 120), sha256,
        ...(file.size > MEMORY_FILE_LIMIT ? {hashMode:'sha256-blocks-v1' as const} : {}),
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
    }
  }
  function offerFiles() {
    if (status !== 'connected' || !selected.length || batch.current || outbound.current || inbound.current ||
        dc.current?.readyState !== 'open') return;
    const problem = validateFileSelection(selected);
    if (problem) { setError(problem); return; }
    cancelled.current = false;
    setError('');
    setVerifiedDigest('');
    setQueueRows(selected.map(file => ({
      name: file.name, size: file.size, stage: 'queued' as const, progress: 0,
    })));
    batch.current = { files: [...selected], next: 0, busy: false };
    void offerNextFile();
  }
  async function approve() {
    const record = inbound.current;
    if (!record || record.approved) return;
    record.approved = true;
    setIncoming(null);
    setTransfer('receiving');
    if (record.meta.hashMode) {
      try {
        const disk = await DiskSink.open();
        if(inbound.current !== record) { void disk.dispose(); return; }
        record.disk = disk;
      } catch(err) { if(inbound.current === record) { inbound.current=null; setTransfer(''); setError(err instanceof Error?err.message:'Cannot open temporary storage'); sendControl({type:'reject',id:record.meta.id}); } return; }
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
    idle: 'Not connected', connecting: 'Connecting to signaling server', waiting: 'Waiting for another device',
    pairing: 'Establishing encrypted channel', connected: 'Encrypted data channel active', disconnected: 'Peer disconnected',
  };
  const transferLabels: Record<Exclude<Transfer, ''>, string> = {
    hashing: 'Computing file integrity digest', offered: 'Waiting for receiver approval', sending: 'Sending file data',
    receiving: 'Receiving file data', verifying: 'Verifying file integrity', awaiting: 'Waiting for receiver integrity check',
    complete: 'Integrity verified — transfer complete',
  };
  const canOffer = status === 'connected' && selected.length > 0 && !batch.current && !outbound.current && !inbound.current && !['hashing','sending','verifying','awaiting','offered'].includes(transfer);
  const [copied, setCopied] = useState<'code' | 'link' | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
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
      <a className="brand" href="/" aria-label="dropmess home">
        <span className="brandmark"><Link2 size={27} strokeWidth={3}/></span>
        <span className="wordmark">drop<span>mess</span><small>PEER TO PEER · ZERO FLUFF</small></span>
      </a>
      <nav className="topright" aria-label="Main navigation">
        <span className="header-note"><span className="online-dot"/> THE LITTLE FILE-TRANSFER MACHINE</span>
        <span className="version">V0.4 <Star size={13} fill="currentColor"/></span>
      </nav>
    </header>

    <main>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <span className="eyebrow"><Zap size={15} fill="currentColor"/> THE INTERNET, BUT MORE FUN <Sparkles size={15}/></span>
          <h1 id="hero-title">YOUR FILES.<br/><span className="title-outline">YOUR RULES.</span><span className="hero-period">✦</span></h1>
          <p>Beam files from one device to another. No account. No file storage on our servers. Just a QR code, a high-five, and a verified transfer.</p>
          <div className="hero-actions">
            <a className="hero-cta" href="#transfer-desk">START SHARING <ArrowDownRight size={19} strokeWidth={3}/></a>
            <span className="hero-side"><ShieldCheck size={19}/> SHA-256 checked</span>
          </div>
          <div className="scribble" aria-hidden="true">NO CLOUD UPLOAD! <span>↗</span></div>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="art-spark one">✦</div><div className="art-spark two">✳</div>
          <span className="comic-bubble bubble-up">ZIP! <i>⚡</i></span>
          <div className="art-device laptop"><div className="laptop-bar"><b/><b/><b/></div><div className="laptop-inner"><FolderOpen size={54} strokeWidth={2.3}/><span>BIG IDEAS.ZIP</span></div></div>
          <div className="art-trail"><span>•</span><span>•</span><span>•</span><span>➜</span></div>
          <div className="art-device phone"><span className="phone-notch"/><div className="phone-inner"><CheckCircle2 size={44} strokeWidth={2.8}/><span>GOT IT!</span></div><span className="phone-home"/></div>
          <span className="comic-bubble bubble-down">WHOOSH!</span>
          <div className="art-sticker">SHA-256<small>BYTE CHECK</small></div>
        </div>
      </section>

      <div className="comic-ticker" aria-hidden="true"><span>✳ SCAN IT</span><span>✦ SEND IT</span><span>★ VERIFY IT</span><span>✳ NO SIGN-UP</span><span>✦ SCAN IT</span><span>★ SEND IT</span></div>

      <section className="desk" id="transfer-desk" aria-label="Transfer desk">
        <div className="desk-heading">
          <div><span className="micro-label"><span className="tiny-star">✳</span> YOUR TRANSFER HEADQUARTERS</span><h2>Let’s make a <em>drop.</em></h2></div>
          <div className={'desk-state ' + (status === 'connected' ? 'desk-state-live' : '')}><span className="statusdot"/>{status === 'connected' ? 'PEER CONNECTED' : status === 'idle' ? 'AWAITING CONNECTION' : statusLabels[status].toUpperCase()}</div>
        </div>
        <div className="workspace">
          <section className="panel primary" aria-label="Connect devices">
            <div className="panel-topline"><span className="num">01 / PAIR UP</span><span className="panel-doodle">✳</span></div>
            <div className="paneltitle"><div><h3>Make a connection<span className="heading-dot">.</span></h3><p>One room. Two devices. Endless possibilities.</p></div><div className="icon-burst"><QrCode size={29}/></div></div>
            {status === 'idle' ? <div className="connect">
              <button className="mainbtn comic-button" onClick={() => start('create')}><span><Zap size={18} fill="currentColor"/> CREATE A ROOM</span><ArrowRight size={22}/></button>
              <div className="or"><span/> ALREADY GOT A CODE? <span/></div>
              <form className="join" onSubmit={e => { e.preventDefault(); if (isValidCode(input)) start('join', input); }}>
                <input aria-label="12-character pairing code" placeholder="PASTE YOUR SECRET CODE" value={input} maxLength={ROOM_LENGTH} onChange={e => setInput(e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, ''))} spellCheck={false} autoComplete="off"/>
                <button className="join-btn" type="submit" aria-label="Join room" disabled={!isValidCode(input)}><ArrowRight size={21}/></button>
              </form>
              <div className="little-note"><LockKeyhole size={16}/> Keep your room code private. Treat it like a one-time password.</div>
            </div> : <div className="active">
              {room && <><div className="roomlabel">YOUR SECRET ROOM CODE <span>DON'T SHARE PUBLICLY</span></div>
                <div className="roomcode"><span>{room}</span><button aria-label="Copy pairing code" title="Copy pairing code" onClick={() => void copyValue(room, 'code')}>{copied === 'code' ? <Check size={22}/> : <Copy size={22}/>}</button></div>
                <div className="secret-hint"><Clock3 size={15}/> Waiting rooms expire after 10 minutes.</div></>}
              {room && qr && <div className="qr-pair">
                <button className="qr-image-button" type="button" onClick={() => setQrOpen(true)} aria-label="Enlarge the pairing QR code"><img src={qr} alt="dropmess pairing QR code" width="144" height="144"/><span><ScanLine size={14}/> ENLARGE</span></button>
                <div className="qr-instructions"><span className="qr-sticker">SCAN ME!</span><strong><Smartphone size={16}/> Add your second device</strong><p>Scan the QR to fill the code, then tap Join. For phones, you'll need a deployed HTTPS URL.</p><button className="copy-link" onClick={() => void copyValue(pairLink, 'link')}>{copied === 'link' ? <Check size={15}/> : <Copy size={15}/>} {copied === 'link' ? 'COPIED!' : 'COPY INVITE LINK'}</button></div>
              </div>}
              <div className={'connection ' + (status === 'connected' ? 'connected' : '')}><span className="statusdot"/><div><strong>{status === 'connected' ? 'KAPOW! Devices are linked.' : statusLabels[status]}</strong><small>{status === 'connected' ? 'Your peer-to-peer channel is ready to send.' : 'Keep this tab open while pairing.'}</small></div></div>
              <button className="textbtn" onClick={leave}><X size={16}/> LEAVE ROOM</button>
            </div>}
          </section>

          <section className="panel upload-panel" aria-label="Send a file">
            <div className="panel-topline"><span className="num">02 / SEND STUFF</span><span className="panel-doodle">✦</span></div>
            <div className="paneltitle"><div><h3>Drop it like it's hot<span className="heading-dot">!</span></h3><p>Send up to 20 files in one batch. Each needs receiver approval.</p></div><div className="icon-burst upload-burst"><FileUp size={28}/></div></div>
            <div className={'drop ' + (dragActive ? 'drag-active ' : '') + (status === 'connected' ? 'enabled' : '')}
              onDragEnter={e => { e.preventDefault(); setDragActive(true); }}
              onDragOver={e => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={e => { e.preventDefault(); if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragActive(false); }}
              onDrop={e => {e.preventDefault();setDragActive(false);chooseFiles(Array.from(e.dataTransfer.files));}}
              onClick={() => fileInput.current?.click()} role="button" tabIndex={0}
              onKeyDown={e => {if (e.key === 'Enter' || e.key === ' ') { e.preventDefault();fileInput.current?.click(); }}}
              aria-label={selected.length ? `${selected.length} selected files, click to change` : 'Choose files to send'}>
              <input ref={fileInput} type="file" multiple hidden onChange={e => {
                chooseFiles(Array.from(e.target.files || []));
                e.target.value = '';
              }}/>
              <div className="drop-illustration"><span className="drop-rays">✳</span><FolderOpen size={44} strokeWidth={2}/><span className="drop-plus">+</span></div>
              {selected.length ? <><strong className="filename">{selected.length} FILES SELECTED</strong><span className="drop-sub">{humanSize(selected.reduce((sum, file) => sum + file.size, 0))} · CLICK TO CHANGE</span></> : <><strong>{dragActive ? 'LET IT DROP!' : 'DRAG & DROP FILES HERE'}</strong><span className="drop-sub">or click to pick multiple files</span></>}
            </div>
            {selected.length > 0 && <div className="batch-selected" aria-label="Files ready to send">
              {selected.map((file, index) => <div key={index}><span>{index + 1}. {file.name}</span><span>{humanSize(file.size)}</span></div>)}
            </div>}
            <div className="filebottom"><span><ShieldCheck size={17}/> Integrity digest per file</span><span>20 files · 2 GiB total · 1 GiB per file (pilot)</span></div>
            <button className="sendbtn comic-button" onClick={offerFiles} disabled={!canOffer}><span><Send size={19}/> {uploadBusy || batch.current ? 'BATCH IN PROGRESS…' : 'SEND FILES & VERIFY'}</span><ArrowRight size={21}/></button>
            {queueRows.length > 0 && <div className="batch-results" aria-label="File transfer queue">
              <strong>TRANSFER QUEUE — {queueRows.filter(row => row.stage === 'verified').length}/{queueRows.length} VERIFIED</strong>
              {queueRows.map((row, index) => <div className="batch-row" key={index}>
                <span className="batch-name">{row.name}</span>
                <span>{row.stage.toUpperCase()} {row.progress ? row.progress + '%' : ''}</span>
              </div>)}
            </div>}
            {status !== 'connected' && <p className="file-hint">Psst! Connect another device first to unlock sending.</p>}
          </section>
        </div>
        {incoming && <section className="notice incoming" role="status"><div className="notice-icon"><FileUp size={25}/></div><div className="notice-copy"><span className="micro-label">INCOMING DELIVERY!</span><strong>{incoming.name}</strong><p>{humanSize(incoming.size)} · Sender-provided digest: {incoming.sha256.slice(0, 16)}…</p></div><div className="notice-actions"><button className="accept" onClick={approve}><Check size={18}/> ACCEPT</button><button className="decline" aria-label="Decline file" onClick={decline}><X size={19}/></button></div></section>}
        {transfer && <section className={'notice progress ' + (transfer === 'complete' ? 'is-complete' : '')} role="status" aria-live="polite">
          <div className="progressHead"><div><span className="micro-label">{transfer === 'complete' ? 'MISSION COMPLETE ✳' : 'CURRENT MISSION'}</span><strong>{transferLabels[transfer]}</strong></div><span className="progressNum">{progress}%</span></div>
          <div className="progressBar" role="progressbar" aria-label="Transfer progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><i style={{ width: progress + '%' }}/></div>
          {verifiedDigest && <p className="digest">Integrity digest <code>{verifiedDigest}</code></p>}

        </section>}
        {receivedFiles.length > 0 && <section className="batch-results received-results" aria-label="Verified received files">
          <strong>VERIFIED DOWNLOADS — {receivedFiles.length} FILE{receivedFiles.length === 1 ? '' : 'S'}</strong>
          {receivedFiles.map(file => <div className="batch-row" key={file.id}>
            <span className="batch-name">{file.name} ({humanSize(file.size)}) · {file.blockHash ? 'Block digest' : 'SHA-256'}</span>
            <a href={file.url} download={file.name} className="batch-download"><Download size={16}/> Download</a>
          </div>)}
          <p>Small files use SHA-256; large files use an ordered SHA-256 block digest. Both include a size check.</p>
        </section>}
        {error && <div className="error" role="alert"><AlertTriangle size={20}/><span>{error}</span><button aria-label="Dismiss error" onClick={() => setError('')}><X size={18}/></button></div>}
        <div className="safety-line"><ShieldCheck size={17}/><span>Built for file integrity, not identity verification. Share only with someone you trust.</span><button type="button" onClick={() => setShowHelp(!showHelp)} aria-expanded={showHelp}>HOW SAFE IS IT? <ChevronDown size={15}/></button></div>
        {showHelp && <div className="safety-extra">WebRTC encrypts the data channel; SHA-256 detects changes relative to the hash supplied by the sender. Room codes are bearer secrets, not identity proof. There is currently no TURN relay, so some networks cannot connect. Never use this beta for sensitive files.</div>}
      </section>

      <section className="features" aria-label="Features">
        <div className="feature-card lime"><ShieldCheck size={27}/><strong>SHA-256 CHECKED</strong><p>Received bytes get checked against the sender's hash.</p><span>✦</span></div>
        <div className="feature-card pink"><Link2 size={27}/><strong>DIRECT CHANNEL</strong><p>Files travel over the peer connection, not our app server.</p><span>✳</span></div>
        <div className="feature-card blue"><QrCode size={27}/><strong>QR POWER</strong><p>Pair using a scannable invite or a 12-character code.</p><span>★</span></div>
      </section>

      <section className="how" aria-label="How it works"><div className="how-head"><span className="eyebrow">THE THREE-STEP SECRET</span><h2>Easy as <span>1, 2, ZAP!</span></h2></div>
        <div className="steps">
          <div><span className="step-tag">01</span><QrCode size={31}/><h3>SCAN THE CODE</h3><p>Open a temporary room and invite your other device.</p></div>
          <div><span className="step-tag">02</span><MousePointerClick size={31}/><h3>SAY YES</h3><p>The receiver must approve before file data is sent.</p></div>
          <div><span className="step-tag">03</span><BadgeCheck size={31}/><h3>CHECK THE BYTES</h3><p>Download only after the received file passes verification.</p></div>
        </div>
      </section>
    </main>

    <footer><span className="footer-brand">DROP<span>MESS</span> <span className="footer-star">✳</span></span><span>MADE TO MOVE FILES, NOT COLLECT THEM.</span><span>v0.4 · BETA · NO IDENTITY VERIFICATION</span></footer>

    {qrOpen && qr && <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setQrOpen(false); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Enlarged QR pairing code"><div className="modal-header"><span>SCAN TO JOIN!</span><button onClick={() => setQrOpen(false)} aria-label="Close QR code"><X size={21}/></button></div><img src={qr} alt="Large QR code for pairing"/><p>Anyone with this code can attempt to join. Only share privately.</p><button className="mainbtn comic-button" onClick={() => void copyValue(pairLink, 'link')}>{copied === 'link' ? <Check size={19}/> : <Copy size={19}/>} {copied === 'link' ? 'LINK COPIED!' : 'COPY INVITE LINK'}</button></div>
    </div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
