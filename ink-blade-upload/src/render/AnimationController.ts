/**
 * AnimationController — 基于仿真状态的程序化骨骼动画驱动器（移动 + 完整第二阶段战斗动作）
 *
 * 严格遵循 GAME_DESIGN.md 2.2 & 9.2：
 * - 两名角色共用同一套骨骼动画驱动
 * - 通过明确动作姿态区分：三段白攻（横斩/反手斩/突刺）、蓝色蓄力与重斩、红色振刀与失败后摇、
 *   普通格挡、闪避、受击硬直、被振刀大硬直、破防向后踉跄与败北跪姿
 */

import { GAME_CONFIG } from '../config/gameConfig';
import { clamp, damp } from '../core/math';
import type { FighterState } from '../core/types';
import type { CharacterRig } from './CharacterRig';

export interface AnimationEvents {
  footstepTriggered: boolean;
  footSide: 'left' | 'right';
}

export class AnimationController {
  private readonly rig: CharacterRig;
  private stridePhase = 0;
  private idleTime = 0;
  private lastSinSign = 1;

  private runBlend = 0;
  private sprintBlend = 0;
  private strafeBlend = 0;
  private smoothedTurnLean = 0;
  private smoothedSpeedRatio = 0;

  // 第三阶段打磨：受击闪振、格挡震退与武器碰撞瞬时反馈计数
  private blockRecoilTimer = 0;
  private hitFlinchTimer = 0;
  private hitFlashTimer = 0;
  private hitFlashColorHex = 0xffffff;

  constructor(rig: CharacterRig, phaseOffset = 0) {
    this.rig = rig;
    this.idleTime = phaseOffset;
  }

  triggerBlockRecoil(): void {
    this.blockRecoilTimer = 0.16;
    this.hitFlashTimer = 0.1;
    this.hitFlashColorHex = 0xe8ece4;
  }

  triggerHitFlinch(heavy: boolean, colorHex = 0xba3a30): void {
    this.hitFlinchTimer = heavy ? 0.22 : 0.14;
    this.hitFlashTimer = heavy ? 0.16 : 0.11;
    this.hitFlashColorHex = colorHex;
  }

  update(state: FighterState, dt: number): AnimationEvents {
    const events: AnimationEvents = { footstepTriggered: false, footSide: 'left' };
    this.idleTime += dt;
    this.blockRecoilTimer = Math.max(0, this.blockRecoilTimer - dt);
    this.hitFlinchTimer = Math.max(0, this.hitFlinchTimer - dt);
    this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);

    // 同步剑身光泽与受击瞬闪反馈（清晰传达红/蓝/白招式意图）
    let bladeHex = 0x000000;
    let bladeIntensity = 0;
    if (state.combatPhase === 'heavyCharge') {
      bladeHex = state.chargeReady ? 0x52a8ff : state.hasHyperArmor ? 0x3b86d6 : 0x26629e;
      bladeIntensity = state.chargeReady
        ? 1.55 + Math.sin(this.idleTime * 28) * 0.35
        : state.hasHyperArmor
          ? 1.15
          : 0.35 + state.chargeRatio * 0.55;
    } else if (state.combatPhase === 'heavyRelease') {
      bladeHex = 0x5bb2ff;
      bladeIntensity = state.attackSubPhase === 'recovery' ? 0.55 : 1.75;
    } else if (state.combatPhase === 'parryActive' || state.combatPhase === 'parryCounterReady') {
      bladeHex = 0xd93a2e;
      bladeIntensity = 1.65;
    } else if (
      (state.combatPhase === 'lightAttack1' ||
        state.combatPhase === 'lightAttack2' ||
        state.combatPhase === 'lightAttack3') &&
      state.attackSubPhase !== 'recovery'
    ) {
      bladeHex = 0xedece4;
      bladeIntensity = 0.65;
    }

    this.rig.setVisualFeedback({
      bladeEmissiveHex: bladeHex,
      bladeEmissiveIntensity: bladeIntensity,
      bodyFlashHex: this.hitFlashTimer > 0 ? this.hitFlashColorHex : 0x000000,
      bodyFlashIntensity: this.hitFlashTimer > 0 ? Math.min(0.65, this.hitFlashTimer * 4.2) : 0,
    });

    if (state.combatPhase !== 'neutral') {
      this.applyCombatPose(state, dt);
      return events;
    }

    return this.applyLocomotionPose(state, dt, events);
  }

  private applyLocomotionPose(
    state: FighterState,
    dt: number,
    events: AnimationEvents
  ): AnimationEvents {
    const j = this.rig.joints;
    const maxSprint = GAME_CONFIG.movement.sprintSpeed;
    const speedRatio = clamp(state.speed / maxSprint, 0, 1);
    this.smoothedSpeedRatio = damp(this.smoothedSpeedRatio, speedRatio, 12, dt);

    const targetRun = state.locomotion === 'run' ? 1 : 0;
    const targetSprint = state.locomotion === 'sprint' ? 1 : 0;
    const targetStrafe = state.locomotion === 'lockStrafe' ? 1 : 0;

    this.runBlend = damp(this.runBlend, targetRun, 11, dt);
    this.sprintBlend = damp(this.sprintBlend, targetSprint, 10, dt);
    this.strafeBlend = damp(this.strafeBlend, targetStrafe, 12, dt);

    const moveBlend = clamp(this.runBlend + this.sprintBlend + this.strafeBlend, 0, 1);

    if (state.speed > 0.2) {
      const cycleRate = 3.2 + state.speed * 1.48;
      this.stridePhase += cycleRate * dt;
      const sinVal = Math.sin(this.stridePhase);
      const sign = sinVal >= 0 ? 1 : -1;
      if (sign !== this.lastSinSign && state.speed > 1.8) {
        events.footstepTriggered = true;
        events.footSide = sign > 0 ? 'left' : 'right';
      }
      this.lastSinSign = sign;
    } else {
      this.stridePhase = damp(
        this.stridePhase,
        Math.round(this.stridePhase / Math.PI) * Math.PI,
        8,
        dt
      );
    }

    const s = Math.sin(this.stridePhase);
    const c = Math.cos(this.stridePhase);
    const breath = Math.sin(this.idleTime * 2.1);
    const sway = Math.sin(this.idleTime * 1.45);

    const baseHeight = 0.92;
    const crouchDrop =
      this.sprintBlend * 0.075 + this.strafeBlend * 0.045 + (1 - moveBlend) * 0.025;
    const stepBob =
      Math.abs(s) *
      (0.042 * this.runBlend + 0.068 * this.sprintBlend + 0.026 * this.strafeBlend);
    j.pelvis.position.y = damp(j.pelvis.position.y, baseHeight - crouchDrop + stepBob, 18, dt);
    j.pelvis.rotation.x = damp(j.pelvis.rotation.x, 0, 14, dt);

    const targetTurnLean = clamp(-state.turnRate * 0.055 * (0.35 + speedRatio), -0.24, 0.24);
    this.smoothedTurnLean = damp(this.smoothedTurnLean, targetTurnLean, 10, dt);
    j.pelvis.rotation.z = this.smoothedTurnLean;

    const localForwardNorm = clamp(state.localForwardSpeed / GAME_CONFIG.movement.runSpeed, -1, 1);
    const localRightNorm = clamp(state.localRightSpeed / GAME_CONFIG.movement.runSpeed, -1, 1);

    const torsoPitch =
      0.04 * (1 - moveBlend) +
      0.16 * this.runBlend +
      0.34 * this.sprintBlend +
      localForwardNorm * 0.14 * this.strafeBlend;
    const torsoYaw =
      -0.22 * (1 - moveBlend) +
      s * 0.14 * this.runBlend +
      s * 0.19 * this.sprintBlend -
      0.18 * this.strafeBlend;
    const torsoRoll = -localRightNorm * 0.12 * this.strafeBlend + breath * 0.015;

    j.torso.rotation.x = damp(j.torso.rotation.x, torsoPitch + breath * 0.018, 14, dt);
    j.torso.rotation.y = damp(j.torso.rotation.y, torsoYaw, 14, dt);
    j.torso.rotation.z = damp(j.torso.rotation.z, torsoRoll, 14, dt);

    j.head.rotation.x = damp(j.head.rotation.x, -torsoPitch * 0.65 - breath * 0.015, 14, dt);
    j.head.rotation.y = damp(j.head.rotation.y, -torsoYaw * 0.72, 14, dt);

    const strideAmp = 0.56 * this.runBlend + 0.86 * this.sprintBlend + 0.44 * this.strafeBlend;
    const strideDir = this.strafeBlend > 0.35 && localForwardNorm < -0.15 ? -1 : 1;
    const legSwing = s * strideAmp * strideDir;

    j.leftHip.rotation.x = damp(j.leftHip.rotation.x, -0.14 * (1 - moveBlend) + legSwing, 18, dt);
    j.rightHip.rotation.x = damp(j.rightHip.rotation.x, 0.16 * (1 - moveBlend) - legSwing, 18, dt);
    const strafeSpread = Math.abs(localRightNorm) * this.strafeBlend * 0.24;
    j.leftHip.rotation.z = damp(j.leftHip.rotation.z, 0.04 + strafeSpread * Math.max(0, s), 15, dt);
    j.rightHip.rotation.z = damp(
      j.rightHip.rotation.z,
      -0.04 - strafeSpread * Math.max(0, -s),
      15,
      dt
    );

    const leftKneeBend =
      0.16 * (1 - moveBlend) +
      Math.max(0, -c * 0.75 + 0.28) *
        (this.runBlend * 0.75 + this.sprintBlend * 1.15 + this.strafeBlend * 0.55);
    const rightKneeBend =
      0.18 * (1 - moveBlend) +
      Math.max(0, c * 0.75 + 0.28) *
        (this.runBlend * 0.75 + this.sprintBlend * 1.15 + this.strafeBlend * 0.55);

    j.leftKnee.rotation.x = damp(j.leftKnee.rotation.x, leftKneeBend, 18, dt);
    j.rightKnee.rotation.x = damp(j.rightKnee.rotation.x, rightKneeBend, 18, dt);

    const leftShoulderX =
      (-0.42 + breath * 0.03) * (1 - moveBlend) -
      s * 0.55 * this.runBlend -
      (0.55 + s * 0.42) * this.sprintBlend -
      (0.58 + s * 0.16) * this.strafeBlend;
    const leftShoulderZ =
      0.24 * (1 - moveBlend) +
      0.16 * this.runBlend +
      0.22 * this.sprintBlend +
      0.34 * this.strafeBlend;
    const leftElbowX =
      -0.82 * (1 - moveBlend) -
      0.65 * this.runBlend -
      0.92 * this.sprintBlend -
      1.02 * this.strafeBlend;

    j.leftShoulder.rotation.x = damp(j.leftShoulder.rotation.x, leftShoulderX, 14, dt);
    j.leftShoulder.rotation.y = damp(j.leftShoulder.rotation.y, 0, 14, dt);
    j.leftShoulder.rotation.z = damp(j.leftShoulder.rotation.z, leftShoulderZ, 14, dt);
    j.leftElbow.rotation.x = damp(j.leftElbow.rotation.x, leftElbowX, 14, dt);

    const rightShoulderX =
      (-0.18 + breath * 0.025) * (1 - moveBlend) +
      (0.32 + s * 0.24) * this.runBlend +
      (0.76 + s * 0.12) * this.sprintBlend +
      (-0.46 + s * 0.08) * this.strafeBlend;
    const rightShoulderZ =
      -0.22 * (1 - moveBlend) -
      0.28 * this.runBlend -
      0.36 * this.sprintBlend -
      0.16 * this.strafeBlend;
    const rightElbowX =
      -0.55 * (1 - moveBlend) -
      0.38 * this.runBlend -
      0.22 * this.sprintBlend -
      0.72 * this.strafeBlend;

    j.rightShoulder.rotation.x = damp(j.rightShoulder.rotation.x, rightShoulderX, 14, dt);
    j.rightShoulder.rotation.y = damp(j.rightShoulder.rotation.y, 0, 14, dt);
    j.rightShoulder.rotation.z = damp(j.rightShoulder.rotation.z, rightShoulderZ, 14, dt);
    j.rightElbow.rotation.x = damp(j.rightElbow.rotation.x, rightElbowX, 14, dt);

    const weaponPitch =
      0.28 * (1 - moveBlend) +
      0.52 * this.runBlend +
      0.92 * this.sprintBlend -
      0.16 * this.strafeBlend;
    j.weaponMount.rotation.x = damp(j.weaponMount.rotation.x, weaponPitch, 14, dt);
    j.weaponMount.rotation.y = damp(j.weaponMount.rotation.y, -0.14 * this.strafeBlend, 12, dt);
    j.weaponMount.rotation.z = damp(j.weaponMount.rotation.z, 0, 14, dt);

    this.updateSecondaryCloth(state, dt, sway, s, moveBlend, legSwing, localRightNorm, weaponPitch);
    return events;
  }

  /**
   * 挥砍爆发缓动曲线：慢蓄力 -> 极速挥斩 -> 沉稳收势，赋予兵器发力顿挫感
   */
  private swingCurve(progress: number, windupEnd: number, activeEnd: number): number {
    if (progress < windupEnd) {
      const t = progress / Math.max(0.01, windupEnd);
      // 蓄力后拉：先快后蓄停（easeOutCubic）
      return -1.0 + (1 - Math.pow(1 - t, 3)) * 0.14;
    }
    if (progress < activeEnd) {
      const t = (progress - windupEnd) / Math.max(0.01, activeEnd - windupEnd);
      // 挥斩爆发：极陡 S 曲线抽刃而出
      const snap = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      return -0.86 + snap * 2.06;
    }
    const t = (progress - activeEnd) / Math.max(0.01, 1 - activeEnd);
    // 收剑余劲微弹回位
    return 1.2 - Math.pow(t, 0.8) * 0.42;
  }

  /**
   * 第二/三阶段完整战斗姿态与打磨后的招式/受击动画
   */
  private applyCombatPose(state: FighterState, dt: number): void {
    const j = this.rig.joints;
    const p = state.phaseDuration > 0 ? clamp(state.phaseTime / state.phaseDuration, 0, 1) : 0;
    const phase = state.combatPhase;
    const rate = state.attackSubPhase === 'active' ? 36 : 24;

    let pelvisY = 0.88;
    let pelvisPitch = 0;
    let pelvisRoll = 0;
    let torsoX = 0.08;
    let torsoY = 0;
    let torsoZ = 0;
    let lHipX = -0.22;
    let rHipX = 0.24;
    let lKneeX = 0.28;
    let rKneeX = 0.28;

    let lShX = -0.5;
    let lShY = 0;
    let lShZ = 0.25;
    let lElX = -0.8;

    let rShX = -0.4;
    let rShY = 0;
    let rShZ = -0.2;
    let rElX = -0.6;

    let wepX = 0.1;
    let wepY = 0;
    let wepZ = 0;

    if (phase === 'lightAttack1') {
      // 第一段：基础横斩（前摇与生效比例严格同步 GAME_CONFIG 帧数据）
      const spec = GAME_CONFIG.combat.attacks.lightAttack1;
      const total = spec.startupSec + spec.activeSec + spec.recoverySec;
      const swing = this.swingCurve(p, spec.startupSec / total, (spec.startupSec + spec.activeSec) / total);
      pelvisY = 0.83;
      torsoX = 0.19;
      torsoY = swing * 0.78;
      torsoZ = -swing * 0.1;
      lHipX = -0.38;
      rHipX = 0.34;
      lKneeX = 0.42;
      rKneeX = 0.32;
      rShX = -1.28;
      rShY = swing * 1.08;
      rShZ = -0.98;
      rElX = -0.22;
      wepX = 0.18;
      wepZ = Math.PI * 0.48;
      lShX = -0.35 - swing * 0.25;
      lShZ = 0.58;
      lElX = -0.92;
    } else if (phase === 'lightAttack2') {
      // 第二段：反手斩击（前摇与生效比例严格同步 GAME_CONFIG 帧数据）
      const spec = GAME_CONFIG.combat.attacks.lightAttack2;
      const total = spec.startupSec + spec.activeSec + spec.recoverySec;
      const swing = -this.swingCurve(p, spec.startupSec / total, (spec.startupSec + spec.activeSec) / total);
      pelvisY = 0.82;
      torsoX = 0.21;
      torsoY = swing * 0.82;
      torsoZ = -swing * 0.12;
      lHipX = 0.34;
      rHipX = -0.38;
      lKneeX = 0.34;
      rKneeX = 0.44;
      rShX = -1.38;
      rShY = swing * 1.14;
      rShZ = -0.52;
      rElX = -0.18;
      wepX = 0.15;
      wepZ = -Math.PI * 0.45;
      lShX = -0.65;
      lShZ = 0.48;
      lElX = -1.0;
    } else if (phase === 'lightAttack3') {
      // 第三段：向前突刺（前摇 0.25s 蓄刺 -> 生效 0.12s 直刺 -> 后摇回收）
      const spec = GAME_CONFIG.combat.attacks.lightAttack3;
      const total = spec.startupSec + spec.activeSec + spec.recoverySec;
      const windupEnd = spec.startupSec / total;
      const activeEnd = (spec.startupSec + spec.activeSec) / total;
      const thrust =
        p < windupEnd
          ? -0.45 * (p / windupEnd)
          : p < activeEnd
            ? -0.45 + Math.pow((p - windupEnd) / (activeEnd - windupEnd), 0.6) * 1.55
            : 1.1 - ((p - activeEnd) / Math.max(0.01, 1 - activeEnd)) * 0.5;
      pelvisY = 0.78;
      torsoX = 0.26 + Math.max(0, thrust) * 0.24;
      torsoY = -0.44;
      lHipX = -0.58;
      rHipX = 0.52;
      lKneeX = 0.62;
      rKneeX = 0.28;
      rShX = -1.52 + (thrust < 0 ? 0.72 : 0);
      rShZ = -0.04;
      rElX = thrust > 0.2 ? -0.05 : -1.42;
      wepX = 0.0;
      wepY = 0;
      wepZ = 0;
      lShX = 0.42;
      lShZ = 0.56;
      lElX = -0.48;
    } else if (phase === 'heavyCharge') {
      // 蓝色蓄力：低伏盘身蓄势，就绪瞬间高频震颤释放压迫感
      const coil = clamp(state.chargeRatio, 0, 1);
      const tremble = state.chargeReady ? Math.sin(this.idleTime * 46) * 0.045 : 0;
      pelvisY = 0.79 - coil * 0.05;
      torsoX = 0.22 + coil * 0.12 + tremble;
      torsoY = -0.55 - coil * 0.35;
      lHipX = -0.48;
      rHipX = 0.48;
      lKneeX = 0.62;
      rKneeX = 0.58;
      rShX = 0.42 + coil * 0.25 + tremble;
      rShZ = -0.52;
      rElX = -1.02;
      wepX = 0.58;
      lShX = -1.02;
      lShZ = 0.12;
      lElX = -1.02;
    } else if (phase === 'heavyRelease') {
      // 蓝色霸体释放：前摇与生效比例严格同步 GAME_CONFIG 帧数据
      const spec = GAME_CONFIG.combat.attacks.heavyRelease;
      const total = spec.startupSec + spec.activeSec + spec.recoverySec;
      const cleave = this.swingCurve(p, spec.startupSec / total, (spec.startupSec + spec.activeSec) / total);
      pelvisY = 0.79;
      torsoX = 0.34;
      torsoY = cleave * 0.88;
      torsoZ = -cleave * 0.14;
      lHipX = -0.55;
      rHipX = 0.5;
      lKneeX = 0.56;
      rKneeX = 0.32;
      rShX = -1.68 + (cleave > 0 ? 0.48 : -0.48);
      rShY = cleave * 0.98;
      rShZ = -0.82;
      rElX = -0.12;
      wepX = 0.1;
      wepZ = Math.PI * 0.34;
      lShX = 0.25;
      lShZ = 0.68;
      lElX = -0.62;
    } else if (phase === 'parryActive') {
      // 红色振刀：胸前横剑架振、左掌助推
      pelvisY = 0.85;
      torsoX = -0.08;
      torsoY = 0.26;
      lHipX = -0.34;
      rHipX = 0.28;
      rShX = -1.46;
      rShY = 0.72;
      rShZ = 0.3;
      rElX = -1.18;
      wepX = -0.35;
      wepZ = Math.PI * 0.5;
      lShX = -1.18;
      lShZ = -0.14;
      lElX = -1.08;
    } else if (phase === 'parryRecovery') {
      // 振刀失败后摇：招式用老、门户敞开
      pelvisY = 0.84;
      torsoX = 0.22;
      torsoY = 0.6;
      rShX = -0.42;
      rShZ = -1.12;
      rElX = -0.22;
      wepX = 0.48;
      lShX = -0.22;
      lShZ = 0.98;
      lElX = -0.28;
    } else if (phase === 'parryCounterReady') {
      // 振刀成功：借力震开对手长剑
      pelvisY = 0.87;
      torsoX = 0.1;
      torsoY = -0.36;
      rShX = -1.42;
      rShZ = -0.72;
      rElX = -0.26;
      wepX = -0.18;
      lShX = -0.95;
      lShZ = 0.42;
    } else if (phase === 'block') {
      // 普通格挡 + 受击格挡震退反冲（blockRecoilTimer）
      const recoil = this.blockRecoilTimer > 0 ? Math.sin((this.blockRecoilTimer / 0.16) * Math.PI) : 0;
      const walkSwing = state.speed > 0.2 ? Math.sin(this.idleTime * 7.5) * 0.22 : 0;
      pelvisY = 0.83 - recoil * 0.04;
      torsoX = 0.14 - recoil * 0.24;
      torsoY = 0.15 + recoil * 0.16;
      lHipX = -0.28 + walkSwing;
      rHipX = 0.28 - walkSwing;
      lKneeX = 0.42 + recoil * 0.16;
      rKneeX = 0.42 + recoil * 0.16;
      rShX = -1.18 - recoil * 0.18;
      rShY = 0.55 - recoil * 0.18;
      rShZ = 0.22;
      rElX = -1.25 + recoil * 0.22;
      wepX = -0.25 - recoil * 0.18;
      wepZ = Math.PI * 0.42;
      lShX = -1.05 - recoil * 0.16;
      lShZ = -0.05;
      lElX = -1.18;
    } else if (phase === 'dodge') {
      // 闪避：低伏高速掠步
      pelvisY = 0.72;
      pelvisPitch = 0.32;
      torsoX = 0.46;
      torsoY = -0.28;
      lHipX = -0.68;
      rHipX = 0.62;
      lKneeX = 0.75;
      rKneeX = 0.55;
      rShX = 0.7;
      rShZ = -0.48;
      rElX = -0.32;
      wepX = 0.88;
      lShX = -0.88;
      lShZ = 0.38;
      lElX = -0.9;
    } else if (phase === 'hitstun') {
      // 受击硬直：爆发后仰 + 迅速回稳的真实受创曲线
      const snapBack = Math.sin(Math.pow(p, 0.55) * Math.PI);
      const flinchBoost = this.hitFlinchTimer > 0 ? 0.18 : 0;
      pelvisY = 0.84;
      pelvisPitch = -0.14 * snapBack;
      torsoX = (-0.42 - flinchBoost) * snapBack;
      torsoY = 0.38 * snapBack;
      torsoZ = -0.14 * snapBack;
      rShX = -0.18;
      rShZ = -0.68;
      lShX = -0.65;
      lShZ = 0.74;
    } else if (phase === 'parriedStun') {
      // 被振刀大硬直（0.8s）：长剑被震飞、身躯大幅摇晃门户大开
      const wobble = Math.sin(this.idleTime * 12) * 0.16;
      const shock = Math.max(0, 1 - p * 1.4);
      pelvisY = 0.83;
      pelvisPitch = -0.18 * shock;
      pelvisRoll = wobble;
      torsoX = -0.38 - shock * 0.16;
      torsoY = -0.52 + wobble;
      rShX = -0.68;
      rShZ = -1.42;
      rElX = -0.12;
      wepX = 0.58;
      lShX = -0.32;
      lShZ = 1.22;
      lElX = -0.22;
    } else if (phase === 'guardBreakKnockback' || phase === 'guardBreakProtect') {
      // 破防向后踉跄失衡动画（阶段一剧烈后仰倒退，阶段二踉跄稳步）
      const isStage1 = phase === 'guardBreakKnockback';
      const stagger = Math.sin(this.idleTime * (isStage1 ? 18 : 11)) * (isStage1 ? 0.28 : 0.16);
      pelvisY = isStage1 ? 0.76 : 0.82;
      pelvisPitch = isStage1 ? -0.32 : -0.16;
      pelvisRoll = stagger;
      torsoX = isStage1 ? -0.5 : -0.28;
      torsoY = stagger * 1.5;
      lHipX = (isStage1 ? 0.44 : 0.22) + stagger;
      rHipX = (isStage1 ? -0.32 : -0.18) - stagger;
      lKneeX = 0.5;
      rKneeX = 0.54;
      rShX = -0.52;
      rShZ = -1.28;
      rElX = -0.18;
      lShX = -0.62;
      lShZ = 1.28;
      lElX = -0.18;
    } else if (phase === 'defeated') {
      pelvisY = 0.52;
      pelvisPitch = 0.18;
      torsoX = 0.45;
      lHipX = -1.1;
      lKneeX = 1.35;
      rHipX = 0.42;
      rKneeX = 1.45;
      rShX = -0.15;
      rShZ = -0.35;
      rElX = -0.35;
      wepX = 0.75;
      lShX = -0.35;
      lShZ = 0.25;
    }

    j.pelvis.position.y = damp(j.pelvis.position.y, pelvisY, rate, dt);
    j.pelvis.rotation.x = damp(j.pelvis.rotation.x, pelvisPitch, rate, dt);
    j.pelvis.rotation.z = damp(j.pelvis.rotation.z, pelvisRoll, rate, dt);

    j.torso.rotation.x = damp(j.torso.rotation.x, torsoX, rate, dt);
    j.torso.rotation.y = damp(j.torso.rotation.y, torsoY, rate, dt);
    j.torso.rotation.z = damp(j.torso.rotation.z, torsoZ, rate, dt);

    j.head.rotation.x = damp(j.head.rotation.x, -torsoX * 0.5, rate, dt);
    j.head.rotation.y = damp(j.head.rotation.y, -torsoY * 0.65, rate, dt);

    j.leftHip.rotation.x = damp(j.leftHip.rotation.x, lHipX, rate, dt);
    j.rightHip.rotation.x = damp(j.rightHip.rotation.x, rHipX, rate, dt);
    j.leftHip.rotation.z = damp(j.leftHip.rotation.z, 0.08, rate, dt);
    j.rightHip.rotation.z = damp(j.rightHip.rotation.z, -0.08, rate, dt);
    j.leftKnee.rotation.x = damp(j.leftKnee.rotation.x, lKneeX, rate, dt);
    j.rightKnee.rotation.x = damp(j.rightKnee.rotation.x, rKneeX, rate, dt);

    j.leftShoulder.rotation.x = damp(j.leftShoulder.rotation.x, lShX, rate, dt);
    j.leftShoulder.rotation.y = damp(j.leftShoulder.rotation.y, lShY, rate, dt);
    j.leftShoulder.rotation.z = damp(j.leftShoulder.rotation.z, lShZ, rate, dt);
    j.leftElbow.rotation.x = damp(j.leftElbow.rotation.x, lElX, rate, dt);

    j.rightShoulder.rotation.x = damp(j.rightShoulder.rotation.x, rShX, rate, dt);
    j.rightShoulder.rotation.y = damp(j.rightShoulder.rotation.y, rShY, rate, dt);
    j.rightShoulder.rotation.z = damp(j.rightShoulder.rotation.z, rShZ, rate, dt);
    j.rightElbow.rotation.x = damp(j.rightElbow.rotation.x, rElX, rate, dt);

    j.weaponMount.rotation.x = damp(j.weaponMount.rotation.x, wepX, rate, dt);
    j.weaponMount.rotation.y = damp(j.weaponMount.rotation.y, wepY, rate, dt);
    j.weaponMount.rotation.z = damp(j.weaponMount.rotation.z, wepZ, rate, dt);

    const sway = Math.sin(this.idleTime * 2.2);
    this.updateSecondaryCloth(state, dt, sway, 0, 0.4, 0.2, 0, wepX);
  }

  private updateSecondaryCloth(
    state: FighterState,
    dt: number,
    sway: number,
    s: number,
    moveBlend: number,
    legSwing: number,
    localRightNorm: number,
    weaponPitch: number
  ): void {
    const j = this.rig.joints;
    const speedRatio = clamp(state.speed / GAME_CONFIG.movement.sprintSpeed, 0, 1);
    const trailLift = speedRatio * 0.95 + Math.abs(state.turnRate) * 0.04;
    const flutter =
      Math.sin(this.idleTime * (5.2 + speedRatio * 8.0)) * (0.07 + speedRatio * 0.14);

    j.hairRibbonUpper.rotation.x = damp(
      j.hairRibbonUpper.rotation.x,
      0.14 + trailLift * 0.92 + flutter * 0.5,
      10,
      dt
    );
    j.hairRibbonUpper.rotation.z = damp(
      j.hairRibbonUpper.rotation.z,
      clamp(-state.turnRate * 0.09, -0.45, 0.45) + sway * 0.06,
      10,
      dt
    );
    j.hairRibbonLower.rotation.x = damp(
      j.hairRibbonLower.rotation.x,
      0.1 + trailLift * 0.48 - flutter,
      10,
      dt
    );

    const backFlare = 0.08 + speedRatio * 0.62 + Math.abs(s) * moveBlend * 0.12;
    const frontFlare = -0.05 - Math.max(0, legSwing) * 0.35 - speedRatio * 0.08;
    const sideFlare =
      0.06 + speedRatio * 0.24 + Math.abs(localRightNorm) * this.strafeBlend * 0.28;

    j.robeBack.rotation.x = damp(j.robeBack.rotation.x, backFlare + flutter * 0.35, 11, dt);
    j.robeFront.rotation.x = damp(j.robeFront.rotation.x, frontFlare, 14, dt);
    j.robeLeft.rotation.z = damp(
      j.robeLeft.rotation.z,
      sideFlare + clamp(-state.turnRate * 0.04, -0.18, 0.24),
      12,
      dt
    );
    j.robeRight.rotation.z = damp(
      j.robeRight.rotation.z,
      -sideFlare + clamp(-state.turnRate * 0.04, -0.24, 0.18),
      12,
      dt
    );

    j.swordTassel.rotation.x = damp(
      j.swordTassel.rotation.x,
      -weaponPitch * 0.45 + trailLift * 0.55 + flutter,
      10,
      dt
    );
    j.swordTassel.rotation.z = damp(
      j.swordTassel.rotation.z,
      sway * 0.14 + clamp(-state.turnRate * 0.08, -0.4, 0.4),
      10,
      dt
    );
  }
}
