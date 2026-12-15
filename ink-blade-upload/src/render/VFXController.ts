/**
 * VFXController — 第三阶段打磨版水墨笔锋特效与武器碰撞反馈系统
 *
 * 严格遵循 GAME_DESIGN.md 9.1 & 9.2：
 * - 实时追踪 3D 剑身锚点的「水墨飞白笔锋」剑光拖尾（白攻淡白墨边 / 蓝攻苍蓝墨浪 / 红振刀朱红掠影）
 * - 蓝色蓄力就绪（chargeReady）瞬时聚焦光环与寒芒星闪
 * - 红色振刀成功：冷兵器十字交锋寒芒 + 瞬间水墨爆散 + 朱红冲击波
 * - 格挡受击火花、蓝攻碎盾震波、破防地面水墨裂环与闪避残影圈
 * - 克制通透，绝不遮挡攻击判定与双方动作
 */

import * as THREE from 'three';
import type { CombatEvent, FighterId, FighterState } from '../core/types';
import type { CharacterRig } from './CharacterRig';

interface TransientEffect {
  object: THREE.Object3D;
  age: number;
  maxAge: number;
  update: (t: number, dt: number) => void;
  dispose: () => void;
}

interface FighterAuraVisual {
  group: THREE.Group;
  blueRing: THREE.Mesh;
  blueMat: THREE.MeshBasicMaterial;
  redArc: THREE.Mesh;
  redMat: THREE.MeshBasicMaterial;
  blockArc: THREE.Mesh;
  blockMat: THREE.MeshBasicMaterial;
  stunHalo: THREE.Mesh;
  stunMat: THREE.MeshBasicMaterial;
}

interface BladeSample {
  base: THREE.Vector3;
  tip: THREE.Vector3;
  age: number;
}

class LiveBladeRibbon {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly maxSamples = 14;
  private readonly maxAge = 0.16;
  private readonly samples: BladeSample[] = [];
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly tempBase = new THREE.Vector3();
  private readonly tempTip = new THREE.Vector3();

  constructor(texture: THREE.CanvasTexture) {
    this.geometry = new THREE.BufferGeometry();
    const vertCount = this.maxSamples * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);

    const indices: number[] = [];
    for (let i = 0; i < this.maxSamples - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setIndex(indices);
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.MeshBasicMaterial({
      map: texture,
      color: 0xf4f3ec,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
  }

  update(rig: CharacterRig, emitActive: boolean, colorHex: number, dt: number): void {
    for (let i = this.samples.length - 1; i >= 0; i--) {
      this.samples[i].age += dt;
      if (this.samples[i].age >= this.maxAge) {
        this.samples.splice(i, 1);
      }
    }

    if (emitActive) {
      this.material.color.setHex(colorHex);
      rig.getSwordWorldSegment(this.tempBase, this.tempTip);
      this.samples.unshift({
        base: this.tempBase.clone(),
        tip: this.tempTip.clone(),
        age: 0,
      });
      if (this.samples.length > this.maxSamples) {
        this.samples.pop();
      }
    }

    const count = this.samples.length;
    if (count < 2) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    for (let i = 0; i < count; i++) {
      const s = this.samples[i];
      const u = i / (count - 1);
      const bi = i * 2;
      const ti = bi + 1;

      this.positions[bi * 3] = s.base.x;
      this.positions[bi * 3 + 1] = s.base.y;
      this.positions[bi * 3 + 2] = s.base.z;

      this.positions[ti * 3] = s.tip.x;
      this.positions[ti * 3 + 1] = s.tip.y;
      this.positions[ti * 3 + 2] = s.tip.z;

      this.uvs[bi * 2] = u;
      this.uvs[bi * 2 + 1] = 0;
      this.uvs[ti * 2] = u;
      this.uvs[ti * 2 + 1] = 1;
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
    this.geometry.setDrawRange(0, (count - 1) * 6);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class VFXController {
  private readonly scene: THREE.Scene;
  private readonly effects: TransientEffect[] = [];
  private readonly auras: Record<FighterId, FighterAuraVisual>;
  private readonly ribbons: Record<FighterId, LiveBladeRibbon>;

  private readonly brushTrailTex: THREE.CanvasTexture;
  private readonly inkRingTex: THREE.CanvasTexture;
  private readonly clashStarTex: THREE.CanvasTexture;

  private readonly sharedRingGeo: THREE.RingGeometry;
  private readonly sharedSlashGeo: THREE.RingGeometry;
  private readonly sharedThrustGeo: THREE.ConeGeometry;
  private readonly sharedInkDotGeo: THREE.SphereGeometry;
  private readonly sharedSparkGeo: THREE.BoxGeometry;
  private readonly sharedQuadGeo: THREE.PlaneGeometry;

  private lastActiveAttackKey: Record<FighterId, string> = {
    player: '',
    opponent: '',
  };

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.brushTrailTex = this.createBrushTrailTexture();
    this.inkRingTex = this.createInkShockwaveTexture();
    this.clashStarTex = this.createClashStarTexture();

    this.sharedRingGeo = new THREE.RingGeometry(0.18, 0.34, 24);
    this.sharedRingGeo.rotateX(-Math.PI / 2);

    this.sharedSlashGeo = new THREE.RingGeometry(1.15, 2.5, 28, 1, -Math.PI * 0.45, Math.PI * 0.9);
    this.sharedSlashGeo.rotateX(-Math.PI / 2);

    this.sharedThrustGeo = new THREE.ConeGeometry(0.24, 2.55, 8);
    this.sharedThrustGeo.rotateX(Math.PI / 2);

    this.sharedInkDotGeo = new THREE.SphereGeometry(0.068, 6, 6);
    this.sharedSparkGeo = new THREE.BoxGeometry(0.028, 0.028, 0.34);
    this.sharedQuadGeo = new THREE.PlaneGeometry(1, 1);

    this.auras = {
      player: this.createFighterAura(),
      opponent: this.createFighterAura(),
    };

    const playerRibbon = new LiveBladeRibbon(this.brushTrailTex);
    const opponentRibbon = new LiveBladeRibbon(this.brushTrailTex);
    this.scene.add(playerRibbon.mesh);
    this.scene.add(opponentRibbon.mesh);
    this.ribbons = {
      player: playerRibbon,
      opponent: opponentRibbon,
    };
  }

  /**
   * 笔锋飞白刀光贴图：剑锋外缘锐利明亮，尾部呈现毛笔飞白拉丝渐隐
   */
  private createBrushTrailTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 128;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    // 主体笔锋渐变（x=0 最新剑刃 -> x=w 尾端飞白消散；y=1 剑尖最亮，y=0 剑根淡隐）
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
    grad.addColorStop(0.28, 'rgba(245, 245, 242, 0.78)');
    grad.addColorStop(0.68, 'rgba(180, 186, 188, 0.32)');
    grad.addColorStop(1, 'rgba(40, 44, 48, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 剑尖处加一道墨韵外边线 + 几缕飞白枯笔纹
    ctx.fillStyle = 'rgba(22, 26, 30, 0.55)';
    ctx.fillRect(0, h - 10, w * 0.75, 5);

    ctx.globalCompositeOperation = 'destination-out';
    const bristleY = [12, 28, 44, 66, 86, 102];
    for (let i = 0; i < bristleY.length; i++) {
      const y = bristleY[i];
      const startX = w * (0.22 + (i % 3) * 0.14);
      ctx.fillStyle = `rgba(0, 0, 0, ${0.42 + (i % 2) * 0.28})`;
      ctx.fillRect(startX, y, w - startX, 5 + (i % 3) * 3);
    }

    // 底部（剑根侧）羽化透明，避免硬边
    const maskGrad = ctx.createLinearGradient(0, 0, 0, h * 0.36);
    maskGrad.addColorStop(0, 'rgba(0, 0, 0, 1)');
    maskGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = maskGrad;
    ctx.fillRect(0, 0, w, h * 0.36);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * 破防/振刀专用写意水墨裂环贴图
   */
  private createInkShockwaveTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const c = size / 2;

    ctx.clearRect(0, 0, size, size);
    for (let i = 0; i < 24; i++) {
      const a0 = (i / 24) * Math.PI * 2;
      const a1 = a0 + 0.19 + (i % 3) * 0.05;
      const rad = 82 + (i % 4) * 7;
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.55 + (i % 3) * 0.15})`;
      ctx.lineWidth = 6 + (i % 3) * 5;
      ctx.beginPath();
      ctx.arc(c, c, rad, a0, a1);
      ctx.stroke();
    }

    // 放射水墨溅射笔触
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + 0.13;
      const r1 = 68;
      const r2 = 104 + (i % 3) * 10;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * r1, c + Math.sin(a) * r1);
      ctx.lineTo(c + Math.cos(a) * r2, c + Math.sin(a) * r2);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * 冷兵器交锋十字寒芒星闪贴图（振刀成功 / 格挡交刃 / 蓝蓄力就绪）
   */
  private createClashStarTexture(): THREE.CanvasTexture {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const c = size / 2;

    const core = ctx.createRadialGradient(c, c, 2, c, c, 54);
    core.addColorStop(0, 'rgba(255, 255, 255, 1)');
    core.addColorStop(0.35, 'rgba(255, 248, 240, 0.78)');
    core.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, size, size);

    const drawSpike = (angle: number, len: number, width: number) => {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(angle);
      const g = ctx.createLinearGradient(-len, 0, len, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.96)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(-len, 0);
      ctx.quadraticCurveTo(0, -width, len, 0);
      ctx.quadraticCurveTo(0, width, -len, 0);
      ctx.fill();
      ctx.restore();
    };

    drawSpike(0.18, 122, 12);
    drawSpike(Math.PI / 2 + 0.18, 108, 10);
    drawSpike(Math.PI / 4 + 0.18, 66, 6);
    drawSpike(-Math.PI / 4 + 0.18, 66, 6);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createFighterAura(): FighterAuraVisual {
    const group = new THREE.Group();

    const blueGeo = new THREE.RingGeometry(0.56, 0.88, 32);
    blueGeo.rotateX(-Math.PI / 2);
    const blueMat = new THREE.MeshBasicMaterial({
      color: 0x3f88d6,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const blueRing = new THREE.Mesh(blueGeo, blueMat);
    blueRing.position.y = 0.05;
    group.add(blueRing);

    const redGeo = new THREE.RingGeometry(0.62, 1.05, 24, 1, -Math.PI * 0.4, Math.PI * 0.8);
    const redMat = new THREE.MeshBasicMaterial({
      map: this.brushTrailTex,
      color: 0xd9382c,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const redArc = new THREE.Mesh(redGeo, redMat);
    redArc.position.set(0, 1.18, 0.56);
    group.add(redArc);

    const blockGeo = new THREE.RingGeometry(0.55, 0.78, 20, 1, -Math.PI * 0.34, Math.PI * 0.68);
    const blockMat = new THREE.MeshBasicMaterial({
      color: 0xe3e7e0,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const blockArc = new THREE.Mesh(blockGeo, blockMat);
    blockArc.position.set(0, 1.15, 0.52);
    group.add(blockArc);

    const stunGeo = new THREE.RingGeometry(0.32, 0.44, 20);
    stunGeo.rotateX(-Math.PI / 2);
    const stunMat = new THREE.MeshBasicMaterial({
      color: 0xd96b27,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const stunHalo = new THREE.Mesh(stunGeo, stunMat);
    stunHalo.position.y = 2.04;
    group.add(stunHalo);

    this.scene.add(group);
    return {
      group,
      blueRing,
      blueMat,
      redArc,
      redMat,
      blockArc,
      blockMat,
      stunHalo,
      stunMat,
    };
  }

  /**
   * 同步双角色常驻态势光效、实时剑锋水墨拖尾与挥砍笔锋弧
   */
  syncFighterState(
    fighter: FighterState,
    rig: CharacterRig,
    interpX: number,
    interpZ: number,
    interpFacing: number,
    elapsedSec: number,
    frameDt: number
  ): void {
    const aura = this.auras[fighter.id];
    aura.group.position.set(interpX, 0, interpZ);
    aura.group.rotation.y = interpFacing;

    // 1. 实时 3D 剑身水墨拖尾（仅在出招生效/蓄势末/振刀瞬间展开）
    const isWhiteSwing =
      (fighter.combatPhase === 'lightAttack1' ||
        fighter.combatPhase === 'lightAttack2' ||
        fighter.combatPhase === 'lightAttack3') &&
      (fighter.attackSubPhase === 'active' ||
        (fighter.attackSubPhase === 'recovery' && fighter.phaseTime < fighter.phaseDuration * 0.72));
    const isBlueSwing =
      fighter.combatPhase === 'heavyRelease' &&
      (fighter.attackSubPhase === 'active' ||
        (fighter.attackSubPhase === 'recovery' && fighter.phaseTime < fighter.phaseDuration * 0.75));
    const isRedFlash = fighter.combatPhase === 'parryActive';

    const emitRibbon = isWhiteSwing || isBlueSwing || isRedFlash;
    const ribbonColor = isBlueSwing ? 0x52aaff : isRedFlash ? 0xdc3c30 : 0xf4f5f0;
    this.ribbons[fighter.id].update(rig, emitRibbon, ribbonColor, frameDt);

    // 2. 蓝色蓄力 / 蓝霸体光环
    const isBlue = fighter.combatPhase === 'heavyCharge' || fighter.hasHyperArmor;
    if (isBlue) {
      const pulse = 1 + Math.sin(elapsedSec * 22) * 0.09;
      const baseScale =
        fighter.chargeReady || fighter.hasHyperArmor ? 1.26 : 0.72 + fighter.chargeRatio * 0.44;
      aura.blueRing.scale.setScalar(baseScale * pulse);
      aura.blueMat.opacity =
        fighter.chargeReady || fighter.hasHyperArmor ? 0.82 : 0.25 + fighter.chargeRatio * 0.35;
      aura.blueMat.color.setHex(
        fighter.chargeReady || fighter.hasHyperArmor ? 0x5ab2ff : 0x2c649c
      );
    } else {
      aura.blueMat.opacity = 0;
    }

    // 3. 红色振刀护弧
    if (fighter.combatPhase === 'parryActive') {
      aura.redMat.opacity = 0.88;
      aura.redArc.scale.setScalar(0.95 + fighter.phaseTime * 1.6);
      aura.redArc.rotation.z = fighter.phaseTime * 2.4;
    } else {
      aura.redMat.opacity = 0;
    }

    // 4. 普通格挡护弧
    aura.blockMat.opacity = fighter.combatPhase === 'block' ? 0.42 : 0;

    // 5. 被振刀大硬直 / 破防失衡顶环
    const isMajorStun =
      fighter.combatPhase === 'parriedStun' ||
      fighter.combatPhase === 'guardBreakKnockback' ||
      fighter.combatPhase === 'guardBreakProtect';
    if (isMajorStun) {
      aura.stunMat.opacity = 0.88;
      aura.stunMat.color.setHex(fighter.combatPhase === 'parriedStun' ? 0xdc3b30 : 0xe5923e);
      aura.stunHalo.rotation.y = elapsedSec * 5.6;
    } else {
      aura.stunMat.opacity = 0;
    }

    // 6. 招式 active 瞬间派生简洁水墨剑气弧
    if (fighter.attackSubPhase === 'active') {
      if (this.lastActiveAttackKey[fighter.id] !== fighter.combatPhase) {
        this.lastActiveAttackKey[fighter.id] = fighter.combatPhase;
        this.spawnSlashArc(fighter.combatPhase, interpX, interpZ, interpFacing);
      }
    } else if (fighter.attackSubPhase === 'none' || fighter.attackSubPhase === 'startup') {
      this.lastActiveAttackKey[fighter.id] = '';
    }
  }

  private spawnSlashArc(phase: string, x: number, z: number, facing: number): void {
    if (phase === 'lightAttack3') {
      const mat = new THREE.MeshBasicMaterial({
        map: this.brushTrailTex,
        color: 0xf4f5ef,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.sharedThrustGeo, mat);
      mesh.position.set(x + Math.sin(facing) * 1.65, 1.12, z + Math.cos(facing) * 1.65);
      mesh.rotation.y = facing;
      this.scene.add(mesh);

      this.effects.push({
        object: mesh,
        age: 0,
        maxAge: 0.22,
        update: (t) => {
          mesh.scale.set(1 - t * 0.55, 1 - t * 0.55, 1 + t * 0.5);
          mat.opacity = (1 - t) * 0.78;
        },
        dispose: () => mat.dispose(),
      });
      return;
    }

    const isBlue = phase === 'heavyRelease';
    const mat = new THREE.MeshBasicMaterial({
      map: this.brushTrailTex,
      color: isBlue ? 0x5ab2ff : 0xf4f5ef,
      transparent: true,
      opacity: isBlue ? 0.9 : 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedSlashGeo, mat);
    mesh.position.set(x, 1.16, z);
    mesh.rotation.y = facing + Math.PI * 0.5;
    if (phase === 'lightAttack2') {
      mesh.rotation.z = 0.28;
    } else if (phase === 'lightAttack1') {
      mesh.rotation.z = -0.14;
    } else if (isBlue) {
      mesh.rotation.z = -0.32;
      mesh.scale.setScalar(1.26);
    }
    this.scene.add(mesh);

    const sweepSign = phase === 'lightAttack2' ? -1 : 1;
    const baseRotY = mesh.rotation.y;

    this.effects.push({
      object: mesh,
      age: 0,
      maxAge: isBlue ? 0.28 : 0.2,
      update: (t) => {
        mesh.rotation.y = baseRotY + sweepSign * t * 0.85;
        mat.opacity = (1 - t) * (isBlue ? 0.9 : 0.72);
      },
      dispose: () => mat.dispose(),
    });
  }

  /**
   * 消费仿真事件：武器十字寒芒、金铁火花、蓄力就绪蓝芒、水墨爆散与破防裂环
   */
  handleEvents(events: CombatEvent[], cameraQuaternion: THREE.Quaternion): void {
    for (const ev of events) {
      if (ev.type === 'chargeReady') {
        this.spawnClashStar(ev.position.x, ev.position.z, 1.25, 0x5cb6ff, 1.85, 0.26, cameraQuaternion);
        this.spawnInkShockwave(ev.position.x, ev.position.z, 0.08, 0x4ca4ff, 2.2, 0.28);
      } else if (ev.type === 'parrySuccess') {
        // 振刀成功：高辨识度朱红寒芒十字闪 + 瞬间水墨爆散 + 金属火星四溅 + 冲击裂环
        this.spawnClashStar(ev.position.x, ev.position.z, 1.2, 0xff5a4a, 3.2, 0.34, cameraQuaternion);
        this.spawnInkShockwave(ev.position.x, ev.position.z, 0.08, 0xc8342a, 3.8, 0.4);
        this.spawnInkBurst(ev.position.x, ev.position.z, 1.18, 0x15181c, 0xdc3a2f, 22);
        this.spawnSparks(ev.position.x, ev.position.z, 1.18, 0xfff0d4, 14, 6.2);
      } else if (ev.type === 'guardBreak') {
        this.spawnInkShockwave(ev.position.x, ev.position.z, 0.06, 0x1c2024, 4.4, 0.46);
        this.spawnClashStar(ev.position.x, ev.position.z, 1.05, 0xee9a45, 2.5, 0.3, cameraQuaternion);
        this.spawnInkBurst(ev.position.x, ev.position.z, 1.08, 0x161a1e, 0xe5923e, 18);
      } else if (ev.type === 'blueBreakBlock') {
        this.spawnClashStar(ev.position.x, ev.position.z, 1.15, 0x5db4ff, 2.4, 0.26, cameraQuaternion);
        this.spawnInkShockwave(ev.position.x, ev.position.z, 0.08, 0x4aa2f5, 2.9, 0.32);
        this.spawnSparks(ev.position.x, ev.position.z, 1.15, 0xa8dbff, 12, 5.2);
      } else if (ev.type === 'whiteBlocked') {
        // 普通格挡武器碰撞火花 + 紧凑星芒
        this.spawnClashStar(ev.position.x, ev.position.z, 1.15, 0xf6f3e8, 1.45, 0.18, cameraQuaternion);
        this.spawnSparks(ev.position.x, ev.position.z, 1.15, 0xffe8ba, 9, 4.4);
      } else if (ev.type === 'whiteTradeHyperArmor') {
        // 白攻弹在蓝霸体上的金属弹火花
        this.spawnClashStar(ev.position.x, ev.position.z, 1.15, 0x7bc2ff, 1.5, 0.2, cameraQuaternion);
        this.spawnSparks(ev.position.x, ev.position.z, 1.15, 0x7bc2ff, 8, 4.2);
      } else if (ev.type === 'whiteInterruptParry') {
        this.spawnClashStar(ev.position.x, ev.position.z, 1.16, 0xfaf6ec, 2.0, 0.24, cameraQuaternion);
        this.spawnInkBurst(ev.position.x, ev.position.z, 1.16, 0x1c2024, 0xc83f35, 10);
      } else if (ev.type === 'blueHit') {
        this.spawnClashStar(ev.position.x, ev.position.z, 1.12, 0x62b7ff, 2.2, 0.26, cameraQuaternion);
        this.spawnInkBurst(ev.position.x, ev.position.z, 1.12, 0x171b20, 0x5ab2ff, 14);
      } else if (ev.type === 'whiteHit') {
        this.spawnClashStar(ev.position.x, ev.position.z, 1.12, 0xf2f0e6, 1.25, 0.16, cameraQuaternion);
        this.spawnInkBurst(ev.position.x, ev.position.z, 1.12, 0x1c2024, 0xe4e2d8, 8);
      } else if (ev.type === 'dodge') {
        this.spawnInkShockwave(ev.position.x, ev.position.z, 0.05, 0x262c30, 1.8, 0.28);
      }
    }
  }

  private spawnClashStar(
    x: number,
    z: number,
    y: number,
    colorHex: number,
    maxScale: number,
    maxAge: number,
    cameraQuaternion: THREE.Quaternion
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.clashStarTex,
      color: colorHex,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(this.sharedQuadGeo, mat);
    mesh.position.set(x, y, z);
    mesh.quaternion.copy(cameraQuaternion);
    mesh.renderOrder = 12;
    this.scene.add(mesh);

    this.effects.push({
      object: mesh,
      age: 0,
      maxAge,
      update: (t) => {
        const s = maxScale * (0.45 + Math.sin(t * Math.PI * 0.75) * 0.75);
        mesh.scale.setScalar(s);
        mat.opacity = Math.pow(1 - t, 1.35) * 0.96;
      },
      dispose: () => mat.dispose(),
    });
  }

  private spawnInkShockwave(
    x: number,
    z: number,
    y: number,
    colorHex: number,
    endScale: number,
    maxAge: number
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: this.inkRingTex,
      color: colorHex,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedQuadGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, y, z);
    this.scene.add(mesh);

    this.effects.push({
      object: mesh,
      age: 0,
      maxAge,
      update: (t) => {
        const eased = 1 - Math.pow(1 - t, 3);
        mesh.scale.setScalar(0.75 + eased * endScale);
        mesh.rotation.z = t * 0.55;
        mat.opacity = (1 - t) * 0.88;
      },
      dispose: () => mat.dispose(),
    });
  }

  private spawnSparks(
    x: number,
    z: number,
    y: number,
    colorHex: number,
    count: number,
    speedBase: number
  ): void {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
    });

    const sparks: Array<{ mesh: THREE.Mesh; vel: THREE.Vector3 }> = [];
    for (let i = 0; i < count; i++) {
      const yaw = (i / count) * Math.PI * 2 + (i % 3) * 0.21;
      const pitch = -0.25 + (i % 5) * 0.26;
      const spd = speedBase * (0.7 + (i % 4) * 0.22);
      const vel = new THREE.Vector3(
        Math.cos(yaw) * Math.cos(pitch) * spd,
        Math.sin(pitch) * spd + 1.4,
        Math.sin(yaw) * Math.cos(pitch) * spd
      );
      const mesh = new THREE.Mesh(this.sharedSparkGeo, mat);
      mesh.lookAt(vel);
      group.add(mesh);
      sparks.push({ mesh, vel });
    }
    this.scene.add(group);

    this.effects.push({
      object: group,
      age: 0,
      maxAge: 0.26,
      update: (t, dt) => {
        for (const s of sparks) {
          s.mesh.position.addScaledVector(s.vel, dt);
          s.vel.y -= 12 * dt;
          s.mesh.scale.z = Math.max(0.15, 1 - t * 0.85);
        }
        mat.opacity = (1 - t) * 0.98;
      },
      dispose: () => mat.dispose(),
    });
  }

  private spawnInkBurst(
    x: number,
    z: number,
    y: number,
    primaryHex: number,
    accentHex: number,
    count: number
  ): void {
    const group = new THREE.Group();
    group.position.set(x, y, z);

    const primaryMat = new THREE.MeshBasicMaterial({
      color: primaryHex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const accentMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });

    const particles: Array<{ mesh: THREE.Mesh; vx: number; vy: number; vz: number }> = [];
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (i % 3) * 0.25;
      const speed = 2.6 + (i % 5) * 1.15;
      const mesh = new THREE.Mesh(this.sharedInkDotGeo, i % 3 === 0 ? accentMat : primaryMat);
      const scale = 0.65 + (i % 4) * 0.38;
      mesh.scale.set(scale * 1.3, scale * 0.85, scale);
      group.add(mesh);
      particles.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: 1.4 + (i % 4) * 0.85,
        vz: Math.sin(angle) * speed,
      });
    }

    this.scene.add(group);

    this.effects.push({
      object: group,
      age: 0,
      maxAge: 0.42,
      update: (t, dt) => {
        for (const p of particles) {
          p.mesh.position.x += p.vx * dt;
          p.mesh.position.y += p.vy * dt;
          p.mesh.position.z += p.vz * dt;
          p.vy -= 8.2 * dt;
          p.mesh.scale.multiplyScalar(1 - dt * 1.85);
        }
        primaryMat.opacity = (1 - t) * 0.92;
        accentMat.opacity = (1 - t) * 0.95;
      },
      dispose: () => {
        primaryMat.dispose();
        accentMat.dispose();
      },
    });
  }

  update(dt: number): void {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.age += dt;
      const t = fx.age / fx.maxAge;
      if (t >= 1) {
        this.scene.remove(fx.object);
        fx.dispose();
        this.effects.splice(i, 1);
      } else {
        fx.update(t, dt);
      }
    }
  }

  dispose(): void {
    for (const fx of this.effects) {
      this.scene.remove(fx.object);
      fx.dispose();
    }
    this.effects.length = 0;
    this.ribbons.player.dispose();
    this.ribbons.opponent.dispose();
    this.brushTrailTex.dispose();
    this.inkRingTex.dispose();
    this.clashStarTex.dispose();
    this.sharedRingGeo.dispose();
    this.sharedSlashGeo.dispose();
    this.sharedThrustGeo.dispose();
    this.sharedInkDotGeo.dispose();
    this.sharedSparkGeo.dispose();
    this.sharedQuadGeo.dispose();
  }
}
