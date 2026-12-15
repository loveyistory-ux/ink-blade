/**
 * WorldRenderer — Three.js 渲染适配层（第三阶段打磨版）
 *
 * 新增打磨：
 * - Trauma² 非线性衰减有机震屏 + 振刀/破防瞬间微幅镜头缩放冲击（FOV Punch）
 * - 战斗事件直驱角色受击闪振、格挡震退与武器碰撞水墨星芒
 * - 实时传递 3D CharacterRig 给 VFXController 渲染真实剑身飞白刀光拖尾
 */

import * as THREE from 'three';
import type { CameraPose } from '../camera/CameraController';
import { GAME_CONFIG } from '../config/gameConfig';
import { clamp, damp, lerp, lerpAngle } from '../core/math';
import type { CombatEvent, FighterId, FighterState, WorldSnapshot } from '../core/types';
import { AnimationController } from './AnimationController';
import { CharacterRig, OPPONENT_PALETTE, PLAYER_PALETTE } from './CharacterRig';
import { InkScene } from './InkScene';
import { VFXController } from './VFXController';

interface InkFootRipple {
  mesh: THREE.Mesh;
  age: number;
  maxAge: number;
  baseScale: number;
}

export class WorldRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly inkScene: InkScene;
  public readonly vfx: VFXController;

  private readonly rigs: Record<FighterId, CharacterRig>;
  private readonly animators: Record<FighterId, AnimationController>;

  private readonly lockReticleGroup: THREE.Group;
  private readonly lockGroundRing: THREE.Mesh;
  private readonly rippleGeo: THREE.RingGeometry;
  private readonly activeRipples: InkFootRipple[] = [];

  private elapsedSec = 0;

  // 有机 Trauma 震屏与微幅镜头缩放冲击（振刀/破防瞬间收紧 FOV 增强打击张力）
  private shakeTrauma = 0;
  private fovPunchOffset = 0;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    const aspect =
      (container.clientWidth || window.innerWidth) /
      Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(GAME_CONFIG.camera.fov, aspect, 0.15, 320);

    this.inkScene = new InkScene();
    this.vfx = new VFXController(this.inkScene.scene);

    const playerRig = new CharacterRig(PLAYER_PALETTE);
    const opponentRig = new CharacterRig(OPPONENT_PALETTE);
    this.inkScene.scene.add(playerRig.root);
    this.inkScene.scene.add(opponentRig.root);

    this.rigs = {
      player: playerRig,
      opponent: opponentRig,
    };

    this.animators = {
      player: new AnimationController(playerRig, 0),
      opponent: new AnimationController(opponentRig, 1.3),
    };

    this.lockReticleGroup = this.createLockReticle();
    this.lockReticleGroup.visible = false;
    this.inkScene.scene.add(this.lockReticleGroup);

    const ringGeo = new THREE.RingGeometry(0.62, 0.72, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x9c332c,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.lockGroundRing = new THREE.Mesh(ringGeo, ringMat);
    this.lockGroundRing.position.y = 0.03;
    this.lockGroundRing.visible = false;
    this.inkScene.scene.add(this.lockGroundRing);

    this.rippleGeo = new THREE.RingGeometry(0.12, 0.24, 20);
    this.rippleGeo.rotateX(-Math.PI / 2);
  }

  private createLockReticle(): THREE.Group {
    const group = new THREE.Group();

    const outerGeo = new THREE.RingGeometry(0.16, 0.2, 4);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xb03a30,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    const outer = new THREE.Mesh(outerGeo, outerMat);
    outer.renderOrder = 10;
    group.add(outer);

    const coreGeo = new THREE.CircleGeometry(0.048, 12);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xf4ece2,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.renderOrder = 11;
    group.add(core);

    return group;
  }

  handleCombatEvents(events: CombatEvent[]): void {
    if (events.length === 0) return;
    this.vfx.handleEvents(events, this.camera.quaternion);

    for (const ev of events) {
      if (ev.type === 'parrySuccess') {
        this.addTrauma(0.75);
        this.fovPunchOffset = -3.8; // 振刀成功瞬间镜头微收聚焦，增强交锋张力
        if (ev.targetId) {
          this.animators[ev.targetId].triggerHitFlinch(true, 0xdc3a2f);
        }
      } else if (ev.type === 'guardBreak') {
        this.addTrauma(0.9);
        this.fovPunchOffset = -4.2;
        this.animators[ev.actorId].triggerHitFlinch(true, 0xe08d3c);
      } else if (ev.type === 'blueBreakBlock') {
        this.addTrauma(0.62);
        this.fovPunchOffset = -2.2;
        if (ev.targetId) {
          this.animators[ev.targetId].triggerHitFlinch(true, 0x52aaff);
        }
      } else if (ev.type === 'blueHit') {
        this.addTrauma(0.55);
        this.fovPunchOffset = -2.0;
        if (ev.targetId) {
          this.animators[ev.targetId].triggerHitFlinch(true, 0x52aaff);
        }
      } else if (ev.type === 'whiteBlocked') {
        this.addTrauma(0.24);
        if (ev.targetId) {
          this.animators[ev.targetId].triggerBlockRecoil();
        }
      } else if (ev.type === 'whiteTradeHyperArmor') {
        this.addTrauma(0.26);
        if (ev.targetId) {
          this.animators[ev.targetId].triggerHitFlinch(false, 0x62b7ff);
        }
      } else if (ev.type === 'whiteHit' || ev.type === 'whiteInterruptParry') {
        this.addTrauma(ev.type === 'whiteInterruptParry' ? 0.42 : 0.3);
        if (ev.targetId) {
          this.animators[ev.targetId].triggerHitFlinch(false, 0xba3a30);
        }
      } else if (ev.type === 'chargeReady') {
        this.addTrauma(0.16);
      }
    }
  }

  private addTrauma(amount: number): void {
    this.shakeTrauma = clamp(this.shakeTrauma + amount, 0, 1);
  }

  private spawnFootRipple(x: number, z: number, isSprint: boolean): void {
    const mat = new THREE.MeshBasicMaterial({
      color: 0x262b2f,
      transparent: true,
      opacity: isSprint ? 0.34 : 0.2,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.rippleGeo, mat);
    mesh.position.set(x, 0.025, z);
    this.inkScene.scene.add(mesh);

    this.activeRipples.push({
      mesh,
      age: 0,
      maxAge: isSprint ? 0.42 : 0.3,
      baseScale: isSprint ? 1.4 : 0.95,
    });
  }

  private updateRipples(dt: number): void {
    for (let i = this.activeRipples.length - 1; i >= 0; i--) {
      const ripple = this.activeRipples[i];
      ripple.age += dt;
      const t = ripple.age / ripple.maxAge;
      if (t >= 1) {
        this.inkScene.scene.remove(ripple.mesh);
        (ripple.mesh.material as THREE.Material).dispose();
        this.activeRipples.splice(i, 1);
      } else {
        const scale = ripple.baseScale * (0.6 + t * 2.1);
        ripple.mesh.scale.setScalar(scale);
        (ripple.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.28;
      }
    }
  }

  getDomElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(safeW, safeH);
  }

  render(
    prevSnapshot: WorldSnapshot,
    currSnapshot: WorldSnapshot,
    alpha: number,
    cameraPose: CameraPose,
    frameDt: number,
    localSeat: FighterId = 'player'
  ): void {
    this.elapsedSec += frameDt;

    (['player', 'opponent'] as const).forEach((id) => {
      const prev = prevSnapshot.fighters[id];
      const curr = currSnapshot.fighters[id];
      const rig = this.rigs[id];

      const interpX = lerp(prev.position.x, curr.position.x, alpha);
      const interpZ = lerp(prev.position.z, curr.position.z, alpha);
      const interpFacing = lerpAngle(prev.facing, curr.facing, alpha);

      rig.root.position.set(interpX, 0, interpZ);
      rig.root.rotation.y = interpFacing;

      const animState: FighterState = {
        ...curr,
        position: { x: interpX, z: interpZ },
        facing: interpFacing,
      };
      const animEvents = this.animators[id].update(animState, frameDt);

      if (animEvents.footstepTriggered) {
        this.spawnFootRipple(interpX, interpZ, curr.locomotion === 'sprint');
      }

      this.vfx.syncFighterState(curr, rig, interpX, interpZ, interpFacing, this.elapsedSec, frameDt);
    });

    // 有机平方衰减 Trauma 震屏（高频微振 + 顺滑回归）
    this.shakeTrauma = Math.max(0, this.shakeTrauma - frameDt * 2.6);
    const shakeAmp = this.shakeTrauma * this.shakeTrauma * 0.34;
    const shakeX = (Math.sin(this.elapsedSec * 73) + Math.cos(this.elapsedSec * 121) * 0.5) * shakeAmp;
    const shakeY = (Math.cos(this.elapsedSec * 67) + Math.sin(this.elapsedSec * 109) * 0.5) * shakeAmp * 0.72;
    const shakeZ = Math.sin(this.elapsedSec * 53) * shakeAmp * 0.45;

    this.fovPunchOffset = damp(this.fovPunchOffset, 0, 11, frameDt);

    this.camera.position.set(
      cameraPose.position.x + shakeX,
      cameraPose.position.y + shakeY,
      cameraPose.position.z + shakeZ
    );
    this.camera.lookAt(cameraPose.lookAt.x, cameraPose.lookAt.y, cameraPose.lookAt.z);

    const targetFov = cameraPose.fov + this.fovPunchOffset;
    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    const remoteSeat: FighterId = localSeat === 'player' ? 'opponent' : 'player';
    const localFighter = currSnapshot.fighters[localSeat];
    const isLocked = localFighter.lockedTargetId === remoteSeat;
    this.lockReticleGroup.visible = isLocked;
    this.lockGroundRing.visible = isLocked;

    if (isLocked) {
      const oppRigPos = this.rigs[remoteSeat].root.position;
      this.lockReticleGroup.position.set(oppRigPos.x, 1.38, oppRigPos.z);
      this.lockReticleGroup.quaternion.copy(this.camera.quaternion);
      this.lockReticleGroup.children[0].rotation.z = this.elapsedSec * 1.6;

      this.lockGroundRing.position.set(oppRigPos.x, 0.03, oppRigPos.z);
      const pulse = 1 + Math.sin(this.elapsedSec * 4.2) * 0.06;
      this.lockGroundRing.scale.setScalar(pulse);
    }

    this.inkScene.update(this.elapsedSec);
    this.vfx.update(frameDt);
    this.updateRipples(frameDt);

    this.renderer.render(this.inkScene.scene, this.camera);
  }

  dispose(): void {
    this.rigs.player.dispose();
    this.rigs.opponent.dispose();
    this.vfx.dispose();
    this.inkScene.dispose();
    this.rippleGeo.dispose();
    for (const ripple of this.activeRipples) {
      (ripple.mesh.material as THREE.Material).dispose();
    }
    this.renderer.dispose();
  }
}
