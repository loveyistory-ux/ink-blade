/**
 * InputManager — 采集移动/视角输入与战斗操作输入（全面支持自定义键位与鼠标侧键 Mouse3/Mouse4）
 *
 * 特性：
 * - 支持将任意战斗/移动动作绑定到键盘按键或鼠标左/中/右/侧键1(Mouse3)/侧键2(Mouse4)
 * - 全局拦截鼠标侧键 (button 3 / 4) 的默认浏览器前进/后退行为，避免对战中误退页面
 * - 支持在打开设置或联机弹窗时挂起游戏输入，避免录键期间误触出招
 */

import {
  DEFAULT_BINDINGS,
  isActionHeld,
  mouseButtonToCode,
  resolveActionForCode,
  type BindableAction,
  type KeyBindings,
} from '../config/keybindings';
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

  private bindings: KeyBindings;
  private inputSuspended = false;

  // 统一记录当前按住的键盘 KeyboardEvent.code 与鼠标 'Mouse0'..'Mouse4'
  private readonly codesDown = new Set<string>();
  private lockedOn = false;
  private pointerLocked = false;

  private isMouseDragging = false;
  private lastDragX = 0;
  private lastDragY = 0;

  private pendingMouseX = 0;
  private pendingMouseY = 0;
  private pendingWheel = 0;

  // 一次性边沿触发脉冲（每帧消费后清零，确保绝不因按住触发自动连招）
  private pendingLightAttack = false;
  private pendingParry = false;
  private pendingDodge = false;

  constructor(
    targetElement: HTMLElement,
    callbacks: InputCallbacks = {},
    initialBindings: KeyBindings = DEFAULT_BINDINGS
  ) {
    this.targetElement = targetElement;
    this.callbacks = callbacks;
    this.bindings = { ...initialBindings };
    this.bindEvents();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mousedown', this.handleWindowMouseDown);
    window.addEventListener('mouseup', this.handleWindowMouseUp);
    window.addEventListener('auxclick', this.handleWindowAuxClick);

    document.addEventListener('pointerlockchange', this.handlePointerLockChange);

    this.targetElement.addEventListener('mousedown', this.handleCanvasMouseDown);
    this.targetElement.addEventListener('wheel', this.handleWheel, { passive: false });
    this.targetElement.addEventListener('contextmenu', this.handleContextMenu);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mousedown', this.handleWindowMouseDown);
    window.removeEventListener('mouseup', this.handleWindowMouseUp);
    window.removeEventListener('auxclick', this.handleWindowAuxClick);

    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);

    this.targetElement.removeEventListener('mousedown', this.handleCanvasMouseDown);
    this.targetElement.removeEventListener('wheel', this.handleWheel);
    this.targetElement.removeEventListener('contextmenu', this.handleContextMenu);
  }

  setBindings(bindings: KeyBindings): void {
    this.bindings = { ...bindings };
    this.codesDown.clear();
  }

  getBindings(): KeyBindings {
    return { ...this.bindings };
  }

  setInputSuspended(suspended: boolean): void {
    this.inputSuspended = suspended;
    if (suspended) {
      this.codesDown.clear();
      this.isMouseDragging = false;
      this.pendingLightAttack = false;
      this.pendingParry = false;
      this.pendingDodge = false;
    }
  }

  requestPointerLock(): void {
    if (this.inputSuspended) return;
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
    const forward =
      (isActionHeld('moveForward', this.codesDown, this.bindings) ? 1 : 0) -
      (isActionHeld('moveBackward', this.codesDown, this.bindings) ? 1 : 0);
    const right =
      (isActionHeld('moveRight', this.codesDown, this.bindings) ? 1 : 0) -
      (isActionHeld('moveLeft', this.codesDown, this.bindings) ? 1 : 0);
    const sprint = isActionHeld('sprint', this.codesDown, this.bindings);
    const heavyAttackHeld = isActionHeld('heavyAttack', this.codesDown, this.bindings);
    const blockHeld = isActionHeld('block', this.codesDown, this.bindings);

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
      heavyAttackHeld,
      parryPressed: this.pendingParry,
      blockHeld,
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

  private isTypingInForm(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  private triggerEdgeAction(action: BindableAction): void {
    if (action === 'lightAttack') {
      this.pendingLightAttack = true;
    } else if (action === 'parry') {
      this.pendingParry = true;
    } else if (action === 'dodge') {
      this.pendingDodge = true;
    } else if (action === 'lockOn') {
      this.toggleLockOn();
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    this.callbacks.onUserInteraction?.();

    if (this.inputSuspended || this.isTypingInForm(event.target)) {
      return;
    }

    if (event.code === 'Tab' || event.code === 'Space') {
      event.preventDefault();
    }

    const boundAction = resolveActionForCode(event.code, this.bindings);
    if (boundAction) {
      if (
        event.code === 'ArrowUp' ||
        event.code === 'ArrowDown' ||
        event.code === 'ArrowLeft' ||
        event.code === 'ArrowRight'
      ) {
        event.preventDefault();
      }
      const alreadyDown = this.codesDown.has(event.code);
      this.codesDown.add(event.code);
      if (!event.repeat && !alreadyDown) {
        this.triggerEdgeAction(boundAction);
      }
      return;
    }

    // 固定辅助热键（若被用户改绑为战斗主键，上面 boundAction 已优先消费）
    if (!event.repeat) {
      if (event.code === 'KeyR') {
        this.callbacks.onResetRequested?.();
        return;
      }
      if (event.code === 'KeyM') {
        this.callbacks.onMuteToggleRequested?.();
        return;
      }
      if (event.code === 'Enter') {
        this.callbacks.onRematchRequested?.();
        return;
      }
      if (event.code === 'Backquote' || event.code === 'F1') {
        event.preventDefault();
        this.callbacks.onDebugToggleRequested?.();
        return;
      }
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

    this.codesDown.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.codesDown.delete(event.code);
  };

  private readonly handleBlur = (): void => {
    this.codesDown.clear();
    this.isMouseDragging = false;
  };

  private readonly handlePointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.targetElement;
    if (this.pointerLocked) {
      this.isMouseDragging = false;
    }
    this.callbacks.onPointerLockChange?.(this.pointerLocked);
  };

  /**
   * 拦截窗口级鼠标侧键（Mouse3 后退 / Mouse4 前进）的浏览器导航行为，
   * 并在非弹窗态下让侧键在任意焦点位置直接生效（含锁定与非锁定视角）
   */
  private readonly handleWindowMouseDown = (event: MouseEvent): void => {
    if (event.button === 3 || event.button === 4) {
      event.preventDefault();
      if (this.inputSuspended) return;

      this.callbacks.onUserInteraction?.();
      const code = mouseButtonToCode(event.button);
      if (!code) return;

      const alreadyDown = this.codesDown.has(code);
      this.codesDown.add(code);
      const action = resolveActionForCode(code, this.bindings);
      if (action && !alreadyDown) {
        this.triggerEdgeAction(action);
      }
    }
  };

  private readonly handleWindowAuxClick = (event: MouseEvent): void => {
    if (event.button === 3 || event.button === 4) {
      event.preventDefault();
    }
  };

  private readonly handleCanvasMouseDown = (event: MouseEvent): void => {
    if (this.inputSuspended) return;
    this.callbacks.onUserInteraction?.();

    // 侧键已在 handleWindowMouseDown 统一处理，避免重复触发
    if (event.button === 3 || event.button === 4) {
      return;
    }

    const code = mouseButtonToCode(event.button);
    if (!code) return;

    if (event.button === 1 || event.button === 2) {
      event.preventDefault();
    }

    // 鼠标左键：未锁定指针时先进入 Pointer Lock / 允许拖拽旋转视角；已锁定指针时触发绑定动作
    if (event.button === 0 && !this.pointerLocked) {
      this.isMouseDragging = true;
      this.lastDragX = event.clientX;
      this.lastDragY = event.clientY;
      this.requestPointerLock();
      return;
    }

    const alreadyDown = this.codesDown.has(code);
    this.codesDown.add(code);
    const action = resolveActionForCode(code, this.bindings);
    if (action && !alreadyDown) {
      this.triggerEdgeAction(action);
    }
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (this.inputSuspended) return;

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

  private readonly handleWindowMouseUp = (event: MouseEvent): void => {
    if (event.button === 3 || event.button === 4) {
      event.preventDefault();
    }
    if (event.button === 0) {
      this.isMouseDragging = false;
    }
    const code = mouseButtonToCode(event.button);
    if (code) {
      this.codesDown.delete(code);
    }
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (this.inputSuspended) return;
    event.preventDefault();
    this.pendingWheel += event.deltaY;
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };
}
