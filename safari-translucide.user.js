// ==UserScript==
// @name         Safari translucide
// @description  Affiche ton fond d'écran flouté derrière les sites web. Réglages : bouton en bas à gauche de la page.
// @version      1.8.1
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

  const loadAll = () => Promise.all([load('reglages', {}), load('fond', ''), load('sites-off', [])]);
  let [settings, wallpaperUrl, disabledSites] = await loadAll();
  settings = { ...DEFAULTS, ...settings };

  // L'app AnimatedBG fournit son fond actuel par un second script, « Fond AnimatedBG ».
  // Les deux partagent le même contexte isolé, que les sites ne peuvent pas lire.
  const appWallpaper = globalThis.safariTranslucideFond || '';
  if (appWallpaper && appWallpaper !== wallpaperUrl) {
    wallpaperUrl = appWallpaper;
    GM.setValue('fond', appWallpaper); // les onglets déjà ouverts le reprennent quand on y revient
  }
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
    const w = settings.flou < 15 ? 960 : 320; // flouté, un petit format suffit
    const h = Math.max(1, Math.round((w * screen.height) / screen.width));
    canvas.width = w;
    canvas.height = h;
    if (source) drawCover(ctx, source, w, h);
    else drawDefault(w, h);
    const radius = Math.round((settings.flou / 7) * (w / 320));
    if (radius > 0) blur(ctx, w, h, radius);
    followWindow();
    frames = [];
    lastDraw = 0;
    if (canAnimate() && !frameRequest) frameRequest = requestAnimationFrame(animate);
  };

  // Animation : quelques petites images du fond, floutées une seule fois puis fondues entre elles.
  const ANIMATION_WIDTH = 160;
  const appAnimation = globalThis.safariTranslucideAnimation || null;
  // Moment où le fond du bureau s'est arrêté (pause, batterie), ou null s'il bouge.
  const appPause = globalThis.safariTranslucidePause ?? null;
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
    if (appPause === null) frameRequest = requestAnimationFrame(animate);
    if (lastDraw && now - lastDraw < 30) return; // 30 images par seconde, comme le bureau
    lastDraw = now;
    // L'heure du Mac sert de repère, comme dans AnimatedBG : le bureau et tous les onglets
    // montrent le même moment de la boucle.
    const { count } = appAnimation;
    const duration = appAnimation.duration ?? count / appAnimation.fps;
    const position = (((appPause ?? Date.now() / 1000) % duration) / duration) * count;
    const index = Math.min(Math.floor(position), count - 1);
    const current = getFrame(index);
    if (canvas.width !== current.width) { canvas.width = current.width; canvas.height = current.height; }
    ctx.globalAlpha = 1;
    ctx.drawImage(current, 0, 0);
    ctx.globalAlpha = position - index;
    ctx.drawImage(getFrame((index + 1) % count), 0, 0);
    ctx.globalAlpha = 1;
  };

  // Le canvas a la taille de l'écran et se décale à l'inverse de la fenêtre : on voit donc
  // exactement la partie du fond d'écran cachée par la page.
  const ZOOMS = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3]; // zooms de Safari
  const snapZoom = (value, fallback) => ZOOMS.find((z) => Math.abs(value / z - 1) < 0.02) ?? fallback;
  const windowSizes = () => [outerWidth, outerHeight, innerWidth, innerHeight].join();

  // Place de la page dans la fenêtre : { zoom, x, y }. D'abord estimée d'après les tailles, puis
  // mesurée avec la souris, seule façon de connaître la barre latérale et la barre d'outils.
  let layout = null;
  const estimateLayout = () => {
    const zoom = snapZoom(outerWidth / innerWidth, 1);
    const gap = outerWidth - innerWidth * zoom;
    return {
      sizes: windowSizes(), zoom, first: null,
      x: gap > 40 ? gap : 0, // barre latérale, à gauche
      y: Math.max(0, outerHeight - innerHeight * zoom),
    };
  };
  const measureLayout = (event) => {
    if (!event.isTrusted || (window.visualViewport?.scale ?? 1) !== 1) return;
    // Pendant un déplacement, screenX est en retard sur la souris : la mesure serait fausse.
    if (performance.now() - draggedAt < 400) return;
    if (layout?.sizes !== windowSizes()) layout = estimateLayout();
    const point = { x: event.screenX - screenX, y: event.screenY - screenY, clientX: event.clientX, clientY: event.clientY };
    layout.first ??= point;
    const distance = point.clientX - layout.first.clientX;
    if (Math.abs(distance) > 200) {
      const measured = (point.x - layout.first.x) / distance;
      if (measured > 0.3 && measured < 4) layout.zoom = snapZoom(measured, measured);
    }
    const x = point.x - point.clientX * layout.zoom;
    const y = point.y - point.clientY * layout.zoom;
    if (Math.abs(x - layout.x) > 1.5 || Math.abs(y - layout.y) > 1.5) {
      layout.x = x;
      layout.y = y;
      followWindow();
    }
  };

  // Pendant un déplacement, macOS ne donne la position de la fenêtre qu'une dizaine de fois par
  // seconde. Entre deux positions, on prolonge le mouvement et on glisse vers la suivante, au lieu
  // de sauter. Durées en millisecondes.
  const LEAD = 33; // avance qui compense le retard du glissement
  const MAX_LEAD = 133;
  const NEWS_TIMEOUT = 165; // sans nouvelle position après ce délai, la fenêtre est arrêtée
  const GLIDE = 42;
  // Safari livre parfois une vieille position puis la bonne quelques millisecondes après. La vitesse
  // se calcule donc sur au moins 80 ms, sinon ce rattrapage passerait pour un mouvement très rapide.
  const MIN_SPAN = 80;
  const MAX_SPAN = 270;
  const TRUST = 0.7; // part du mouvement prévu que l'on suit
  let known = []; // positions reçues récemment : { x, y, at }
  let target = null; // dernière position connue : { x, y, vx, vy, at, sizes }
  let shown = null; // position affichée
  let lastPosition = '';
  let movedAt = 0;
  let draggedAt = -Infinity; // dernier déplacement, sans compter les redimensionnements

  const readWindow = (now) => {
    const local = (pos, size, origin) => (pos >= 0 && pos < size ? pos : pos - (origin || 0));
    const x = local(screenX, screen.width, screen.availLeft);
    const y = local(screenY, screen.height, screen.availTop);
    if (target && target.x === x && target.y === y && target.sizes === layout.sizes) return;
    // Premier affichage ou fenêtre redimensionnée : on se place tout de suite, sans glisser.
    const placed = target?.sizes !== layout.sizes;
    if (placed) { shown = null; known = []; }
    known = known.filter((p) => now - p.at < MAX_SPAN);
    const from = known.findLast((p) => now - p.at >= MIN_SPAN) ?? known[0];
    const span = from ? Math.max(now - from.at, MIN_SPAN) : 1;
    target = {
      x, y, at: placed ? -Infinity : now, sizes: layout.sizes,
      vx: from ? ((x - from.x) / span) * TRUST : 0,
      vy: from ? ((y - from.y) / span) * TRUST : 0,
    };
    if (!placed) { known.push({ x, y, at: now }); draggedAt = now; }
    movedAt = now;
  };

  const followWindow = () => {
    const now = performance.now();
    if (layout?.sizes !== windowSizes()) layout = estimateLayout();
    readWindow(now);
    const age = now - target.at;
    const lead = age < NEWS_TIMEOUT ? Math.min(age + LEAD, MAX_LEAD) : 0;
    // Le fond s'arrête aux bords de l'écran : au-delà il n'y a plus d'image, on verrait du vide.
    const keep = (aim, real, inset, page, size) => {
      const most = size - page * layout.zoom - inset;
      return Math.min(Math.max(aim, Math.min(-inset, real)), Math.max(most, real));
    };
    const aimX = keep(target.x + target.vx * lead, target.x, layout.x, innerWidth, screen.width);
    const aimY = keep(target.y + target.vy * lead, target.y, layout.y, innerHeight, screen.height);
    const share = shown ? 1 - Math.exp(-(now - shown.at) / GLIDE) : 1;
    shown = {
      x: shown ? shown.x + (aimX - shown.x) * share : aimX,
      y: shown ? shown.y + (aimY - shown.y) * share : aimY,
      at: now,
    };
    if (!lead && Math.hypot(aimX - shown.x, aimY - shown.y) < 0.5) { shown.x = aimX; shown.y = aimY; }
    const px = (v) => `${Math.round((v / layout.zoom) * 100) / 100}px`;
    const position = [px(screen.width), px(screen.height), `translate(${px(-shown.x - layout.x)}, ${px(-shown.y - layout.y)})`];
    if (position.join() === lastPosition) return;
    lastPosition = position.join();
    canvas.style.setProperty('width', position[0]);
    canvas.style.setProperty('height', position[1]);
    canvas.style.setProperty('transform', position[2]);
  };
  // Aucun événement ne signale un déplacement : on vérifie 10 fois par seconde, et à chaque
  // image tant que la fenêtre bouge.
  let following = false;
  const followClosely = () => {
    followWindow();
    following = active && performance.now() - movedAt < 600;
    if (following) requestAnimationFrame(followClosely);
  };
  setInterval(() => { if (active && !document.hidden && !following) followClosely(); }, 100);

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

    box.append(title,
      slider('Opacité', 'voile', applyOpacity),
      slider('Flou', 'flou', paintWallpaper),
      appWallpaper ? make('div', '', { textContent: 'Fond synchronisé avec AnimatedBG ✓' }) : label('Fond d’écran', file),
      ...(sheet ? [motionLabel] : []), siteLabel, status, close);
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
    if (active) measureLayout(event);
    const reach = isNear ? 200 : 120;
    const near = event.clientX < reach && innerHeight - event.clientY < reach;
    if (near !== isNear) { isNear = near; updateButton(); }
  }, { capture: true, passive: true });

  // Reprend les réglages changés dans un autre onglet.
  const refresh = async () => {
    if (document.hidden) return;
    storageWasSlow = false;
    const [newSettings, newUrl, newSites] = await loadAll();
    if (storageWasSlow) return; // valeurs par défaut : on garde celles qu'on a
    const merged = { ...DEFAULTS, ...newSettings };
    const changed = newUrl !== wallpaperUrl || JSON.stringify(merged) !== JSON.stringify(settings);
    settings = merged;
    disabledSites = newSites;
    if (newUrl !== wallpaperUrl) { wallpaperUrl = newUrl; source = await decodeWallpaper(newUrl); }
    const wanted = !disabledSites.includes(location.hostname);
    if (wanted && !active) start();
    else if (!wanted && active) stop();
    else if (active && changed) { paintWallpaper(); fullScan(); }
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
  if (appAnimation) sheet = await decodeWallpaper(appAnimation.src);
  if (!disabledSites.includes(location.hostname)) start();
  document.addEventListener('DOMContentLoaded', () => {
    if (!active) return;
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode'] });
    fullScan();
  });
})();
