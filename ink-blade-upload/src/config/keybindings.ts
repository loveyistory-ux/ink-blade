/**
 * 自定义键位与操作设置管理（支持键盘任意键 + 鼠标左/中/右/侧键1/侧键2，localStorage 持久化）
 *
 * 编码规范：
 * - 键盘：标准 KeyboardEvent.code（如 'KeyF'、'Space'、'ShiftLeft'）
 * - 鼠标：'Mouse0'(左键) / 'Mouse1'(中键) / 'Mouse2'(右键) / 'Mouse3'(后退侧键/侧键1) / 'Mouse4'(前进侧键/侧键2)
 */

export type BindableAction =
  | 'lightAttack'
  | 'heavyAttack'
  | 'parry'
  | 'block'
  | 'dodge'
  | 'sprint'
  | 'lockOn'
  | 'moveForward'
  | 'moveBackward'
  | 'moveLeft'
  | 'moveRight';

export type KeyBindings = Record<BindableAction, string>;

export interface UserSettings {
  bindings: KeyBindings;
  /** 鼠标镜头灵敏度倍率（0.3 ~ 2.5，默认 1.0） */
  mouseSensitivity: number;
}

export interface ActionMetadata {
  action: BindableAction;
  label: string;
  category: 'combat' | 'movement';
  /** 无法自定义或保留的备用键盘键位说明 */
  secondaryCodes?: string[];
}

export const ACTION_METADATA: ActionMetadata[] = [
  { action: 'lightAttack', label: '白色普攻（三段）', category: 'combat', secondaryCodes: ['KeyJ'] },
  { action: 'heavyAttack', label: '蓝色霸体蓄力', category: 'combat', secondaryCodes: ['KeyK'] },
  { action: 'parry', label: '红色振刀', category: 'combat' },
  { action: 'block', label: '普通格挡（按住）', category: 'combat' },
  { action: 'dodge', label: '闪避', category: 'combat' },
  { action: 'sprint', label: '冲刺（按住）', category: 'movement', secondaryCodes: ['ShiftRight'] },
  { action: 'lockOn', label: '锁定 / 取消锁定对手', category: 'movement', secondaryCodes: ['KeyQ', 'Mouse1'] },
  { action: 'moveForward', label: '前进', category: 'movement' },
  { action: 'moveBackward', label: '后退', category: 'movement' },
  { action: 'moveLeft', label: '左移', category: 'movement' },
  { action: 'moveRight', label: '右移', category: 'movement' },
];

export const DEFAULT_BINDINGS: KeyBindings = {
  lightAttack: 'Mouse0',
  heavyAttack: 'Mouse2',
  parry: 'KeyF',
  block: 'KeyG',
  dodge: 'Space',
  sprint: 'ShiftLeft',
  lockOn: 'Tab',
  moveForward: 'KeyW',
  moveBackward: 'KeyS',
  moveLeft: 'KeyA',
  moveRight: 'KeyD',
};

/**
 * 永劫侧键预设：鼠标前侧键 (Mouse4) 振刀、后侧键 (Mouse3) 格挡
 */
export const NARAKA_SIDE_BINDINGS: KeyBindings = {
  ...DEFAULT_BINDINGS,
  parry: 'Mouse4',
  block: 'Mouse3',
};

export const DEFAULT_USER_SETTINGS: UserSettings = {
  bindings: { ...DEFAULT_BINDINGS },
  mouseSensitivity: 1.0,
};

const STORAGE_KEY = 'ink_blade_user_settings_v1';

export function mouseButtonToCode(button: number): string | null {
  if (button >= 0 && button <= 4) {
    return `Mouse${button}`;
  }
  return null;
}

export function isMouseCode(code: string): boolean {
  return code.startsWith('Mouse');
}

export function formatBindingLabel(code: string, compact = false): string {
  switch (code) {
    case 'Mouse0':
      return compact ? '左键' : '鼠标左键';
    case 'Mouse1':
      return compact ? '中键' : '鼠标中键';
    case 'Mouse2':
      return compact ? '右键' : '鼠标右键';
    case 'Mouse3':
      return compact ? '侧键1' : '鼠标侧键1 (后退)';
    case 'Mouse4':
      return compact ? '侧键2' : '鼠标侧键2 (前进)';
    case 'Space':
      return 'Space';
    case 'ShiftLeft':
    case 'ShiftRight':
      return 'Shift';
    case 'ControlLeft':
    case 'ControlRight':
      return 'Ctrl';
    case 'AltLeft':
    case 'AltRight':
      return 'Alt';
    case 'Tab':
      return 'Tab';
    case 'CapsLock':
      return 'Caps';
    case 'ArrowUp':
      return '↑';
    case 'ArrowDown':
      return '↓';
    case 'ArrowLeft':
      return '←';
    case 'ArrowRight':
      return '→';
    default:
      if (code.startsWith('Key') && code.length === 4) {
        return code.slice(3);
      }
      if (code.startsWith('Digit') && code.length === 6) {
        return code.slice(5);
      }
      return code;
  }
}

export function cloneUserSettings(settings: UserSettings): UserSettings {
  return {
    bindings: { ...settings.bindings },
    mouseSensitivity: settings.mouseSensitivity,
  };
}

/**
 * 更改某项动作键位；若该键已被另一动作占用，则自动与原键互换，避免双动作冲突卡死
 */
export function assignBindingWithSwap(
  current: KeyBindings,
  action: BindableAction,
  newCode: string
): KeyBindings {
  const next: KeyBindings = { ...current };
  const prevCode = current[action];
  if (prevCode === newCode) {
    return next;
  }

  for (const key of Object.keys(next) as BindableAction[]) {
    if (key !== action && next[key] === newCode) {
      next[key] = prevCode;
    }
  }
  next[action] = newCode;
  return next;
}

const SECONDARY_MAP: Partial<Record<BindableAction, string[]>> = Object.fromEntries(
  ACTION_METADATA.filter((m) => m.secondaryCodes && m.secondaryCodes.length > 0).map((m) => [
    m.action,
    m.secondaryCodes as string[],
  ])
);

/**
 * 解析按键/鼠标编码对应的战斗或移动动作：
 * 1. 主键位拥有最高优先级（用户自定义覆盖一切备用键）
 * 2. 若未被任何动作设为主键，则回退匹配备用键盘/中键
 */
export function resolveActionForCode(code: string, bindings: KeyBindings): BindableAction | null {
  for (const action of Object.keys(bindings) as BindableAction[]) {
    if (bindings[action] === code) {
      return action;
    }
  }
  for (const meta of ACTION_METADATA) {
    if (meta.secondaryCodes?.includes(code)) {
      return meta.action;
    }
  }
  return null;
}

/**
 * 判断某项按住型动作（移动 / 冲刺 / 蓄力 / 格挡）当前是否处于按下状态
 */
export function isActionHeld(
  action: BindableAction,
  codesDown: ReadonlySet<string>,
  bindings: KeyBindings
): boolean {
  if (codesDown.has(bindings[action])) {
    return true;
  }
  const secondaries = SECONDARY_MAP[action];
  if (!secondaries) return false;

  for (const sec of secondaries) {
    if (!codesDown.has(sec)) continue;
    let claimedByOtherPrimary = false;
    for (const other of Object.keys(bindings) as BindableAction[]) {
      if (other !== action && bindings[other] === sec) {
        claimedByOtherPrimary = true;
        break;
      }
    }
    if (!claimedByOtherPrimary) {
      return true;
    }
  }
  return false;
}

/**
 * 判断当前键位组合是否匹配给定预设
 */
export function bindingsMatchPreset(bindings: KeyBindings, preset: KeyBindings): boolean {
  for (const action of Object.keys(preset) as BindableAction[]) {
    if (bindings[action] !== preset[action]) {
      return false;
    }
  }
  return true;
}

export function loadUserSettings(): UserSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return cloneUserSettings(DEFAULT_USER_SETTINGS);
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneUserSettings(DEFAULT_USER_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    const mergedBindings: KeyBindings = { ...DEFAULT_BINDINGS };
    if (parsed.bindings && typeof parsed.bindings === 'object') {
      for (const action of Object.keys(DEFAULT_BINDINGS) as BindableAction[]) {
        const val = parsed.bindings[action];
        if (typeof val === 'string' && val.length > 0) {
          mergedBindings[action] = val;
        }
      }
    }
    const sens =
      typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)
        ? Math.max(0.3, Math.min(2.5, parsed.mouseSensitivity))
        : 1.0;

    return {
      bindings: mergedBindings,
      mouseSensitivity: sens,
    };
  } catch {
    return cloneUserSettings(DEFAULT_USER_SETTINGS);
  }
}

export function saveUserSettings(settings: UserSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 忽略无痕模式或存储配额限制
  }
}
