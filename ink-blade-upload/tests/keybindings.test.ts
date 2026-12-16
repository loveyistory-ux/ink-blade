import { describe, expect, it } from 'vitest';
import { CameraController } from '../src/camera/CameraController';
import {
  DEFAULT_BINDINGS,
  NARAKA_SIDE_BINDINGS,
  assignBindingWithSwap,
  bindingsMatchPreset,
  formatBindingLabel,
  isActionHeld,
  mouseButtonToCode,
  resolveActionForCode,
} from '../src/config/keybindings';
import { InputManager } from '../src/input/InputManager';
import { WorldSimulation } from '../src/simulation/WorldSimulation';

describe('自定义键位与永劫侧键方案测试', () => {
  it('永劫侧键预设应将鼠标侧键2 (Mouse4) 绑定为振刀、侧键1 (Mouse3) 绑定为格挡', () => {
    expect(NARAKA_SIDE_BINDINGS.parry).toBe('Mouse4');
    expect(NARAKA_SIDE_BINDINGS.block).toBe('Mouse3');
    expect(NARAKA_SIDE_BINDINGS.lightAttack).toBe('Mouse0');
    expect(NARAKA_SIDE_BINDINGS.heavyAttack).toBe('Mouse2');
    expect(bindingsMatchPreset(NARAKA_SIDE_BINDINGS, NARAKA_SIDE_BINDINGS)).toBe(true);
    expect(bindingsMatchPreset(NARAKA_SIDE_BINDINGS, DEFAULT_BINDINGS)).toBe(false);
  });

  it('assignBindingWithSwap 在按键冲突时自动互换，绝不产生重复绑定', () => {
    // 玩家若习惯侧键1振刀、侧键2格挡，直接把 parry 改成 Mouse3 应自动把 block 换成 Mouse4
    const swapped = assignBindingWithSwap(NARAKA_SIDE_BINDINGS, 'parry', 'Mouse3');
    expect(swapped.parry).toBe('Mouse3');
    expect(swapped.block).toBe('Mouse4');

    const values = Object.values(swapped);
    expect(new Set(values).size).toBe(values.length);
  });

  it('鼠标侧键与键盘主键优先于备用键位，按住侧键可连续维持格挡状态', () => {
    expect(mouseButtonToCode(3)).toBe('Mouse3');
    expect(mouseButtonToCode(4)).toBe('Mouse4');
    expect(mouseButtonToCode(5)).toBeNull();

    // 永劫侧键模式下：Mouse4 触发振刀，Mouse3 按住维持格挡
    expect(resolveActionForCode('Mouse4', NARAKA_SIDE_BINDINGS)).toBe('parry');
    expect(resolveActionForCode('Mouse3', NARAKA_SIDE_BINDINGS)).toBe('block');

    const down = new Set<string>(['Mouse3']);
    expect(isActionHeld('block', down, NARAKA_SIDE_BINDINGS)).toBe(true);
    expect(isActionHeld('heavyAttack', down, NARAKA_SIDE_BINDINGS)).toBe(false);
    down.delete('Mouse3');
    expect(isActionHeld('block', down, NARAKA_SIDE_BINDINGS)).toBe(false);

    // 若用户把备用键 KeyK 改绑为主键 block，则按住 KeyK 只触发格挡，不再误触蓝霸体蓄力
    const custom = assignBindingWithSwap(DEFAULT_BINDINGS, 'block', 'KeyK');
    expect(resolveActionForCode('KeyK', custom)).toBe('block');
    const downK = new Set<string>(['KeyK']);
    expect(isActionHeld('block', downK, custom)).toBe(true);
    expect(isActionHeld('heavyAttack', downK, custom)).toBe(false);
  });

  it('键位显示文案在完整模式与紧凑底栏模式下均清晰可读', () => {
    expect(formatBindingLabel('Mouse3')).toBe('鼠标侧键1 (后退)');
    expect(formatBindingLabel('Mouse3', true)).toBe('侧键1');
    expect(formatBindingLabel('Mouse4')).toBe('鼠标侧键2 (前进)');
    expect(formatBindingLabel('Mouse4', true)).toBe('侧键2');
    expect(formatBindingLabel('KeyF')).toBe('F');
    expect(formatBindingLabel('Space')).toBe('Space');
    expect(formatBindingLabel('ShiftLeft')).toBe('Shift');
  });

  it('CameraController 灵敏度倍率按比例缩放视角转动且在重开后保持', () => {
    const camDefault = new CameraController({ x: 0, z: 5.5 });
    const camFast = new CameraController({ x: 0, z: 5.5 });
    camFast.setSensitivityScale(2.0);
    expect(camFast.getSensitivityScale()).toBe(2.0);

    // 验证边界夹紧
    camFast.setSensitivityScale(9.9);
    expect(camFast.getSensitivityScale()).toBe(2.5);
    camFast.setSensitivityScale(0.05);
    expect(camFast.getSensitivityScale()).toBe(0.3);
    camFast.setSensitivityScale(2.0);

    // 确认 reset 不会丢失玩家设置的灵敏度
    camFast.reset({ x: 0, z: 5.5 }, Math.PI);
    expect(camFast.getSensitivityScale()).toBe(2.0);

    const startYaw = camDefault.getYaw();
    camDefault.update({
      playerPos: { x: 0, z: 5.5 },
      opponentPos: null,
      lockedOn: false,
      isSprinting: false,
      mouseDeltaX: 100,
      mouseDeltaY: 0,
      wheelDelta: 0,
      dt: 1 / 60,
    });
    camFast.update({
      playerPos: { x: 0, z: 5.5 },
      opponentPos: null,
      lockedOn: false,
      isSprinting: false,
      mouseDeltaX: 100,
      mouseDeltaY: 0,
      wheelDelta: 0,
      dt: 1 / 60,
    });

    const deltaDefault = Math.abs(camDefault.getYaw() - startYaw);
    const deltaFast = Math.abs(camFast.getYaw() - startYaw);
    expect(deltaFast).toBeCloseTo(deltaDefault * 2.0, 5);
  });

  it('InputManager + WorldSimulation 实测：鼠标侧键1按住格挡、松开解除，侧键2触发红振刀且全程拦截浏览器前进/后退', () => {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const canvasTarget = new EventTarget();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;

    (globalThis as { window?: unknown }).window = winTarget;
    (globalThis as { document?: unknown }).document = docTarget;

    const makeMouseEvent = (type: string, button: number) => {
      let prevented = false;
      const ev = new Event(type, { cancelable: true }) as Event & {
        button: number;
        clientX: number;
        clientY: number;
        preventDefault: () => void;
      };
      ev.button = button;
      ev.clientX = 100;
      ev.clientY = 100;
      ev.preventDefault = () => {
        prevented = true;
      };
      return { ev, isPrevented: () => prevented };
    };

    try {
      const input = new InputManager(canvasTarget as unknown as HTMLElement, {}, NARAKA_SIDE_BINDINGS);
      const sim = new WorldSimulation({ botMode: 'idle' });
      const dt = 1 / 60;

      // 跳过开局 1.2s intro 进入实战阶段
      for (let i = 0; i < 90; i++) {
        sim.step(dt);
      }
      expect(sim.getSnapshot().match.phase).toBe('fighting');

      // 1. 按下鼠标侧键1 (Mouse3) -> 必须拦截浏览器后退，且角色进入普通格挡 (block)
      const m3Down = makeMouseEvent('mousedown', 3);
      winTarget.dispatchEvent(m3Down.ev);
      expect(m3Down.isPrevented()).toBe(true);

      const snapHold = input.consumeFrameInput();
      expect(snapHold.blockHeld).toBe(true);
      expect(snapHold.parryPressed).toBe(false);

      sim.setInput('player', {
        sequence: 1,
        moveForward: 0,
        moveRight: 0,
        sprint: false,
        cameraYaw: Math.PI,
        lockedOn: true,
        lightAttackPressed: snapHold.lightAttackPressed,
        heavyAttackHeld: snapHold.heavyAttackHeld,
        parryPressed: snapHold.parryPressed,
        blockHeld: snapHold.blockHeld,
        dodgePressed: snapHold.dodgePressed,
      });
      sim.step(dt);
      expect(sim.getSnapshot().fighters.player.combatPhase).toBe('block');

      // auxclick 也必须被拦截，防止浏览器触发历史后退
      const m3Aux = makeMouseEvent('auxclick', 3);
      winTarget.dispatchEvent(m3Aux.ev);
      expect(m3Aux.isPrevented()).toBe(true);

      // 2. 松开鼠标侧键1 (Mouse3) -> 拦截默认行为并退出格挡回归对峙
      const m3Up = makeMouseEvent('mouseup', 3);
      winTarget.dispatchEvent(m3Up.ev);
      expect(m3Up.isPrevented()).toBe(true);

      const snapRelease = input.consumeFrameInput();
      expect(snapRelease.blockHeld).toBe(false);
      sim.setInput('player', {
        sequence: 2,
        moveForward: 0,
        moveRight: 0,
        sprint: false,
        cameraYaw: Math.PI,
        lockedOn: true,
        lightAttackPressed: false,
        heavyAttackHeld: false,
        parryPressed: false,
        blockHeld: snapRelease.blockHeld,
        dodgePressed: false,
      });
      sim.step(dt);
      expect(sim.getSnapshot().fighters.player.combatPhase).toBe('neutral');

      // 3. 按下鼠标侧键2 (Mouse4) -> 拦截浏览器前进并触发红振刀 (parryActive)
      const m4Down = makeMouseEvent('mousedown', 4);
      winTarget.dispatchEvent(m4Down.ev);
      expect(m4Down.isPrevented()).toBe(true);

      const snapParry = input.consumeFrameInput();
      expect(snapParry.parryPressed).toBe(true);
      // 下一帧未松开也不应重复触发一次性振刀脉冲
      expect(input.consumeFrameInput().parryPressed).toBe(false);

      sim.setInput('player', {
        sequence: 3,
        moveForward: 0,
        moveRight: 0,
        sprint: false,
        cameraYaw: Math.PI,
        lockedOn: true,
        lightAttackPressed: false,
        heavyAttackHeld: false,
        parryPressed: snapParry.parryPressed,
        blockHeld: false,
        dodgePressed: false,
      });
      sim.step(dt);
      expect(sim.getSnapshot().fighters.player.combatPhase).toBe('parryActive');

      const m4Up = makeMouseEvent('mouseup', 4);
      winTarget.dispatchEvent(m4Up.ev);
      expect(m4Up.isPrevented()).toBe(true);

      // 4. 设置面板打开 (inputSuspended=true) 时：侧键仍拦截浏览器导航，但不触发战斗指令
      input.setInputSuspended(true);
      const m4WhileSuspended = makeMouseEvent('mousedown', 4);
      winTarget.dispatchEvent(m4WhileSuspended.ev);
      expect(m4WhileSuspended.isPrevented()).toBe(true);
      expect(input.consumeFrameInput().parryPressed).toBe(false);

      input.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { document?: unknown }).document = prevDocument;
    }
  });
});
