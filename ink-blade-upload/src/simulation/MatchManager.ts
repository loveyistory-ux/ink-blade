/**
 * MatchManager — 1V1 擂台赛程、倒计时、回合比分与胜负判定管理器
 *
 * 遵循 GAME_DESIGN.md 第十/十二/十三节：
 * - 开局「第一回合 · 交锋」战斗开始提示
 * - 对战计时器（99 秒）与超时按剩余血量判胜
 * - 三局两胜（先赢 2 回合者获得整场胜利）
 * - 胜负结算状态与一键重开接口
 */

import { GAME_CONFIG } from '../config/gameConfig';
import type { CombatEvent, FighterId, FighterState, MatchState } from '../core/types';

export class MatchManager {
  createInitialMatchState(skipIntro = false): MatchState {
    if (skipIntro) {
      return {
        phase: 'fighting',
        roundNumber: 1,
        roundTimer: GAME_CONFIG.match.roundDurationSec,
        phaseTimer: 0,
        scores: { player: 0, opponent: 0 },
        roundsToWin: GAME_CONFIG.match.roundsToWin,
        lastRoundWinner: null,
        matchWinner: null,
        bannerText: '',
        bannerSubText: '',
      };
    }

    return {
      phase: 'intro',
      roundNumber: 1,
      roundTimer: GAME_CONFIG.match.roundDurationSec,
      phaseTimer: GAME_CONFIG.match.roundIntroSec,
      scores: { player: 0, opponent: 0 },
      roundsToWin: GAME_CONFIG.match.roundsToWin,
      lastRoundWinner: null,
      matchWinner: null,
      bannerText: '第一回合',
      bannerSubText: '执剑以待 · 交锋即启',
    };
  }

  /**
   * 推进比赛流程；返回 true 表示需要 WorldSimulation 重置双方角色进入下一回合
   */
  step(
    match: MatchState,
    player: FighterState,
    opponent: FighterState,
    tick: number,
    dt: number,
    events: CombatEvent[]
  ): boolean {
    if (match.phase === 'intro') {
      match.phaseTimer = Math.max(0, match.phaseTimer - dt);
      if (match.phaseTimer <= 0.45 && match.phaseTimer > 0) {
        match.bannerText = '交锋！';
        match.bannerSubText = '红克蓝 · 蓝克白 · 白断红';
      }
      if (match.phaseTimer <= 0) {
        match.phase = 'fighting';
        match.bannerText = '';
        match.bannerSubText = '';
        events.push({
          tick,
          type: 'roundStart',
          actorId: 'player',
          position: { x: 0, z: 0 },
          detail: `round_${match.roundNumber}`,
        });
      }
      return false;
    }

    if (match.phase === 'fighting') {
      match.roundTimer = Math.max(0, match.roundTimer - dt);

      const playerDead = player.health <= 0;
      const opponentDead = opponent.health <= 0;
      const timeUp = match.roundTimer <= 0;

      if (playerDead || opponentDead || timeUp) {
        let winner: FighterId | 'draw' = 'draw';
        if (playerDead && !opponentDead) {
          winner = 'opponent';
        } else if (opponentDead && !playerDead) {
          winner = 'player';
        } else if (timeUp) {
          if (player.health > opponent.health + 0.01) winner = 'player';
          else if (opponent.health > player.health + 0.01) winner = 'opponent';
          else winner = 'draw';
        }

        this.finishRound(match, winner, tick, events);
      }
      return false;
    }

    if (match.phase === 'roundOver') {
      match.phaseTimer = Math.max(0, match.phaseTimer - dt);
      if (match.phaseTimer <= 0) {
        match.roundNumber += 1;
        match.phase = 'intro';
        match.roundTimer = GAME_CONFIG.match.roundDurationSec;
        match.phaseTimer = GAME_CONFIG.match.roundIntroSec;
        match.lastRoundWinner = null;
        match.bannerText = `第${this.toChineseRound(match.roundNumber)}回合`;
        match.bannerSubText = `当前比分 ${match.scores.player} : ${match.scores.opponent}`;
        return true;
      }
      return false;
    }

    return false;
  }

  private finishRound(
    match: MatchState,
    winner: FighterId | 'draw',
    tick: number,
    events: CombatEvent[]
  ): void {
    match.lastRoundWinner = winner;
    if (winner === 'player' || winner === 'opponent') {
      match.scores[winner] += 1;
    }

    events.push({
      tick,
      type: 'roundEnd',
      actorId: winner === 'opponent' ? 'opponent' : 'player',
      position: { x: 0, z: 0 },
      detail: winner,
    });

    if (match.scores.player >= match.roundsToWin || match.scores.opponent >= match.roundsToWin) {
      match.phase = 'matchOver';
      match.matchWinner = match.scores.player >= match.roundsToWin ? 'player' : 'opponent';
      match.phaseTimer = 0;
      match.bannerText = match.matchWinner === 'player' ? '胜负已分 · 墨客胜' : '胜负已分 · 霜刃胜';
      match.bannerSubText = `最终比分 ${match.scores.player} : ${match.scores.opponent}`;
      events.push({
        tick,
        type: 'matchEnd',
        actorId: match.matchWinner,
        position: { x: 0, z: 0 },
        detail: match.matchWinner,
      });
      return;
    }

    match.phase = 'roundOver';
    match.phaseTimer = GAME_CONFIG.match.roundOutroSec;
    if (winner === 'player') {
      match.bannerText = '墨客先下一城';
      match.bannerSubText = `比分 ${match.scores.player} : ${match.scores.opponent}`;
    } else if (winner === 'opponent') {
      match.bannerText = '霜刃夺得此局';
      match.bannerSubText = `比分 ${match.scores.player} : ${match.scores.opponent}`;
    } else {
      match.bannerText = '平局再战';
      match.bannerSubText = `比分 ${match.scores.player} : ${match.scores.opponent}`;
    }
  }

  private toChineseRound(num: number): string {
    const map = ['零', '一', '二', '三', '四', '五'];
    return map[num] ?? String(num);
  }
}
