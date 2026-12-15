/**
 * InputManager — 采集第一阶段移动/视角输入与第二阶段战斗操作输入
 *
 * 键位约定（严格对应 GAME_DESIGN.md）：
 * - WASD：移动，Shift：冲刺，Space：闪避
 * - 鼠标左键（Pointer Lock 下）或 J：白色三段自由普攻
 * - 鼠标右键按住（Pointer Lock 下）或 K 按住：蓝色霸体蓄力攻击（松手释放）
 * - F：红色振刀，按住 G：普通格挡
 * - Tab / Q / 中键：锁定对手
 * - 1/2/3/4/0：切换人机模式（实战AI / 格挡陪练 / 蓝霸体陪练 / 振刀陪练 / 静止待机）
 */

import type { BotMode } from '../core/types';

export interface RawInputSnapshot {
  moveForward: number;
  moveRight: number;
  sprint: boolean;
  lockedOn: boolean;
  pointerLocked: boolean;
  mouseDeltaX: number;
  mouseDeltaY: number;
  wheelDelta: number;

  lightAttackPressed: boolean;
  heavyAttackHeld: boolean;
  parryPressed: boolean;
  blockHeld: boolean;
  dodgePressed: boolean;
}

export interface InputCallbacks {
  onLockToggle?: (lockedOn: boolean) => void;
  onPointerLockChange?: (pointerLocked: boolean) => void;
  onResetRequested?: () => void;
  onDebugToggleRequested?: () => void;
  onBotModeChange?: (mode: BotMode) => void;
  onRematchRequested?: () => void;
  onMuteToggleRequested?: () => void;
  onUserInteraction?: () => void;
}

export class InputManager {
  private readonly targetElement: HTMLElement;
  private readonly callbacks: InputCallbacks;

  private readonly keysDown = new Set<string>();
  private lockedOn = false;
  private pointerLocked = false;

  private isMouseDragging = false;
  private lastDragX = 0;
  private lastDragY = 0;

  private rightMouseHeld = false;

  private pendingMouseX = 0;
  private pendingMouseY = 0;
  private pendingWheel = 0;

  // 一次性边沿触发脉冲（每帧消费后清零，确保绝不因按住触发自动连招）
  private pendingLightAttack = false;
  private pendingParry = false;
  private pendingDodge = false;

  constructor(targetElement: HTMLElement, callbacks: InputCallbacks = {}) {
    this.targetElement = targetElement;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);

    document.addEventListener('pointerlockchange', this.handlePointerLockChange);

    this.targetElement.addEventListener('mousedown', this.handleMouseDown);
    this.targetElement.addEventListener('wheel', this.handleWheel, { passive: false });
    this.targetElement.addEventListener('contextmenu', this.handleContextMenu);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);

    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);

    this.targetElement.removeEventListener('mousedown', this.handleMouseDown);
    this.targetElement.removeEventListener('wheel', this.handleWheel);
    this.targetElement.removeEventListener('contextmenu', this.handleContextMenu);
  }

  requestPointerLock(): void {
    if (document.pointerLockElement === this.targetElement) return;
    if (typeof this.targetElement.requestPointerLock === 'function') {
      try {
        const result = this.targetElement.requestPointerLock() as unknown as Promise<void> | undefined;
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // 部分环境拒绝 PointerLock，静默回退到拖拽 + 键盘战斗键位
          });
        }
      } catch {
        // 静默回退
      }
    }
  }

  releasePointerLock(): void {
    if (document.pointerLockElement === this.targetElement && typeof document.exitPointerLock === 'function') {
      document.exitPointerLock();
    }
  }

  setLockedOn(next: boolean): void {
    if (this.lockedOn === next) return;
    this.lockedOn = next;
    this.callbacks.onLockToggle?.(this.lockedOn);
  }

  toggleLockOn(): void {
    this.setLockedOn(!this.lockedOn);
  }

  isLockedOn(): boolean {
    return this.lockedOn;
  }

  isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  consumeFrameInput(): RawInputSnapshot {
    const forward = (this.keysDown.has('KeyW') ? 1 : 0) - (this.keysDown.has('KeyS') ? 1 : 0);
    const right = (this.keysDown.has('KeyD') ? 1 : 0) - (this.keysDown.has('KeyA') ? 1 : 0);
    const sprint = this.keysDown.has('ShiftLeft') || this.keysDown.has('ShiftRight');

    const snapshot: RawInputSnapshot = {
      moveForward: forward,
      moveRight: right,
      sprint,
      lockedOn: this.lockedOn,
      pointerLocked: this.pointerLocked,
      mouseDeltaX: this.pendingMouseX,
      mouseDeltaY: this.pendingMouseY,
      wheelDelta: this.pendingWheel,
      lightAttackPressed: this.pendingLightAttack,
      heavyAttackHeld: this.rightMouseHeld || this.keysDown.has('KeyK'),
      parryPressed: this.pendingParry,
      blockHeld: this.keysDown.has('KeyG'),
      dodgePressed: this.pendingDodge,
    };

    this.pendingMouseX = 0;
    this.pendingMouseY = 0;
    this.pendingWheel = 0;
    this.pendingLightAttack = false;
    this.pendingParry = false;
    this.pendingDodge = false;

    return snapshot;
  }

  injectMouseDelta(dx: number, dy: number): void {
    this.pendingMouseX += dx;
    this.pendingMouseY += dy;
  }

  private isTypingInForm(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    this.callbacks.onUserInteraction?.();

    // 在联机房间输入昵称或房间号时，不拦截键盘字母与快捷键
    if (this.isTypingInForm(event)) {
      return;
    }

    if (event.code === 'Tab') {
      event.preventDefault();
      if (!event.repeat) {
        this.toggleLockOn();
      }
      return;
    }

    if (event.code === 'Space') {
      event.preventDefault();
      if (!event.repeat) {
        this.pendingDodge = true;
      }
      return;
    }

    if (event.code === 'KeyQ' && !event.repeat) {
      this.toggleLockOn();
      return;
    }

    if (event.code === 'KeyF' && !event.repeat) {
      this.pendingParry = true;
      return;
    }

    if (event.code === 'KeyJ' && !event.repeat) {
      this.pendingLightAttack = true;
      return;
    }

    if (event.code === 'KeyR' && !event.repeat) {
      this.callbacks.onResetRequested?.();
      return;
    }

    if (event.code === 'KeyM' && !event.repeat) {
      this.callbacks.onMuteToggleRequested?.();
      return;
    }

    if (event.code === 'Enter' && !event.repeat) {
      this.callbacks.onRematchRequested?.();
      return;
    }

    if ((event.code === 'Backquote' || event.code === 'F1') && !event.repeat) {
      event.preventDefault();
      this.callbacks.onDebugToggleRequested?.();
      return;
    }

    // 快捷切换人机对手模式（用于实战与攻防专项实测）
    if (!event.repeat) {
      if (event.code === 'Digit1') {
        this.callbacks.onBotModeChange?.('duel');
        return;
      }
      if (event.code === 'Digit2') {
        this.callbacks.onBotModeChange?.('blockDummy');
        return;
      }
      if (event.code === 'Digit3') {
        this.callbacks.onBotModeChange?.('blueDummy');
        return;
      }
      if (event.code === 'Digit4') {
        this.callbacks.onBotModeChange?.('parryDummy');
        return;
      }
      if (event.code === 'Digit0') {
        this.callbacks.onBotModeChange?.('idle');
        return;
      }
    }

    this.keysDown.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.keysDown.delete(event.code);
  };

  private readonly handleBlur = (): void => {
    this.keysDown.clear();
    this.isMouseDragging = false;
    this.rightMouseHeld = false;
  };

  private readonly handlePointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.targetElement;
    if (this.pointerLocked) {
      this.isMouseDragging = false;
    }
    this.callbacks.onPointerLockChange?.(this.pointerLocked);
  };

  private readonly handleMouseDown = (event: MouseEvent): void => {
    this.callbacks.onUserInteraction?.();

    if (event.button === 1) {
      event.preventDefault();
      this.toggleLockOn();
      return;
    }

    // Pointer Lock 激活态：鼠标左键直接白攻，鼠标右键直接蓝霸体蓄力
    if (this.pointerLocked) {
      if (event.button === 0) {
        this.pendingLightAttack = true;
      } else if (event.button === 2) {
        this.rightMouseHeld = true;
      }
      return;
    }

    // 未进入 Pointer Lock 时：左键拖动旋转视角 / 点击进入锁定；右键可直接按住蓄力蓝霸体
    if (event.button === 0) {
      this.isMouseDragging = true;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      this.requestPointerLock();
    } else if (event.button === 2) {
      this.rightMouseHeld = true;
    }
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.pointerLocked) {
      const dx = Math.abs(event.movementX) < 350 ? event.movementX : 0;
      const dy = Math.abs(event.movementY) < 350 ? event.movementY : 0;
      this.pendingMouseX += dx;
      this.pendingMouseY += dy;
    } else if (this.isMouseDragging) {
      const dx = event.clientX - this.lastDragX;
      const dy = event.clientY - this.lastDragY;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      this.pendingMouseX += dx;
      this.pendingMouseY += dy;
    }
  };

  private readonly handleMouseUp = (event: MouseEvent): void => {
    if (event.button === 0) {
      this.isMouseDragging = false;
    }
    if (event.button === 2) {
      this.rightMouseHeld = false;
    }
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.pendingWheel += event.deltaY;
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };
}
