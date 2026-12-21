// Keep device preferences separate from the game record and its backups.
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

export function readPreference(setting) {
  let value = sessionOnly.get(setting.key);
  if (value === undefined) {
    try { value = localStorage.getItem(storagePrefix + setting.key); } catch { /* Use the default. */ }
  }
  return setting.options.some(([option]) => option === value) ? value : setting.defaultValue;
}

export function savePreference(setting, value) {
  if (!setting.options.some(([option]) => option === value)) throw new RangeError('Unknown setting value');
  try {
    localStorage.setItem(storagePrefix + setting.key, value);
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
