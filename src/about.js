// The About block in Settings, and the legal texts the app carries so they can be read
// with no connection. Everything fetched is placed with textContent, never as markup.
import { canCheckForUpdates, renderUpdates } from './updates.js';

const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';
const native = Boolean(window.PocketChessAndroid);
const SOURCE = 'github.com/adityaarunsinghal/offline-chess';

export const aboutDocuments = {
  privacy: {
    title: 'Privacy policy',
    parts: [{ file: 'licenses/privacy.txt', markdown: true }],
  },
  license: {
    title: 'License',
    parts: [{ file: 'licenses/GPL-3.0.txt' }],
  },
  notices: {
    title: 'Third-party notices',
    intro: 'Offline Chess includes this work by other people. Each part keeps its own license.',
    parts: [
      { heading: 'chess.js', note: 'Rules and legal moves', file: 'licenses/chess.js-BSD-2-Clause.txt' },
      { heading: 'GarboChess-JS', note: 'Offline opponents', file: 'engine/garbochess-LICENSE.txt' },
      { heading: 'Stockfish.js 19 Lite', note: 'Move review, source and build instructions', file: 'licenses/stockfish-SOURCE.txt' },
      { heading: 'Stockfish license', file: 'licenses/stockfish-GPL-3.0.txt' },
      { heading: 'Stockfish network weights', file: 'licenses/stockfish-network-CC0.txt' },
      { heading: 'Stockfish compiler runtime', file: 'licenses/stockfish-toolchain-LICENSES.txt' },
      { heading: 'idb', note: 'Local game and review storage', file: 'licenses/idb-ISC.txt' },
      { heading: 'Chess pieces', note: 'Art Deco, carved wood and classic piece sets', file: 'pieces/LICENSE.txt' },
      { heading: 'Barlow Condensed', note: 'Heading typeface', file: 'fonts/Barlow-Condensed-LICENSE.txt' },
      { heading: 'DM Sans', note: 'Text typeface', file: 'fonts/DM-Sans-LICENSE.txt' },
    ],
  },
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The compact block for Settings. `onOpen(key)` shows one of `aboutDocuments`. */
export function renderAbout(onOpen) {
  const section = element('section', 'about');
  section.setAttribute('aria-labelledby', 'about-title');
  const heading = element('h3', null, 'About');
  heading.id = 'about-title';
  const name = element('p', 'about-name');
  name.append(element('strong', null, 'Offline Chess'));
  if (version) name.append(' ', element('span', 'about-version', 'Version ' + version));
  // Only the APK from GitHub can check for updates; the Google Play build has no network access.
  const updates = renderUpdates();
  const privacy = element('p', 'field-note', !native
    ? 'Your games stay in this browser. The site hosting the app may log requests for its files.'
    : canCheckForUpdates()
      ? 'Your games stay on this device. Only Check for updates goes online, to ask GitHub for the newest version.'
      : 'Your games stay on this device. The app has no network access.');
  const license = element('p', 'field-note', 'Free software under the GNU GPL, version 3 or later.');
  const source = element('p', 'field-note', 'Source code: ');
  // Plain text that selects whole, because the installed app cannot open a link.
  const address = element('span', 'about-source');
  // A narrow dialog breaks the address after a slash rather than inside a name.
  SOURCE.split('/').forEach((part, index, parts) => {
    address.append(part + (index < parts.length - 1 ? '/' : ''));
    if (index < parts.length - 1) address.append(document.createElement('wbr'));
  });
  source.append(address);
  const actions = element('div', 'about-actions');
  for (const [key, { title }] of Object.entries(aboutDocuments)) {
    const button = element('button', 'button small', title);
    button.type = 'button';
    button.dataset.about = key;
    button.onclick = () => onOpen(key);
    actions.append(button);
  }
  section.append(heading, name, ...(updates ? [updates] : []), privacy, license, source, actions);
  return section;
}

// The privacy policy is a short Markdown file: headings, paragraphs and the odd list.
function inlineText(text) {
  return text
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1');
}

function markdownBlocks(text, title) {
  const nodes = [];
  let paragraph = [];
  let list = null;
  const endParagraph = () => {
    if (paragraph.length) nodes.push(element('p', null, inlineText(paragraph.join(' '))));
    paragraph = [];
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    const item = /^[-*]\s+(.+)$/.exec(line);
    if (!line) {
      endParagraph();
      list = null;
    } else if (heading) {
      endParagraph();
      list = null;
      const label = inlineText(heading[2]);
      // The dialog is already titled with the document's own first heading.
      if (heading[1].length > 1 || label !== title) nodes.push(element(heading[1].length <= 2 ? 'h3' : 'h4', null, label));
    } else if (item) {
      endParagraph();
      if (!list) nodes.push(list = element('ul'));
      list.append(element('li', null, inlineText(item[1])));
    } else if (list && /^\s/.test(raw)) {
      // A wrapped line of the list item above it.
      list.lastChild.textContent += ' ' + inlineText(line);
    } else {
      list = null;
      paragraph.push(line);
    }
  }
  endParagraph();
  return nodes;
}

async function readText(file) {
  // Relative to the page, so it comes from the offline cache or from the files inside the app.
  const response = await fetch(new URL(file, document.baseURI));
  if (!response.ok) throw new Error('Missing ' + file);
  return response.text();
}

/**
 * Fill `container` with one bundled document. `onBack` returns to Settings.
 * Resolves once the text, or a way to try again, is showing.
 */
export async function renderAboutDocument(container, key, onBack) {
  const { title, intro, parts } = aboutDocuments[key];
  const root = element('div', 'about-document');
  const back = element('button', 'button small about-back', 'Back to Settings');
  back.type = 'button';
  back.onclick = onBack;
  const status = element('p', 'field-note', 'Opening…');
  status.setAttribute('role', 'status');
  const body = element('div', 'about-text');
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-label', title);
  body.hidden = true;
  root.append(back, status, body);
  container.replaceChildren(root);

  async function load() {
    status.textContent = 'Opening…';
    status.hidden = false;
    try {
      const texts = await Promise.all(parts.map(part => readText(part.file)));
      if (!root.isConnected) return;
      const nodes = intro ? [element('p', null, intro)] : [];
      parts.forEach((part, index) => {
        if (part.heading) {
          nodes.push(element('h3', null, part.heading));
          nodes.push(element('p', 'about-part-note', part.note));
        }
        if (part.markdown) nodes.push(...markdownBlocks(texts[index], title));
        else nodes.push(element('pre', null, texts[index].replace(/\r\n?/g, '\n').trim()));
      });
      body.replaceChildren(...nodes);
      body.hidden = false;
      status.hidden = true;
    } catch {
      if (!root.isConnected) return;
      status.textContent = 'This text could not be opened. It is also in the source code at ' + SOURCE + '.';
      const retry = element('button', 'button small', 'Try again');
      retry.type = 'button';
      retry.onclick = () => { retry.remove(); void load(); };
      status.after(retry);
    }
  }
  await load();
}
