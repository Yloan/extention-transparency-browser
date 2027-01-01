// ==UserScript==
// @name         Safari translucide
// @description  Affiche l'image, le GIF ou la vidéo de ton choix, flouté, derrière les sites web. Réglages : bouton en bas à gauche de la page.
// @version      2.0.0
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
  let root = document.documentElement;
  if (!(root instanceof HTMLElement)) return; // XML, SVG, etc.

  const DEFAULTS = { flou: 20, voile: 55, animer: true };
  const WALLPAPER_WIDTH = 1280;
  const IGNORED = new Set(['IMG', 'VIDEO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'PICTURE', 'SCRIPT', 'STYLE', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

  // Userscripts ne répond pas toujours : sans limite de temps, rien ne s'afficherait.
  const TOO_LATE = Symbol('trop tard');
  let storageWasSlow = false;
  const load = async (key, fallback) => {
    const late = new Promise((resolve) => setTimeout(resolve, 1500, TOO_LATE));
    try {
      const value = await Promise.race([GM.getValue(key, fallback), late]);
      if (value === TOO_LATE) storageWasSlow = true;
      return value === TOO_LATE ? fallback : value ?? fallback;
    } catch { return fallback; }
  };

  const loadAll = () => Promise.all([load('reglages', {}), load('fond', ''), load('animation', null), load('sites-off', [])]);
  let [settings, wallpaperUrl, animation, disabledSites] = await loadAll();
  settings = { ...DEFAULTS, ...settings };

  let active = false;

  /* ---------- Couleurs ---------- */

  // Les sites récents utilisent oklch(), lab(), color()… : un pixel dessiné donne l'équivalent en RVB.
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const converted = new Map();
  const convertColor = (text) => {
    if (!converted.has(text)) {
      if (converted.size > 500) converted.clear();
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = 'rgba(0, 0, 0, 0)';
      pixel.fillStyle = text;
      pixel.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
      converted.set(text, { r, g, b, a: a / 255 });
    }
    return converted.get(text);
  };
  const parseColor = (text) => {
    const m = /^rgba?\(([^)]+)\)/.exec(text);
    if (!m) return convertColor(text);
    const [r, g, b, a = '1'] = m[1].split(/[\s,/]+/).filter(Boolean);
    return { r: +r, g: +g, b: +b, a: a.endsWith('%') ? parseFloat(a) / 100 : +a };
  };
  const COLORS = /(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*\)/g;
  // Couleur d'ensemble d'un élément : son fond uni, ou la moyenne de son dégradé.
  const surfaceColor = (style) => {
    if (style.backgroundImage.includes('gradient(')) {
      const stops = (style.backgroundImage.match(COLORS) || []).map(parseColor).filter((c) => c.a > 0.9);
      const mean = (ch) => Math.round(stops.reduce((sum, c) => sum + c[ch], 0) / stops.length);
      if (stops.length) return { r: mean('r'), g: mean('g'), b: mean('b'), a: 1 };
    }
    return parseColor(style.backgroundColor);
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
    el.style.cssText = 'all:initial;position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:-2147483648;';
  }
  canvas.style.setProperty('object-fit', 'cover'); // remplit la page sans déformer
  veil.style.setProperty('z-index', '-2147483647');

  let source = null; // ImageBitmap, ou null pour le dégradé par défaut

  const decodeWallpaper = async (dataUrl) => {
    if (!dataUrl) return null;
    try {
      const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0));
      return await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    } catch { return null; }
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
    const w = settings.flou < 15 ? 960 : 320; // flouté, un petit format suffit
    const h = Math.max(1, Math.round(source ? (w * source.height) / source.width : (w * 10) / 16));
    canvas.width = w;
    canvas.height = h;
    if (source) ctx.drawImage(source, 0, 0, w, h);
    else drawDefault(w, h);
    const radius = Math.round((settings.flou / 7) * (w / 320));
    if (radius > 0) blur(ctx, w, h, radius);
    frames = [];
    startAnimation();
  };

  // Animation : quelques petites images du fond, floutées une seule fois puis fondues entre elles.
  // Elles sont rangées dans une seule grande image, la « planche » :
  // animation = { columns, count, width, height, duration, src }.
  const ANIMATION_SIZE = 192;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let sheet = null;
  let frames = [];
  let frameRequest = 0;
  let lastDraw = 0;

  const canAnimate = () => active && sheet && settings.animer && !reducedMotion.matches;
  const startAnimation = () => {
    lastDraw = 0;
    if (canAnimate() && !frameRequest) frameRequest = requestAnimationFrame(animate);
  };

  // La planche prend de la mémoire : seuls les onglets affichés la gardent.
  const updateSheet = async () => {
    const wanted = !document.hidden && settings.animer ? animation : null;
    if (sheet?.from === wanted?.src) return;
    sheet?.image.close();
    sheet = null;
    frames = [];
    if (!wanted) return;
    const image = await decodeWallpaper(wanted.src);
    if (!image) return;
    if (wanted !== animation || document.hidden || sheet) { image.close(); return; } // changé entre-temps
    sheet = { image, from: wanted.src, ...wanted };
    startAnimation();
  };

  const getFrame = (index) => {
    if (frames[index]) return frames[index];
    const { image, columns, width, height } = sheet;
    const frame = document.createElement('canvas');
    frame.width = width;
    frame.height = height;
    const context = frame.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, (index % columns) * width, Math.floor(index / columns) * height, width, height, 0, 0, width, height);
    const radius = Math.round(settings.flou / 12);
    if (radius > 0) blur(context, width, height, radius);
    return (frames[index] = frame);
  };

  // requestAnimationFrame s'arrête tout seul quand l'onglet est caché.
  const animate = (now) => {
    frameRequest = 0;
    if (!canAnimate()) return;
    frameRequest = requestAnimationFrame(animate);
    if (lastDraw && now - lastDraw < 30) return; // 30 images par seconde
    lastDraw = now;
    const { count, duration } = sheet;
    const position = (((Date.now() / 1000) % duration) / duration) * count;
    const index = Math.min(Math.floor(position), count - 1);
    const current = getFrame(index);
    if (canvas.width !== current.width || canvas.height !== current.height) {
      canvas.width = current.width;
      canvas.height = current.height;
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(current, 0, 0);
    ctx.globalAlpha = position - index;
    ctx.drawImage(getFrame((index + 1) % count), 0, 0);
    ctx.globalAlpha = 1;
  };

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
    if (style.backgroundImage.includes('url(')) return;
    const color = parseColor(style.backgroundColor);
    if (style.backgroundImage.includes('gradient(') && box.width > innerWidth / 2 && box.height > 200 &&
        !`${style.backgroundClip} ${style.webkitBackgroundClip}`.includes('text')) {
      // Grand dégradé : mêmes couleurs, mais translucides.
      const gradient = style.backgroundImage.replace(COLORS, (text) => {
        const c = parseColor(text);
        return rgba(c, c.a * alphaFor(c));
      });
      const props = { 'background-image': gradient };
      if (color.a > 0) props['background-color'] = 'transparent';
      override(el, props, color.a > 0.9 ? color : null);
      return;
    }
    if (color.a < 0.9) return;

    const floating = style.position === 'fixed' || style.position === 'sticky' ||
      (style.position === 'absolute' && style.zIndex !== 'auto' && +style.zIndex > 0);
    if (floating) {
      // Menus, barres, fenêtres : du contenu passe dessous, donc effet verre dépoli.
      const props = { 'background-color': rgba(color, Math.max((1 + settings.voile / 100) / 2, alphaFor(color))) };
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
      const c = el && surfaceColor(getComputedStyle(el));
      if (c && c.a > 0.5) return c;
    }
    // Pas de couleur sur <body> : on prend le premier grand conteneur de la page.
    for (const el of walk(document.body)) {
      const box = el.getBoundingClientRect();
      if (box.width < innerWidth * 0.9 || box.height < innerHeight * 0.9) continue;
      const style = getComputedStyle(el);
      const c = surfaceColor(style);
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
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        // Une feuille de style ajoutée en cours de route peut changer toutes les couleurs.
        if (node.tagName === 'STYLE') scheduleFull(300);
        else if (node.tagName === 'LINK') node.addEventListener('load', () => scheduleFull(100), { once: true });
        else pending.add(node);
      }
    }
    if (pending.size && !pendingTimer) pendingTimer = setTimeout(flushPending, 80);
  });
  // Changement de thème du site (clair / sombre).
  const themeObserver = new MutationObserver(() => scheduleFull());
  const themeQuery = matchMedia('(prefers-color-scheme: dark)');
  const onThemeChange = () => scheduleFull();
  const onLoad = () => scheduleFull(0);
  const onClick = () => scheduleFull(400); // menus et onglets ouverts au clic, sans nouvel élément
  const onResize = () => scheduleFull(300);

  const start = () => {
    if (active) return;
    active = true;
    paintWallpaper();
    contentObserver.observe(root, { childList: true, subtree: true });
    const attributeFilter = ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode', 'dark', 'theme'];
    themeObserver.observe(root, { attributes: true, attributeFilter });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter });
    themeQuery.addEventListener('change', onThemeChange);
    addEventListener('resize', onResize);
    addEventListener('load', onLoad);
    addEventListener('click', onClick, { capture: true, passive: true });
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
    removeEventListener('click', onClick, { capture: true });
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

  const shrink = (image, width, height, limit) => {
    const k = Math.min(1, limit / width);
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(width * k));
    small.height = Math.max(1, Math.round(height * k));
    small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
    return small.toDataURL('image/jpeg', 0.85);
  };

  const MAX_SECONDS = 30; // au-delà, seul le début est gardé
  const FRAMES_PER_SECOND = 8; // les images sont fondues entre elles, donc 8 suffisent

  // `show(t)` renvoie de quoi dessiner l'image du fond à la seconde t ; les t vont en croissant.
  const makeAnimation = async ({ width, height, duration, show }, onProgress) => {
    const length = Math.min(duration, MAX_SECONDS);
    const count = Math.max(2, Math.round(length * FRAMES_PER_SECOND));
    const k = ANIMATION_SIZE / Math.max(width, height);
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    const columns = 8;
    const board = document.createElement('canvas');
    board.width = columns * w;
    board.height = Math.ceil(count / columns) * h;
    const context = board.getContext('2d');
    let poster = '';
    for (let i = 0; i < count; i++) {
      const image = await show((i * length) / count);
      poster ||= shrink(image, width, height, WALLPAPER_WIDTH);
      context.drawImage(image, (i % columns) * w, Math.floor(i / columns) * h, w, h);
      onProgress(Math.round(((i + 1) / count) * 100));
    }
    return { poster, animation: { columns, count, width: w, height: h, duration: length, src: board.toDataURL('image/jpeg', 0.7) } };
  };

  const within = (ms, start) => new Promise((resolve, reject) => {
    setTimeout(reject, ms, new Error('trop long'));
    start(resolve, reject);
  });

  const openVideo = async (file, holder) => {
    const url = URL.createObjectURL(file);
    const video = make('video', 'width:100%;border-radius:8px;', { muted: true, playsInline: true, preload: 'auto' });
    const close = () => { video.remove(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); };
    try {
      // Safari ne décode que les vidéos présentes dans la page : elle sert aussi d'aperçu.
      holder.append(video);
      await within(15000, (resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = reject;
        video.src = url;
        video.load();
      });
      if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error('durée inconnue');
      // Une courte lecture force Safari à afficher les images demandées ensuite.
      await video.play().catch(() => {});
      video.pause();
    } catch (error) { close(); throw error; }
    const show = (time) => within(10000, (resolve, reject) => {
      video.onerror = reject;
      video.onseeked = () => {
        // L'image est prête quand elle est affichée, parfois un peu après « seeked ».
        const ready = () => resolve(video);
        video.requestVideoFrameCallback?.(ready);
        setTimeout(ready, 60);
      };
      // Un écart minuscule : se placer là où l'on est déjà n'envoie pas toujours « seeked ».
      video.currentTime = Math.min(time + 0.001, video.duration);
    });
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, show, close };
  };

  // Lecteur de GIF : Safari ne donne pas accès aux images d'un GIF animé.
  const openGif = (bytes) => {
    const word = (i) => bytes[i] | (bytes[i + 1] << 8);
    const width = word(6);
    const height = word(8);
    const table = (at, flags) => bytes.subarray(at, at + 3 * (2 << (flags & 7)));
    let at = 13;
    let globalTable = null;
    if (bytes[10] & 0x80) { globalTable = table(at, bytes[10]); at += globalTable.length; }
    const skipBlocks = (i) => { while (bytes[i]) i += bytes[i] + 1; return i + 1; };
    const images = [];
    let control = { delay: 0.1, disposal: 0, transparent: -1 };
    let duration = 0;
    while (at < bytes.length && bytes[at] !== 0x3b) {
      if (bytes[at] === 0x21) {
        if (bytes[at + 1] === 0xf9) {
          const flags = bytes[at + 3];
          const delay = word(at + 4);
          // Comme les navigateurs : un délai quasi nul vaut 1/10 de seconde.
          control = { delay: delay < 2 ? 0.1 : delay / 100, disposal: (flags >> 2) & 7, transparent: flags & 1 ? bytes[at + 6] : -1 };
        }
        at = skipBlocks(at + 2);
      } else if (bytes[at] === 0x2c) {
        const flags = bytes[at + 9];
        const image = { ...control, x: word(at + 1), y: word(at + 3), w: word(at + 5), h: word(at + 7), interlaced: flags & 0x40, colors: globalTable };
        at += 10;
        if (flags & 0x80) { image.colors = table(at, flags); at += image.colors.length; }
        image.data = at;
        at = skipBlocks(at + 1);
        duration += image.delay;
        image.end = duration;
        images.push(image);
        control = { delay: 0.1, disposal: 0, transparent: -1 };
      } else break; // fin abîmée : on garde ce qui a été lu
    }

    // Décompression LZW : renvoie un numéro de couleur par pixel.
    const unpack = ({ data, w, h }) => {
      const out = new Uint8Array(w * h);
      const minimum = bytes[data];
      const clear = 1 << minimum;
      const prefix = new Uint16Array(4096);
      const suffix = new Uint8Array(4096);
      const stack = new Uint8Array(4097);
      for (let i = 0; i < clear; i++) suffix[i] = i;
      let size = minimum + 1;
      let next = clear + 2;
      let previous = -1;
      let first = 0;
      let bits = 0;
      let held = 0;
      let filled = 0;
      for (let i = data + 1; bytes[i]; i += bytes[i] + 1) {
        for (let j = i + 1; j <= i + bytes[i]; j++) {
          bits |= bytes[j] << held;
          held += 8;
          while (held >= size) {
            const code = bits & ((1 << size) - 1);
            bits >>>= size;
            held -= size;
            if (code === clear) { size = minimum + 1; next = clear + 2; previous = -1; continue; }
            if (code === clear + 1 || filled >= out.length) return out;
            if (previous < 0 ? code >= clear : code > next) return out; // données abîmées
            let depth = 0;
            let current = code;
            if (previous >= 0 && code === next) { stack[depth++] = first; current = previous; }
            while (current >= clear) { stack[depth++] = suffix[current]; current = prefix[current]; }
            first = suffix[current];
            stack[depth++] = first;
            while (depth) out[filled++] = stack[--depth];
            if (previous >= 0 && next < 4096) {
              prefix[next] = previous;
              suffix[next++] = first;
              if (next === 1 << size && size < 12) size++;
            }
            previous = code;
          }
        }
      }
      return out;
    };

    const screenCanvas = document.createElement('canvas');
    screenCanvas.width = width;
    screenCanvas.height = height;
    const context = screenCanvas.getContext('2d', { willReadFrequently: true });
    let drawn = -1;
    let cleanUp = () => {};
    const draw = (image) => {
      cleanUp();
      const { x, y, w, h, disposal } = image;
      const area = context.getImageData(x, y, w, h);
      const before = disposal === 3 ? context.getImageData(x, y, w, h) : null;
      cleanUp = disposal === 2 ? () => context.clearRect(x, y, w, h) : before ? () => context.putImageData(before, x, y) : () => {};
      const indexes = unpack(image);
      const rows = [];
      if (image.interlaced) for (const [from, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let row = from; row < h; row += step) rows.push(row);
      for (let line = 0; line < h; line++) {
        const row = rows[line] ?? line;
        for (let column = 0; column < w; column++) {
          const index = indexes[line * w + column];
          if (index === image.transparent) continue;
          const to = (row * w + column) * 4;
          area.data[to] = image.colors[index * 3];
          area.data[to + 1] = image.colors[index * 3 + 1];
          area.data[to + 2] = image.colors[index * 3 + 2];
          area.data[to + 3] = 255;
        }
      }
      context.putImageData(area, x, y);
    };
    const show = async (time) => {
      await new Promise((resolve) => setTimeout(resolve)); // laisse la page respirer
      while (drawn < images.length - 1 && (drawn < 0 || images[drawn].end <= time)) draw(images[++drawn]);
      return screenCanvas;
    };
    return { width, height, duration, count: images.length, show, close: () => {} };
  };

  const importWallpaper = async (file, holder, onProgress) => {
    let media = null;
    if (file.type.startsWith('video/')) media = await openVideo(file, holder);
    else if (file.type === 'image/gif') {
      media = openGif(new Uint8Array(await file.arrayBuffer()));
      if (media.count < 2) media = null; // GIF fixe
    }
    let made = { poster: '', animation: null };
    if (media) {
      try { made = await makeAnimation(media, onProgress); } finally { media.close(); }
    } else {
      const image = await createImageBitmap(file);
      made.poster = shrink(image, image.width, image.height, WALLPAPER_WIDTH);
    }
    await GM.setValue('animation', made.animation);
    await GM.setValue('fond', made.poster);
    wallpaperUrl = made.poster;
    animation = made.animation;
    source = await decodeWallpaper(wallpaperUrl);
    await updateSheet();
  };

  const togglePanel = () => {
    if (panelHost) { panelHost.remove(); panelHost = null; return; }
    panelHost = make('div', 'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;');
    const box = make('div', 'box-sizing:border-box;width:280px;padding:16px;border-radius:16px;background:rgba(30,30,36,.82);color:#fff;font:13px/1.4 -apple-system,system-ui,sans-serif;-webkit-backdrop-filter:blur(24px);backdrop-filter:blur(24px);box-shadow:0 12px 40px rgba(0,0,0,.4);display:grid;gap:12px;');
    const title = make('strong', 'font-size:15px;', { textContent: 'Safari translucide' });
    const status = make('div', 'opacity:.75;min-height:1.4em;', { textContent: wallpaperUrl ? '' : 'Choisis une image, un GIF ou une vidéo pour commencer.' });

    const label = (text, input) => {
      const el = make('label', 'display:grid;gap:4px;', { textContent: text });
      el.append(input);
      return el;
    };
    const preview = make('div', '');
    const file = make('input', 'font:12px system-ui;color:#fff;width:100%;', { type: 'file', accept: 'image/*,video/*' });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      const chosen = file.files[0];
      const isVideo = chosen.type.startsWith('video/');
      status.textContent = 'Chargement…';
      file.disabled = true;
      try {
        await importWallpaper(chosen, preview, (percent) => { status.textContent = `Préparation de l’animation… ${percent} %`; });
        if (active) paintWallpaper();
        motionLabel.style.setProperty('display', animation ? 'flex' : 'none');
        status.textContent = 'Fond enregistré pour tous les sites.';
      } catch {
        status.textContent = isVideo
          ? 'Vidéo illisible ici. Réessaie depuis ta page d’accueil, ou avec un MP4.'
          : 'Image illisible. Essaie un JPG, un PNG ou un GIF.';
      }
      file.disabled = false;
    });

    const slider = (text, key, onInput) => {
      const value = make('span', 'float:right;opacity:.75;', { textContent: `${settings[key]} %` });
      const input = make('input', 'width:100%;margin:0;', { type: 'range', min: 0, max: 100 });
      input.value = settings[key];
      input.addEventListener('input', () => { settings[key] = +input.value; value.textContent = `${input.value} %`; if (active) onInput(); });
      input.addEventListener('change', () => GM.setValue('reglages', settings));
      const el = make('label', 'display:block;', { textContent: text });
      el.append(value, input);
      return el;
    };
    const applyOpacity = () => {
      veil.style.setProperty('background-color', rgba(base, settings.voile / 100)); // visible tout de suite
      scheduleFull(60);
    };

    const motion = make('input', 'margin:0 8px 0 0;', { type: 'checkbox', checked: settings.animer });
    motion.addEventListener('change', () => {
      settings.animer = motion.checked;
      updateSheet();
      if (active) paintWallpaper();
      GM.setValue('reglages', settings);
    });
    const motionLabel = make('label', `display:${animation ? 'flex' : 'none'};align-items:center;`);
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

    box.append(title,
      slider('Opacité', 'voile', applyOpacity),
      slider('Flou', 'flou', paintWallpaper),
      label('Fond : image, GIF ou vidéo', file), preview,
      motionLabel, siteLabel, status, close);
    panelHost.attachShadow({ mode: 'open' }).append(box);
    root.append(panelHost);
  };

  // Bouton des réglages : visible tant qu'aucun fond n'est choisi, puis seulement
  // quand la souris approche du coin en bas à gauche. Pas de raccourci clavier, donc pas de conflit.
  const buttonHost = make('div', 'all:initial;position:fixed;left:12px;bottom:12px;z-index:2147483647;');
  buttonHost.style.setProperty('display', 'block', 'important');
  const button = make('button', 'all:initial;box-sizing:border-box;width:36px;height:36px;border-radius:50%;background:rgba(30,30,36,.82);color:#fff;font:18px/36px system-ui;text-align:center;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.35);opacity:1;transition:opacity .15s;', { textContent: '◐', title: 'Réglages de Safari translucide' });
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', togglePanel);
  buttonHost.attachShadow({ mode: 'open' }).append(button);

  // Le bouton caché reste en place, transparent : le survoler suffit à le montrer, même si un
  // cadre (iframe) de la page garde les mouvements de la souris pour lui.
  let isNear = false;
  let isHovered = false;
  const updateButton = () => {
    const visible = !wallpaperUrl || isNear || isHovered || panelHost;
    button.style.setProperty('opacity', visible ? '1' : '0');
  };
  for (const type of ['mouseenter', 'focus']) button.addEventListener(type, () => { isHovered = true; updateButton(); });
  for (const type of ['mouseleave', 'blur']) button.addEventListener(type, () => { isHovered = false; updateButton(); });
  // Certains sites reconstruisent toute la page et effacent le bouton : on le remet.
  const keepButton = () => {
    if (document.documentElement && document.documentElement !== root) {
      const wasActive = active;
      if (wasActive) stop();
      root = document.documentElement;
      if (wasActive) start();
    }
    if (buttonHost.parentNode !== root) root.append(buttonHost);
    updateButton();
  };
  keepButton();
  setInterval(() => { if (!document.hidden) keepButton(); }, 1000);
  addEventListener('beforeprint', () => buttonHost.remove());

  addEventListener('mousemove', (event) => {
    const reach = isNear ? 200 : 120;
    const near = event.clientX < reach && innerHeight - event.clientY < reach;
    if (near !== isNear) { isNear = near; updateButton(); }
  }, { capture: true, passive: true });

  // Reprend les réglages changés dans un autre onglet.
  const refresh = async () => {
    if (document.hidden) { updateSheet(); return; }
    storageWasSlow = false;
    const [newSettings, newUrl, newAnimation, newSites] = await loadAll();
    if (storageWasSlow) { updateSheet(); return; } // valeurs par défaut : on garde celles qu'on a
    const merged = { ...DEFAULTS, ...newSettings };
    const changed = newUrl !== wallpaperUrl || JSON.stringify(merged) !== JSON.stringify(settings);
    settings = merged;
    disabledSites = newSites;
    if (newAnimation?.src !== animation?.src) animation = newAnimation;
    if (newUrl !== wallpaperUrl) { wallpaperUrl = newUrl; source = await decodeWallpaper(newUrl); }
    const wanted = !disabledSites.includes(location.hostname);
    if (wanted && !active) start();
    else if (!wanted && active) stop();
    else if (active && changed) { paintWallpaper(); fullScan(); }
    updateSheet();
  };
  document.addEventListener('visibilitychange', refresh);
  if (storageWasSlow) setTimeout(refresh, 3000);

  // Safari peut effacer les données d'un site après 7 jours sans clic dessus : on garde une copie
  // des favoris de notre page d'accueil.
  if (location.href.startsWith('https://yloan.github.io/extention-transparency-browser/')) {
    const save = () => GM.setValue('favoris', localStorage.getItem('favoris'));
    addEventListener('favoris-modifies', save);
    if (localStorage.getItem('favoris')) save();
    else {
      load('favoris', null).then((saved) => {
        if (!saved || localStorage.getItem('favoris')) return;
        localStorage.setItem('favoris', saved);
        dispatchEvent(new Event('favoris-restaures'));
      });
    }
  }

  source = await decodeWallpaper(wallpaperUrl);
  if (!disabledSites.includes(location.hostname)) start();
  updateSheet();
  document.addEventListener('DOMContentLoaded', () => {
    if (!active) return;
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode'] });
    fullScan();
  });
})();
