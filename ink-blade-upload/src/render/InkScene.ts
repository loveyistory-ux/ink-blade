/**
 * InkScene — 3D 水墨国风「竹林石台」场景构建
 *
 * 包含元素（对应 GAME_DESIGN.md 2.1）：
 * - 宣纸烟岚天空穹顶与指数雾效
 * - 青石圆形擂台（程序化青石拼缝与淡墨界环纹理 + 石阶边缘 + 界碑 + 石灯笼）
 * - 环绕竹林（InstancedMesh 随风轻摇）
 * - 水墨山石与远景层叠水墨山峦
 * - 传统飞檐凉亭与石牌坊剪影
 */

import * as THREE from 'three';
import { GAME_CONFIG } from '../config/gameConfig';

interface BambooSwayTarget {
  mesh: THREE.InstancedMesh;
  baseMatrices: THREE.Matrix4[];
  phases: number[];
  heights: number[];
}

interface MistRibbon {
  mesh: THREE.Mesh;
  baseAngle: number;
  radius: number;
  speed: number;
  baseY: number;
}

export class InkScene {
  public readonly scene: THREE.Scene;
  private readonly swayTargets: BambooSwayTarget[] = [];
  private readonly mistRibbons: MistRibbon[] = [];
  private readonly lanternLights: THREE.PointLight[] = [];
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd9ddd8);
    this.scene.fog = new THREE.FogExp2(0xd8dcd7, 0.0138);

    this.setupLighting();
    this.buildSkyDome();
    this.buildBluestoneArena();
    this.buildPerimeterDetails();
    this.buildBambooGrove();
    this.buildScholarRocks();
    this.buildTraditionalSilhouettes();
    this.buildDistantInkMountains();
    this.buildDriftingMist();
  }

  private track<T extends { dispose: () => void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0xebeae4, 0x3b4245, 1.08);
    hemi.position.set(0, 40, 0);
    this.scene.add(hemi);

    // 主方向光：柔和山岚天光，产生清晰的地面落影以辅助距离判断
    const sun = new THREE.DirectionalLight(0xf6f3ea, 1.35);
    sun.position.set(18, 28, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 4;
    sun.shadow.camera.far = 75;
    const shadowSpan = 22;
    sun.shadow.camera.left = -shadowSpan;
    sun.shadow.camera.right = shadowSpan;
    sun.shadow.camera.top = shadowSpan;
    sun.shadow.camera.bottom = -shadowSpan;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.025;
    this.scene.add(sun);

    // 淡冷色背光，勾勒人物暗墨轮廓
    const rim = new THREE.DirectionalLight(0xc8d5dc, 0.55);
    rim.position.set(-16, 12, -20);
    this.scene.add(rim);
  }

  private buildSkyDome(): void {
    const skyGeo = this.track(new THREE.SphereGeometry(210, 32, 20));
    const skyMat = this.track(
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uTopColor: { value: new THREE.Color(0x98a2a6) },
          uMidColor: { value: new THREE.Color(0xd2d6d2) },
          uHorizonColor: { value: new THREE.Color(0xe7e5de) },
        },
        vertexShader: `
          varying vec3 vWorldPos;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform vec3 uTopColor;
          uniform vec3 uMidColor;
          uniform vec3 uHorizonColor;
          varying vec3 vWorldPos;
          void main() {
            float h = normalize(vWorldPos).y;
            float t1 = smoothstep(-0.05, 0.24, h);
            float t2 = smoothstep(0.22, 0.78, h);
            vec3 col = mix(uHorizonColor, uMidColor, t1);
            col = mix(col, uTopColor, t2);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      })
    );
    const sky = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(sky);
  }

  private createBluestoneTexture(): THREE.CanvasTexture {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2;
    const cy = size / 2;

    // 基底青石渐变（中心略润，外缘微深）
    const baseGrad = ctx.createRadialGradient(cx, cy, size * 0.04, cx, cy, size * 0.5);
    baseGrad.addColorStop(0, '#8d9390');
    baseGrad.addColorStop(0.58, '#7a8181');
    baseGrad.addColorStop(0.88, '#697072');
    baseGrad.addColorStop(1, '#4f5659');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    // 确定性伪随机石面肌理与淡墨晕染
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < 420; i++) {
      const rx = rand() * size;
      const ry = rand() * size;
      const rad = 12 + rand() * 54;
      const dark = rand() > 0.45;
      ctx.fillStyle = dark
        ? `rgba(42, 48, 50, ${0.03 + rand() * 0.045})`
        : `rgba(225, 224, 216, ${0.03 + rand() * 0.04})`;
      ctx.beginPath();
      ctx.arc(rx, ry, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // 同心青石板缝
    const rings = [0.12, 0.25, 0.39, 0.54, 0.69, 0.84, 0.93];
    ctx.strokeStyle = 'rgba(34, 39, 42, 0.46)';
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i] * (size * 0.5);
      ctx.lineWidth = i === rings.length - 1 ? 5 : 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      // 每圈切分放射石缝
      const segments = 8 + i * 6;
      const rInner = i === 0 ? 0 : rings[i - 1] * (size * 0.5);
      for (let s = 0; s < segments; s++) {
        const angle = (s / segments) * Math.PI * 2 + i * 0.21;
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = 'rgba(34, 39, 42, 0.35)';
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * rInner, cy + Math.sin(angle) * rInner);
        ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
        ctx.stroke();
      }
    }

    // 擂台中央淡墨太极/圆环印记（克制低饱和，提升空间参照）
    ctx.strokeStyle = 'rgba(26, 30, 33, 0.42)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.145, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(26, 30, 33, 0.22)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.295, 0, Math.PI * 2);
    ctx.stroke();

    // 淡墨 S 形气韵分隔线（增强方向感）
    ctx.strokeStyle = 'rgba(30, 34, 38, 0.28)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy - size * 0.0725, size * 0.0725, -Math.PI / 2, Math.PI / 2);
    ctx.arc(cx, cy + size * 0.0725, size * 0.0725, -Math.PI / 2, Math.PI / 2, true);
    ctx.stroke();

    // 外圈可战斗警戒淡墨环（与 playableRadius 对齐）
    const boundaryRatio = GAME_CONFIG.arena.playableRadius / GAME_CONFIG.arena.visualRadius;
    ctx.strokeStyle = 'rgba(28, 32, 35, 0.58)';
    ctx.lineWidth = 7;
    ctx.setLineDash([28, 14]);
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.5 * boundaryRatio, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return this.track(texture);
  }

  private buildBluestoneArena(): void {
    const r = GAME_CONFIG.arena.visualRadius;

    // 1. 主青石台面
    const topTex = this.createBluestoneTexture();
    const topGeo = this.track(new THREE.CircleGeometry(r, 72));
    topGeo.rotateX(-Math.PI / 2);
    const topMat = this.track(
      new THREE.MeshStandardMaterial({
        map: topTex,
        roughness: 0.88,
        metalness: 0.04,
      })
    );
    const topMesh = new THREE.Mesh(topGeo, topMat);
    topMesh.receiveShadow = true;
    topMesh.position.y = 0;
    this.scene.add(topMesh);

    // 2. 青石台座侧面与外沿石阶
    const sideMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x4c5255,
        roughness: 0.92,
        metalness: 0.03,
      })
    );
    const rimGeo = this.track(new THREE.CylinderGeometry(r + 0.28, r + 0.85, 1.35, 64, 1, false));
    const rimMesh = new THREE.Mesh(rimGeo, sideMat);
    rimMesh.position.y = -0.68;
    rimMesh.receiveShadow = true;
    this.scene.add(rimMesh);

    const lowerBaseGeo = this.track(
      new THREE.CylinderGeometry(r + 1.15, r + 3.2, 3.6, 48, 1, false)
    );
    const lowerBaseMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x393f42,
        roughness: 0.96,
      })
    );
    const lowerBase = new THREE.Mesh(lowerBaseGeo, lowerBaseMat);
    lowerBase.position.y = -3.1;
    this.scene.add(lowerBase);

    // 3. 擂台外侧林地底面（隐没于雾岚之中）
    const groundGeo = this.track(new THREE.CircleGeometry(150, 48));
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x565e5c,
        roughness: 0.98,
        metalness: 0.0,
      })
    );
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.position.y = -1.35;
    ground.receiveShadow = true;
    this.scene.add(ground);
  }

  private buildPerimeterDetails(): void {
    const r = GAME_CONFIG.arena.visualRadius;
    const stoneMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x464c4f,
        roughness: 0.9,
      })
    );
    const darkStoneMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x2e3336,
        roughness: 0.88,
      })
    );
    const lanternGlowMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xf1d6a7,
      })
    );

    // 8 根低矮石栏桩标示擂台八方
    const pillarGeo = this.track(new THREE.BoxGeometry(0.46, 1.05, 0.46));
    const capGeo = this.track(new THREE.BoxGeometry(0.62, 0.16, 0.62));
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.sin(angle) * (r + 0.05);
      const pz = Math.cos(angle) * (r + 0.05);

      const group = new THREE.Group();
      group.position.set(px, 0, pz);
      group.rotation.y = angle;

      const pillar = new THREE.Mesh(pillarGeo, stoneMat);
      pillar.position.y = 0.5;
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      group.add(pillar);

      const cap = new THREE.Mesh(capGeo, darkStoneMat);
      cap.position.y = 1.06;
      cap.castShadow = true;
      group.add(cap);

      this.scene.add(group);
    }

    // 4 盏中式石灯笼（斜角方位，温暖微光点缀黑白灰水墨画面）
    const baseGeo = this.track(new THREE.CylinderGeometry(0.42, 0.52, 0.35, 6));
    const shaftGeo = this.track(new THREE.CylinderGeometry(0.18, 0.24, 1.55, 6));
    const boxGeo = this.track(new THREE.CylinderGeometry(0.32, 0.32, 0.52, 6));
    const roofGeo = this.track(new THREE.ConeGeometry(0.72, 0.46, 6));

    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const dist = r + 1.55;
      const lx = Math.sin(angle) * dist;
      const lz = Math.cos(angle) * dist;

      const lantern = new THREE.Group();
      lantern.position.set(lx, -0.35, lz);

      const base = new THREE.Mesh(baseGeo, stoneMat);
      base.position.y = 0.18;
      lantern.add(base);

      const shaft = new THREE.Mesh(shaftGeo, stoneMat);
      shaft.position.y = 1.12;
      shaft.castShadow = true;
      lantern.add(shaft);

      const lampCore = new THREE.Mesh(boxGeo, lanternGlowMat);
      lampCore.position.y = 2.08;
      lantern.add(lampCore);

      const roof = new THREE.Mesh(roofGeo, darkStoneMat);
      roof.position.y = 2.55;
      roof.castShadow = true;
      lantern.add(roof);

      const light = new THREE.PointLight(0xeec78c, 1.2, 11, 2);
      light.position.set(0, 2.08, 0);
      lantern.add(light);
      this.lanternLights.push(light);

      this.scene.add(lantern);
    }
  }

  private createBambooLeafTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    // 细竹枝
    ctx.strokeStyle = 'rgba(28, 36, 32, 0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(128, 138);
    ctx.quadraticCurveTo(108, 122, 66, 110);
    ctx.moveTo(128, 138);
    ctx.quadraticCurveTo(154, 120, 192, 108);
    ctx.stroke();

    // 写意水墨竹叶笔锋（撇捺舒展的个字、介字竹叶形态）
    const drawLeaf = (
      x: number,
      y: number,
      angle: number,
      length: number,
      width: number,
      alpha: number
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const grad = ctx.createLinearGradient(0, 0, length, 0);
      grad.addColorStop(0, `rgba(26, 36, 31, ${alpha})`);
      grad.addColorStop(0.65, `rgba(38, 52, 45, ${alpha * 0.92})`);
      grad.addColorStop(1, `rgba(48, 62, 54, ${alpha * 0.55})`);
      ctx.fillStyle = grad;

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(length * 0.32, -width, length, 0);
      ctx.quadraticCurveTo(length * 0.34, width * 0.88, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    const leaves = [
      { x: 126, y: 132, a: -2.75, l: 108, w: 15, o: 0.92 },
      { x: 124, y: 126, a: -2.28, l: 96, w: 13, o: 0.85 },
      { x: 118, y: 134, a: 2.86, l: 102, w: 14, o: 0.88 },
      { x: 128, y: 130, a: -0.45, l: 112, w: 15, o: 0.94 },
      { x: 132, y: 124, a: -0.88, l: 92, w: 13, o: 0.82 },
      { x: 134, y: 136, a: 0.24, l: 104, w: 14, o: 0.88 },
      { x: 86, y: 118, a: -2.55, l: 78, w: 11, o: 0.78 },
      { x: 84, y: 122, a: 2.48, l: 74, w: 11, o: 0.76 },
      { x: 168, y: 116, a: -0.25, l: 82, w: 11, o: 0.8 },
      { x: 166, y: 124, a: 0.62, l: 74, w: 11, o: 0.75 },
    ];
    for (const leaf of leaves) {
      drawLeaf(leaf.x, leaf.y, leaf.a, leaf.l, leaf.w, leaf.o);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return this.track(texture);
  }

  private buildBambooGrove(): void {
    // 确定性竹林布局：擂台外围形成环抱竹海，但南北中轴留出远景通透视廊
    let seed = 4209;
    const rand = () => {
      seed = (seed * 48271) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    const stalkPositions: Array<{
      x: number;
      z: number;
      height: number;
      radius: number;
      tiltX: number;
      tiltZ: number;
      phase: number;
    }> = [];

    const count = 148;
    for (let i = 0; i < count; i++) {
      const angle = rand() * Math.PI * 2;
      // 保留正北远山观景小缺口，增强画面层次感
      const northDist = Math.abs(Math.atan2(Math.sin(angle - Math.PI), Math.cos(angle - Math.PI)));
      const minRadius = northDist < 0.24 ? 26.5 : 18.6;
      const dist = minRadius + Math.pow(rand(), 0.78) * 24.0;

      stalkPositions.push({
        x: Math.sin(angle) * dist,
        z: Math.cos(angle) * dist,
        height: 9.5 + rand() * 11.0,
        radius: 0.085 + rand() * 0.065,
        tiltX: (rand() - 0.5) * 0.09,
        tiltZ: (rand() - 0.5) * 0.09,
        phase: rand() * Math.PI * 2,
      });
    }

    // 竹竿（InstancedMesh）
    const stalkGeo = this.track(new THREE.CylinderGeometry(0.72, 1.0, 1.0, 6, 4));
    stalkGeo.translate(0, 0.5, 0); // 底部对齐原点，便于弯曲摇曳
    const stalkMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x2c3731,
        roughness: 0.78,
        metalness: 0.05,
      })
    );
    const stalkMesh = new THREE.InstancedMesh(stalkGeo, stalkMat, stalkPositions.length);
    stalkMesh.castShadow = true;
    stalkMesh.receiveShadow = true;

    const stalkMatrices: THREE.Matrix4[] = [];
    const stalkPhases: number[] = [];
    const stalkHeights: number[] = [];

    // 水墨笔锋竹叶簇（双面交叉平面卡，自然舒展无几何棱角）
    const leafTex = this.createBambooLeafTexture();
    const leafGeo = this.track(new THREE.PlaneGeometry(2.6, 2.2));
    const leafMat = this.track(
      new THREE.MeshStandardMaterial({
        map: leafTex,
        transparent: true,
        alphaTest: 0.18,
        roughness: 0.92,
        side: THREE.DoubleSide,
      })
    );
    const leavesPerStalk = 4;
    const leafMesh = new THREE.InstancedMesh(
      leafGeo,
      leafMat,
      stalkPositions.length * leavesPerStalk
    );
    const leafMatrices: THREE.Matrix4[] = [];
    const leafPhases: number[] = [];
    const leafHeights: number[] = [];

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    stalkPositions.forEach((s, idx) => {
      dummy.position.set(s.x, -1.35, s.z);
      dummy.rotation.set(s.tiltX, idx * 0.7, s.tiltZ);
      dummy.scale.set(s.radius, s.height, s.radius);
      dummy.updateMatrix();
      stalkMesh.setMatrixAt(idx, dummy.matrix);
      stalkMatrices.push(dummy.matrix.clone());
      stalkPhases.push(s.phase);
      stalkHeights.push(s.height);

      // 微妙的墨绿/灰墨明暗变化
      const shade = 0.8 + rand() * 0.4;
      color.setRGB(0.17 * shade, 0.22 * shade, 0.19 * shade);
      stalkMesh.setColorAt(idx, color);

      for (let l = 0; l < leavesPerStalk; l++) {
        const li = idx * leavesPerStalk + l;
        const frac = 0.52 + l * 0.14;
        const ly = -1.35 + s.height * frac;
        const spread = 0.5 + (l % 2) * 0.3;
        const lAngle = s.phase + l * 1.62;
        dummy.position.set(
          s.x + Math.cos(lAngle) * spread * 0.5,
          ly,
          s.z + Math.sin(lAngle) * spread * 0.5
        );
        dummy.rotation.set(0.35 + (l % 2) * 0.25, lAngle, (rand() - 0.5) * 0.35);
        const leafScale = 0.9 + rand() * 0.7;
        dummy.scale.set(leafScale, leafScale, leafScale);
        dummy.updateMatrix();
        leafMesh.setMatrixAt(li, dummy.matrix);
        leafMatrices.push(dummy.matrix.clone());
        leafPhases.push(s.phase + l * 0.4);
        leafHeights.push(s.height * frac);
      }
    });

    stalkMesh.instanceMatrix.needsUpdate = true;
    if (stalkMesh.instanceColor) stalkMesh.instanceColor.needsUpdate = true;
    leafMesh.instanceMatrix.needsUpdate = true;

    this.scene.add(stalkMesh);
    this.scene.add(leafMesh);

    this.swayTargets.push(
      { mesh: stalkMesh, baseMatrices: stalkMatrices, phases: stalkPhases, heights: stalkHeights },
      { mesh: leafMesh, baseMatrices: leafMatrices, phases: leafPhases, heights: leafHeights }
    );
  }

  private buildScholarRocks(): void {
    const rockGeo = this.track(new THREE.DodecahedronGeometry(1, 1));
    const rockMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x3b4145,
        roughness: 0.94,
        flatShading: true,
      })
    );

    const clusters = [
      { angle: 0.42, dist: 18.8, sx: 2.6, sy: 2.1, sz: 1.9 },
      { angle: 0.56, dist: 20.1, sx: 1.8, sy: 3.1, sz: 1.5 },
      { angle: 1.95, dist: 19.2, sx: 3.0, sy: 2.4, sz: 2.2 },
      { angle: 3.55, dist: 19.6, sx: 2.8, sy: 3.6, sz: 2.0 },
      { angle: 4.85, dist: 18.9, sx: 2.4, sy: 1.9, sz: 2.3 },
      { angle: 5.55, dist: 21.2, sx: 3.4, sy: 2.8, sz: 2.5 },
    ];

    clusters.forEach((c, idx) => {
      const rock = new THREE.Mesh(rockGeo, rockMat);
      rock.position.set(Math.sin(c.angle) * c.dist, -0.75 + c.sy * 0.35, Math.cos(c.angle) * c.dist);
      rock.scale.set(c.sx, c.sy, c.sz);
      rock.rotation.set(idx * 0.3, c.angle, idx * 0.2);
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.scene.add(rock);
    });
  }

  private buildTraditionalSilhouettes(): void {
    const inkWoodMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x262a2e,
        roughness: 0.88,
      })
    );
    const roofTileMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x1c2024,
        roughness: 0.82,
      })
    );

    // 1. 东北侧飞檐八角亭剪影（立于远山石崖之上）
    const createPavilion = (x: number, y: number, z: number, scale: number) => {
      const pav = new THREE.Group();
      pav.position.set(x, y, z);
      pav.scale.setScalar(scale);

      const plinth = new THREE.Mesh(
        this.track(new THREE.CylinderGeometry(3.4, 3.8, 0.9, 6)),
        inkWoodMat
      );
      plinth.position.y = 0.45;
      pav.add(plinth);

      const pillarGeo = this.track(new THREE.CylinderGeometry(0.14, 0.16, 3.4, 6));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const p = new THREE.Mesh(pillarGeo, inkWoodMat);
        p.position.set(Math.cos(a) * 2.5, 2.55, Math.sin(a) * 2.5);
        pav.add(p);
      }

      // 双层攒尖飞檐屋顶
      const roofLower = new THREE.Mesh(
        this.track(new THREE.ConeGeometry(4.4, 1.45, 6)),
        roofTileMat
      );
      roofLower.position.y = 4.65;
      pav.add(roofLower);

      const roofUpper = new THREE.Mesh(
        this.track(new THREE.ConeGeometry(2.8, 1.55, 6)),
        roofTileMat
      );
      roofUpper.position.y = 5.95;
      pav.add(roofUpper);

      const finial = new THREE.Mesh(
        this.track(new THREE.SphereGeometry(0.24, 8, 8)),
        roofTileMat
      );
      finial.position.y = 6.8;
      pav.add(finial);

      this.scene.add(pav);
    };

    createPavilion(25.5, -1.3, -27.5, 1.15);
    createPavilion(-30.0, -1.3, -34.0, 0.95);

    // 2. 正北远处中式石牌坊剪影（作为对手身后的视觉地标）
    const archway = new THREE.Group();
    archway.position.set(0, -1.2, -26.5);

    const mainColGeo = this.track(new THREE.BoxGeometry(0.55, 6.2, 0.55));
    const sideColGeo = this.track(new THREE.BoxGeometry(0.42, 4.6, 0.42));
    const beamMainGeo = this.track(new THREE.BoxGeometry(8.6, 0.55, 0.72));
    const beamTopGeo = this.track(new THREE.BoxGeometry(6.8, 0.46, 0.95));

    [-2.4, 2.4].forEach((x) => {
      const col = new THREE.Mesh(mainColGeo, inkWoodMat);
      col.position.set(x, 3.1, 0);
      archway.add(col);
    });
    [-4.3, 4.3].forEach((x) => {
      const col = new THREE.Mesh(sideColGeo, inkWoodMat);
      col.position.set(x, 2.3, 0);
      archway.add(col);
    });

    const beamLower = new THREE.Mesh(beamMainGeo, roofTileMat);
    beamLower.position.set(0, 4.45, 0);
    archway.add(beamLower);

    const beamUpper = new THREE.Mesh(beamTopGeo, roofTileMat);
    beamUpper.position.set(0, 6.05, 0);
    archway.add(beamUpper);

    this.scene.add(archway);
  }

  private buildDistantInkMountains(): void {
    // 三重环绕水墨远山（由近及远明度递增，呈现「墨分五色」空气透视）
    const layers = [
      { radius: 64, baseHeight: 16, amp: 10, color: 0x525b5f, freq1: 5, freq2: 11, phase: 0.2 },
      { radius: 96, baseHeight: 26, amp: 15, color: 0x7a8488, freq1: 4, freq2: 9, phase: 1.7 },
      { radius: 134, baseHeight: 38, amp: 20, color: 0xa4aeaf, freq1: 3, freq2: 7, phase: 3.1 },
    ];

    layers.forEach((layer) => {
      const segments = 96;
      const geo = this.track(new THREE.CylinderGeometry(layer.radius, layer.radius + 10, 1, segments, 1, true));
      const pos = geo.attributes.position;

      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const angle = Math.atan2(x, z);

        if (y > 0) {
          const ridge =
            layer.baseHeight +
            Math.sin(angle * layer.freq1 + layer.phase) * layer.amp * 0.62 +
            Math.cos(angle * layer.freq2 - layer.phase * 1.3) * layer.amp * 0.38 +
            Math.sin(angle * (layer.freq2 + 4) + 0.5) * layer.amp * 0.16;
          pos.setY(i, Math.max(4, ridge));
        } else {
          pos.setY(i, -6);
        }
      }
      geo.computeVertexNormals();

      const mat = this.track(
        new THREE.MeshBasicMaterial({
          color: layer.color,
          side: THREE.BackSide,
          fog: true,
        })
      );
      const mesh = new THREE.Mesh(geo, mat);
      this.scene.add(mesh);
    });
  }

  private buildDriftingMist(): void {
    const mistCanvas = document.createElement('canvas');
    mistCanvas.width = 256;
    mistCanvas.height = 128;
    const ctx = mistCanvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(128, 64, 12, 128, 64, 118);
    grad.addColorStop(0, 'rgba(232, 235, 230, 0.32)');
    grad.addColorStop(0.55, 'rgba(220, 224, 220, 0.14)');
    grad.addColorStop(1, 'rgba(220, 224, 220, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 128);

    const mistTex = this.track(new THREE.CanvasTexture(mistCanvas));
    const mistMat = this.track(
      new THREE.MeshBasicMaterial({
        map: mistTex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    const mistGeo = this.track(new THREE.PlaneGeometry(18, 6.5));

    for (let i = 0; i < 10; i++) {
      const mesh = new THREE.Mesh(mistGeo, mistMat);
      const baseAngle = (i / 10) * Math.PI * 2;
      const radius = 21 + (i % 3) * 5.5;
      const baseY = 0.6 + (i % 2) * 1.4;
      mesh.position.set(Math.sin(baseAngle) * radius, baseY, Math.cos(baseAngle) * radius);
      mesh.lookAt(0, baseY, 0);
      this.scene.add(mesh);

      this.mistRibbons.push({
        mesh,
        baseAngle,
        radius,
        speed: 0.014 + (i % 4) * 0.004,
        baseY,
      });
    }
  }

  /**
   * 驱动竹林微风摇曳、山岚缓流与石灯微光呼吸
   */
  update(elapsedSec: number): void {
    const rotMat = new THREE.Matrix4();
    const outMat = new THREE.Matrix4();

    // 竹林微风轻摇（仅作轻量级小幅偏转，保持帧率稳定）
    for (const target of this.swayTargets) {
      const count = target.baseMatrices.length;
      for (let i = 0; i < count; i++) {
        const sway = Math.sin(elapsedSec * 1.35 + target.phases[i]) * 0.018;
        rotMat.makeRotationZ(sway);
        outMat.multiplyMatrices(target.baseMatrices[i], rotMat);
        target.mesh.setMatrixAt(i, outMat);
      }
      target.mesh.instanceMatrix.needsUpdate = true;
    }

    // 雾岚绕台缓流
    for (const ribbon of this.mistRibbons) {
      const angle = ribbon.baseAngle + elapsedSec * ribbon.speed;
      ribbon.mesh.position.set(
        Math.sin(angle) * ribbon.radius,
        ribbon.baseY + Math.sin(elapsedSec * 0.6 + ribbon.baseAngle) * 0.25,
        Math.cos(angle) * ribbon.radius
      );
      ribbon.mesh.lookAt(0, ribbon.baseY, 0);
    }

    // 石灯笼微弱灯火明暗
    for (let i = 0; i < this.lanternLights.length; i++) {
      this.lanternLights[i].intensity = 1.15 + Math.sin(elapsedSec * 3.1 + i * 1.7) * 0.12;
    }
  }

  dispose(): void {
    for (const resource of this.disposables) {
      resource.dispose();
    }
    this.disposables.length = 0;
  }
}
