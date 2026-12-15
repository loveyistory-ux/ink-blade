/**
 * AudioController — 第三阶段打磨版武侠冷兵器 Web Audio 合成器（零外部资产）
 *
 * 通过噪声滤波破风声 + 多泛音金属共振合成区分每种攻防意图（GAME_DESIGN.md 9.2）：
 * - 三段白攻：音高递进的破风剑鸣（横斩 / 反斩 / 锐利突刺）
 * - 蓝色蓄力：低频聚气起势（chargeStart）+ 清越蓝芒就绪钟鸣（chargeReady）+ 重劈破空
 * - 红色振刀：起手清亮刃鸣；成功时高辨识度多泛音金铁爆鸣（"锵——！"）
 * - 普通格挡：清脆双剑相击；蓝攻破格挡与破防：低频震地崩碎声
 */

import type { CombatEvent } from '../core/types';

export class AudioController {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;

  unlock(): void {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          this.ctx = new AudioCtx();
          this.noiseBuffer = this.createNoiseBuffer(this.ctx);
        } catch {
          this.ctx = null;
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.6);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  handleEvents(events: CombatEvent[]): void {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;

    for (const ev of events) {
      switch (ev.type) {
        case 'attackStart':
          if (ev.detail === 'heavyRelease') {
            this.playBlueHeavyRelease();
          } else if (ev.detail === 'lightAttack3') {
            this.playWhiteSwing(3);
          } else if (ev.detail === 'lightAttack2') {
            this.playWhiteSwing(2);
          } else {
            this.playWhiteSwing(1);
          }
          break;
        case 'chargeStart':
          this.playBlueChargeStart();
          break;
        case 'chargeReady':
          this.playBlueChargeReadyChime();
          break;
        case 'chargeCancel':
          this.playChargeCancel();
          break;
        case 'parryStart':
          this.playParryFlash();
          break;
        case 'parrySuccess':
          this.playParryClang();
          break;
        case 'parryFail':
          this.playParryWhiff();
          break;
        case 'whiteBlocked':
          this.playBlockClang();
          break;
        case 'whiteTradeHyperArmor':
          this.playHyperArmorDeflect();
          break;
        case 'blueBreakBlock':
          this.playBlueBreakBlock();
          break;
        case 'guardBreak':
          this.playGuardBreak();
          break;
        case 'whiteHit':
        case 'whiteInterruptParry':
          this.playHitImpact(false);
          break;
        case 'blueHit':
          this.playHitImpact(true);
          break;
        case 'dodge':
          this.playDodgeWhoosh();
          break;
        default:
          break;
      }
    }
  }

  private playWhiteSwing(step: 1 | 2 | 3): void {
    const startFreq = step === 1 ? 1450 : step === 2 ? 1750 : 2300;
    const endFreq = step === 1 ? 420 : step === 2 ? 520 : 680;
    this.playFilteredNoise(startFreq, endFreq, step === 3 ? 0.14 : 0.11, 2.2, 0.13);
    this.playToneSweep(step === 3 ? 690 : 480 + step * 55, 190, 0.1, 'triangle', 0.055);
  }

  private playBlueChargeStart(): void {
    // 蓝色蓄力聚气低鸣（清晰提示开始蓄力）
    this.playToneSweep(165, 340, 0.28, 'sine', 0.085);
    this.playToneSweep(330, 520, 0.28, 'triangle', 0.045);
  }

  private playBlueChargeReadyChime(): void {
    // 蓝霸体蓄力就绪清越剑吟（玩家和对手听声即知蓝霸体已成！）
    this.playToneSweep(740, 1180, 0.22, 'sine', 0.14);
    this.playToneSweep(1480, 1980, 0.18, 'triangle', 0.085);
    this.playFilteredNoise(2400, 1100, 0.12, 3.0, 0.07);
  }

  private playChargeCancel(): void {
    this.playToneSweep(360, 180, 0.09, 'sine', 0.05);
  }

  private playBlueHeavyRelease(): void {
    this.playFilteredNoise(2100, 320, 0.24, 1.4, 0.22);
    this.playToneSweep(390, 105, 0.24, 'sawtooth', 0.11);
    this.playToneSweep(980, 420, 0.2, 'triangle', 0.08);
  }

  private playParryFlash(): void {
    this.playToneSweep(1040, 1560, 0.11, 'sine', 0.085);
    this.playFilteredNoise(3200, 1800, 0.08, 3.5, 0.06);
  }

  private playParryWhiff(): void {
    this.playToneSweep(280, 140, 0.14, 'triangle', 0.06);
  }

  private playParryClang(): void {
    // 振刀成功：高辨识度长剑金铁共鸣（非谐波泛音群 + 瞬间锐击噪声）
    this.playFilteredNoise(4600, 1600, 0.12, 1.8, 0.22);
    this.playToneSweep(1680, 1260, 0.44, 'triangle', 0.2);
    this.playToneSweep(2580, 2120, 0.36, 'sine', 0.14);
    this.playToneSweep(3440, 2940, 0.28, 'sine', 0.08);
    this.playToneSweep(220, 82, 0.22, 'sawtooth', 0.11);
  }

  private playBlockClang(): void {
    this.playFilteredNoise(3400, 1200, 0.08, 2.2, 0.14);
    this.playToneSweep(1120, 680, 0.16, 'triangle', 0.12);
    this.playToneSweep(1890, 1340, 0.12, 'sine', 0.07);
  }

  private playHyperArmorDeflect(): void {
    this.playToneSweep(820, 520, 0.14, 'square', 0.075);
    this.playToneSweep(1460, 980, 0.12, 'sine', 0.065);
  }

  private playBlueBreakBlock(): void {
    this.playFilteredNoise(2600, 380, 0.22, 1.2, 0.2);
    this.playToneSweep(640, 160, 0.26, 'sawtooth', 0.14);
    this.playToneSweep(1240, 480, 0.2, 'triangle', 0.09);
  }

  private playGuardBreak(): void {
    // 破防：沉重崩碎震响 + 护架碎裂泛音
    this.playFilteredNoise(1800, 220, 0.34, 0.9, 0.24);
    this.playToneSweep(240, 52, 0.4, 'sawtooth', 0.2);
    this.playToneSweep(860, 210, 0.3, 'triangle', 0.12);
    this.playToneSweep(1420, 420, 0.22, 'sine', 0.08);
  }

  private playHitImpact(heavy: boolean): void {
    this.playFilteredNoise(heavy ? 1800 : 1400, 260, heavy ? 0.15 : 0.1, 1.4, heavy ? 0.18 : 0.12);
    this.playToneSweep(heavy ? 240 : 320, 68, heavy ? 0.21 : 0.12, 'triangle', heavy ? 0.17 : 0.11);
  }

  private playDodgeWhoosh(): void {
    this.playFilteredNoise(920, 320, 0.14, 1.8, 0.11);
  }

  private playFilteredNoise(
    startFreq: number,
    endFreq: number,
    durationSec: number,
    q: number,
    volume: number
  ): void {
    if (!this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(startFreq, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, endFreq), now + durationSec);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + durationSec + 0.02);
  }

  private playToneSweep(
    startHz: number,
    endHz: number,
    durationSec: number,
    type: OscillatorType,
    volume: number
  ): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startHz, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, endHz), now + durationSec);

    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  }
}
