// parts/map3dData.js — 3D 地図の点をほどき、描ける端末かを調べる（DetailedDesign-depthcamera.md §11）。
export function canShow3d(env = globalThis) {
  if (!env || typeof env.DecompressionStream !== 'function') return false
  const doc = env.document
  if (!doc || typeof doc.createElement !== 'function') return false
  let gl = null
  try {
    const canvas = doc.createElement('canvas')
    gl = canvas.getContext('webgl2')
  } catch {
    return false
  }
  if (!gl) return false
  try {
    const ext = typeof gl.getExtension === 'function' ? gl.getExtension('WEBGL_lose_context') : null
    ext?.loseContext?.()
  } catch {
    // 調べるために作った物は、返せなくても続ける
  }
  return true
}

function base64Bytes(text) {
  const bin = atob(text)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

const EMPTY = () => ({
  count: 0, resolution: 0, xyz: new Int32Array(0), rgb: new Uint8Array(0),
})

// 同じ中身の点が続けて届いたかを見分ける。二進で届くと長さが同じで中身だけ違うことがあるので、中身から作る
export function voxelsKey(message) {
  if (!message) return null
  const data = message.data
  let body = data
  if (typeof data !== 'string') {
    let h = 0x811c9dc5
    const n = data?.length ?? 0
    for (let i = 0; i < n; i += 1) h = Math.imul(h ^ data[i], 0x01000193)
    body = `n:${n}:${h >>> 0}`
  }
  return `${message.count}|${message.resolution}|${body}`
}

export async function unpackVoxels(message) {
  const count = Number(message?.count) || 0
  const resolution = Number(message?.resolution) || 0
  if (count === 0) return { ...EMPTY(), resolution }
  if (count < 0 || !Number.isFinite(count)) throw new Error('bad voxel count')
  const data = message?.data
  let bytes
  if (typeof data === 'string') {
    if (!data) throw new Error('empty voxel data')
    bytes = base64Bytes(data)
  } else if (Array.isArray(data) || ArrayBuffer.isView(data)) {
    bytes = Uint8Array.from(data)
  } else {
    throw new Error('bad voxel data')
  }
  const raw = await inflate(bytes)
  if (raw.byteLength !== 9 * count) throw new Error('voxel data length mismatch')
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const xyz = new Int32Array(count * 3)
  const rgb = new Uint8Array(count * 3)
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < 3; k += 1) {
      xyz[i * 3 + k] = view.getInt16((k * count + i) * 2, true)
      rgb[i * 3 + k] = raw[(6 + k) * count + i]
    }
  }
  return { count, resolution, xyz, rgb }
}
