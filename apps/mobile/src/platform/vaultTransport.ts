import type { Entitlement } from './account'
import { authHeader, serverBase } from './api'
import type { Envelope } from './vaultCrypto'

export interface VaultStatus { entitlement: Entitlement, has_key: boolean, key_version: number, state_version: number, state_updated_at: string | null, max_blob_bytes: number, epoch?: number, protocol?: number }
export interface RemoteBlob { id: string, size: number, sha256: string, created_at?: string }
export interface PurgeResult { epoch: number, pending_deletions: number }

export class VaultError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly currentVersion?: number) { super(message) }
}

/** What the sync engine needs from the server. The real one talks HTTP; tests plug in an in-memory server. */
export interface Transport {
  status(): Promise<VaultStatus>
  getKey(): Promise<{ envelope: Envelope, version: number, epoch?: number } | null>
  putKey(envelope: Envelope, expectedVersion: number, epoch?: number): Promise<number>
  listBlobs(verify?: boolean): Promise<RemoteBlob[]>
  putBlob(id: string, data: Uint8Array, epoch?: number, expectedVersion?: number): Promise<void>
  getBlob(id: string): Promise<Uint8Array>
  deleteBlob(id: string, expectedVersion?: number, epoch?: number): Promise<void>
  getState(): Promise<{ data: Uint8Array, version: number, epoch?: number } | null>
  putState(data: Uint8Array, expectedVersion: number, deviceId: string, blobIds?: string[], epoch?: number): Promise<number>
  purge(epoch?: number, expectedVersion?: number): Promise<PurgeResult | void>
}

const TIMEOUT_MS = 120_000

export class HttpTransport implements Transport {
  private context: { origin: string, headers: Record<string, string> } | null = null
  private session = new AbortController()
  cancel(): void { this.session.abort() }
  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response
    for (let attempt = 0; ; attempt++) {
      response = await this.once(path, init)
      // Told to slow down: wait as long as the server says (at most 30 s), then try again, up to three times.
      if (response.status !== 429 || attempt >= 3) break
      const wait = Math.min(30, Math.max(1, Number(response.headers.get('retry-after')) || 2))
      await new Promise<void>((resolve, reject) => {
        const cancel = () => { clearTimeout(timer); reject(new VaultError('同步已停止。', 'cancelled', 0)) }
        const timer = setTimeout(() => { this.session.signal.removeEventListener('abort', cancel); resolve() }, wait * 1000)
        this.session.signal.addEventListener('abort', cancel, { once: true })
        if (this.session.signal.aborted) cancel()
      })
    }
    if (!response.ok) {
      let detail: { code?: string, message?: string, current_version?: number } = {}
      try { detail = (await response.json()).detail ?? {} } catch { /* No JSON body. */ }
      throw new VaultError(detail.message ?? `服务器返回错误（${response.status}）`, detail.code ?? `http_${response.status}`, response.status, detail.current_version)
    }
    return response
  }
  private async once(path: string, init: RequestInit): Promise<Response> {
    if (this.session.signal.aborted) throw new VaultError('同步已停止。', 'cancelled', 0)
    this.context ??= { origin: serverBase(), headers: authHeader() }
    const controller = new AbortController()
    const cancel = () => controller.abort()
    this.session.signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(`${this.context.origin}/api/vault${path}`, { ...init, headers: { ...this.context.headers, ...(init.headers as Record<string, string> | undefined) }, signal: controller.signal, cache: 'no-store', redirect: 'error' })
    } catch (error) {
      if (error instanceof VaultError) throw error
      if (this.session.signal.aborted) throw new VaultError('同步已停止。', 'cancelled', 0)
      throw new VaultError('连不上服务器，稍后会自动重试。', 'offline', 0)
    } finally { clearTimeout(timer); this.session.signal.removeEventListener('abort', cancel) }
    return response
  }
  private json<T>(path: string, init?: RequestInit): Promise<T> { return this.call(path, init).then((r) => r.json() as Promise<T>) }

  status() { return this.json<VaultStatus>('/status') }
  async getKey() {
    try { return await this.json<{ envelope: Envelope, version: number, epoch?: number }>('/key') } catch (error) { if (error instanceof VaultError && error.code === 'key_not_found') return null; throw error }
  }
  async putKey(envelope: Envelope, expectedVersion: number, epoch = 0) {
    return (await this.json<{ version: number }>('/key', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Vault-Epoch': String(epoch) }, body: JSON.stringify({ envelope, expected_version: expectedVersion }) })).version
  }
  async listBlobs(verify = true): Promise<RemoteBlob[]> {
    const blobs: RemoteBlob[] = [], seen = new Set<string>()
    let after = '', epoch: number | undefined
    do {
      const page = await this.json<{ blobs: RemoteBlob[], next?: string | null, epoch?: number }>(`/blobs?limit=200&verify=${verify}&after=${encodeURIComponent(after)}`)
      if (epoch !== undefined && page.epoch !== epoch) throw new VaultError('云存储已在读取清单时变化，请重试。', 'vault_reset', 409)
      epoch = page.epoch
      blobs.push(...page.blobs)
      after = page.next ?? ''
      if (after && (seen.has(after) || seen.size >= 1000)) throw new VaultError('云端素材清单分页异常，请稍后重试。', 'invalid_inventory', 502)
      seen.add(after)
    } while (after)
    return blobs
  }
  async putBlob(id: string, data: Uint8Array, epoch = 0, expectedVersion?: number) {
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream', 'X-Vault-Epoch': String(epoch) }
    if (expectedVersion !== undefined) headers['X-Vault-Expected-Version'] = String(expectedVersion)
    await this.call(`/blobs/${encodeURIComponent(id)}`, { method: 'PUT', headers, body: data as unknown as BodyInit })
  }
  async getBlob(id: string) { return new Uint8Array(await (await this.call(`/blobs/${encodeURIComponent(id)}`)).arrayBuffer()) }
  async deleteBlob(id: string, expectedVersion?: number, epoch = 0) {
    const headers: Record<string, string> = { 'X-Vault-Epoch': String(epoch) }
    if (expectedVersion !== undefined) headers['X-Vault-Expected-Version'] = String(expectedVersion)
    await this.call(`/blobs/${encodeURIComponent(id)}`, { method: 'DELETE', headers })
  }
  async getState() {
    try {
      const response = await this.call('/state')
      const epoch = response.headers.get('x-vault-epoch')
      return { data: new Uint8Array(await response.arrayBuffer()), version: Number(response.headers.get('x-vault-version')), ...(epoch === null ? {} : { epoch: Number(epoch) }) }
    } catch (error) { if (error instanceof VaultError && error.code === 'state_not_found') return null; throw error }
  }
  async putState(data: Uint8Array, expectedVersion: number, deviceId: string, blobIds?: string[], epoch = 0) {
    let body = data
    if (blobIds !== undefined) {
      const references = new TextEncoder().encode(JSON.stringify(blobIds))
      body = new Uint8Array(4 + references.length + data.length)
      new DataView(body.buffer).setUint32(0, references.length)
      body.set(references, 4); body.set(data, 4 + references.length)
    }
    return (await this.json<{ version: number }>('/state', { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'X-Vault-Expected-Version': String(expectedVersion), 'X-Vault-Device': deviceId, 'X-Vault-Epoch': String(epoch), 'X-Vault-Protocol': blobIds === undefined ? '1' : '2' }, body: body as unknown as BodyInit })).version
  }
  async purge(epoch = 0, expectedVersion?: number) {
    const headers: Record<string, string> = { 'X-Vault-Epoch': String(epoch) }
    if (expectedVersion !== undefined) headers['X-Vault-Expected-Version'] = String(expectedVersion)
    return this.json<PurgeResult>('', { method: 'DELETE', headers })
  }
}
