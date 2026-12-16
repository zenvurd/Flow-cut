/**
 * Active workspace root owner.
 *
 * Holds the single FileSystemDirectoryHandle the entire app writes to.
 * `setWorkspaceRoot` is called once by WorkspaceGate after the user picks
 * (or re-grants) their workspace folder. Every storage module calls
 * `requireWorkspaceRoot()` to get the handle.
 *
 * Also provides fallback workspace resolution for environments without
 * `window.showDirectoryPicker` (such as Android WebView / Capacitor):
 * tries Origin Private File System (`navigator.storage.getDirectory()`) first,
 * verifies capability completeness, and falls back to an IndexedDB-backed
 * virtual FileSystemDirectoryHandle / FileSystemFileHandle implementation.
 */

import { createLogger } from '@/shared/logging/logger'

const logger = createLogger('WorkspaceRoot')

let activeRoot: FileSystemDirectoryHandle | null = null

type PermissionLostListener = () => void
const permissionLostListeners = new Set<PermissionLostListener>()

export function setWorkspaceRoot(handle: FileSystemDirectoryHandle | null): void {
  activeRoot = handle
  if (handle) {
    logger.info(`Workspace root set: ${handle.name}`)
  } else {
    logger.info('Workspace root cleared')
  }
}

export function getWorkspaceRoot(): FileSystemDirectoryHandle | null {
  return activeRoot
}

/**
 * Return the active root or throw — every storage operation calls this.
 * Throwing is correct: if WorkspaceGate did its job, a storage op can
 * never run without an active root.
 */
export function requireWorkspaceRoot(): FileSystemDirectoryHandle {
  if (!activeRoot) {
    throw new Error(
      'Workspace root is not set. The app must render <WorkspaceGate> before any storage operation runs.',
    )
  }
  return activeRoot
}

/**
 * Subscribe to permission-lost events. Fires when any FS op catches
 * a NotAllowedError from the active root — UI can show a Reconnect modal.
 */
export function onPermissionLost(listener: PermissionLostListener): () => void {
  permissionLostListeners.add(listener)
  return () => permissionLostListeners.delete(listener)
}

export function notifyPermissionLost(): void {
  logger.warn('Permission lost on workspace root')
  for (const listener of permissionLostListeners) {
    try {
      listener()
    } catch (error) {
      logger.warn('permission-lost listener threw', error)
    }
  }
}

const VIRTUAL_FS_DB_NAME = 'freecut-virtual-fs'
const VIRTUAL_FS_DB_VERSION = 1
const VIRTUAL_FS_STORE = 'entries'
const VIRTUAL_FS_PARENT_INDEX = 'by_parent'
const VIRTUAL_ROOT_NAME = 'freecut-workspace'

interface VirtualFsEntryRecord {
  path: string
  parentPath: string | null
  name: string
  kind: 'file' | 'directory'
  data?: ArrayBuffer
  type?: string
  lastModified: number
}

interface VirtualFsStore {
  getEntry(path: string): Promise<VirtualFsEntryRecord | undefined>
  putEntry(record: VirtualFsEntryRecord): Promise<void>
  deleteEntry(path: string): Promise<void>
  deleteSubtree(dirPath: string): Promise<void>
  listChildren(dirPath: string): Promise<VirtualFsEntryRecord[]>
}

function validateEntryName(name: string): void {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
    throw new TypeError(`Invalid entry name: "${name}"`)
  }
}

function joinVirtualPath(parentPath: string, name: string): string {
  return parentPath === '' ? name : `${parentPath}/${name}`
}

function parentVirtualPath(path: string): string | null {
  if (path === '') return null
  const idx = path.lastIndexOf('/')
  return idx === -1 ? '' : path.slice(0, idx)
}

function createMemoryVirtualFsStore(): VirtualFsStore {
  const entries = new Map<string, VirtualFsEntryRecord>()
  entries.set('', {
    path: '',
    parentPath: null,
    name: VIRTUAL_ROOT_NAME,
    kind: 'directory',
    lastModified: Date.now(),
  })

  return {
    async getEntry(path) {
      return entries.get(path)
    },
    async putEntry(record) {
      entries.set(record.path, record)
    },
    async deleteEntry(path) {
      entries.delete(path)
    },
    async deleteSubtree(dirPath) {
      const prefix = dirPath === '' ? '' : `${dirPath}/`
      for (const key of Array.from(entries.keys())) {
        if (key === dirPath || (prefix !== '' && key.startsWith(prefix)) || (dirPath === '' && key !== '')) {
          entries.delete(key)
        }
      }
    },
    async listChildren(dirPath) {
      const result: VirtualFsEntryRecord[] = []
      for (const entry of entries.values()) {
        if (entry.parentPath === dirPath) {
          result.push(entry)
        }
      }
      return result
    },
  }
}

function openVirtualFsDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VIRTUAL_FS_DB_NAME, VIRTUAL_FS_DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      const store = db.objectStoreNames.contains(VIRTUAL_FS_STORE)
        ? request.transaction!.objectStore(VIRTUAL_FS_STORE)
        : db.createObjectStore(VIRTUAL_FS_STORE, { keyPath: 'path' })
      if (!store.indexNames.contains(VIRTUAL_FS_PARENT_INDEX)) {
        store.createIndex(VIRTUAL_FS_PARENT_INDEX, 'parentPath', { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Failed to open virtual FS database'))
  })
}

async function createIndexedDbVirtualFsStore(): Promise<VirtualFsStore> {
  const db = await openVirtualFsDatabase()

  const runRead = <T>(
    executor: (store: IDBObjectStore, resolve: (value: T) => void, reject: (reason?: unknown) => void) => void,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const tx = db.transaction(VIRTUAL_FS_STORE, 'readonly')
      const store = tx.objectStore(VIRTUAL_FS_STORE)
      executor(store, resolve, reject)
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB read transaction failed'))
    })

  const runWrite = (
    executor: (store: IDBObjectStore) => void,
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VIRTUAL_FS_STORE, 'readwrite')
      const store = tx.objectStore(VIRTUAL_FS_STORE)
      executor(store)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write transaction aborted'))
    })

  const store: VirtualFsStore = {
    getEntry(path) {
      return runRead((objectStore, resolve, reject) => {
        const req = objectStore.get(path)
        req.onsuccess = () => resolve(req.result as VirtualFsEntryRecord | undefined)
        req.onerror = () => reject(req.error)
      })
    },
    putEntry(record) {
      return runWrite((objectStore) => {
        objectStore.put(record)
      })
    },
    deleteEntry(path) {
      return runWrite((objectStore) => {
        objectStore.delete(path)
      })
    },
    async deleteSubtree(dirPath) {
      await runWrite((objectStore) => {
        const prefix = dirPath === '' ? '' : `${dirPath}/`
        const cursorReq = objectStore.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor) return
          const record = cursor.value as VirtualFsEntryRecord
          const isMatch =
            dirPath === ''
              ? record.path !== ''
              : record.path === dirPath || record.path.startsWith(prefix)
          if (isMatch) {
            cursor.delete()
          }
          cursor.continue()
        }
      })
    },
    listChildren(dirPath) {
      return runRead((objectStore, resolve, reject) => {
        const index = objectStore.index(VIRTUAL_FS_PARENT_INDEX)
        const req = index.getAll(dirPath)
        req.onsuccess = () => resolve((req.result as VirtualFsEntryRecord[]) ?? [])
        req.onerror = () => reject(req.error)
      })
    },
  }

  const rootRecord = await store.getEntry('')
  if (!rootRecord) {
    await store.putEntry({
      path: '',
      parentPath: null,
      name: VIRTUAL_ROOT_NAME,
      kind: 'directory',
      lastModified: Date.now(),
    })
  }

  return store
}

async function toBytes(data: Blob | BufferSource | string): Promise<Uint8Array> {
  if (typeof data === 'string') {
    return new TextEncoder().encode(data)
  }
  if (data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer())
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  throw new TypeError('Unsupported write chunk type')
}

function isWriteCommandObject(
  chunk: unknown,
): chunk is
  | { type: 'write'; position?: number; data: Blob | BufferSource | string }
  | { type: 'seek'; position: number }
  | { type: 'truncate'; size: number } {
  return (
    typeof chunk === 'object' &&
    chunk !== null &&
    'type' in chunk &&
    typeof (chunk as { type: unknown }).type === 'string'
  )
}

class VirtualWritableFileStream {
  private buffer: Uint8Array
  private cursor = 0
  private closed = false
  private aborted = false
  private _locked = false
  private readonly mimeType: string

  constructor(
    private readonly store: VirtualFsStore,
    private readonly filePath: string,
    private readonly fileName: string,
    initialData: ArrayBuffer | undefined,
    mimeType: string,
  ) {
    this.buffer = initialData ? new Uint8Array(initialData.slice(0)) : new Uint8Array(0)
    this.mimeType = mimeType
  }

  get locked(): boolean {
    return this._locked
  }

  private ensureOpen(): void {
    if (this.closed || this.aborted) {
      throw new TypeError('Cannot operate on a closed or aborted writable stream')
    }
  }

  private writeBytesAtCursor(bytes: Uint8Array): void {
    const requiredLength = this.cursor + bytes.length
    if (requiredLength > this.buffer.length) {
      const grown = new Uint8Array(requiredLength)
      grown.set(this.buffer, 0)
      this.buffer = grown
    }
    this.buffer.set(bytes, this.cursor)
    this.cursor += bytes.length
  }

  async seek(position: number): Promise<void> {
    this.ensureOpen()
    if (typeof position !== 'number' || !Number.isFinite(position) || position < 0) {
      throw new DOMException('Invalid seek position', 'SyntaxError')
    }
    this.cursor = Math.floor(position)
  }

  async truncate(size: number): Promise<void> {
    this.ensureOpen()
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
      throw new DOMException('Invalid truncate size', 'SyntaxError')
    }
    const targetSize = Math.floor(size)
    const resized = new Uint8Array(targetSize)
    resized.set(this.buffer.subarray(0, Math.min(targetSize, this.buffer.length)), 0)
    this.buffer = resized
    if (this.cursor > targetSize) {
      this.cursor = targetSize
    }
  }

  async write(data: FileSystemWriteChunkType): Promise<void> {
    this.ensureOpen()
    if (isWriteCommandObject(data)) {
      if (data.type === 'seek') {
        await this.seek(data.position)
        return
      }
      if (data.type === 'truncate') {
        await this.truncate(data.size)
        return
      }
      if (data.type === 'write') {
        if (typeof data.position === 'number') {
          await this.seek(data.position)
        }
        const bytes = await toBytes(data.data)
        this.writeBytesAtCursor(bytes)
        return
      }
      throw new DOMException('Unsupported write command', 'SyntaxError')
    }

    const bytes = await toBytes(data as Blob | BufferSource | string)
    this.writeBytesAtCursor(bytes)
  }

  async close(): Promise<void> {
    if (this.aborted) {
      throw new TypeError('Cannot close an aborted writable stream')
    }
    if (this.closed) return
    this.closed = true
    const dataCopy = this.buffer.buffer.slice(
      this.buffer.byteOffset,
      this.buffer.byteOffset + this.buffer.byteLength,
    ) as ArrayBuffer
    await this.store.putEntry({
      path: this.filePath,
      parentPath: parentVirtualPath(this.filePath),
      name: this.fileName,
      kind: 'file',
      data: dataCopy,
      type: this.mimeType,
      lastModified: Date.now(),
    })
  }

  async abort(): Promise<void> {
    this.aborted = true
    this.buffer = new Uint8Array(0)
  }

  getWriter(): WritableStreamDefaultWriter<FileSystemWriteChunkType> {
    if (this._locked) {
      throw new TypeError('WritableStream is locked')
    }
    this._locked = true
    const self = this
    return {
      get closed() {
        return Promise.resolve(undefined)
      },
      get desiredSize() {
        return 1
      },
      get ready() {
        return Promise.resolve(undefined)
      },
      write(chunk: FileSystemWriteChunkType) {
        return self.write(chunk)
      },
      close() {
        return self.close()
      },
      abort() {
        return self.abort()
      },
      releaseLock() {
        self._locked = false
      },
    }
  }
}

class VirtualFileSystemHandleBase {
  constructor(
    protected readonly store: VirtualFsStore,
    protected _virtualPath: string,
    protected _name: string,
    public readonly kind: 'file' | 'directory',
  ) {}

  get name(): string {
    return this._name
  }

  get virtualPath(): string {
    return this._virtualPath
  }

  async isSameEntry(other: FileSystemHandle): Promise<boolean> {
    return (
      other instanceof VirtualFileSystemHandleBase &&
      other.kind === this.kind &&
      other.virtualPath === this._virtualPath
    )
  }

  async queryPermission(): Promise<PermissionState> {
    return 'granted'
  }

  async requestPermission(): Promise<PermissionState> {
    return 'granted'
  }
}

class VirtualFileHandle extends VirtualFileSystemHandleBase {
  constructor(store: VirtualFsStore, virtualPath: string, name: string) {
    super(store, virtualPath, name, 'file')
  }

  async getFile(): Promise<File> {
    const record = await this.store.getEntry(this._virtualPath)
    if (!record || record.kind !== 'file') {
      throw new DOMException(`File not found: ${this._name}`, 'NotFoundError')
    }
    return new File([record.data ?? new ArrayBuffer(0)], this._name, {
      type: record.type ?? '',
      lastModified: record.lastModified,
    })
  }

  async createWritable(
    options?: FileSystemCreateWritableOptions,
  ): Promise<FileSystemWritableFileStream> {
    const record = await this.store.getEntry(this._virtualPath)
    if (record && record.kind !== 'file') {
      throw new DOMException(`Entry is not a file: ${this._name}`, 'TypeMismatchError')
    }
    const initialData = options?.keepExistingData ? record?.data : undefined
    const writable = new VirtualWritableFileStream(
      this.store,
      this._virtualPath,
      this._name,
      initialData,
      record?.type ?? '',
    )
    return writable as unknown as FileSystemWritableFileStream
  }

  async move(
    destinationOrName: string | FileSystemDirectoryHandle,
    newName?: string,
  ): Promise<void> {
    const record = await this.store.getEntry(this._virtualPath)
    if (!record || record.kind !== 'file') {
      throw new DOMException(`File not found: ${this._name}`, 'NotFoundError')
    }

    if (typeof destinationOrName === 'string') {
      validateEntryName(destinationOrName)
      const targetParent = parentVirtualPath(this._virtualPath) ?? ''
      const targetPath = joinVirtualPath(targetParent, destinationOrName)
      if (targetPath === this._virtualPath) return
      const existing = await this.store.getEntry(targetPath)
      if (existing && existing.kind === 'directory') {
        throw new DOMException(`Cannot overwrite directory: ${destinationOrName}`, 'TypeMismatchError')
      }
      await this.store.putEntry({
        ...record,
        path: targetPath,
        parentPath: targetParent,
        name: destinationOrName,
        lastModified: Date.now(),
      })
      await this.store.deleteEntry(this._virtualPath)
      this._virtualPath = targetPath
      this._name = destinationOrName
      return
    }

    const targetName = newName ?? this._name
    validateEntryName(targetName)

    if (destinationOrName instanceof VirtualDirectoryHandle) {
      const targetParent = destinationOrName.virtualPath
      const targetPath = joinVirtualPath(targetParent, targetName)
      if (targetPath === this._virtualPath) return
      const existing = await this.store.getEntry(targetPath)
      if (existing && existing.kind === 'directory') {
        throw new DOMException(`Cannot overwrite directory: ${targetName}`, 'TypeMismatchError')
      }
      await this.store.putEntry({
        ...record,
        path: targetPath,
        parentPath: targetParent,
        name: targetName,
        lastModified: Date.now(),
      })
      await this.store.deleteEntry(this._virtualPath)
      this._virtualPath = targetPath
      this._name = targetName
      return
    }

    const file = await this.getFile()
    const targetHandle = await destinationOrName.getFileHandle(targetName, { create: true })
    const writable = await targetHandle.createWritable()
    await writable.write(file)
    await writable.close()
    await this.store.deleteEntry(this._virtualPath)
  }
}

class VirtualDirectoryHandle extends VirtualFileSystemHandleBase {
  constructor(store: VirtualFsStore, virtualPath: string, name: string) {
    super(store, virtualPath, name, 'directory')
  }

  async getDirectoryHandle(
    name: string,
    options?: FileSystemGetDirectoryOptions,
  ): Promise<FileSystemDirectoryHandle> {
    validateEntryName(name)
    const childPath = joinVirtualPath(this._virtualPath, name)
    const existing = await this.store.getEntry(childPath)
    if (existing) {
      if (existing.kind !== 'directory') {
        throw new DOMException(`Entry is a file, not a directory: ${name}`, 'TypeMismatchError')
      }
      return new VirtualDirectoryHandle(
        this.store,
        childPath,
        name,
      ) as unknown as FileSystemDirectoryHandle
    }

    if (!options?.create) {
      throw new DOMException(`Directory not found: ${name}`, 'NotFoundError')
    }

    await this.store.putEntry({
      path: childPath,
      parentPath: this._virtualPath,
      name,
      kind: 'directory',
      lastModified: Date.now(),
    })
    return new VirtualDirectoryHandle(
      this.store,
      childPath,
      name,
    ) as unknown as FileSystemDirectoryHandle
  }

  async getFileHandle(
    name: string,
    options?: FileSystemGetFileOptions,
  ): Promise<FileSystemFileHandle> {
    validateEntryName(name)
    const childPath = joinVirtualPath(this._virtualPath, name)
    const existing = await this.store.getEntry(childPath)
    if (existing) {
      if (existing.kind !== 'file') {
        throw new DOMException(`Entry is a directory, not a file: ${name}`, 'TypeMismatchError')
      }
      return new VirtualFileHandle(this.store, childPath, name) as unknown as FileSystemFileHandle
    }

    if (!options?.create) {
      throw new DOMException(`File not found: ${name}`, 'NotFoundError')
    }

    await this.store.putEntry({
      path: childPath,
      parentPath: this._virtualPath,
      name,
      kind: 'file',
      data: new ArrayBuffer(0),
      type: '',
      lastModified: Date.now(),
    })
    return new VirtualFileHandle(this.store, childPath, name) as unknown as FileSystemFileHandle
  }

  async removeEntry(name: string, options?: FileSystemRemoveOptions): Promise<void> {
    validateEntryName(name)
    const childPath = joinVirtualPath(this._virtualPath, name)
    const existing = await this.store.getEntry(childPath)
    if (!existing) {
      throw new DOMException(`Entry not found: ${name}`, 'NotFoundError')
    }

    if (existing.kind === 'directory') {
      const children = await this.store.listChildren(childPath)
      if (children.length > 0 && !options?.recursive) {
        throw new DOMException(`Directory not empty: ${name}`, 'InvalidModificationError')
      }
      await this.store.deleteSubtree(childPath)
      return
    }

    await this.store.deleteEntry(childPath)
  }

  async resolve(possibleDescendant: FileSystemHandle): Promise<string[] | null> {
    if (!(possibleDescendant instanceof VirtualFileSystemHandleBase)) {
      return null
    }
    const targetPath = possibleDescendant.virtualPath
    if (targetPath === this._virtualPath) {
      return []
    }
    const prefix = this._virtualPath === '' ? '' : `${this._virtualPath}/`
    if (!targetPath.startsWith(prefix)) {
      return null
    }
    const relative = targetPath.slice(prefix.length)
    return relative ? relative.split('/') : []
  }

  async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
    const children = await this.store.listChildren(this._virtualPath)
    for (const child of children) {
      const handle =
        child.kind === 'directory'
          ? (new VirtualDirectoryHandle(
              this.store,
              child.path,
              child.name,
            ) as unknown as FileSystemHandle)
          : (new VirtualFileHandle(
              this.store,
              child.path,
              child.name,
            ) as unknown as FileSystemHandle)
      yield [child.name, handle]
    }
  }

  async *keys(): AsyncIterableIterator<string> {
    const children = await this.store.listChildren(this._virtualPath)
    for (const child of children) {
      yield child.name
    }
  }

  async *values(): AsyncIterableIterator<FileSystemHandle> {
    for await (const [, handle] of this.entries()) {
      yield handle
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<[string, FileSystemHandle]> {
    return this.entries()
  }
}

let cachedVirtualRootPromise: Promise<FileSystemDirectoryHandle> | null = null

async function getVirtualWorkspaceRoot(): Promise<FileSystemDirectoryHandle> {
  if (!cachedVirtualRootPromise) {
    cachedVirtualRootPromise = (async () => {
      let store: VirtualFsStore
      if (typeof indexedDB !== 'undefined') {
        try {
          store = await createIndexedDbVirtualFsStore()
          logger.info('Initialized IndexedDB-backed virtual workspace root')
        } catch (error) {
          logger.warn(
            'IndexedDB virtual workspace initialization failed; using in-memory fallback',
            error,
          )
          store = createMemoryVirtualFsStore()
        }
      } else {
        logger.warn('IndexedDB is unavailable; using in-memory virtual workspace fallback')
        store = createMemoryVirtualFsStore()
      }
      return new VirtualDirectoryHandle(
        store,
        '',
        VIRTUAL_ROOT_NAME,
      ) as unknown as FileSystemDirectoryHandle
    })()
  }
  return cachedVirtualRootPromise
}

async function verifyOpfsSupport(root: FileSystemDirectoryHandle): Promise<boolean> {
  if (
    typeof root.getDirectoryHandle !== 'function' ||
    typeof root.getFileHandle !== 'function' ||
    typeof root.removeEntry !== 'function' ||
    typeof root.entries !== 'function' ||
    typeof root.values !== 'function' ||
    typeof root.keys !== 'function'
  ) {
    return false
  }

  const probeName = `.freecut-opfs-probe-${Date.now()}`
  try {
    const fileHandle = await root.getFileHandle(probeName, { create: true })
    if (
      typeof fileHandle.createWritable !== 'function' ||
      typeof fileHandle.getFile !== 'function'
    ) {
      return false
    }
    const writable = await fileHandle.createWritable()
    if (typeof writable.write !== 'function' || typeof writable.close !== 'function') {
      return false
    }
    await writable.write(new Uint8Array([1, 2, 3]))
    await writable.close()

    const file = await fileHandle.getFile()
    if (file.size !== 3) {
      return false
    }

    const iterator = root.values()
    if (!iterator || typeof iterator.next !== 'function') {
      return false
    }

    return true
  } catch (error) {
    logger.warn('OPFS capability check failed; falling back to IndexedDB virtual workspace', error)
    return false
  } finally {
    await root.removeEntry(probeName).catch(() => undefined)
  }
}

async function requestPersistentBrowserStorage(): Promise<void> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.persist !== 'function') {
    return
  }
  try {
    const persisted = await navigator.storage.persist()
    if (!persisted) {
      logger.warn('Persistent browser storage was not granted for the workspace')
    }
  } catch (error) {
    logger.warn('Failed to request persistent storage for the workspace', error)
  }
}

/**
 * Resolve a workspace root when native `window.showDirectoryPicker` is unavailable:
 * tries Origin Private File System (`navigator.storage.getDirectory()`) first,
 * verifies full read/write/iteration support, and falls back to an IndexedDB-backed
 * virtual FileSystemDirectoryHandle if OPFS is missing or incomplete.
 */
export async function resolveFallbackWorkspaceRoot(): Promise<FileSystemDirectoryHandle> {
  await requestPersistentBrowserStorage()

  if (typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function') {
    try {
      const opfsRoot = await navigator.storage.getDirectory()
      if (await verifyOpfsSupport(opfsRoot)) {
        logger.info('Using Origin Private File System (OPFS) workspace root')
        return opfsRoot
      }
      logger.warn('OPFS is incomplete in this WebView; switching to IndexedDB virtual workspace')
    } catch (error) {
      logger.warn('Failed to open OPFS directory; switching to IndexedDB virtual workspace', error)
    }
  } else {
    logger.info('OPFS is unavailable; using IndexedDB virtual workspace')
  }

  return getVirtualWorkspaceRoot()
      }
