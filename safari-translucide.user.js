// ==UserScript==
// @name         Safari translucide
// @description  Affiche ton fond d'écran flouté derrière les sites web. Réglages : bouton en bas à gauche de la page.
// @version      1.3.0
// @match        *://*/*
// @run-at       document-start
// @inject-into  content
// @noframes
// @grant        GM.getValue
// @grant        GM.setValue
// ==/UserScript==

(async () => {
  'use strict';

  // Au tout début du chargement, <html> n'existe pas toujours encore.
  while (!document.documentElement) await new Promise((resolve) => setTimeout(resolve, 5));
  const root = document.documentElement;
  if (!(root instanceof HTMLElement)) return; // XML, SVG, etc.

  const DEFAULTS = { flou: 50, voile: 55, animer: true };
  const WALLPAPER_WIDTH = 480; // le fond est flouté : inutile de stocker plus grand
  const IGNORED = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'PICTURE', 'SCRIPT', 'STYLE', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

  const load = async (key, fallback) => {
    try { return (await GM.getValue(key, fallback)) ?? fallback; } catch { return fallback; }
  };

  let settings = { ...DEFAULTS, ...(await load('reglages', {})) };
  let wallpaperUrl = await load('fond', '');
  let disabledSites = await load('sites-off', []);

  // L'app AnimatedBG fournit son fond actuel par un second script, « Fond AnimatedBG ».
  // Les deux partagent le même contexte isolé, que les sites ne peuvent pas lire.
  const appWallpaper = globalThis.safariTranslucideFond || '';
  if (appWallpaper && appWallpaper !== wallpaperUrl) {
    wallpaperUrl = appWallpaper;
    GM.setValue('fond', appWallpaper); // les onglets déjà ouverts le reprennent quand on y revient
  }
  let active = false;

  /* ---------- Couleurs ---------- */

  const parseColor = (text) => {
    const m = /^rgba?\(([^)]+)\)/.exec(text);
    if (!m) return null; // espaces de couleur rares : on ne touche pas à l'élément
    const [r, g, b, a = '1'] = m[1].split(/[\s,/]+/).filter(Boolean);
    return { r: +r, g: +g, b: +b, a: a.endsWith('%') ? parseFloat(a) / 100 : +a };
  };
  const luminance = (c) => (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
  const isClose = (a, b) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 12;
  const rgba = (c, a) => `rgba(${c.r}, ${c.g}, ${c.b}, ${a.toFixed(3)})`;

  /* ---------- Fond d'écran ---------- */

  // Un <canvas> n'est pas bloqué par la politique de sécurité (CSP) des sites,
  // contrairement à une image de fond en CSS.
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const veil = document.createElement('div');
  for (const el of [canvas, veil]) {
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'all:initial;position:fixed;left:0;top:0;pointer-events:none;z-index:-2147483648;';
  }
  veil.style.setProperty('inset', '0');
  veil.style.setProperty('z-index', '-2147483647');

  let source = null; // ImageBitmap, ou null pour le dégradé par défaut

  const decodeWallpaper = async (dataUrl) => {
    if (!dataUrl) return null;
    try {
      const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));
      return await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    } catch { return null; }
  };

  const drawCover = (context, image, w, h) => {
    const k = Math.max(w / image.width, h / image.height);
    context.drawImage(image, (w - image.width * k) / 2, (h - image.height * k) / 2, image.width * k, image.height * k);
  };

  const drawDefault = (w, h) => {
    ctx.fillStyle = '#31307a';
    ctx.fillRect(0, 0, w, h);
    for (const [x, y, size, color] of [[0.15, 0.2, 0.6, '#3f8cff'], [0.85, 0.15, 0.55, '#a45cff'], [0.75, 0.9, 0.6, '#ff6f91'], [0.2, 0.95, 0.5, '#22c1c3']]) {
      const g = ctx.createRadialGradient(x * w, y * h, 0, x * w, y * h, size * w);
      g.addColorStop(0, color);
      g.addColorStop(1, color + '00');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
  };

  // Flou « boîte » répété 3 fois (proche d'un flou gaussien). ctx.filter n'est pas fiable dans Safari.
  const blur = (context, w, h, radius) => {
    const image = context.getImageData(0, 0, w, h);
    let from = image.data;
    let to = new Uint8ClampedArray(from.length);
    const pass = (lines, length, step, lineStep) => {
      for (let line = 0; line < lines; line++) {
        for (let ch = 0; ch < 3; ch++) {
          const at = (i) => line * lineStep + Math.min(length - 1, Math.max(0, i)) * step + ch;
          let sum = 0;
          for (let i = -radius; i <= radius; i++) sum += from[at(i)];
          for (let i = 0; i < length; i++) {
            to[at(i)] = sum / (2 * radius + 1);
            sum += from[at(i + radius + 1)] - from[at(i - radius)];
          }
        }
        for (let i = 0; i < length; i++) to[line * lineStep + i * step + 3] = 255;
      }
      [from, to] = [to, from];
    };
    for (let n = 0; n < 3; n++) {
      pass(h, w, 4, w * 4);
      pass(w, h, w * 4, 4);
    }
    image.data.set(from);
    context.putImageData(image, 0, 0);
  };

  const paintWallpaper = () => {
    const w = 320;
    const h = Math.max(1, Math.round((w * screen.height) / screen.width));
    canvas.width = w;
    canvas.height = h;
    if (source) drawCover(ctx, source, w, h);
    else drawDefault(w, h);
    const radius = Math.round(settings.flou / 7);
    if (radius > 0) blur(ctx, w, h, radius);
    canvas.style.setProperty('width', `${screen.width}px`);
    canvas.style.setProperty('height', `${screen.height}px`);
    frames = [];
    if (canAnimate() && !frameRequest) frameRequest = requestAnimationFrame(animate);
  };

  // Animation : quelques petites images du fond, floutées une seule fois puis fondues entre elles.
  const ANIMATION_WIDTH = 160;
  const appAnimation = globalThis.safariTranslucideAnimation || null;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let sheet = null;
  let frames = [];
  let frameRequest = 0;
  let lastDraw = 0;

  const canAnimate = () => active && sheet && settings.animer && wallpaperUrl === appWallpaper && !reducedMotion.matches;

  const getFrame = (index) => {
    if (frames[index]) return frames[index];
    const { columns, width, height } = appAnimation;
    const frame = document.createElement('canvas');
    frame.width = ANIMATION_WIDTH;
    frame.height = Math.max(1, Math.round((ANIMATION_WIDTH * screen.height) / screen.width));
    const context = frame.getContext('2d', { willReadFrequently: true });
    const k = Math.max(frame.width / width, frame.height / height);
    context.drawImage(sheet, (index % columns) * width, Math.floor(index / columns) * height, width, height,
      (frame.width - width * k) / 2, (frame.height - height * k) / 2, width * k, height * k);
    const radius = Math.round(settings.flou / 14);
    if (radius > 0) blur(context, frame.width, frame.height, radius);
    return (frames[index] = frame);
  };

  // requestAnimationFrame s'arrête tout seul quand l'onglet est caché.
  const animate = (now) => {
    frameRequest = 0;
    if (!canAnimate()) return;
    frameRequest = requestAnimationFrame(animate);
    if (now - lastDraw < 48) return; // environ 20 images par seconde
    lastDraw = now;
    // L'heure réelle sert de repère : tous les onglets montrent le même moment.
    const position = ((Date.now() / 1000) * appAnimation.fps) % appAnimation.count;
    const index = Math.floor(position);
    const current = getFrame(index);
    if (canvas.width !== current.width) { canvas.width = current.width; canvas.height = current.height; }
    ctx.globalAlpha = 1;
    ctx.drawImage(current, 0, 0);
    ctx.globalAlpha = position - index;
    ctx.drawImage(getFrame((index + 1) % appAnimation.count), 0, 0);
    ctx.globalAlpha = 1;
  };

  // Le fond reste fixe par rapport à l'écran quand on déplace la fenêtre.
  let lastPosition = '';
  const followWindow = () => {
    const local = (pos, size, origin) => (pos >= 0 && pos < size ? pos : pos - (origin || 0));
    const chrome = Math.max(0, window.outerHeight - window.innerHeight);
    const x = local(window.screenX, screen.width, screen.availLeft);
    const y = local(window.screenY, screen.height, screen.availTop) + chrome;
    // Ne jamais laisser un bord de la page sans fond.
    const clamp = (v, max) => Math.min(Math.max(v, 0), Math.max(0, max));
    const position = `translate(${-clamp(x, screen.width - window.innerWidth)}px, ${-clamp(y, screen.height - window.innerHeight)}px)`;
    if (position !== lastPosition) {
      lastPosition = position;
      canvas.style.setProperty('transform', position);
    }
  };
  setInterval(() => { if (active && !document.hidden) followWindow(); }, 100);

  /* ---------- Rendre la page translucide ---------- */

  const touched = new Map(); // élément -> { original, saved: [[propriété, valeur, priorité]] }
  let base = { r: 255, g: 255, b: 255, a: 1 };

  const override = (el, props, original = null) => {
    let entry = touched.get(el);
    if (!entry) touched.set(el, (entry = { original, saved: [] }));
    for (const [name, value] of Object.entries(props)) {
      if (!entry.saved.some(([n]) => n === name)) {
        entry.saved.push([name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)]);
      }
      el.style.setProperty(name, value, 'important');
    }
  };

  const restore = (el) => {
    const entry = touched.get(el);
    if (!entry) return;
    for (const [name, value, priority] of entry.saved) {
      if (value) el.style.setProperty(name, value, priority);
      else el.style.removeProperty(name);
    }
    touched.delete(el);
  };
  const restoreAll = () => { for (const el of [...touched.keys()]) restore(el); };

  const parentOf = (el) => el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);
  const colorBehind = (el) => {
    for (let p = parentOf(el); p; p = parentOf(p)) {
      const original = touched.get(p)?.original;
      if (original) return original;
    }
    return base;
  };

  function* walk(node) {
    if (node.nodeType !== 1 || node === canvas || node === veil || node === panelHost) return;
    if (!(node instanceof HTMLElement) || IGNORED.has(node.tagName)) return;
    yield node;
    if (node.shadowRoot) for (const child of node.shadowRoot.children) yield* walk(child);
    for (const child of node.children) yield* walk(child);
  }

  const alphaFor = (color) => {
    // Plus la couleur diffère du fond de la page, plus on la garde opaque : le texte reste lisible.
    const a = settings.voile / 100;
    return a + (1 - a) * Math.min(1, Math.abs(luminance(color) - luminance(base)) * 1.3);
  };

  const treat = (el) => {
    if (el === root || el === document.body || touched.has(el)) return;
    const box = el.getBoundingClientRect();
    if (box.width < 160 || box.height < 32 || box.width * box.height < 20000) return;
    const style = getComputedStyle(el);
    const color = parseColor(style.backgroundColor);
    if (!color || color.a < 0.9) return;
    if (style.backgroundImage.includes('url(')) return;

    const floating = style.position === 'fixed' || style.position === 'sticky' ||
      (style.position === 'absolute' && style.zIndex !== 'auto' && +style.zIndex > 0);
    if (floating) {
      // Menus, barres, fenêtres : du contenu passe dessous, donc effet verre dépoli.
      const props = { 'background-color': rgba(color, Math.max(0.8, alphaFor(color))) };
      // backdrop-filter déplacerait les enfants en position fixe : on l'évite dans ce cas.
      let hasFixedChild = false;
      for (const child of el.getElementsByTagName('*')) {
        if (getComputedStyle(child).position === 'fixed') { hasFixedChild = true; break; }
      }
      if (!hasFixedChild) props['-webkit-backdrop-filter'] = props['backdrop-filter'] = 'blur(24px) saturate(1.5)';
      else props['background-color'] = rgba(color, 0.96);
      override(el, props, color);
      return;
    }
    const same = isClose(color, colorBehind(el));
    override(el, { 'background-color': same ? 'transparent' : rgba(color, alphaFor(color)) }, color);
  };

  const scan = (node) => { for (const el of walk(node)) treat(el); };

  const findBase = () => {
    for (const el of [document.body, root]) {
      const c = el && parseColor(getComputedStyle(el).backgroundColor);
      if (c && c.a > 0.5) return c;
    }
    // Pas de couleur sur <body> : on prend le premier grand conteneur de la page.
    for (const el of walk(document.body)) {
      const box = el.getBoundingClientRect();
      if (box.width < innerWidth * 0.9 || box.height < innerHeight * 0.9) continue;
      const style = getComputedStyle(el);
      const c = parseColor(style.backgroundColor);
      if (c && c.a > 0.9 && style.position !== 'fixed') return c;
    }
    veil.style.setProperty('background-color', 'Canvas'); // blanc, ou noir si le site est en mode sombre
    return parseColor(getComputedStyle(veil).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  };

  const fullScan = () => {
    if (!active || !document.body) return;
    // Sans ça, une transition CSS nous ferait lire une couleur intermédiaire.
    const frozen = [root, document.body, ...touched.keys()].filter((el) => el.isConnected)
      .map((el) => [el, el.style.getPropertyValue('transition'), el.style.getPropertyPriority('transition')]);
    for (const [el] of frozen) el.style.setProperty('transition', 'none', 'important');
    restoreAll();

    if (canvas.parentNode !== root) root.append(canvas, veil);
    base = findBase();
    veil.style.setProperty('background-color', rgba(base, settings.voile / 100));
    for (const el of [root, document.body]) {
      if (getComputedStyle(el).backgroundImage.includes('url(')) continue;
      override(el, { background: 'transparent' });
    }
    scan(document.body);

    for (const [el] of frozen) getComputedStyle(el).backgroundColor;
    for (const [el, value, priority] of frozen) {
      if (value) el.style.setProperty('transition', value, priority);
      else el.style.removeProperty('transition');
    }
    themeObserver.takeRecords();
  };

  let fullTimer = 0;
  const scheduleFull = (delay = 120) => { clearTimeout(fullTimer); fullTimer = setTimeout(fullScan, delay); };

  const pending = new Set();
  let pendingTimer = 0;
  const flushPending = () => {
    pendingTimer = 0;
    if (!active) return;
    for (const el of touched.keys()) if (!el.isConnected) touched.delete(el);
    const nodes = [...pending];
    pending.clear();
    for (const node of nodes) if (node.isConnected) scan(node);
  };

  const contentObserver = new MutationObserver((records) => {
    if (document.body && !touched.has(document.body)) scheduleFull(0); // <body> vient d'apparaître ou a été remplacé
    if (canvas.parentNode !== root) scheduleFull(0);
    for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) pending.add(node);
    if (pending.size && !pendingTimer) pendingTimer = setTimeout(flushPending, 80);
  });
  // Changement de thème du site (clair / sombre).
  const themeObserver = new MutationObserver(() => scheduleFull());
  const themeQuery = matchMedia('(prefers-color-scheme: dark)');
  const onThemeChange = () => scheduleFull();
  const onLoad = () => scheduleFull(0);
  const onResize = () => { followWindow(); scheduleFull(300); };

  const start = () => {
    if (active) return;
    active = true;
    paintWallpaper();
    followWindow();
    contentObserver.observe(root, { childList: true, subtree: true });
    const attributeFilter = ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode', 'dark', 'theme'];
    themeObserver.observe(root, { attributes: true, attributeFilter });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter });
    themeQuery.addEventListener('change', onThemeChange);
    addEventListener('resize', onResize);
    addEventListener('load', onLoad);
    fullScan();
  };

  const stop = () => {
    active = false;
    clearTimeout(fullTimer);
    contentObserver.disconnect();
    themeObserver.disconnect();
    themeQuery.removeEventListener('change', onThemeChange);
    removeEventListener('resize', onResize);
    removeEventListener('load', onLoad);
    restoreAll();
    canvas.remove();
    veil.remove();
  };

  /* ---------- Panneau de réglages ---------- */

  let panelHost = null;

  const make = (tag, css, props = {}) => {
    const el = document.createElement(tag);
    el.style.cssText = css;
    return Object.assign(el, props);
  };

  const importWallpaper = async (file) => {
    const image = await createImageBitmap(file);
    const k = Math.min(1, WALLPAPER_WIDTH / image.width);
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(image.width * k));
    small.height = Math.max(1, Math.round(image.height * k));
    small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
    wallpaperUrl = small.toDataURL('image/jpeg', 0.85);
    source = await decodeWallpaper(wallpaperUrl);
    await GM.setValue('fond', wallpaperUrl);
  };

  const togglePanel = () => {
    if (panelHost) { panelHost.remove(); panelHost = null; return; }
    panelHost = make('div', 'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;');
    const box = make('div', 'box-sizing:border-box;width:280px;padding:16px;border-radius:16px;background:rgba(30,30,36,.82);color:#fff;font:13px/1.4 -apple-system,system-ui,sans-serif;-webkit-backdrop-filter:blur(24px);backdrop-filter:blur(24px);box-shadow:0 12px 40px rgba(0,0,0,.4);display:grid;gap:12px;');
    const title = make('strong', 'font-size:15px;', { textContent: 'Safari translucide' });
    const status = make('div', 'opacity:.75;min-height:1.4em;', { textContent: wallpaperUrl ? '' : 'Choisis ton fond d’écran pour commencer.' });

    const label = (text, input) => {
      const el = make('label', 'display:grid;gap:4px;', { textContent: text });
      el.append(input);
      return el;
    };
    const file = make('input', 'font:12px system-ui;color:#fff;width:100%;', { type: 'file', accept: 'image/*' });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      status.textContent = 'Chargement…';
      try {
        await importWallpaper(file.files[0]);
        if (active) paintWallpaper();
        status.textContent = 'Fond enregistré pour tous les sites.';
      } catch {
        status.textContent = 'Image illisible. Essaie un JPG ou un PNG.';
      }
    });

    const slider = (key, max, onInput) => {
      const input = make('input', 'width:100%;margin:0;', { type: 'range', min: 0, max });
      input.value = settings[key];
      input.addEventListener('input', () => { settings[key] = +input.value; if (active) onInput(); });
      input.addEventListener('change', () => GM.setValue('reglages', settings));
      return input;
    };

    const motion = make('input', 'margin:0 8px 0 0;', { type: 'checkbox', checked: settings.animer });
    motion.addEventListener('change', () => {
      settings.animer = motion.checked;
      if (active) paintWallpaper();
      GM.setValue('reglages', settings);
    });
    const motionLabel = make('label', 'display:flex;align-items:center;');
    motionLabel.append(motion, 'Animer le fond');

    const site = make('input', 'margin:0 8px 0 0;', { type: 'checkbox', checked: active });
    site.addEventListener('change', async () => {
      const on = site.checked;
      on ? start() : stop();
      const latest = await load('sites-off', []);
      disabledSites = latest.filter((h) => h !== location.hostname);
      if (!on) disabledSites.push(location.hostname);
      await GM.setValue('sites-off', disabledSites);
    });
    const siteLabel = make('label', 'display:flex;align-items:center;');
    siteLabel.append(site, 'Activer sur ce site');

    const close = make('button', 'font:600 13px system-ui;padding:8px;border:0;border-radius:8px;background:rgba(255,255,255,.18);color:#fff;cursor:pointer;', { textContent: 'Fermer' });
    close.addEventListener('click', togglePanel);

    box.append(title, appWallpaper ? make('div', '', { textContent: 'Fond synchronisé avec AnimatedBG ✓' }) : label('Fond d’écran', file), label('Flou', slider('flou', 100, paintWallpaper)),
      label('Opacité de la page', slider('voile', 95, () => scheduleFull(60))),
      ...(sheet ? [motionLabel] : []), siteLabel, status, close);
    panelHost.attachShadow({ mode: 'open' }).append(box);
    root.append(panelHost);
  };

  // Bouton des réglages : visible tant qu'aucun fond n'est choisi, puis seulement
  // quand la souris va dans le coin en bas à gauche. Pas de raccourci clavier, donc pas de conflit.
  const buttonHost = make('div', 'all:initial;position:fixed;left:12px;bottom:12px;z-index:2147483647;display:none;');
  const button = make('button', 'all:initial;box-sizing:border-box;width:36px;height:36px;border-radius:50%;background:rgba(30,30,36,.82);color:#fff;font:18px/36px system-ui;text-align:center;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.35);', { textContent: '◐', title: 'Réglages de Safari translucide' });
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', togglePanel);
  buttonHost.attachShadow({ mode: 'open' }).append(button);

  const showButton = (visible) => {
    if (visible && buttonHost.parentNode !== root) root.append(buttonHost);
    buttonHost.style.setProperty('display', visible ? 'block' : 'none');
  };
  addEventListener('mousemove', (event) => {
    const fromBottom = innerHeight - event.clientY;
    if (event.clientX < 60 && fromBottom < 60) showButton(true);
    else if (wallpaperUrl && (event.clientX > 120 || fromBottom > 120)) showButton(false);
  }, { capture: true, passive: true });

  // Reprend les réglages changés dans un autre onglet.
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return;
    const [newSettings, newUrl, newSites] = await Promise.all([load('reglages', {}), load('fond', ''), load('sites-off', [])]);
    const merged = { ...DEFAULTS, ...newSettings };
    const changed = newUrl !== wallpaperUrl || JSON.stringify(merged) !== JSON.stringify(settings);
    settings = merged;
    disabledSites = newSites;
    if (newUrl !== wallpaperUrl) { wallpaperUrl = newUrl; source = await decodeWallpaper(newUrl); }
    const wanted = !disabledSites.includes(location.hostname);
    if (wanted && !active) start();
    else if (!wanted && active) stop();
    else if (active && changed) { paintWallpaper(); fullScan(); }
  });

  source = await decodeWallpaper(wallpaperUrl);
  if (appAnimation) sheet = await decodeWallpaper(appAnimation.src);
  if (!disabledSites.includes(location.hostname)) start();
  if (!wallpaperUrl) showButton(true);
  document.addEventListener('DOMContentLoaded', () => {
    if (!wallpaperUrl) showButton(true);
    if (!active) return;
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode'] });
    fullScan();
  });
})();
