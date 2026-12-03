import { createSignalingServer } from './app.js';

const productionOrigins = ['https://dropmesh-hyn9.vercel.app','https://dropmesh-eight.vercel.app'];
const production = process.env.NODE_ENV === 'production';
const configured = (process.env.ALLOWED_ORIGINS || '').split(',').map(x=>x.trim()).filter(Boolean);
const origins = [...new Set([...(production ? productionOrigins : ['http://localhost:5173','http://127.0.0.1:5173']),...configured])];
if (production && origins.some(origin => {
  try { const url = new URL(origin); return url.protocol !== 'https:' || url.origin !== origin; }
  catch { return true; }
})) throw new Error('ALLOWED_ORIGINS must contain exact HTTPS origins in production (no paths, no wildcard).');
const port = Number(process.env.PORT || 8787);
const app = createSignalingServer({ allowedOrigins: origins });
await app.listen(port, '0.0.0.0');
console.log(`DropMesh signaling protocol 2 running on port ${port}; allowed origins: ${origins.join(', ')}`);
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => { app.close().then(() => process.exit(0)); });
}
