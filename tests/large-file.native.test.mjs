import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {blockDigest, BLOCK_SIZE, parseMeta, MEMORY_FILE_LIMIT} from '../src/lib/protocol.ts';
test('ordered block digest matches independent Node crypto calculation', async()=>{const a=Buffer.alloc(BLOCK_SIZE,7),b=Buffer.from('tail');const expected=createHash('sha256').update(Buffer.concat([createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest()])).digest('hex');assert.equal(await blockDigest(new Blob([a,b])),expected);assert.notEqual(await blockDigest(new Blob([b,a])),expected);});
test('large files require an explicit block-digest protocol',()=>{const meta={type:'meta',id:'a'.repeat(32),name:'video.mp4',size:MEMORY_FILE_LIMIT+1,mime:'video/mp4',sha256:'a'.repeat(64)};assert.equal(parseMeta(meta),null);assert.ok(parseMeta({...meta,hashMode:'sha256-blocks-v1'}));assert.equal(parseMeta({...meta,hashMode:'unknown'}),null);});
