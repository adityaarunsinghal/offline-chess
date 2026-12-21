// The palette, held to numbers: the light values stay the ones 1.3.0 shipped, and the text,
// control and board colors of both themes keep the contrast a player needs.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { appearance, storageKey } from '../src/play-settings.js';
import { resolveTheme, themeColors } from '../src/theme.js';

const file = name => readFile(new URL('../' + name, import.meta.url), 'utf8');
const css = await file('src/style.css');

function tokens(selector) {
  const start = css.indexOf('\n' + selector + ' {');
  assert.notEqual(start, -1, selector + ' block');
  const block = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/^\s*(--[\w-]+):\s*(.+);$/gm)].map(match => [match[1], match[2]]));
}
const light = tokens(':root');
const dark = { ...light, ...tokens(':root[data-theme="dark"]') };
const themes = { light, dark };

/** [red, green, blue, alpha] for #rgb, #rrggbb or #rrggbbaa. */
function parse(color) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1];
  assert.ok(hex, 'a hex color, got ' + color);
  const full = hex.length === 3 ? [...hex].map(digit => digit + digit).join('') : hex;
  const channel = at => parseInt(full.slice(at, at + 2), 16);
  return [channel(0), channel(2), channel(4), full.length === 8 ? channel(6) / 255 : 1];
}
const over = (top, under) => top.slice(0, 3).map((value, index) => value * top[3] + under[index] * (1 - top[3]));
function luminance(rgb) {
  const [red, green, blue] = rgb.map(value => {
    const unit = value / 255;
    return unit <= .04045 ? unit / 12.92 : ((unit + .055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}
/** WCAG contrast of a color, composited if translucent, on an opaque background. */
function contrast(foreground, background) {
  const under = parse(background);
  const [high, low] = [luminance(over(parse(foreground), under)), luminance(under)].sort((a, b) => b - a);
  return (high + .05) / (low + .05);
}
const color = (palette, name) => name.startsWith('--') ? palette[name] : name;

// Text a player reads: 4.5 to 1.
const text = [
  ['--ink', '--ground'], ['--ink', '--paper'], ['--ink', '--wash'],
  ['--muted', '--ground'], ['--muted', '--paper'], ['--muted', '--wash'],
  ['#ffffff', '--band'], ['#becad9', '--band'],
  ['--on-cobalt', '--cobalt'], ['--on-cobalt', '--cobalt-hover'],
  ['--cobalt-dark', '--paper'], ['--cobalt-dark', '--wash'], ['--cobalt-dark', '--blue-wash'],
  ['--mark', '--paper'], ['--mark', '--wash'],
  ['#ffffff', '--danger'], ['#ffffff', '--danger-hover'], ['#ffffff', '--miss'],
  ['--danger-ink', '--paper'], ['--danger-ink', '--ground'], ['--danger-ink', '--danger-wash'],
  ['--warning-ink', '--warning'], ['--notice-ink', '--notice'],
  ['--seat-white-ink', '--seat-white'], ['--seat-white-sub', '--seat-white'], ['#ffffff', '--seat-black'],
  ['--piece-well-ink', '--piece-well'],
  // Rank and file letters sit on the squares themselves.
  ['--board-ink', '--board-light'], ['--board-ink', '--board-dark'], ['--board-ink', '--last-light'],
  ['--board-ink', '--last-dark'], ['--board-ink', '--selected'], ['--board-ink', '--check'],
];
// Large text, control outlines, focus rings and board marks: 3 to 1.
const marks = [
  ['--button-line', '--paper'], ['--button-line', '--ground'], ['--field-line', '--paper'],
  ['--cobalt', '--paper'], ['--cobalt', '--wash'], ['--danger', '--paper'],
  ['--focus', '--ground'], ['--focus', '--paper'], ['--focus', '--wash'], ['--focus', '--band'],
  ['--focus-on-cobalt', '--paper'], ['--accent', '--paper'], ['--accent', '--band'],
  ['--rule', '--ground'], ['--rule', '--paper'], ['--notice-mark', '--notice'],
  ['--win', '--paper'], ['--loss', '--paper'], ['--draw', '--paper'], ['--mark', '--ground'],
  // On the board: the legal-move dot, the ring around a selected or checked square, and a
  // black piece on a dark square. The classic pieces are pure black.
  ['--legal', '--board-light'], ['--legal', '--board-dark'], ['--legal', '--last-dark'],
  ['--board-ring', '--selected'], ['--board-ring', '--board-dark'], ['--check-ring', '--check'],
  ['#000000', '--board-dark'], ['#000000', '--last-dark'],
];
// The quiet 1.3.0 outlines that the light theme keeps and the dark theme strengthens.
const darkOnly = [
  ['--control-line', '--paper'], ['--control-line', '--ground'], ['--control-line', '--wash'],
  ['--dialog-line', '--paper'], ['--stone-black-line', '--stone-black'],
];

function failures(palette, pairs, minimum) {
  return pairs.map(([foreground, background]) => {
    const ratio = contrast(color(palette, foreground), color(palette, background));
    return ratio < minimum ? `${foreground} on ${background}: ${ratio.toFixed(2)}` : null;
  }).filter(Boolean);
}

for (const [name, palette] of Object.entries(themes)) {
  test(`${name} theme: text reaches 4.5 to 1`, () => assert.deepEqual(failures(palette, text, 4.5), []));
}
test('dark theme: outlines, focus rings and board marks reach 3 to 1', () =>
  assert.deepEqual(failures(dark, [...marks, ...darkOnly], 3), []));
test('light theme: the same marks, with the six quieter ones 1.3.0 shipped and this release keeps', () =>
  assert.deepEqual(failures(light, marks, 3), [
    '--button-line on --paper: 2.61', '--button-line on --ground: 2.39', '--focus on --band: 2.90',
    '--draw on --paper: 2.96', '--legal on --board-dark: 2.86', '--check-ring on --check: 2.16',
  ]));

test('the board stays the brightest surface at night and the page behind it the darkest', () => {
  const bright = name => luminance(parse(dark[name]));
  assert.ok(bright('--ground') < bright('--paper') && bright('--paper') < bright('--wash'));
  assert.ok(bright('--wash') < bright('--board-dark') && bright('--board-dark') < bright('--board-light'));
});

test('the light palette is the one 1.3.0 shipped', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(light).filter(([, value]) => value.startsWith('#'))), {
    '--ground': '#f3f5f6', '--paper': '#ffffff', '--ink': '#152438', '--muted': '#485c72', '--line': '#c0cbd4',
    '--wash': '#e6ecf1', '--rule': '#152438', '--band': '#152438', '--band-control-line': '#536780',
    '--cobalt': '#2355c6', '--cobalt-hover': '#173e97', '--on-cobalt': '#ffffff', '--cobalt-dark': '#173e97',
    '--mark': '#2355c6', '--blue-wash': '#e3edff', '--accent': '#c8492d', '--focus': '#ba421c',
    '--focus-on-cobalt': '#c8492d', '--danger': '#aa3623', '--danger-hover': '#842519', '--danger-ink': '#9d321f',
    '--danger-wash': '#fbe6df', '--miss': '#9d321f', '--win': '#2355c6', '--draw': '#8898a8', '--loss': '#c8492d',
    '--warning': '#ffe0b3', '--warning-ink': '#633d14', '--button-line': '#93a2b1', '--field-line': '#8596aa',
    '--control-line': '#c0cbd4', '--board-light': '#e0eaf2', '--board-dark': '#8ba8c4', '--last-light': '#f4d992',
    '--last-dark': '#d7b86f', '--board-ink': '#152438', '--selected': '#b9ccf6', '--board-ring': '#173e97',
    '--legal': '#1e438ecc', '--check': '#e78068', '--check-ring': '#b73620', '--piece-well': '#e6ecf1',
    '--piece-well-ink': '#152438', '--seat-white': '#ffffff', '--seat-white-ink': '#152438',
    '--seat-white-sub': '#485c72', '--seat-black': '#152438', '--stone-black': '#152438',
    '--stone-black-line': '#152438', '--notice': '#152438', '--notice-ink': '#ffffff', '--notice-mark': '#8bb0ff',
    '--dialog-line': '#152438', '--shadow': '#0d162d38', '--backdrop': '#0d1b30ad', '--backdrop-soft': '#0d1b3057',
  });
  assert.match(light['--chevron'], /stroke='%232a4368'/);
});

test('the dark theme only replaces colors the light theme names, and asks for dark native controls', async () => {
  const replaced = tokens(':root[data-theme="dark"]');
  assert.deepEqual(Object.keys(replaced).filter(name => !(name in light)), []);
  assert.match(css, /:root\[data-theme="dark"\] \{\s*color-scheme: dark;/);
  assert.match(css, /:root \{\s*color-scheme: light;/);
});

test('the choice resolves to light or dark, following the device only when asked to', () => {
  assert.equal(appearance.defaultValue, 'system');
  assert.deepEqual(appearance.options.map(([value]) => value), ['system', 'light', 'dark']);
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('sepia', true), 'dark'); // An unknown stored value follows the device.
  assert.equal(resolveTheme(null, false), 'light');
});

test('the script that runs before the first paint agrees with the theme module', async () => {
  const boot = await file('public/theme-boot.js');
  assert.equal(storageKey(appearance), 'pocket-chess-appearance');
  assert.ok(boot.includes(`localStorage.getItem('${storageKey(appearance)}')`));
  assert.ok(boot.includes(`dark ? '${themeColors.dark}' : '${themeColors.light}'`));
  assert.ok(boot.includes('window.PocketChessAndroid?.setTheme?.(theme)'));
  // The header band is the color the browser or system bar takes.
  assert.equal(themeColors.light, light['--band']);
  assert.equal(themeColors.dark, dark['--band']);
  const page = await file('index.html');
  assert.match(page, new RegExp(`<meta name="theme-color" content="${themeColors.light}"`));
  // Ahead of the stylesheet and the app module, so it runs before anything is drawn.
  assert.ok(page.indexOf('theme-boot.js') < page.indexOf('type="module"'));
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)[^>]*>/); // The policy blocks inline scripts.
});
