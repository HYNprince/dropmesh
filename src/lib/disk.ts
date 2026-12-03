/** Temporary origin-private disk storage for the large-file pilot. No server upload. */
export class DiskSink {
  private closed = false;
  private constructor(private dir: FileSystemDirectoryHandle, private name: string, private handle: FileSystemFileHandle, private writer: FileSystemWritableFileStream) {}
  static async open(): Promise<DiskSink> {
    if (!navigator.storage?.getDirectory) throw new Error('Large files need a browser with origin-private writable storage. Try desktop Chrome or Edge.');
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('dropmess-transfers', {create:true});
    const name = crypto.randomUUID();
    const handle = await dir.getFileHandle(name, {create:true});
    try { return new DiskSink(dir,name,handle,await handle.createWritable()); }
    catch (err) { await dir.removeEntry(name).catch(()=>{}); throw err; }
  }
  async write(parts: BlobPart[]) { if(this.closed) throw new Error('Transfer storage closed'); await this.writer.write(new Blob(parts)); }
  async finish(): Promise<File> { await this.writer.close(); this.closed=true; return this.handle.getFile(); }
  async file(): Promise<File> { if(!this.closed)throw Error('File is not finished');return this.handle.getFile(); }
  async dispose() { if(!this.closed) { this.closed=true; await this.writer.abort().catch(()=>{}); } await this.dir.removeEntry(this.name).catch(()=>{}); }
}
