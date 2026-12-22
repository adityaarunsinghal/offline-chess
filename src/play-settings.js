// Keep device preferences separate from the game record and its backups.
import { LEVELS, getLevel } from './levels.js';

export const opponent = {
  key: 'opponent',
  label: 'Opponent',
  defaultValue: LEVELS[0].id,
  options: LEVELS.map(level => [level.id, level.name + ' · ~' + level.rating]),
};

export const playAs = {
  key: 'play-as',
  label: 'Play as',
  defaultValue: 'w',
  options: [['w', 'White'], ['b', 'Black'], ['random', 'Random']],
};

export const pieceSet = {
  key: 'piece-style',
  label: 'Piece set',
  defaultValue: 'classic',
  options: [['classic', 'Classic silhouettes'], ['wood', 'Carved wood'], ['deco', 'Art Deco']],
};

export const boardOrientation = {
  key: 'board-orientation',
  defaultValue: 'player',
  options: [['player', 'Player at bottom'], ['opponent', 'Opponent at bottom']],
};

export const botMoveDelay = {
  key: 'bot-move-delay',
  label: 'Bot move delay',
  defaultValue: '1000',
  options: [
    ['0', 'No added delay'], ['250', '0.25 seconds'], ['500', '0.5 seconds'],
    ['1000', '1 second'], ['2000', '2 seconds'], ['3000', '3 seconds'], ['5000', '5 seconds'],
  ],
};

export const moveAnimation = {
  key: 'move-animation-speed',
  label: 'Move animation speed',
  defaultValue: '240',
  options: [
    ['system', 'System default'], ['0', 'Off'], ['120', 'Fast'], ['240', 'Normal'], ['450', 'Slow'],
  ],
};

// public/theme-boot.js reads this choice before the first paint, by the same stored name.
export const appearance = {
  key: 'appearance',
  label: 'Appearance',
  defaultValue: 'system',
  options: [['system', 'System default'], ['light', 'Light'], ['dark', 'Dark']],
};

const storagePrefix = 'pocket-chess-';
const sessionOnly = new Map();

/** The name a setting is stored under on the device. */
export const storageKey = setting => storagePrefix + setting.key;

export function readPreference(setting, fallback = setting.defaultValue) {
  let value = sessionOnly.get(setting.key);
  if (value === undefined) {
    try { value = localStorage.getItem(storageKey(setting)); } catch { /* Use the default. */ }
  }
  return setting.options.some(([option]) => option === value) ? value : fallback;
}

export function savePreference(setting, value) {
  if (!setting.options.some(([option]) => option === value)) throw new RangeError('Unknown setting value');
  try {
    localStorage.setItem(storageKey(setting), value);
    sessionOnly.delete(setting.key);
    return true;
  } catch {
    sessionOnly.set(setting.key, value);
    return false;
  }
}

export function getMoveAnimationMs() {
  const value = readPreference(moveAnimation);
  if (value === 'system') return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240;
  return Number(value);
}

// Earlier versions remembered only the opponent and the actual color in the last game.
// They cannot tell us whether the player picked Random to get that color.
export function newGameChoices(previousGame) {
  return {
    level: getLevel(readPreference(opponent, previousGame?.level.id ?? opponent.defaultValue)),
    side: readPreference(playAs, previousGame?.playerColor ?? playAs.defaultValue),
  };
}

export function resolvePlayerColor(side) {
  if (side === 'random') return Math.random() < 0.5 ? 'w' : 'b';
  return side;
}

export function nextGameOptions(previousGame) {
  const { level, side } = newGameChoices(previousGame);
  return { level, playerColor: resolvePlayerColor(side) };
}

export function readBoardFlipped(gameId) {
  const orientation = readPreference(boardOrientation, null);
  if (orientation !== null) return orientation === 'opponent';
  // Carry over the open game's orientation when upgrading from the per-tab setting.
  try {
    if (gameId && sessionStorage.getItem('flipped-game') === gameId) {
      savePreference(boardOrientation, 'opponent');
      return true;
    }
  } catch { /* A fresh tab uses the player's view. */ }
  return false;
}
