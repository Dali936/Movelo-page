import * as THREE from "./assets/4d/engine.min.js";

const assetRoot = new URL("./assets/4d/", import.meta.url);
const reconstructionVersion = new URL(import.meta.url).search;

async function getFile(path, signal) {
  const url = new URL(path, assetRoot);
  url.search = reconstructionVersion;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Could not load ${path} (HTTP ${response.status})`);
  return response;
}

async function binary(path, signal) {
  const response = await getFile(path, signal);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.buffer;
  const data = THREE.gunzipSync(bytes);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}

// Each visible body has one record. The first pose is absolute. Later poses
// store millimetre deltas against the same slot in the preceding video frame.
function decodeMotion(buffer, counts, stride) {
  const offsets = [0];
  for (const count of counts) offsets.push(offsets.at(-1) + count);
  const entries = offsets.at(-1) * stride;
  if (buffer.byteLength !== entries * 2) throw new Error("Incomplete motion data");
  const packed = new Uint8Array(buffer);
  const poses = new Int16Array(entries);
  for (let f = 0; f < counts.length; f++) {
    for (let body = 0; body < counts[f]; body++) {
      const start = (offsets[f] + body) * stride;
      const end = start + stride;
      const hasPrevious = f > 0 && body < counts[f - 1];
      const distance = hasPrevious ? counts[f - 1] * stride : 0;
      for (let i = start; i < end; i++) {
        const delta = packed[i] | (packed[i + entries] << 8);
        poses[i] = delta + (hasPrevious ? poses[i - distance] : 0);
      }
    }
  }
  return { poses, offsets };
}

let topology;
export async function loadClip(name, signal) {
  topology ??= binary("topology.bin.gz").catch(error => { topology = undefined; throw error; });
  const [meta, triangles, motion, points] = await Promise.all([
    getFile(`${name}/sequence.json`, signal).then(response => response.json()),
    topology,
    binary(`${name}/motion.bin.gz`, signal),
    binary(`${name}/scene.bin.gz`, signal)
  ]);
  if (meta.frameTicks.length !== meta.bodyCounts.length || points.byteLength !== meta.pointCount * 9 ||
      triangles.byteLength !== meta.indexCount * 2) throw new Error("Incomplete reconstruction");
  if (meta.personIds && (meta.personIds.length !== meta.bodyCounts.reduce((sum, n) => sum + n, 0) ||
      meta.personIds.some(id => !Number.isSafeInteger(id) || id < 0))) throw new Error("Invalid person tracks");
  const times = meta.frameTicks.map(t => t * meta.secondsPerTick);
  return { meta, times, indices: new Uint16Array(triangles), points,
    ...decodeMotion(motion, meta.bodyCounts, meta.vertexCount * 3) };
}

function makeCloud(clip) {
  const n = clip.meta.pointCount * 3;
  const xyz = new Int16Array(clip.points, 0, n);
  const rgb = new Uint8Array(clip.points, n * 2, n);
  const lookup = Array.from({ length: 256 }, (_, i) => {
    const c = i / 255;
    return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(xyz, x => x * clip.meta.step), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(Float32Array.from(rgb, c => lookup[c]), 3));
  const material = new THREE.PointsMaterial({
    size: 2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: .66, depthWrite: false
  });
  const cloud = new THREE.Points(geometry, material);
  // Blend the nearest sample once per pixel so dense points do not erase the mesh behind them.
  const depthMaterial = material.clone();
  depthMaterial.colorWrite = false;
  depthMaterial.depthWrite = true;
  const depth = new THREE.Points(geometry, depthMaterial);
  depth.renderOrder = 1;
  cloud.renderOrder = 2;
  cloud.add(depth);
  return cloud;
}

function overviewWidth({ meta, poses, offsets }) {
  // The export frames the primary performer. Include the other people on narrow screens.
  const stride = meta.vertexCount * 3;
  const extents = [];
  for (let frame = 0; frame < meta.bodyCounts.length; frame += 8) {
    if (meta.bodyCounts[frame] < 2) continue;
    let extent = 0;
    const end = offsets[frame + 1] * stride;
    for (let x = offsets[frame] * stride; x < end; x += 3) {
      extent = Math.max(extent, Math.abs(poses[x]));
    }
    extents.push(extent);
  }
  if (!extents.length) return meta.fitWidth;
  // A brief outlying prediction should not set the scale for the whole sequence.
  extents.sort((a, b) => a - b);
  const extent = extents[Math.floor((extents.length - 1) * .98)];
  return Math.max(meta.fitWidth, 2 * extent * meta.step + .15);
}

const personColors = [0x148f88, 0xd33f42];

export class MotionScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf4f6f5);
    this.camera = new THREE.OrthographicCamera(-3, 3, 2, -2, .04, 120);
    this.controls = new THREE.OrbitControls(this.camera, canvas);
    this.controls.minZoom = .35;
    this.controls.maxZoom = 16;
    this.controls.listenToKeyEvents(canvas);
    this.controls.addEventListener("change", () => this.render());
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xe0ecea, 1.5));
    const key = new THREE.DirectionalLight(0xffffff, 2.35);
    key.position.set(-4, 7, 5);
    this.scene.add(key);
    this.center = this.camera.position.clone();
    this.bodies = [];
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
  }

  clear() {
    for (const body of this.bodies) {
      this.scene.remove(body);
      body.geometry.dispose();
      body.material.dispose();
    }
    this.bodies = [];
    if (this.cloud) {
      this.scene.remove(this.cloud);
      this.cloud.geometry.dispose();
      this.cloud.material.dispose();
      this.cloud.children[0].material.dispose();
      this.cloud = null;
    }
    this.clip = null;
  }

  setClip(clip, follow, showCloud) {
    this.clear();
    this.center.set(0, 0, 0);
    this.clip = clip;
    const ids = clip.meta.personIds;
    this.followId = ids?.includes(0) ? 0 : ids?.[0];
    this.overviewWidth = overviewWidth(clip);
    this.follow = follow;
    this.cloud = makeCloud(clip);
    this.cloud.visible = showCloud;
    this.scene.add(this.cloud);
    for (let i = 0; i < Math.max(...clip.meta.bodyCounts); i++) {
      const g = new THREE.BufferGeometry();
      g.setIndex(new THREE.BufferAttribute(clip.indices, 1));
      const stride = clip.meta.vertexCount * 3;
      for (const name of ["position", "normal"]) {
        g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(stride), 3).setUsage(THREE.DynamicDrawUsage));
      }
      const body = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ roughness: .73 }));
      body.frustumCulled = false;
      this.bodies.push(body);
      this.scene.add(body);
    }
    this.frame = -1;
    this.setFrame(0);
    this.resize();
    this.resetView();
  }

  resize() {
    if (!this.clip) return;
    const { width, height } = this.canvas.parentElement.getBoundingClientRect();
    if (!width || !height) return;
    const aspect = width / height;
    const previous = this.frustumHeight;
    this.frustumHeight = Math.max(this.clip.meta.fitHeight, this.overviewWidth / aspect);
    const half = this.frustumHeight / 2;
    Object.assign(this.camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
    if (previous && this.follow) this.camera.zoom *= this.frustumHeight / previous;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(Math.round(width), Math.round(height), false);
    this.render();
  }

  resetView() {
    if (!this.clip) return;
    const target = this.controls.target;
    if (this.follow) target.copy(this.center);
    else target.set(0, 0, 0);
    this.camera.position.copy(target);
    this.camera.position.y += 3.8;
    this.camera.position.z += 12;
    this.camera.zoom = this.follow ? this.frustumHeight / 3.05 : .85;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
  }

  setFrame(frame) {
    if (!this.clip || this.frame === frame) return;
    const { meta, poses, offsets } = this.clip;
    const previousCenter = this.center.clone();
    for (let index = 0; index < this.bodies.length; index++) {
      const body = this.bodies[index];
      body.visible = index < meta.bodyCounts[frame];
      if (!body.visible) continue;
      const record = offsets[frame] + index;
      const id = meta.personIds?.[record] ?? 0;
      if (body.userData.personId !== id) {
        body.userData.personId = id;
        if (id < personColors.length) body.material.color.setHex(personColors[id]);
        else body.material.color.setHSL((.62 + (id - 2) * .618034) % 1, .7, .46);
      }
      const position = body.geometry.getAttribute("position");
      const start = record * position.array.length;
      for (let i = 0; i < position.array.length; i++) position.array[i] = poses[start + i] * meta.step;
      position.needsUpdate = true;
      body.geometry.computeVertexNormals();
      if (meta.personIds ? id === this.followId : index === 0) {
        body.geometry.computeBoundingBox();
        body.geometry.boundingBox.getCenter(this.center);
      }
    }
    if (this.follow && this.frame >= 0 && meta.bodyCounts[frame]) {
      const shift = this.center.clone().sub(previousCenter);
      this.camera.position.add(shift);
      this.controls.target.add(shift);
      this.controls.update();
    }
    this.frame = frame;
    this.render();
  }

  render() {
    if (!this.clip || !this.frustumHeight) return;
    this.cloud.material.size = Math.max(1.3, Math.min(8,
      this.canvas.clientHeight * this.camera.zoom * .022 / this.frustumHeight));
    this.cloud.children[0].material.size = this.cloud.material.size;
    this.renderer.render(this.scene, this.camera);
  }
}
