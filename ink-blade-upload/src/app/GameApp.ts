/**
 * GameApp — 客户端主循环编排器（支持本地人机模式 + 在线 1V1 服务器权威 PvP 模式）
 */

import { CameraController, type CameraPose } from '../camera/CameraController';
import { GAME_CONFIG } from '../config/gameConfig';
import {
  cloneUserSettings,
  loadUserSettings,
  saveUserSettings,
  type UserSettings,
} from '../config/keybindings';
import { FixedTimestepLoop } from '../core/fixedLoop';
import { lerp } from '../core/math';
import type {
  BotMode,
  CombatEvent,
  FighterId,
  FighterInputCommand,
  WorldSnapshot,
} from '../core/types';
import { InputManager } from '../input/InputManager';
import { OnlineClient, type OnlineStateView } from '../net/OnlineClient';
import { AudioController } from '../render/AudioController';
import { WorldRenderer } from '../render/WorldRenderer';
import { WorldSimulation } from '../simulation/WorldSimulation';
import { HudController } from '../ui/HudController';

export interface InkBladeDebugHandle {
  getState: () => {
    mode: 'local' | 'online';
    localSeat: FighterId;
    snapshot: WorldSnapshot;
    camera: CameraPose;
    fps: number;
    lockedOn: boolean;
    pointerLocked: boolean;
    online: OnlineStateView;
  };
  setLockOn: (enabled: boolean) => void;
  setBotMode: (mode: BotMode) => void;
  injectMouseDelta: (dx: number, dy: number) => void;
  getSettings: () => UserSettings;
  reset: () => void;
}

declare global {
  interface Window {
    __INK_BLADE__?: InkBladeDebugHandle;
  }
}

export class GameApp {
  private readonly container: HTMLElement;
  private readonly simulation: WorldSimulation;
  private readonly fixedLoop: FixedTimestepLoop;
  private readonly onlineSendLoop: FixedTimestepLoop;
  private readonly cameraController: CameraController;
  private readonly renderer: WorldRenderer;
  private readonly audio: AudioController;
  private readonly input: InputManager;
  private readonly hud: HudController;
  private readonly onlineClient: OnlineClient;

  private rafId: number | null = null;
  private lastTimestampMs = 0;
  private inputSequence = 0;
  private hitstopRemaining = 0;

  // 高刷显示器（>60Hz）与打击停顿期间锁存一次性脉冲按键，确保 0 吞键
  private latchedLightAttack = false;
  private latchedParry = false;
  private latchedDodge = false;

  private lastOnlineSnapshot: WorldSnapshot | null = null;
  private lastRenderedServerTick = 0;
  private userSettings: UserSettings;

  constructor(container: HTMLElement) {
    this.container = container;
    this.userSettings = loadUserSettings();
    this.simulation = new WorldSimulation({ botMode: 'duel' });
    this.fixedLoop = new FixedTimestepLoop();
    this.onlineSendLoop = new FixedTimestepLoop();

    const initialPlayer = this.simulation.getSnapshot().fighters.player;
    this.cameraController = new CameraController(initialPlayer.position);
    this.cameraController.setSensitivityScale(this.userSettings.mouseSensitivity);
    this.renderer = new WorldRenderer(container);
    this.audio = new AudioController();

    this.onlineClient = new OnlineClient({
      onStateChange: (view) => this.hud.syncOnlineState(view),
      onRoomJoined: (_roomCode, seat) => {
        this.resetCameraForSeat(seat);
        this.input.setLockedOn(true);
        this.hud.setLockOn(true);
        this.hud.resetCallout();
        this.lastOnlineSnapshot = null;
        this.lastRenderedServerTick = 0;
        this.hitstopRemaining = 0;
      },
      onLeftRoom: () => {
        this.lastOnlineSnapshot = null;
        this.lastRenderedServerTick = 0;
        this.resetMatch();
      },
    });

    this.hud = new HudController({
      onRematchClick: () => this.handleRematchOrReset(),
      onBotModeSelect: (mode) => this.setBotMode(mode),
      onOnlineCreateRoom: (url, name) => this.onlineClient.createRoom(url, name),
      onOnlineJoinRoom: (url, name, code) => this.onlineClient.joinRoom(url, name, code),
      onOnlineQuickMatch: (url, name) => this.onlineClient.quickMatch(url, name),
      onOnlineLeaveRoom: () => this.onlineClient.leaveRoom(),
      onSettingsChange: (next) => this.applyUserSettings(next),
      onSettingsModalToggle: (open) => {
        this.input.setInputSuspended(open);
        if (open) {
          this.input.releasePointerLock();
        }
      },
    });

    this.input = new InputManager(
      this.renderer.getDomElement(),
      {
        onLockToggle: (lockedOn) => this.hud.setLockOn(lockedOn),
        onPointerLockChange: (pointerLocked) => this.hud.setPointerLocked(pointerLocked),
        onResetRequested: () => {
          if (!this.onlineClient.isInActiveRoom()) {
            this.resetMatch();
          }
        },
        onDebugToggleRequested: () => this.hud.toggleTelemetry(),
        onBotModeChange: (mode) => {
          if (!this.onlineClient.isInActiveRoom()) {
            this.setBotMode(mode);
          }
        },
        onRematchRequested: () => {
          const snap = this.getActiveSnapshot();
          if (snap.match.phase === 'matchOver') {
            this.handleRematchOrReset();
          }
        },
        onMuteToggleRequested: () => {
          const muted = this.audio.toggleMute();
          this.hud.setAudioMuted(muted);
        },
        onUserInteraction: () => this.audio.unlock(),
      },
      this.userSettings.bindings
    );

    this.hud.setSettings(this.userSettings);
    this.input.setLockedOn(true);
    this.hud.setLockOn(true);
    this.hud.setPointerLocked(false);
    this.hud.setBotMode(this.simulation.getBotMode());
    this.hud.syncOnlineState(this.onlineClient.getStateView());

    window.addEventListener('resize', this.handleResize);
    this.exposeDebugHandle();
  }

  private applyUserSettings(next: UserSettings): void {
    this.userSettings = cloneUserSettings(next);
    saveUserSettings(this.userSettings);
    this.input.setBindings(this.userSettings.bindings);
    this.cameraController.setSensitivityScale(this.userSettings.mouseSensitivity);
    this.hud.applySettingsToHud(this.userSettings);
  }

  private getActiveSnapshot(): WorldSnapshot {
    if (this.onlineClient.isInActiveRoom() && this.lastOnlineSnapshot) {
      return this.lastOnlineSnapshot;
    }
    return this.simulation.getSnapshot();
  }

  private resetCameraForSeat(seat: FighterId): void {
    const offsetZ = GAME_CONFIG.arena.spawnOffsetZ;
    const pos = seat === 'player' ? { x: 0, z: offsetZ } : { x: 0, z: -offsetZ };
    const yaw = seat === 'player' ? Math.PI : 0;
    this.cameraController.reset(pos, yaw);
  }

  private handleRematchOrReset(): void {
    if (this.onlineClient.isInActiveRoom()) {
      this.onlineClient.requestRematch();
    } else {
      this.resetMatch();
    }
  }

  private exposeDebugHandle(): void {
    window.__INK_BLADE__ = {
      getState: () => ({
        mode: this.onlineClient.isInActiveRoom() ? 'online' : 'local',
        localSeat: this.onlineClient.isInActiveRoom() ? this.onlineClient.getLocalSeat() : 'player',
        snapshot: this.onlineClient.isInActiveRoom() && this.lastOnlineSnapshot
          ? this.lastOnlineSnapshot
          : this.simulation.exportAuthoritativeSnapshot(),
        camera: this.cameraController.getPose(),
        fps: this.hud.getDisplayedFps(),
        lockedOn: this.input.isLockedOn(),
        pointerLocked: this.input.isPointerLocked(),
        online: this.onlineClient.getStateView(),
      }),
      setLockOn: (enabled: boolean) => this.input.setLockedOn(enabled),
      setBotMode: (mode: BotMode) => this.setBotMode(mode),
      injectMouseDelta: (dx: number, dy: number) => this.input.injectMouseDelta(dx, dy),
      getSettings: () => cloneUserSettings(this.userSettings),
      reset: () => this.resetMatch(),
    };
  }

  start(): void {
    if (this.rafId !== null) return;
    this.lastTimestampMs = performance.now();
    this.rafId = requestAnimationFrame(this.tickFrame);
  }

  setBotMode(mode: BotMode): void {
    this.simulation.setBotMode(mode);
    this.hud.setBotMode(mode);
  }

  resetMatch(): void {
    this.simulation.reset();
    this.fixedLoop.reset();
    this.hitstopRemaining = 0;
    this.latchedLightAttack = false;
    this.latchedParry = false;
    this.latchedDodge = false;
    this.cameraController.reset(this.simulation.getSnapshot().fighters.player.position, Math.PI);
    this.hud.resetCallout();
  }

  dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this.handleResize);
    this.onlineClient.disconnect();
    this.input.dispose();
    this.renderer.dispose();
    delete window.__INK_BLADE__;
  }

  private readonly handleResize = (): void => {
    this.renderer.resize(
      this.container.clientWidth || window.innerWidth,
      this.container.clientHeight || window.innerHeight
    );
  };

  private triggerHitstopFromEvents(events: CombatEvent[]): void {
    const hs = GAME_CONFIG.combat.hitstop;
    for (const ev of events) {
      if (ev.type === 'parrySuccess') {
        this.hitstopRemaining = Math.max(this.hitstopRemaining, hs.parrySuccessSec);
      } else if (ev.type === 'guardBreak') {
        this.hitstopRemaining = Math.max(this.hitstopRemaining, hs.guardBreakSec);
      } else if (ev.type === 'blueHit' || ev.type === 'blueBreakBlock') {
        this.hitstopRemaining = Math.max(this.hitstopRemaining, hs.blueHitSec);
      } else if (ev.type === 'whiteHit' || ev.type === 'whiteInterruptParry') {
        this.hitstopRemaining = Math.max(this.hitstopRemaining, hs.whiteHitSec);
      }
    }
  }

  private readonly tickFrame = (timestampMs: number): void => {
    this.rafId = requestAnimationFrame(this.tickFrame);

    const frameDt = Math.max(0.0001, Math.min((timestampMs - this.lastTimestampMs) / 1000, 0.1));
    this.lastTimestampMs = timestampMs;

    const rawInput = this.input.consumeFrameInput();

    // 锁存一次性边沿按键，杜绝 120Hz/240Hz 吞键
    this.latchedLightAttack = this.latchedLightAttack || rawInput.lightAttackPressed;
    this.latchedParry = this.latchedParry || rawInput.parryPressed;
    this.latchedDodge = this.latchedDodge || rawInput.dodgePressed;

    if (this.onlineClient.isInActiveRoom()) {
      this.stepOnlineFrame(rawInput, timestampMs, frameDt);
    } else {
      this.stepLocalFrame(rawInput, frameDt);
    }
  };

  private stepLocalFrame(
    rawInput: ReturnType<InputManager['consumeFrameInput']>,
    frameDt: number
  ): void {
    if (this.simulation.getSnapshot().match.phase === 'matchOver' && rawInput.pointerLocked) {
      this.input.releasePointerLock();
    }

    const collectedEvents: CombatEvent[] = [];
    let alpha = 1;

    if (this.hitstopRemaining > 0) {
      this.hitstopRemaining = Math.max(0, this.hitstopRemaining - frameDt);
    } else {
      const res = this.fixedLoop.advance(frameDt, (fixedDt) => {
        const cmd: FighterInputCommand = {
          sequence: ++this.inputSequence,
          moveForward: rawInput.moveForward,
          moveRight: rawInput.moveRight,
          sprint: rawInput.sprint,
          cameraYaw: this.cameraController.getYaw(),
          lockedOn: rawInput.lockedOn,
          lightAttackPressed: this.latchedLightAttack,
          heavyAttackHeld: rawInput.heavyAttackHeld,
          parryPressed: this.latchedParry,
          blockHeld: rawInput.blockHeld,
          dodgePressed: this.latchedDodge,
        };
        this.latchedLightAttack = false;
        this.latchedParry = false;
        this.latchedDodge = false;

        this.simulation.setInput('player', cmd);
        const snap = this.simulation.step(fixedDt);
        if (snap.events.length > 0) {
          collectedEvents.push(...snap.events);
        }
      });
      alpha = res.alpha;
    }

    if (collectedEvents.length > 0) {
      this.triggerHitstopFromEvents(collectedEvents);
      this.renderer.handleCombatEvents(collectedEvents);
      this.audio.handleEvents(collectedEvents);
      this.hud.handleCombatEvents(collectedEvents);
    }

    const prevSnap = this.simulation.getPreviousSnapshot();
    const currSnap = this.simulation.getSnapshot();
    this.renderFrameWithSeat(prevSnap, currSnap, alpha, 'player', false, rawInput, frameDt);
  }

  private stepOnlineFrame(
    rawInput: ReturnType<InputManager['consumeFrameInput']>,
    nowMs: number,
    frameDt: number
  ): void {
    const localSeat = this.onlineClient.getLocalSeat();

    // 以固定 60Hz 节拍将原始输入（不含任何客户端命中判定）发往权威服务器
    this.onlineSendLoop.advance(frameDt, () => {
      const cmd: FighterInputCommand = {
        sequence: ++this.inputSequence,
        moveForward: rawInput.moveForward,
        moveRight: rawInput.moveRight,
        sprint: rawInput.sprint,
        cameraYaw: this.cameraController.getYaw(),
        lockedOn: rawInput.lockedOn,
        lightAttackPressed: this.latchedLightAttack,
        heavyAttackHeld: rawInput.heavyAttackHeld,
        parryPressed: this.latchedParry,
        blockHeld: rawInput.blockHeld,
        dodgePressed: this.latchedDodge,
      };
      this.latchedLightAttack = false;
      this.latchedParry = false;
      this.latchedDodge = false;

      this.onlineClient.sendPlayerInput(cmd, this.lastRenderedServerTick);
    });

    // 消费服务端权威广播的战斗事件以播放特效、音效、震屏与战况提示
    const serverEvents = this.onlineClient.consumeCombatEvents();
    if (serverEvents.length > 0) {
      this.renderer.handleCombatEvents(serverEvents);
      this.audio.handleEvents(serverEvents);
      this.hud.handleCombatEvents(serverEvents);
    }

    const sampled = this.onlineClient.sampleInterpolated(nowMs);
    if (!sampled) {
      // 等待房客加入尚未收到首帧快照时，展示干净的初始站位舞台
      const fallback = this.simulation.getSnapshot();
      this.renderFrameWithSeat(fallback, fallback, 1, localSeat, true, rawInput, frameDt);
      return;
    }

    this.lastOnlineSnapshot = sampled.curr;
    this.lastRenderedServerTick = sampled.renderedServerTick;

    if (sampled.curr.match.phase === 'matchOver' && rawInput.pointerLocked) {
      this.input.releasePointerLock();
    }

    this.renderFrameWithSeat(
      sampled.prev,
      sampled.curr,
      sampled.alpha,
      localSeat,
      true,
      rawInput,
      frameDt
    );
  }

  private renderFrameWithSeat(
    prevSnap: WorldSnapshot,
    currSnap: WorldSnapshot,
    alpha: number,
    localSeat: FighterId,
    isOnline: boolean,
    rawInput: ReturnType<InputManager['consumeFrameInput']>,
    frameDt: number
  ): void {
    const remoteSeat: FighterId = localSeat === 'player' ? 'opponent' : 'player';

    const interpSelfPos = {
      x: lerp(prevSnap.fighters[localSeat].position.x, currSnap.fighters[localSeat].position.x, alpha),
      z: lerp(prevSnap.fighters[localSeat].position.z, currSnap.fighters[localSeat].position.z, alpha),
    };
    const interpRemotePos = {
      x: lerp(prevSnap.fighters[remoteSeat].position.x, currSnap.fighters[remoteSeat].position.x, alpha),
      z: lerp(prevSnap.fighters[remoteSeat].position.z, currSnap.fighters[remoteSeat].position.z, alpha),
    };

    const cameraPose = this.cameraController.update({
      playerPos: interpSelfPos,
      opponentPos: interpRemotePos,
      lockedOn: rawInput.lockedOn,
      isSprinting: currSnap.fighters[localSeat].locomotion === 'sprint',
      mouseDeltaX: rawInput.mouseDeltaX,
      mouseDeltaY: rawInput.mouseDeltaY,
      wheelDelta: rawInput.wheelDelta,
      dt: frameDt,
    });

    this.renderer.render(prevSnap, currSnap, alpha, cameraPose, frameDt, localSeat);
    this.hud.update(currSnap, cameraPose, frameDt, localSeat, isOnline);
  }
}
