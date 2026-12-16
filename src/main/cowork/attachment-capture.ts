import { randomUUID } from 'node:crypto';
import { type FileHandle, lstat, mkdir, open, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { localFileIdentity, openLocalFile } from '../../node/attachments/local-file.js';
import { ATTACHMENT_CHUNK_BYTES, LOCAL_FILE_ATTACHMENT, type LocalFileUpload } from '../../shared/protocol.js';

type IncomingFile = {
  owner: string;
  name: string;
  size: number;
  path: string;
  handle: FileHandle;
  written: number;
  current(): boolean;
  operation?: Promise<unknown>;
};

function storageName(name: string) {
  const reserved = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;
  return Buffer.byteLength(name) > 255 || /[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) || reserved.test(name)
    ? 'attachment' : name;
}

export class AttachmentCaptureStore {
  private readonly incoming = new Map<string, IncomingFile>();
  private readonly partials: string;
  private readonly objects: string;
  private initialization?: Promise<void>;

  constructor(private readonly root: string) {
    this.partials = join(root, 'partials');
    this.objects = join(root, 'objects');
  }

  async begin(owner: string, name: unknown, size: unknown, current: () => boolean) {
    if (typeof name !== 'string' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)
      throw new Error('Invalid attachment source');
    await (this.initialization ??= this.prepare().catch(error => {
      this.initialization = undefined;
      throw error;
    }));
    const id = randomUUID();
    const path = join(this.partials, id);
    const handle = await open(path, 'wx', 0o600);
    if (!current()) {
      await handle.close();
      await this.remove(path);
      throw new Error('Attachment session changed');
    }
    this.incoming.set(id, { owner, name: name || 'attachment', size, path, handle, written: 0, current });
    return id;
  }

  private async prepare() {
    await this.prepareDirectory(this.root);
    await this.prepareDirectory(this.partials);
    await this.prepareDirectory(this.objects);
    await rm(this.partials, { recursive: true });
    await this.prepareDirectory(this.partials);
  }

  private async prepareDirectory(path: string) {
    await mkdir(path, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const parent = dirname(path);
    if (!(await lstat(path)).isDirectory() || relative(await realpath(parent), await realpath(path)) !== relative(parent, path))
      throw new Error('Attachment storage directory was redirected');
  }

  private async access<T>(id: string, run: (item: IncomingFile) => Promise<T>) {
    const item = this.incoming.get(id);
    if (!item || !item.current() || item.operation) throw new Error('Attachment capture unavailable');
    try {
      const operation = run(item);
      item.operation = operation;
      return await operation;
    } finally {
      item.operation = undefined;
    }
  }

  append(id: string, bytes: unknown) {
    return this.access(id, async item => {
      if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > ATTACHMENT_CHUNK_BYTES ||
          item.written + bytes.byteLength > item.size) throw new Error('Invalid attachment chunk');
      await item.handle.writeFile(Buffer.from(bytes));
      item.written += bytes.byteLength;
    });
  }

  finish<T>(id: string, publish: (owner: string, file: LocalFileUpload, current: () => boolean) => Promise<T>) {
    return this.access(id, async item => {
      if (item.written !== item.size) throw new Error('Incomplete attachment');
      const folder = join(this.objects, id);
      const path = join(await realpath(this.objects), id, storageName(item.name));
      const identity = localFileIdentity(await item.handle.stat({ bigint: true }));
      const file = { name: item.name, mediaType: LOCAL_FILE_ATTACHMENT, path, identity } as const;
      await item.handle.close();
      await mkdir(folder, { mode: 0o700 });
      try {
        await rename(item.path, path);
        await (await openLocalFile(file)).close();
        const result = await publish(item.owner, file, () => this.incoming.has(id) && item.current());
        this.incoming.delete(id);
        return result;
      } catch (error) {
        await this.remove(path);
        throw error;
      }
    });
  }

  async cancel(id: string) {
    const item = this.incoming.get(id);
    if (!item) return;
    this.incoming.delete(id);
    await item.operation?.catch(() => {});
    await item.handle.close().catch(() => {});
    await this.remove(item.path);
  }

  async clear() {
    await Promise.all([...this.incoming.keys()].map(id => this.cancel(id)));
  }

  async remove(path: string) {
    await rm(path, { force: true }).catch(() => {});
    const folder = dirname(path);
    if (dirname(folder) === this.objects) await rmdir(folder).catch(() => {});
  }
}
