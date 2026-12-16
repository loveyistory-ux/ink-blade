/**
 * HudController — 第二阶段水墨战斗 HUD、对战计时器、比分、开场提示与结算界面控制器
 */

import type { CameraPose } from '../camera/CameraController';
import {
  ACTION_METADATA,
  DEFAULT_BINDINGS,
  DEFAULT_USER_SETTINGS,
  NARAKA_SIDE_BINDINGS,
  assignBindingWithSwap,
  bindingsMatchPreset,
  cloneUserSettings,
  formatBindingLabel,
  isMouseCode,
  mouseButtonToCode,
  type BindableAction,
  type KeyBindings,
  type UserSettings,
} from '../config/keybindings';
import { distanceXZ } from '../core/math';
import type { BotMode, CombatEvent, CombatPhase, FighterId, FighterState, WorldSnapshot } from '../core/types';
import { getDefaultWsUrl, type OnlineStateView } from '../net/OnlineClient';

export interface HudCallbacks {
  onRematchClick?: () => void;
  onBotModeSelect?: (mode: BotMode) => void;
  onOnlineCreateRoom?: (wsUrl: string, playerName: string) => void;
  onOnlineJoinRoom?: (wsUrl: string, playerName: string, roomCode: string) => void;
  onOnlineQuickMatch?: (wsUrl: string, playerName: string) => void;
  onOnlineLeaveRoom?: () => void;
  onSettingsChange?: (settings: UserSettings) => void;
  onSettingsModalToggle?: (open: boolean) => void;
}

const PHASE_LABELS: Record<CombatPhase, { text: string; tone: '' | 'is-blue' | 'is-red' | 'is-warn' }> = {
  neutral: { text: '对峙', tone: '' },
  lightAttack1: { text: '白攻·横斩', tone: '' },
  lightAttack2: { text: '白攻·反斩', tone: '' },
  lightAttack3: { text: '白攻·突刺', tone: '' },
  heavyCharge: { text: '蓝霸体蓄力', tone: 'is-blue' },
  heavyRelease: { text: '蓝霸体斩', tone: 'is-blue' },
  parryActive: { text: '红振刀', tone: 'is-red' },
  parryRecovery: { text: '振刀破绽', tone: 'is-warn' },
  parryCounterReady: { text: '振刀反击', tone: 'is-red' },
  block: { text: '普通格挡', tone: '' },
  dodge: { text: '闪避', tone: '' },
  hitstun: { text: '受击硬直', tone: 'is-warn' },
  parriedStun: { text: '被振硬直', tone: 'is-red' },
  guardBreakKnockback: { text: '破防击退', tone: 'is-warn' },
  guardBreakProtect: { text: '破防保护', tone: 'is-warn' },
  defeated: { text: '败北', tone: 'is-warn' },
};

export class HudController {
  private readonly callbacks: HudCallbacks;

  private readonly playerNameEl = document.getElementById('name-player');
  private readonly playerHpBar = document.getElementById('bar-player-hp');
  private readonly playerHpLag = document.getElementById('lag-player-hp');
  private readonly playerHpVal = document.getElementById('val-player-hp');
  private readonly playerStaminaBar = document.getElementById('bar-player-stamina');
  private readonly playerStaminaVal = document.getElementById('val-player-stamina');
  private readonly playerPostureBar = document.getElementById('bar-player-posture');
  private readonly playerPostureVal = document.getElementById('val-player-posture');
  private readonly playerPhaseTag = document.getElementById('player-phase-tag');
  private readonly playerPips = document.getElementById('player-pips');

  private readonly oppNameEl = document.getElementById('name-opponent');
  private readonly oppHpBar = document.getElementById('bar-opponent-hp');
  private readonly oppHpLag = document.getElementById('lag-opponent-hp');
  private readonly oppHpVal = document.getElementById('val-opponent-hp');
  private readonly oppStaminaBar = document.getElementById('bar-opponent-stamina');
  private readonly oppStaminaVal = document.getElementById('val-opponent-stamina');
  private readonly oppPostureBar = document.getElementById('bar-opponent-posture');
  private readonly oppPostureVal = document.getElementById('val-opponent-posture');
  private readonly oppPhaseTag = document.getElementById('opponent-phase-tag');
  private readonly oppPips = document.getElementById('opponent-pips');

  private readonly matchRoundEl = document.getElementById('match-round');
  private readonly matchTimerEl = document.getElementById('match-timer');
  private readonly scorePlayerEl = document.getElementById('score-player');
  private readonly scoreOppEl = document.getElementById('score-opponent');

  private readonly roundBannerEl = document.getElementById('round-banner');
  private readonly roundBannerTitle = document.getElementById('round-banner-title');
  private readonly roundBannerSub = document.getElementById('round-banner-sub');

  private readonly calloutEl = document.getElementById('combat-callout');
  private readonly matchOverlayEl = document.getElementById('match-overlay');
  private readonly overlayTitleEl = document.getElementById('overlay-title');
  private readonly overlaySubEl = document.getElementById('overlay-sub');
  private readonly rematchBtn = document.getElementById('btn-rematch');
  private readonly botModeBar = document.getElementById('bot-mode-bar');
  private readonly onlineRoomStrip = document.getElementById('online-room-strip');
  private readonly onlineRoomBadge = document.getElementById('online-room-badge');
  private readonly onlineRttBadge = document.getElementById('online-rtt-badge');
  private readonly disconnectBanner = document.getElementById('disconnect-banner');

  private readonly pvpModal = document.getElementById('pvp-modal');
  private readonly pvpForm = document.getElementById('pvp-form');
  private readonly pvpWaiting = document.getElementById('pvp-waiting');
  private readonly pvpRoomCodeDisplay = document.getElementById('pvp-room-code-display');
  private readonly pvpSeatList = document.getElementById('pvp-seat-list');
  private readonly pvpStatusMsg = document.getElementById('pvp-status-msg');
  private readonly pvpErrorMsg = document.getElementById('pvp-error-msg');
  private readonly inputPlayerName = document.getElementById('input-player-name') as HTMLInputElement | null;
  private readonly inputWsUrl = document.getElementById('input-ws-url') as HTMLInputElement | null;
  private readonly inputRoomCode = document.getElementById('input-room-code') as HTMLInputElement | null;

  private readonly settingsModal = document.getElementById('settings-modal');
  private readonly settingsCombatList = document.getElementById('settings-combat-list');
  private readonly settingsMovementList = document.getElementById('settings-movement-list');
  private readonly btnPresetDefault = document.getElementById('btn-preset-default');
  private readonly btnPresetNaraka = document.getElementById('btn-preset-naraka');
  private readonly inputMouseSens = document.getElementById('input-mouse-sens') as HTMLInputElement | null;
  private readonly valMouseSens = document.getElementById('val-mouse-sens');
  private readonly settingsFeedback = document.getElementById('settings-feedback');

  private readonly kbdMove = document.getElementById('kbd-move');
  private readonly kbdSprint = document.getElementById('kbd-sprint');
  private readonly kbdDodge = document.getElementById('kbd-dodge');
  private readonly kbdLight = document.getElementById('kbd-light');
  private readonly kbdHeavy = document.getElementById('kbd-heavy');
  private readonly kbdParry = document.getElementById('kbd-parry');
  private readonly kbdBlock = document.getElementById('kbd-block');
  private readonly kbdLock = document.getElementById('kbd-lock');

  private currentSettings: UserSettings = cloneUserSettings(DEFAULT_USER_SETTINGS);
  private settingsOpen = false;
  private listeningAction: BindableAction | null = null;
  private suppressMouseFollowupUntilMs = 0;

  private readonly pillCamera = document.getElementById('pill-camera');
  private readonly pillPointer = document.getElementById('pill-pointer');
  private readonly pillAudio = document.getElementById('pill-audio');
  private readonly impactVignette = document.getElementById('impact-vignette');
  private readonly pointerBanner = document.getElementById('pointer-banner');
  private readonly telemetryPanel = document.getElementById('telemetry-panel');
  private readonly metricFps = document.getElementById('metric-fps');
  private readonly metricDist = document.getElementById('metric-dist');
  private readonly metricLastEvent = document.getElementById('metric-last-event');

  private telemetryVisible = true;
  private fpsSamples = 0;
  private fpsElapsed = 0;
  private displayedFps = 60;
  private calloutTimer = 0;
  private vignetteTimer = 0;

  constructor(callbacks: HudCallbacks = {}) {
    this.callbacks = callbacks;

    this.rematchBtn?.addEventListener('click', () => {
      this.callbacks.onRematchClick?.();
    });

    this.botModeBar?.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('.mode-btn');
      const mode = btn?.dataset.mode as BotMode | undefined;
      if (mode) {
        this.callbacks.onBotModeSelect?.(mode);
      }
    });

    // 联机 1V1 面板按钮绑定
    if (this.inputWsUrl && !this.inputWsUrl.value) {
      this.inputWsUrl.value = getDefaultWsUrl();
    }
    if (this.inputPlayerName && !this.inputPlayerName.value) {
      this.inputPlayerName.value = `侠客_${Math.floor(1000 + Math.random() * 9000)}`;
    }

    document.getElementById('btn-open-pvp')?.addEventListener('click', () => {
      this.openPvpModal();
    });
    document.getElementById('btn-close-pvp')?.addEventListener('click', () => {
      this.closePvpModal();
    });
    document.getElementById('btn-create-room')?.addEventListener('click', () => {
      this.callbacks.onOnlineCreateRoom?.(this.getWsUrlValue(), this.getPlayerNameValue());
    });
    document.getElementById('btn-join-room')?.addEventListener('click', () => {
      this.callbacks.onOnlineJoinRoom?.(
        this.getWsUrlValue(),
        this.getPlayerNameValue(),
        this.inputRoomCode?.value ?? ''
      );
    });
    document.getElementById('btn-quick-match')?.addEventListener('click', () => {
      this.callbacks.onOnlineQuickMatch?.(this.getWsUrlValue(), this.getPlayerNameValue());
    });
    document.getElementById('btn-leave-pvp')?.addEventListener('click', () => {
      this.callbacks.onOnlineLeaveRoom?.();
    });
    document.getElementById('btn-leave-waiting')?.addEventListener('click', () => {
      this.callbacks.onOnlineLeaveRoom?.();
    });

    // 设置与自定义键位弹窗事件绑定
    document.getElementById('btn-open-settings')?.addEventListener('click', () => {
      this.openSettingsModal();
    });
    document.getElementById('btn-open-settings-online')?.addEventListener('click', () => {
      this.openSettingsModal();
    });
    document.getElementById('btn-close-settings')?.addEventListener('click', () => {
      this.closeSettingsModal();
    });
    document.getElementById('btn-save-close-settings')?.addEventListener('click', () => {
      this.closeSettingsModal();
    });
    this.settingsModal?.addEventListener('click', (event) => {
      if (event.target === this.settingsModal && !this.listeningAction) {
        this.closeSettingsModal();
      }
    });

    this.btnPresetDefault?.addEventListener('click', () => {
      this.applyBindingsPreset(DEFAULT_BINDINGS, '已切换为「默认键位」：F 振刀 / 按住 G 格挡');
    });
    this.btnPresetNaraka?.addEventListener('click', () => {
      this.applyBindingsPreset(
        NARAKA_SIDE_BINDINGS,
        '已切换为「永劫侧键方案」：鼠标侧键2 (前进) 振刀 / 按住鼠标侧键1 (后退) 格挡'
      );
    });
    document.getElementById('btn-reset-settings')?.addEventListener('click', () => {
      this.cancelListening();
      this.currentSettings = cloneUserSettings(DEFAULT_USER_SETTINGS);
      this.renderSettingsModal();
      this.applySettingsToHud(this.currentSettings);
      this.setSettingsFeedback('已恢复所有默认键位与 1.00x 鼠标灵敏度。');
      this.callbacks.onSettingsChange?.(cloneUserSettings(this.currentSettings));
    });

    this.inputMouseSens?.addEventListener('input', () => {
      const val = Number.parseFloat(this.inputMouseSens?.value ?? '1');
      if (!Number.isFinite(val)) return;
      this.currentSettings.mouseSensitivity = Math.max(0.3, Math.min(2.5, val));
      if (this.valMouseSens) {
        this.valMouseSens.textContent = `${this.currentSettings.mouseSensitivity.toFixed(2)}x`;
      }
      this.callbacks.onSettingsChange?.(cloneUserSettings(this.currentSettings));
    });

    this.settingsModal?.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('.binding-btn');
      const action = btn?.dataset.action as BindableAction | undefined;
      if (!action) return;
      event.stopPropagation();
      if (this.listeningAction === action) {
        this.cancelListening();
        this.setSettingsFeedback('已取消键位录入。');
        return;
      }
      this.startListening(action);
    });
  }

  private readonly handleCaptureKeyDown = (event: KeyboardEvent): void => {
    if (!this.settingsOpen) return;
    if (!this.listeningAction) {
      if (event.code === 'Escape') {
        event.preventDefault();
        this.closeSettingsModal();
      }
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (event.code === 'Escape') {
      this.cancelListening();
      this.setSettingsFeedback('已取消键位录入。');
      return;
    }

    this.commitCapturedBinding(this.listeningAction, event.code);
  };

  private readonly handleCaptureMouseDown = (event: MouseEvent): void => {
    if (!this.settingsOpen || !this.listeningAction) return;

    const code = mouseButtonToCode(event.button);
    if (!code) return;

    event.preventDefault();
    event.stopPropagation();

    this.suppressMouseFollowupUntilMs = performance.now() + 350;
    this.commitCapturedBinding(this.listeningAction, code);
  };

  private readonly handleCaptureSuppress = (event: MouseEvent): void => {
    if (!this.settingsOpen) return;
    if (!this.listeningAction && performance.now() >= this.suppressMouseFollowupUntilMs) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private readonly handleCaptureClick = (event: MouseEvent): void => {
    if (!this.settingsOpen) return;
    if (performance.now() < this.suppressMouseFollowupUntilMs) {
      event.preventDefault();
      event.stopPropagation();
      this.suppressMouseFollowupUntilMs = 0;
    }
  };

  private startListening(action: BindableAction): void {
    this.listeningAction = action;
    this.renderSettingsModal();
    const meta = ACTION_METADATA.find((m) => m.action === action);
    this.setSettingsFeedback(
      `正在录入「${meta?.label ?? action}」：请按下任意键盘按键或鼠标按键/侧键（按 ESC 取消）…`
    );
  }

  private cancelListening(): void {
    if (this.listeningAction === null) return;
    this.listeningAction = null;
    this.renderSettingsModal();
  }

  private commitCapturedBinding(action: BindableAction, code: string): void {
    const prevBindings = this.currentSettings.bindings;
    const swappedWith = (Object.keys(prevBindings) as BindableAction[]).find(
      (k) => k !== action && prevBindings[k] === code
    );

    const nextBindings = assignBindingWithSwap(prevBindings, action, code);
    this.currentSettings = {
      ...this.currentSettings,
      bindings: nextBindings,
    };
    this.listeningAction = null;
    this.renderSettingsModal();
    this.applySettingsToHud(this.currentSettings);

    const actionLabel = ACTION_METADATA.find((m) => m.action === action)?.label ?? action;
    const keyLabel = formatBindingLabel(code);
    if (isMouseCode(code)) {
      this.suppressMouseFollowupUntilMs = performance.now() + 350;
    }
    if (swappedWith) {
      const otherLabel = ACTION_METADATA.find((m) => m.action === swappedWith)?.label ?? swappedWith;
      this.setSettingsFeedback(`已将「${actionLabel}」设为 ${keyLabel}，并与「${otherLabel}」自动互换。`);
    } else {
      this.setSettingsFeedback(`已将「${actionLabel}」设为 ${keyLabel}（自动保存）。`);
    }

    this.callbacks.onSettingsChange?.(cloneUserSettings(this.currentSettings));
  }

  private applyBindingsPreset(preset: KeyBindings, message: string): void {
    this.cancelListening();
    this.currentSettings = {
      ...this.currentSettings,
      bindings: { ...preset },
    };
    this.renderSettingsModal();
    this.applySettingsToHud(this.currentSettings);
    this.setSettingsFeedback(message);
    this.callbacks.onSettingsChange?.(cloneUserSettings(this.currentSettings));
  }

  private setSettingsFeedback(text: string): void {
    if (this.settingsFeedback) {
      this.settingsFeedback.textContent = text;
    }
  }

  setSettings(settings: UserSettings): void {
    this.currentSettings = cloneUserSettings(settings);
    this.applySettingsToHud(this.currentSettings);
    if (this.settingsOpen) {
      this.renderSettingsModal();
    }
  }

  openSettingsModal(): void {
    if (this.settingsOpen) return;
    this.closePvpModal();
    this.settingsOpen = true;
    this.listeningAction = null;
    this.renderSettingsModal();
    this.settingsModal?.classList.remove('is-hidden');

    window.addEventListener('keydown', this.handleCaptureKeyDown, { capture: true });
    window.addEventListener('mousedown', this.handleCaptureMouseDown, { capture: true });
    window.addEventListener('mouseup', this.handleCaptureSuppress, { capture: true });
    window.addEventListener('auxclick', this.handleCaptureSuppress, { capture: true });
    window.addEventListener('contextmenu', this.handleCaptureSuppress, { capture: true });
    window.addEventListener('click', this.handleCaptureClick, { capture: true });

    this.callbacks.onSettingsModalToggle?.(true);
  }

  closeSettingsModal(): void {
    if (!this.settingsOpen) return;
    this.settingsOpen = false;
    this.listeningAction = null;
    this.suppressMouseFollowupUntilMs = 0;
    this.settingsModal?.classList.add('is-hidden');

    window.removeEventListener('keydown', this.handleCaptureKeyDown, { capture: true });
    window.removeEventListener('mousedown', this.handleCaptureMouseDown, { capture: true });
    window.removeEventListener('mouseup', this.handleCaptureSuppress, { capture: true });
    window.removeEventListener('auxclick', this.handleCaptureSuppress, { capture: true });
    window.removeEventListener('contextmenu', this.handleCaptureSuppress, { capture: true });
    window.removeEventListener('click', this.handleCaptureClick, { capture: true });

    this.callbacks.onSettingsModalToggle?.(false);
  }

  isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  private renderSettingsModal(): void {
    const { bindings, mouseSensitivity } = this.currentSettings;

    this.btnPresetDefault?.classList.toggle('is-active', bindingsMatchPreset(bindings, DEFAULT_BINDINGS));
    this.btnPresetNaraka?.classList.toggle('is-active', bindingsMatchPreset(bindings, NARAKA_SIDE_BINDINGS));

    if (this.inputMouseSens) {
      this.inputMouseSens.value = mouseSensitivity.toFixed(2);
    }
    if (this.valMouseSens) {
      this.valMouseSens.textContent = `${mouseSensitivity.toFixed(2)}x`;
    }

    const renderGroup = (container: HTMLElement | null, category: 'combat' | 'movement') => {
      if (!container) return;
      const items = ACTION_METADATA.filter((m) => m.category === category);
      container.innerHTML = items
        .map((meta) => {
          const isListening = this.listeningAction === meta.action;
          const labelText = isListening
            ? '请按键 / 侧键…'
            : formatBindingLabel(bindings[meta.action]);
          const fallbackHint =
            meta.secondaryCodes && meta.secondaryCodes.length > 0
              ? `<span class="binding-sub">备用：${meta.secondaryCodes
                  .map((c) => formatBindingLabel(c, true))
                  .join(' / ')}</span>`
              : '';
          return `<div class="binding-row">
            <div class="binding-label"><span>${meta.label}</span>${fallbackHint}</div>
            <button type="button" class="binding-btn${isListening ? ' is-listening' : ''}" data-action="${meta.action}">${labelText}</button>
          </div>`;
        })
        .join('');
    };

    renderGroup(this.settingsCombatList, 'combat');
    renderGroup(this.settingsMovementList, 'movement');
  }

  applySettingsToHud(settings: UserSettings): void {
    const b = settings.bindings;
    const usedPrimaries = new Set(Object.values(b));

    if (this.kbdMove) {
      const moveCodes = [b.moveForward, b.moveLeft, b.moveBackward, b.moveRight];
      if (
        moveCodes[0] === 'KeyW' &&
        moveCodes[1] === 'KeyA' &&
        moveCodes[2] === 'KeyS' &&
        moveCodes[3] === 'KeyD'
      ) {
        this.kbdMove.textContent = 'WASD';
      } else {
        this.kbdMove.textContent = moveCodes.map((c) => formatBindingLabel(c, true)).join('/');
      }
    }
    if (this.kbdSprint) {
      this.kbdSprint.textContent = formatBindingLabel(b.sprint, true);
    }
    if (this.kbdDodge) {
      this.kbdDodge.textContent = formatBindingLabel(b.dodge, true);
    }
    if (this.kbdLight) {
      const primary = formatBindingLabel(b.lightAttack, true);
      const showFallback = b.lightAttack !== 'KeyJ' && !usedPrimaries.has('KeyJ');
      this.kbdLight.textContent = showFallback ? `${primary} / J` : primary;
    }
    if (this.kbdHeavy) {
      const primary = formatBindingLabel(b.heavyAttack, true);
      const showFallback = b.heavyAttack !== 'KeyK' && !usedPrimaries.has('KeyK');
      this.kbdHeavy.textContent = showFallback ? `按住${primary} / K` : `按住 ${primary}`;
    }
    if (this.kbdParry) {
      this.kbdParry.textContent = formatBindingLabel(b.parry, true);
    }
    if (this.kbdBlock) {
      this.kbdBlock.textContent = `按住 ${formatBindingLabel(b.block, true)}`;
    }
    if (this.kbdLock) {
      const primary = formatBindingLabel(b.lockOn, true);
      const showFallback = b.lockOn !== 'KeyQ' && !usedPrimaries.has('KeyQ');
      this.kbdLock.textContent = showFallback ? `${primary} / Q` : primary;
    }
    if (this.pointerBanner) {
      const lightLabel = formatBindingLabel(b.lightAttack, true);
      const heavyLabel = formatBindingLabel(b.heavyAttack, true);
      const parryLabel = formatBindingLabel(b.parry, true);
      const blockLabel = formatBindingLabel(b.block, true);
      this.pointerBanner.textContent = `点击擂台锁定鼠标视角（${lightLabel}白攻 / 按住${heavyLabel}蓝霸体 / ${parryLabel}振刀 / 按住${blockLabel}格挡）`;
    }
  }

  private getWsUrlValue(): string {
    return this.inputWsUrl?.value.trim() || getDefaultWsUrl();
  }

  private getPlayerNameValue(): string {
    return this.inputPlayerName?.value.trim() || '无名侠客';
  }

  openPvpModal(): void {
    this.pvpModal?.classList.remove('is-hidden');
  }

  closePvpModal(): void {
    this.pvpModal?.classList.add('is-hidden');
  }

  syncOnlineState(view: OnlineStateView): void {
    const inRoom = view.roomCode !== null;
    const playing =
      inRoom &&
      (view.roomStatus === 'playing' ||
        view.roomStatus === 'finished' ||
        view.roomStatus === 'pausedDisconnect');

    this.botModeBar?.classList.toggle('is-hidden', inRoom);
    this.onlineRoomStrip?.classList.toggle('is-hidden', !inRoom);

    if (this.onlineRoomBadge && view.roomCode) {
      const seatLabel = view.seat === 'player' ? '墨客' : '霜刃';
      this.onlineRoomBadge.textContent = `房号 ${view.roomCode} (${seatLabel})`;
    }
    if (this.onlineRttBadge) {
      this.onlineRttBadge.textContent = `延迟 ${view.rttMs} ms`;
    }

    // 等待房客界面 vs 表单切换；双方到齐开战后自动收起联机弹窗
    if (playing) {
      this.closePvpModal();
    } else if (inRoom && view.roomStatus === 'waiting') {
      this.pvpForm?.classList.add('is-hidden');
      this.pvpWaiting?.classList.remove('is-hidden');
      if (this.pvpRoomCodeDisplay) {
        this.pvpRoomCodeDisplay.textContent = view.roomCode ?? '----';
      }
      if (this.pvpSeatList) {
        this.pvpSeatList.innerHTML = view.players
          .map(
            (p) =>
              `<div class="pvp-seat-row"><span>${p.seat === 'player' ? '墨客 (1P)' : '霜刃 (2P)'} · ${p.name}</span><span>${p.connected ? '已就位' : '离线'}</span></div>`
          )
          .join('');
      }
    } else {
      this.pvpForm?.classList.remove('is-hidden');
      this.pvpWaiting?.classList.add('is-hidden');
    }

    // 断线暂停倒计时横幅
    const showDisconnect = view.roomStatus === 'pausedDisconnect' || view.connectionState === 'reconnecting';
    this.disconnectBanner?.classList.toggle('is-hidden', !showDisconnect);
    if (showDisconnect && this.disconnectBanner) {
      this.disconnectBanner.textContent = view.notice || '网络中断，等待重连…';
    }

    if (this.pvpStatusMsg && view.notice) {
      this.pvpStatusMsg.textContent = view.notice;
    }
    if (this.pvpErrorMsg) {
      this.pvpErrorMsg.classList.toggle('is-hidden', !view.errorMessage);
      this.pvpErrorMsg.textContent = view.errorMessage;
    }
  }

  toggleTelemetry(): void {
    this.telemetryVisible = !this.telemetryVisible;
    this.telemetryPanel?.classList.toggle('is-hidden', !this.telemetryVisible);
  }

  setPointerLocked(locked: boolean): void {
    if (this.pillPointer) {
      this.pillPointer.textContent = locked ? '鼠标：已锁定 (ESC 退出)' : '鼠标：拖拽 / 点击锁定';
    }
    this.pointerBanner?.classList.toggle('is-hidden', locked);
  }

  setLockOn(lockedOn: boolean): void {
    if (this.pillCamera) {
      this.pillCamera.textContent = lockedOn ? '视角：锁定对手' : '视角：自由环绕';
      this.pillCamera.classList.toggle('is-locked', lockedOn);
    }
  }

  setBotMode(mode: BotMode): void {
    if (!this.botModeBar) return;
    const buttons = this.botModeBar.querySelectorAll<HTMLButtonElement>('.mode-btn');
    buttons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === mode);
    });
  }

  setAudioMuted(muted: boolean): void {
    if (this.pillAudio) {
      this.pillAudio.textContent = muted ? '音效：关 (M)' : '音效：开 (M)';
    }
  }

  private flashVignette(cls: 'flash-parry' | 'flash-break' | 'flash-blue', durationSec: number): void {
    if (!this.impactVignette) return;
    this.impactVignette.className = `impact-vignette ${cls}`;
    this.vignetteTimer = durationSec;
  }

  resetCallout(): void {
    this.calloutTimer = 0;
    this.calloutEl?.classList.add('is-hidden');
    if (this.metricLastEvent) {
      this.metricLastEvent.textContent = '等待交锋';
    }
  }

  handleCombatEvents(events: CombatEvent[]): void {
    for (const ev of events) {
      const actorName = ev.actorId === 'player' ? '墨客' : '霜刃';
      if (ev.type === 'parrySuccess') {
        this.showCallout(`${actorName} 振刀成功！`, 'tone-red', 1.25);
        this.flashVignette('flash-parry', 0.24);
        this.setLastEvent('红振刀反制蓝霸体');
      } else if (ev.type === 'guardBreak') {
        this.showCallout(`${actorName} 架势破防！`, 'tone-warn', 1.25);
        this.flashVignette('flash-break', 0.28);
        this.setLastEvent(`${actorName} 触发破防`);
      } else if (ev.type === 'blueBreakBlock') {
        this.showCallout('蓝霸体破格挡！', 'tone-blue', 1.0);
        this.flashVignette('flash-blue', 0.2);
        this.setLastEvent(`蓝攻破防 (${ev.damage ?? 0}伤/${ev.postureDamage ?? 0}架)`);
      } else if (ev.type === 'chargeReady') {
        this.setLastEvent(`${actorName} 蓝霸体蓄力就绪`);
      } else if (ev.type === 'whiteInterruptParry') {
        this.showCallout('白攻打断振刀！', 'tone-red', 1.0);
        this.setLastEvent(`白攻断振刀 (-${ev.damage ?? 0})`);
      } else if (ev.type === 'whiteTradeHyperArmor') {
        this.showCallout('蓝霸体压制！', 'tone-blue', 0.85);
        this.setLastEvent('蓝霸体硬顶白攻');
      } else if (ev.type === 'whiteBlocked') {
        this.setLastEvent(`格挡减伤 (-${ev.damage ?? 0}血 / -${ev.postureDamage ?? 0}架)`);
      } else if (ev.type === 'blueHit') {
        this.setLastEvent(`蓝霸体命中 (-${ev.damage ?? 0})`);
      } else if (ev.type === 'whiteHit') {
        this.setLastEvent(`白攻命中 (-${ev.damage ?? 0})`);
      } else if (ev.type === 'parryFail') {
        this.setLastEvent(`${actorName} 振刀落空 (-20体)`);
      } else if (ev.type === 'chargeCancel') {
        this.setLastEvent(`${actorName} 蓄力取消`);
      }
    }
  }

  private setLastEvent(text: string): void {
    if (this.metricLastEvent) {
      this.metricLastEvent.textContent = text;
    }
  }

  private showCallout(text: string, tone: 'tone-red' | 'tone-blue' | 'tone-warn', durationSec: number): void {
    if (!this.calloutEl) return;
    this.calloutEl.textContent = text;
    this.calloutEl.className = `combat-callout ${tone}`;
    this.calloutTimer = durationSec;
  }

  update(
    snapshot: WorldSnapshot,
    _cameraPose: CameraPose,
    frameDt: number,
    localSeat: FighterId = 'player',
    isOnline = false
  ): void {
    this.fpsSamples += 1;
    this.fpsElapsed += frameDt;
    if (this.fpsElapsed >= 0.25) {
      this.displayedFps = Math.round(this.fpsSamples / this.fpsElapsed);
      this.fpsSamples = 0;
      this.fpsElapsed = 0;
    }

    if (this.calloutTimer > 0) {
      this.calloutTimer = Math.max(0, this.calloutTimer - frameDt);
      if (this.calloutTimer <= 0) {
        this.calloutEl?.classList.add('is-hidden');
      }
    }
    if (this.vignetteTimer > 0) {
      this.vignetteTimer = Math.max(0, this.vignetteTimer - frameDt);
      if (this.vignetteTimer <= 0 && this.impactVignette) {
        this.impactVignette.className = 'impact-vignette';
      }
    }

    const { player, opponent } = snapshot.fighters;
    const match = snapshot.match;

    if (this.playerNameEl) {
      this.playerNameEl.textContent = isOnline
        ? `${player.displayName}${localSeat === 'player' ? ' (我)' : ''}`
        : player.displayName;
    }
    if (this.oppNameEl) {
      this.oppNameEl.textContent = isOnline
        ? `${opponent.displayName}${localSeat === 'opponent' ? ' (我)' : ''}`
        : opponent.displayName;
    }

    this.updateFighterBars(
      player,
      this.playerHpBar,
      this.playerHpLag,
      this.playerHpVal,
      this.playerStaminaBar,
      this.playerStaminaVal,
      this.playerPostureBar,
      this.playerPostureVal,
      this.playerPhaseTag
    );

    this.updateFighterBars(
      opponent,
      this.oppHpBar,
      this.oppHpLag,
      this.oppHpVal,
      this.oppStaminaBar,
      this.oppStaminaVal,
      this.oppPostureBar,
      this.oppPostureVal,
      this.oppPhaseTag
    );

    // 赛程与比分
    if (this.matchRoundEl) {
      const cn = ['零', '一', '二', '三', '四', '五'][match.roundNumber] ?? String(match.roundNumber);
      this.matchRoundEl.textContent = `第${cn}回合`;
    }
    if (this.matchTimerEl) {
      this.matchTimerEl.textContent = String(Math.ceil(match.roundTimer)).padStart(2, '0');
    }
    if (this.scorePlayerEl) this.scorePlayerEl.textContent = String(match.scores.player);
    if (this.scoreOppEl) this.scoreOppEl.textContent = String(match.scores.opponent);

    this.updateRoundPips(this.playerPips, match.scores.player);
    this.updateRoundPips(this.oppPips, match.scores.opponent);

    // 开局/回合结算提示横幅
    const showBanner =
      (match.phase === 'intro' || match.phase === 'roundOver') && match.bannerText.length > 0;
    this.roundBannerEl?.classList.toggle('is-hidden', !showBanner);
    if (showBanner) {
      if (this.roundBannerTitle) this.roundBannerTitle.textContent = match.bannerText;
      if (this.roundBannerSub) this.roundBannerSub.textContent = match.bannerSubText;
    }

    // 整场胜负结算弹窗
    const isMatchOver = match.phase === 'matchOver';
    this.matchOverlayEl?.classList.toggle('is-hidden', !isMatchOver);
    if (isMatchOver) {
      if (this.overlayTitleEl) this.overlayTitleEl.textContent = match.bannerText;
      if (this.overlaySubEl) this.overlaySubEl.textContent = match.bannerSubText;
    }

    // 遥测数据
    if (this.telemetryVisible) {
      if (this.metricFps) this.metricFps.textContent = `${this.displayedFps} FPS`;
      if (this.metricDist) {
        this.metricDist.textContent = `${distanceXZ(player.position, opponent.position).toFixed(2)} m`;
      }
    }
  }

  private updateFighterBars(
    fighter: FighterState,
    hpBar: HTMLElement | null,
    hpLag: HTMLElement | null,
    hpVal: HTMLElement | null,
    staminaBar: HTMLElement | null,
    staminaVal: HTMLElement | null,
    postureBar: HTMLElement | null,
    postureVal: HTMLElement | null,
    phaseTag: HTMLElement | null
  ): void {
    const hpPct = (fighter.health / fighter.maxHealth) * 100;
    const staminaPct = (fighter.stamina / fighter.maxStamina) * 100;
    const posturePct = (fighter.posture / fighter.maxPosture) * 100;

    if (hpBar) hpBar.style.width = `${hpPct.toFixed(1)}%`;
    if (hpLag) hpLag.style.width = `${hpPct.toFixed(1)}%`;
    if (hpVal) hpVal.textContent = String(Math.ceil(fighter.health));

    if (staminaBar) staminaBar.style.width = `${staminaPct.toFixed(1)}%`;
    if (staminaVal) staminaVal.textContent = String(Math.round(fighter.stamina));

    if (postureBar) {
      postureBar.style.width = `${posturePct.toFixed(1)}%`;
      postureBar.classList.toggle('is-low', posturePct <= 30);
    }
    if (postureVal) postureVal.textContent = String(Math.round(fighter.posture));

    if (phaseTag) {
      const info = PHASE_LABELS[fighter.combatPhase];
      phaseTag.textContent = info.text;
      phaseTag.className = info.tone ? `phase-tag ${info.tone}` : 'phase-tag';
    }
  }

  private updateRoundPips(container: HTMLElement | null, wins: number): void {
    if (!container) return;
    const pips = container.querySelectorAll('.pip');
    pips.forEach((pip, idx) => {
      pip.classList.toggle('is-won', idx < wins);
    });
  }

  getDisplayedFps(): number {
    return this.displayedFps;
  }
}
