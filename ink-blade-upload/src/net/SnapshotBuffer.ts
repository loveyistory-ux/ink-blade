/**
 * SnapshotBuffer — 联机权威状态快照插值缓冲器
 *
 * 将服务端 30Hz 权威快照平滑插值到 60/120/240Hz 客户端渲染帧率，
 * 同时返回当前画面渲染所对应的权威 tick（renderedServerTick）供服务端延迟补偿使用。
 */

import { clamp } from '../core/math';
import type { WorldSnapshot } from '../core/types';

interface TimedSnapshot {
  receivedAtMs: number;
  snapshot: WorldSnapshot;
}

export interface SampledSnapshotPair {
  prev: WorldSnapshot;
  curr: WorldSnapshot;
  alpha: number;
  renderedServerTick: number;
}

export class SnapshotBuffer {
  private readonly buffer: TimedSnapshot[] = [];
  private readonly maxEntries = 20;
  private readonly interpolationDelayMs: number;

  constructor(interpolationDelayMs = 45) {
    this.interpolationDelayMs = interpolationDelayMs;
  }

  clear(): void {
    this.buffer.length = 0;
  }

  push(snapshot: WorldSnapshot, receivedAtMs: number): void {
    // 忽略乱序到达的过旧快照
    if (this.buffer.length > 0 && snapshot.tick < this.buffer[this.buffer.length - 1].snapshot.tick) {
      return;
    }

    this.buffer.push({ receivedAtMs, snapshot });
    if (this.buffer.length > this.maxEntries) {
      this.buffer.shift();
    }
  }

  getLatest(): WorldSnapshot | null {
    if (this.buffer.length === 0) return null;
    return this.buffer[this.buffer.length - 1].snapshot;
  }

  sample(nowMs: number): SampledSnapshotPair | null {
    const len = this.buffer.length;
    if (len === 0) return null;

    if (len === 1) {
      const only = this.buffer[0].snapshot;
      return {
        prev: only,
        curr: only,
        alpha: 1,
        renderedServerTick: only.tick,
      };
    }

    const renderTime = nowMs - this.interpolationDelayMs;

    // 若比最旧快照还早，直接返回首帧
    if (renderTime <= this.buffer[0].receivedAtMs) {
      const first = this.buffer[0].snapshot;
      return {
        prev: first,
        curr: first,
        alpha: 1,
        renderedServerTick: first.tick,
      };
    }

    // 在缓冲区中寻找包围 renderTime 的相邻两帧快照
    for (let i = 0; i < len - 1; i++) {
      const a = this.buffer[i];
      const b = this.buffer[i + 1];
      if (renderTime >= a.receivedAtMs && renderTime <= b.receivedAtMs) {
        const span = Math.max(1, b.receivedAtMs - a.receivedAtMs);
        const alpha = clamp((renderTime - a.receivedAtMs) / span, 0, 1);
        const renderedTick = Math.round(a.snapshot.tick + (b.snapshot.tick - a.snapshot.tick) * alpha);
        return {
          prev: a.snapshot,
          curr: b.snapshot,
          alpha,
          renderedServerTick: renderedTick,
        };
      }
    }

    // 若最新快照略早于 renderTime，稳妥锁定在最新权威帧（不做过度外推防穿墙/闪现）
    const prev = this.buffer[len - 2].snapshot;
    const curr = this.buffer[len - 1].snapshot;
    return {
      prev,
      curr,
      alpha: 1,
      renderedServerTick: curr.tick,
    };
  }
}
