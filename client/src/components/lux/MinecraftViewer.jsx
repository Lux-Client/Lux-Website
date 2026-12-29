import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createClip, loadCosmetic, loadCosmeticIndex, loadEmote, profileVideo } from './cosmeticClip'

/* 3D-Vorschau eines Minecraft-Spielers wie im Spiel: Skin (klassisch oder schmal), Cape und
   Lux-Cosmetics bzw. ein laufendes Emote. Das Modell ist genau wie Minecrafts PlayerModel aufgebaut
   (gleiche Gelenke, gleiche Skin-Bereiche, Pixel als Einheit, y nach unten), die Cosmetics kommen als
   fertige Flächen samt Bewegung aus dem Mod-Code (cosmeticClip.js, tools/export-cosmetics.sh im
   Lux-Client-Repo). */

const PARTS = ['head', 'body', 'rightArm', 'leftArm', 'rightLeg', 'leftLeg']

// ---------------------------------------------------------------- Geometrie

/** Quader wie Minecrafts ModelPart.Cube: gleiche Ecken, gleiche Textur-Bereiche. */
function cube(x, y, z, w, h, d, u, v, grow, texW, texH) {
  const x0 = x - grow, y0 = y - grow, z0 = z - grow
  const x1 = x + w + grow, y1 = y + h + grow, z1 = z + d + grow
  const V = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ]
  const f7 = u, f8 = u + d, f9 = u + d + w, f10 = u + d + w + w, f11 = u + d + w + d, f12 = u + d + w + d + w
  const f13 = v, f14 = v + d, f15 = v + d + h
  // [Ecken, u1, v1, u2, v2] - wie Minecraft: Ecke 0 = (u2,v1), 1 = (u1,v1), 2 = (u1,v2), 3 = (u2,v2)
  const faces = [
    [[5, 4, 0, 1], f8, f13, f9, f14],
    [[2, 3, 7, 6], f9, f14, f10, f13],
    [[0, 4, 7, 3], f7, f14, f8, f15],
    [[1, 0, 3, 2], f8, f14, f9, f15],
    [[5, 1, 2, 6], f9, f14, f11, f15],
    [[4, 5, 6, 7], f11, f14, f12, f15],
  ]
  const pos = [], uv = [], idx = []
  for (const [c, u1, v1, u2, v2] of faces) {
    const base = pos.length / 3
    // ein Hauch nach innen, damit an den Kanten keine Nachbar-Pixel durchblitzen
    const e = 0.02, du = u2 > u1 ? e : -e, dv = v2 > v1 ? e : -e
    const a1 = u1 + du, a2 = u2 - du, b1 = v1 + dv, b2 = v2 - dv
    const uvs = [[a2, b1], [a1, b1], [a1, b2], [a2, b2]]
    for (let i = 0; i < 4; i++) {
      pos.push(...V[c[i]])
      uv.push(uvs[i][0] / texW, 1 - uvs[i][1] / texH)
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/**
 * Skin wie Minecraft ihn verarbeitet: alte 64x32-Skins auf 64x64 bringen (linker Arm/Bein gespiegelt),
 * die Grundschicht deckend machen und bei alten Skins eine ganz deckende Hut-Ebene ausblenden.
 */
function skinCanvas(img) {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingEnabled = false
  const legacy = img.naturalHeight * 2 === img.naturalWidth
  if (legacy) {
    ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, 64, 32)
    const copy = (sx, sy, w, h, dx, dy) => {
      ctx.save()
      ctx.translate(dx + w, dy)
      ctx.scale(-1, 1)
      ctx.drawImage(c, sx, sy, w, h, 0, 0, w, h)
      ctx.restore()
    }
    for (const [sx, dx] of [[0, 16], [40, 32]]) {
      copy(sx + 4, 16, 4, 4, dx + 4, 48); copy(sx + 8, 16, 4, 4, dx + 8, 48)
      copy(sx, 20, 4, 12, dx + 8, 52); copy(sx + 4, 20, 4, 12, dx + 4, 52)
      copy(sx + 8, 20, 4, 12, dx, 52); copy(sx + 12, 20, 4, 12, dx + 12, 52)
    }
  } else {
    ctx.drawImage(img, 0, 0, 64, 64)
  }
  const data = ctx.getImageData(0, 0, 64, 64)
  const px = data.data
  const each = (x0, y0, x1, y1, fn) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) fn((y * 64 + x) * 4)
  }
  if (legacy) {
    let seeThrough = false
    each(32, 0, 64, 16, i => { if (px[i + 3] < 128) seeThrough = true })
    if (!seeThrough) each(32, 0, 64, 16, i => { px[i + 3] = 0 })
  }
  for (const r of [[0, 0, 32, 16], [0, 16, 64, 32], [16, 48, 48, 64]]) each(...r, i => { px[i + 3] = 255 })
  ctx.putImageData(data, 0, 0)
  return c
}

/**
 * Cape-Textur im Minecraft-Format (64x32). Echte Cape-Texturen (64x32, 22x17 und Vielfache) bleiben
 * wie sie sind; jedes andere Bild wird wie im Mod auf die Außenseite gelegt (auf 10:16 zugeschnitten).
 */
export function capeCanvas(img) {
  const w = img.naturalWidth, h = img.naturalHeight
  const c = document.createElement('canvas')
  const ctx = c.getContext('2d')
  if (w === h * 2 && w >= 64) {
    c.width = w; c.height = h
    ctx.drawImage(img, 0, 0)
    return { canvas: c, smooth: w > 256 }
  }
  if (w * 17 === h * 22) {
    const k = w / 22
    c.width = 64 * k; c.height = 32 * k
    ctx.drawImage(img, 0, 0)
    return { canvas: c, smooth: false }
  }
  const k = Math.max(1, Math.min(48, Math.round(Math.min(w / 10, h / 16))))
  c.width = 64 * k; c.height = 32 * k
  ctx.imageSmoothingEnabled = true
  ctx.fillStyle = '#1c1c22'
  ctx.fillRect(0, 0, c.width, c.height)
  const scale = Math.max(10 / w, 16 / h)
  const sw = 10 / scale, sh = 16 / scale
  const sx = (w - sw) / 2, sy = (h - sh) / 2
  ctx.drawImage(img, sx, sy, sw, sh, k, k, 10 * k, 16 * k)
  // Innenseite und Ränder etwas dunkler aus demselben Bild
  ctx.globalAlpha = 0.55
  ctx.drawImage(img, sx, sy, sw, sh, 12 * k, k, 10 * k, 16 * k)
  ctx.drawImage(img, sx, sy, sw, sh, 0, k, k, 16 * k)
  ctx.drawImage(img, sx, sy, sw, sh, 11 * k, k, k, 16 * k)
  ctx.drawImage(img, sx, sy, sw, sh, k, 0, 10 * k, k)
  ctx.drawImage(img, sx, sy, sw, sh, 11 * k, 0, 10 * k, k)
  ctx.globalAlpha = 1
  return { canvas: c, smooth: k > 4 }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

// ---------------------------------------------------------------- Komponente

/**
 * skin: Bild-URL (Standard: Steve über die Lux-API), slim: schmale Arme, cape: Bild-URL,
 * cosmetic: Cosmetic-ID (eins allein, auch Spuren, Effekte und Profil-Hintergründe), cosmetics: mehrere
 * getragene, emote: Emote-ID, autoRotate: dreht sich langsam.
 */
export default function MinecraftViewer({ skin = '/api/lux/skin/MHF_Steve', slim = false, cape = null, cosmetic = null, cosmetics = null, zoom = true,
  emote = null, autoRotate = true, className = '', onState }) {
  const mount = useRef(null)
  const api = useRef(null)
  const [video, setVideo] = useState(null)

  // Szene einmal aufbauen
  useEffect(() => {
    const el = mount.current
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    let ratio = Math.min(window.devicePixelRatio || 1, 2)
    renderer.setPixelRatio(ratio)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    scene.add(new THREE.AmbientLight(0xffffff, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.4)
    sun.position.set(-20, 40, -30)
    scene.add(sun)
    const back = new THREE.DirectionalLight(0xffffff, 0.5)
    back.position.set(20, 10, 40)
    scene.add(back)

    const camera = new THREE.PerspectiveCamera(38, 1, 1, 1000)
    camera.position.set(-26, 30, -76)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 19, 0)
    controls.enablePan = false
    controls.enableZoom = zoom
    if (!zoom) renderer.domElement.style.touchAction = 'pan-y' // auf dem Handy weiter scrollen können
    controls.minDistance = 25
    controls.maxDistance = 140
    controls.autoRotate = autoRotate
    controls.autoRotateSpeed = 1.6
    controls.enableDamping = true
    controls.update()

    // Gruppen wie im Spiel: Emote-Drehung um 1 Block über den Füßen, dann Minecrafts Spiegelung
    const rootPose = new THREE.Group()
    const offset = new THREE.Group()
    offset.position.y = -16
    const flip = new THREE.Group()
    flip.scale.set(-1, -1, 1)
    const model = new THREE.Group()
    model.position.y = -24.016
    rootPose.add(offset); offset.add(flip); flip.add(model)
    scene.add(rootPose)

    const parts = {}
    for (const name of PARTS) {
      parts[name] = new THREE.Group()
      parts[name].rotation.order = 'ZYX'
      model.add(parts[name])
    }

    const skinTex = new THREE.Texture()
    skinTex.magFilter = THREE.NearestFilter
    skinTex.minFilter = THREE.NearestFilter
    skinTex.colorSpace = THREE.SRGBColorSpace
    const base = new THREE.MeshLambertMaterial({ map: skinTex, side: THREE.FrontSide, alphaTest: 0.05 })
    const layer = new THREE.MeshLambertMaterial({ map: skinTex, side: THREE.DoubleSide, transparent: true, alphaTest: 0.05 })
    const capeTex = new THREE.Texture()
    capeTex.colorSpace = THREE.SRGBColorSpace
    const capeMat = new THREE.MeshLambertMaterial({ map: capeTex, side: THREE.DoubleSide, alphaTest: 0.05 })
    const capeGroup = new THREE.Group()
    capeGroup.rotation.order = 'XYZ' // wie Minecraft: erst um 180° drehen, dann nach hinten kippen
    capeGroup.position.set(0, 0, 2)
    capeGroup.rotation.set(0.12, Math.PI, 0)
    const capeMesh = new THREE.Mesh(cube(-5, 0, -1, 10, 16, 1, 0, 0, 0, 64, 32), capeMat)
    capeGroup.add(capeMesh)
    capeGroup.visible = false
    parts.body.add(capeGroup)

    const pivots = {}
    const buildBody = isSlim => {
      for (const name of PARTS) {
        for (const child of [...parts[name].children]) {
          if (child.userData.skin) parts[name].remove(child)
        }
      }
      const arm = isSlim ? 3 : 4
      const def = {
        head: { p: [0, 0, 0], c: [-4, -8, -4, 8, 8, 8], u: [0, 0], o: [32, 0], g: 0.5 },
        body: { p: [0, 0, 0], c: [-4, 0, -2, 8, 12, 4], u: [16, 16], o: [16, 32], g: 0.25 },
        rightArm: { p: [-5, isSlim ? 2.5 : 2, 0], c: [isSlim ? -2 : -3, -2, -2, arm, 12, 4], u: [40, 16], o: [40, 32], g: 0.25 },
        leftArm: { p: [5, isSlim ? 2.5 : 2, 0], c: [-1, -2, -2, arm, 12, 4], u: [32, 48], o: [48, 48], g: 0.25 },
        rightLeg: { p: [-1.9, 12, 0], c: [-2, 0, -2, 4, 12, 4], u: [0, 16], o: [0, 32], g: 0.25 },
        leftLeg: { p: [1.9, 12, 0], c: [-2, 0, -2, 4, 12, 4], u: [16, 48], o: [0, 48], g: 0.25 },
      }
      for (const [name, d] of Object.entries(def)) {
        const [x, y, z, w, h, dd] = d.c
        const inner = new THREE.Mesh(cube(x, y, z, w, h, dd, d.u[0], d.u[1], 0, 64, 64), base)
        const outer = new THREE.Mesh(cube(x, y, z, w, h, dd, d.o[0], d.o[1], d.g, 64, 64), layer)
        inner.userData.skin = outer.userData.skin = true
        parts[name].add(inner, outer)
        pivots[name] = d.p
        parts[name].position.set(...d.p)
      }
    }
    buildBody(false)

    const textures = new Map()
    const state = { load: 0, clips: [], pose: null, emoteLoad: 0, emote: null, props: [], start: performance.now() }

    const resize = () => {
      const w = el.clientWidth || 300
      const h = el.clientHeight || 400
      renderer.setSize(w, h, false)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)

    const applyEmote = (e, t) => {
      const n = e.frames.length
      const x = t * e.fps
      let i = Math.floor(x)
      let next
      if (e.loops) {
        i %= n
        next = (i + 1) % n
      } else {
        i = Math.min(n - 1, i % (n + e.fps)) // Einmal-Emotes: kurz am Ende stehen, dann von vorn
        next = Math.min(n - 1, i + 1)
      }
      const a = e.frames[i], b = e.frames[next], k = x - Math.floor(x)
      // Zwischenbild; große Sprünge (Winkel läuft über) nicht verwischen
      const f = a.map((v, j) => (Math.abs(b[j] - v) > (j % 6 < 3 ? 2 : 6) ? v : v + (b[j] - v) * k))
      PARTS.forEach((name, p) => {
        const o = p * 6
        parts[name].rotation.set(f[o], f[o + 1], f[o + 2])
        parts[name].position.set(pivots[name][0] + f[o + 3], pivots[name][1] + f[o + 4], pivots[name][2] + f[o + 5])
      })
      rootPose.rotation.order = 'YXZ'
      rootPose.rotation.set(f[36], f[37], f[38])
      rootPose.position.set(f[39] * 16, (f[40] + 1) * 16, f[41] * 16)
    }

    let raf = 0, onScreen = true, slow = 0, before = 0
    const loop = now => {
      raf = requestAnimationFrame(loop)
      // Nur zeichnen, was man sieht
      if (!onScreen) { before = 0; return }
      // Schwache Grafikkarte: Auflösung senken, damit es flüssig bleibt
      const took = before ? now - before : 16
      before = now
      slow = took > 200 ? slow : took > 30 ? slow + 1 : Math.max(0, slow - 2)
      if (slow > 25 && ratio > 0.75) {
        ratio = ratio > 1 ? 1 : 0.75
        slow = 0
        renderer.setPixelRatio(ratio)
        resize()
      }
      const t = (performance.now() - state.start) / 1000
      // Pose zurücksetzen
      for (const name of PARTS) {
        parts[name].rotation.set(0, 0, 0)
        parts[name].position.set(...pivots[name])
      }
      rootPose.position.set(0, 16, 0)
      rootPose.rotation.set(0, 0, 0)
      const pose = state.emote || state.pose
      if (pose) {
        applyEmote(pose, t)
      } else {
        // leichtes Atmen der Arme wie in Minecraft
        parts.rightArm.rotation.z = Math.cos(t * 1.8) * 0.05 + 0.05
        parts.leftArm.rotation.z = -(Math.cos(t * 1.8) * 0.05 + 0.05)
        parts.rightArm.rotation.x = Math.sin(t * 1.34) * 0.05
        parts.leftArm.rotation.x = -Math.sin(t * 1.34) * 0.05
      }
      controls.update()
      scene.updateMatrixWorld()
      camera.updateMatrixWorld()
      for (const c of state.clips) c.update(t, camera)
      for (const c of state.props) c.update(t, camera)
      renderer.render(scene, camera)
    }
    const io = new IntersectionObserver(([e]) => { onScreen = e.isIntersecting })
    io.observe(el)
    raf = requestAnimationFrame(loop)

    /** Requisiten eines Emotes (Gitarre, Bogen ...) an die richtigen Körperteile hängen. */
    const addProps = data => {
      const at = { HEAD: parts.head, BODY: parts.body, RIGHT_ARM: parts.rightArm, LEFT_ARM: parts.leftArm, ROOT: model }
      const added = (data.props || []).map(prop => {
        const clip = createClip(prop.clip, textures)
        ;(at[prop.attach] || model).add(clip.group)
        return clip
      })
      state.props.push(...added)
      return added
    }

    api.current = {
      async setSkin(url, isSlim) {
        buildBody(!!isSlim)
        try {
          const img = await loadImage(url)
          skinTex.image = skinCanvas(img)
          skinTex.needsUpdate = true
        } catch {
          // kein Skin: Modell bleibt ohne Textur
        }
      },
      async setCape(url) {
        if (!url) {
          capeGroup.visible = false
          return
        }
        try {
          const { canvas, smooth } = capeCanvas(await loadImage(url))
          capeTex.image = canvas
          capeTex.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter
          capeTex.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter
          capeTex.needsUpdate = true
          capeGroup.visible = true
        } catch {
          capeGroup.visible = false
        }
      },
      /** Eins oder mehrere Cosmetics gleichzeitig. single = Kamera passt sich an (Flügel von hinten, Effekte weiter weg). */
      async setCosmetics(ids, single) {
        const load = ++state.load
        const index = ids.length ? await loadCosmeticIndex() : null
        const loaded = await Promise.all(ids.map(async id => {
          const info = index.cosmetics[id]
          if (!info) { if (single) throw new Error(`unknown cosmetic ${id}`); return null }
          if (info.part === 'PROFILE') return { id, info, video: await profileVideo(id) }
          // Spuren und Effekte laufen nur allein: sie brauchen die passende Bewegung des Spielers
          if (!single && (info.part === 'TRAIL' || info.part === 'EFFECT')) return null
          const data = await loadCosmetic(id).catch(e => { if (single) throw e; return null })
          return data && { id, info, data, pose: data.pose ? await loadEmote(data.pose) : null }
        }))
        if (load !== state.load || !api.current) return // inzwischen etwas anderes gewählt
        capeMesh.visible = !loaded.some(l => l?.info.hidesCape) // liegt dort, wo das Cape hängt (wie in der Mod)
        for (const c of state.clips) c.dispose()
        for (const c of state.poseProps || []) { c.dispose(); state.props = state.props.filter(p => p !== c) }
        state.clips = []
        state.pose = null
        state.poseProps = []
        setVideo(loaded.find(l => l?.video)?.video || null)
        const slot = single && loaded[0] ? loaded[0].info.slot : null
        if (single) {
          // Flügel, Rucksäcke & Co. sieht man von hinten besser
          const behind = ['wings', 'back', 'tail'].includes(slot)
          const far = slot === 'trail' ? 1.55 : slot === 'hit_effect' || slot === 'kill_effect' ? 1.3 : 1
          // Spur und Effekt laufen neben dem Spieler: beides zusammen mittig zeigen
          controls.target.x = slot === 'trail' ? 22 : far > 1 ? 4 : 0
          if (behind) camera.position.set(-30, 30, 74)
          else camera.position.set(controls.target.x - 26 * far, 19 + 11 * far, -76 * far)
          controls.update()
        }
        for (const l of loaded) {
          if (!l || !l.data) continue
          const { info } = l
          const clip = createClip(l.data, textures)
          const g = clip.group
          if (info.part === 'COMPANION') g.position.set(15, 24, -3)
          if (info.part === 'ITEM') {
            // Schild in der linken Hand, wie in der Shop-Vorschau der Mod
            g.position.set(1.5, 9, -3)
            g.scale.setScalar(0.7)
          }
          ;(info.part === 'HEAD' ? parts.head : info.part === 'BODY' ? parts.body : info.part === 'ITEM' ? parts.leftArm : model).add(g)
          state.clips.push(clip)
          if (l.pose) {
            state.pose = l.pose
            state.start = performance.now()
            state.poseProps = addProps(l.pose)
          }
        }
      },
      async setEmote(id) {
        const load = ++state.emoteLoad
        const data = id ? await loadEmote(id) : null
        if (load !== state.emoteLoad || !api.current) return
        for (const c of state.props) if (!(state.poseProps || []).includes(c)) c.dispose()
        state.props = [...(state.poseProps || [])]
        state.emote = data
        if (!data) return
        addProps(data)
        state.start = performance.now()
      },
      setAutoRotate(v) { controls.autoRotate = v },
    }
    onState?.('ready')

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      io.disconnect()
      controls.dispose()
      scene.traverse(o => {
        if (o.geometry) o.geometry.dispose()
        if (o.material) o.material.dispose()
      })
      for (const t of textures.values()) t.dispose()
      skinTex.dispose()
      capeTex.dispose()
      renderer.dispose()
      renderer.forceContextLoss() // Browser erlauben nur wenige 3D-Ansichten gleichzeitig
      el.removeChild(renderer.domElement)
      api.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => { api.current?.setSkin(skin, slim) }, [skin, slim])
  useEffect(() => { api.current?.setCape(cape) }, [cape])
  const wear = cosmetics ? cosmetics.join(',') : cosmetic || ''
  useEffect(() => {
    api.current?.setCosmetics(wear ? wear.split(',') : [], !cosmetics).catch(() => onState?.('error'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wear])
  useEffect(() => { api.current?.setEmote(emote).catch(() => onState?.('error')) }, [emote])
  useEffect(() => { api.current?.setAutoRotate(autoRotate) }, [autoRotate])

  return (
    <div className={`relative h-full w-full overflow-hidden ${className}`}>
      {video && <video key={video} src={video} autoPlay loop muted playsInline className="absolute inset-0 h-full w-full object-cover" />}
      <div ref={mount} className="relative h-full w-full cursor-grab active:cursor-grabbing" />
    </div>
  )
}
