import * as THREE from 'three'

/* A cosmetic as exported from the mod (tools/export-cosmetics.sh, format 2): every face is stored once with
   its corners, plus one matrix per frame for each moving part. Between two frames we interpolate, so
   everything moves as smoothly as the screen allows, and all faces with the same texture are one single mesh. */

const cache = new Map()

function cached(key, make) {
  if (!cache.has(key)) {
    const p = make()
    cache.set(key, p)
    p.catch(() => cache.delete(key))
  }
  return cache.get(key)
}

export function loadCosmeticIndex() {
  return cached('index', () => fetch('/lux-cosmetics/index.json', { cache: 'no-cache' }).then(r => {
    if (!r.ok) throw new Error(`index: ${r.status}`)
    return r.json()
  }))
}

// the revision keeps the browser from mixing new files with old cached ones
let rev = 0
async function url(path) {
  rev = (await loadCosmeticIndex()).rev || 0
  return `/lux-cosmetics/${path}?v=${rev}`
}

async function gunzipJson(path) {
  const res = await fetch(await url(path))
  if (!res.ok) throw new Error(`${path}: ${res.status}`)
  // some servers already unpack .gz themselves, then it is plain JSON
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
    return JSON.parse(await new Response(stream).text())
  }
  return JSON.parse(new TextDecoder().decode(buf))
}

export const loadCosmetic = id => cached(`c/${id}`, () => gunzipJson(`c/${id}.json.gz`))
export const loadEmote = id => cached(`e/${id}`, () => gunzipJson(`e/${id}.json.gz`))
export const profileVideo = id => url(`p/${id}.mp4`)

// ---------------------------------------------------------------- textures

/** Atlas pages (tex >= 0) and pictures painted at runtime (tex < 0). */
function texture(tex) {
  const t = new THREE.TextureLoader().load(`/lux-cosmetics/${tex >= 0 ? `atlas${tex}` : `d/${-1 - tex}`}.webp?v=${rev}`)
  t.flipY = false
  t.colorSpace = THREE.SRGBColorSpace
  t.generateMipmaps = false
  t.minFilter = THREE.LinearFilter
  return t
}

function material(kind, tex, mode, clear, textures) {
  if (kind === 0) {
    if (mode === 1) return new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false })
    return new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true, transparent: clear, depthWrite: !clear })
  }
  if (!textures.has(tex)) textures.set(tex, texture(tex))
  const opts = { map: textures.get(tex), vertexColors: true, side: THREE.DoubleSide }
  if (mode === 1) return new THREE.MeshBasicMaterial({ ...opts, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  if (mode === 2) return new THREE.MeshLambertMaterial({ ...opts, flatShading: true, alphaTest: 0.4 })
  if (kind === 2) return new THREE.MeshBasicMaterial({ ...opts, transparent: true, alphaTest: 0.08 })
  return new THREE.MeshLambertMaterial({ ...opts, flatShading: true, transparent: true, alphaTest: 0.08 })
}

// ---------------------------------------------------------------- playing

const LINEAR = new Float32Array(256).map((_, i) => {
  const c = i / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})
/** Moves further than this (pixels per frame) are jumps, for example a spark that starts again at the bottom. */
const JUMP = 6
const X = [-1, 1, 1, -1], Y = [1, 1, -1, -1]

const at = (v, i) => (v && v.f ? v.f[i] : v)
const apply = (m, o, p, i, out) => {
  const x = p[i], y = p[i + 1], z = p[i + 2]
  out[0] = m[o] * x + m[o + 1] * y + m[o + 2] * z + m[o + 3]
  out[1] = m[o + 4] * x + m[o + 5] * y + m[o + 6] * z + m[o + 7]
  out[2] = m[o + 8] * x + m[o + 9] * y + m[o + 10] * z + m[o + 11]
}

/**
 * { group, update(seconds, camera), dispose() } for one exported cosmetic.
 * Call update after the world matrices are up to date (pictures that face the camera need them).
 */
export function createClip(data, textures) {
  const { n, seconds } = data
  const group = new THREE.Group()
  const mats = data.m.map(m => Float32Array.from(m))
  const cur = mats.map(m => (m.length > 12 ? new Float32Array(12) : m))
  const tmp = [0, 0, 0], tmp2 = [0, 0, 0]
  let sprites = false

  const batches = new Map()
  for (const [kind, tex, mode, mat, pos, uv, argb, half, roll] of data.q) {
    const colors = argb && argb.f ? argb.f : [argb]
    const clear = kind === 0 && mode === 0 && colors.some(c => (c >>> 24) > 0 && (c >>> 24) < 250)
    const item = { kind, mat, pos, uv, argb, half, roll, snap: null }
    if (kind === 2) sprites = true
    if (n > 1) {
      // where the face is in every frame: tells smooth movement from a jump
      const center = i => {
        const p = at(pos, i), m = mats[mat]
        apply(m, m.length > 12 ? i * 12 : 0, p, 0, tmp)
        if (kind === 2) return
        apply(m, m.length > 12 ? i * 12 : 0, p, 6, tmp2)
        for (let k = 0; k < 3; k++) tmp[k] = (tmp[k] + tmp2[k]) / 2
      }
      center(0)
      let last = [...tmp]
      for (let i = 0; i < n; i++) {
        center((i + 1) % n)
        const d = Math.abs(tmp[0] - last[0]) + Math.abs(tmp[1] - last[1]) + Math.abs(tmp[2] - last[2])
        if (d > JUMP) (item.snap ||= new Uint8Array(n))[i] = 1
        last = [...tmp]
      }
    }
    const key = `${kind}:${tex}:${mode}:${clear}`
    if (!batches.has(key)) batches.set(key, { kind, tex, mode, clear, items: [] })
    batches.get(key).items.push(item)
  }

  for (const b of batches.values()) {
    const count = b.items.length
    const g = new THREE.BufferGeometry()
    const attr = (name, size) => {
      const a = new THREE.BufferAttribute(new Float32Array(count * 4 * size), size)
      a.setUsage(THREE.DynamicDrawUsage)
      g.setAttribute(name, a)
      return a
    }
    b.pos = attr('position', 3)
    b.col = attr('color', 4)
    b.uvs = b.kind ? attr('uv', 2) : null
    const idx = new (count > 16000 ? Uint32Array : Uint16Array)(count * 6)
    for (let i = 0; i < count; i++) idx.set([0, 1, 2, 0, 2, 3].map(k => i * 4 + k), i * 6)
    g.setIndex(new THREE.BufferAttribute(idx, 1))
    b.mesh = new THREE.Mesh(g, material(b.kind, b.tex, b.mode, b.clear, textures))
    b.mesh.frustumCulled = false
    b.mesh.renderOrder = b.kind === 2 ? 3 : b.mode === 1 ? 2 : b.clear ? 1 : 0
    b.colorMoves = b.items.some(i => i.argb && i.argb.f)
    b.uvMoves = b.items.some(i => i.uv && i.uv.f)
    group.add(b.mesh)
  }

  const inv = new THREE.Matrix4(), right = new THREE.Vector3(), up = new THREE.Vector3()
  let first = true, lastFrame = -1

  const update = (time, camera) => {
    if (!first && n === 1 && !sprites) return
    const x = n > 1 ? (time % seconds) / seconds * n : 0
    const i0 = Math.min(n - 1, Math.floor(x)), i1 = (i0 + 1) % n, f = x - i0
    mats.forEach((m, k) => {
      if (m.length === 12) return
      const c = cur[k], a = i0 * 12, b = i1 * 12
      for (let j = 0; j < 12; j++) c[j] = m[a + j] + (m[b + j] - m[a + j]) * f
    })
    if (sprites) {
      inv.copy(group.matrixWorld).invert()
      right.set(1, 0, 0).applyQuaternion(camera.quaternion).transformDirection(inv)
      up.set(0, 1, 0).applyQuaternion(camera.quaternion).transformDirection(inv)
    }
    for (const b of batches.values()) {
      const pos = b.pos.array, col = b.col.array
      const doColor = first || b.colorMoves
      const doUv = b.uvs && (first || (b.uvMoves && i0 !== lastFrame))
      b.items.forEach((it, k) => {
        const snap = it.snap && it.snap[i0]
        const g = snap ? 0 : f
        const src = mats[it.mat]
        const m = snap && src.length > 12 ? src : cur[it.mat]
        const mo = snap && src.length > 12 ? i0 * 12 : 0
        const c0 = at(it.argb, i0) >>> 0, c1 = it.argb && it.argb.f ? it.argb.f[i1] >>> 0 : c0
        // a face that is only there for some frames must not fade through solid material
        const a0 = c0 >>> 24, a1 = c1 >>> 24
        const visible = a0 > 0 || (a1 > 0 && (b.kind || b.clear || b.mode === 1))
        let o = k * 12
        if (!visible) {
          pos.fill(0, o, o + 12)
        } else {
          const p0 = at(it.pos, i0), p1 = it.pos.f ? it.pos.f[i1] : p0
          if (it.kind === 2) {
            apply(m, mo, p0, 0, tmp)
            if (p1 !== p0) {
              apply(m, mo, p1, 0, tmp2)
              for (let j = 0; j < 3; j++) tmp[j] += (tmp2[j] - tmp[j]) * g
            }
            const h0 = at(it.half, i0), h = h0 + ((it.half && it.half.f ? it.half.f[i1] : h0) - h0) * g
            const r0 = at(it.roll, i0)
            let dr = (it.roll && it.roll.f ? it.roll.f[i1] : r0) - r0
            if (Math.abs(dr) > 180) dr -= Math.sign(dr) * 360
            const rad = (r0 + dr * g) * Math.PI / 180, cs = Math.cos(rad) * h, sn = Math.sin(rad) * h
            for (let v = 0; v < 4; v++) {
              const s = X[v] * cs - Y[v] * sn, w = X[v] * sn + Y[v] * cs
              pos[o++] = tmp[0] + right.x * s + up.x * w
              pos[o++] = tmp[1] + right.y * s + up.y * w
              pos[o++] = tmp[2] + right.z * s + up.z * w
            }
          } else {
            for (let v = 0; v < 12; v += 3) {
              apply(m, mo, p0, v, tmp)
              if (p1 !== p0) {
                apply(m, mo, p1, v, tmp2)
                for (let j = 0; j < 3; j++) tmp[j] += (tmp2[j] - tmp[j]) * g
              }
              pos[o++] = tmp[0]; pos[o++] = tmp[1]; pos[o++] = tmp[2]
            }
          }
        }
        if (doColor) {
          const mix = s => { const u = c0 >>> s & 255; return u + ((c1 >>> s & 255) - u) * g }
          const r = LINEAR[Math.round(mix(16))], gr = LINEAR[Math.round(mix(8))], bl = LINEAR[Math.round(mix(0))], al = mix(24) / 255
          for (let v = 0, q = k * 16; v < 4; v++) { col[q++] = r; col[q++] = gr; col[q++] = bl; col[q++] = al }
        }
        if (doUv) b.uvs.array.set(data.uv[at(it.uv, i0)], k * 8)
      })
      b.pos.needsUpdate = true
      if (doColor) b.col.needsUpdate = true
      if (doUv) b.uvs.needsUpdate = true
    }
    first = false
    lastFrame = i0
  }

  return {
    group,
    pose: data.pose || null,
    update,
    dispose() {
      group.parent?.remove(group)
      for (const b of batches.values()) {
        b.mesh.geometry.dispose()
        b.mesh.material.dispose()
      }
    },
  }
}
