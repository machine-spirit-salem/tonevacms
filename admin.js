/* Site admin: creates, edits, moves, reorders and deletes posts in the website repo through the GitHub API. */
(() => {
'use strict';

const ADMIN_VERSION = '1.01.d';
const DRAFTS = '_drafts';
const DEFAULT_SECTIONS = [
  { id: 'exhibition', bg: 'Изложби',  en: 'Exhibitions' },
  { id: 'stage',      bg: 'Сцена',    en: 'Stage' },
  { id: 'video',      bg: 'Видео',    en: 'Video' },
  { id: 'portraits',  bg: 'Портрети', en: 'Portraits' },
  { id: 'drawings',   bg: 'Рисунки',  en: 'Drawings' },
];
const DRAFT_SECTION = { id: DRAFTS, bg: 'Чернови', en: 'Draft posts', hidden: true };
const LANGS = ['bg', 'en'];
const FULL_MAX = 2400, VIEW_MAX = 1200, COVER = 900, OG_W = 1200;
const $ = (id) => document.getElementById(id);

/* ---------------- state ---------------- */
let cfg = load();            // { repo, branch, token }
let sections = DEFAULT_SECTIONS.slice();
let editing = null;          // null for a new post, or { section, slug, data }
let images = [];             // editor images
let coverId = null;          // null = keep the current cover
let listSection = 'all', openSeries = null;
let allPosts = [];
let reorder = null;          // array of slugs while reordering
let landing = { post: null, imgPath: null, w: 0, h: 0, blob: null };

function load() { try { return JSON.parse(localStorage.getItem('cms-cfg')) || {}; } catch (e) { return {}; } }
function save() { try { localStorage.setItem('cms-cfg', JSON.stringify(cfg)); } catch (e) {} }
const allSections = () => sections.concat([DRAFT_SECTION]);
const sec = (id) => allSections().find((s) => s.id === id) || { id, bg: id, en: id };

/* ---------------- GitHub API ---------------- */
async function gh(path, opts = {}) {
  const res = await fetch('https://api.github.com' + path, {
    method: opts.method || 'GET',
    headers: Object.assign({
      'Authorization': 'Bearer ' + cfg.token,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    }, opts.headers || {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) {
    let m = ''; try { m = (await res.json()).message; } catch (e) {}
    const err = new Error(`GitHub ${res.status}: ${m || res.statusText}`); err.status = res.status; throw err;
  }
  return res;
}
const repoPath = (p) => `/repos/${cfg.repo}${p}`;
const RAW = { headers: { Accept: 'application/vnd.github.raw+json' } };
const contentsUrl = (path) => repoPath(`/contents/${encodeURI(path)}?ref=${encodeURIComponent(cfg.branch)}`);
async function getText(path) { return (await gh(contentsUrl(path), RAW)).text(); }
async function getBlob(path) { return (await gh(contentsUrl(path), RAW)).blob(); }
async function tryText(path) { try { return await getText(path); } catch (e) { if (e.status === 404) return null; throw e; } }
async function getTree() {
  const t = await (await gh(repoPath(`/git/trees/${encodeURIComponent(cfg.branch)}?recursive=1`))).json();
  return t.tree.filter((x) => x.type === 'blob').map((x) => x.path);
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

/* ---------------- helpers ---------------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BG = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sht',ъ:'a',ь:'y',ю:'yu',я:'ya' };
function slugify(s) {
  return s.toLowerCase().split('').map((c) => BG[c] !== undefined ? BG[c] : c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
/* text with a little markup -> html paragraphs: [text](url), **bold**, *italic*, bare links, line breaks */
function inline(t) {
  const hold = [];
  const keep = (h) => { hold.push(h); return `\u0000${hold.length - 1}\u0000`; };
  let s = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*|[\w./#-]+)\)/g, (m, a, u) => keep(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(a)}</a>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (m, p, u) => p + keep(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
  s = esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => hold[+i]).replace(/\n/g, '<br>');
}
function paragraphs(t) {
  return (t || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${inline(p)}</p>`).join('\n');
}
function videoEmbed(u) {
  u = u.trim(); let m;
  if ((m = u.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,})/))) return `https://www.youtube.com/embed/${m[1]}?start=0`;
  if ((m = u.match(/vimeo\.com\/(?:video\/)?(\d+)/))) return `https://player.vimeo.com/video/${m[1]}`;
  return u;
}
const vid = (u) => `<div class="video-wrapper"><iframe src="${esc(videoEmbed(u))}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe></div>`;
function b64(buf) {
  let s = ''; const a = new Uint8Array(buf);
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(s);
}
const norm = (p) => (p || '').replace(/^(\.\.\/)+/, '').replace(/^\.\//, '');
function logTo(id, msg) { const l = $(id); l.hidden = false; l.textContent += msg + '\n'; l.scrollTop = l.scrollHeight; }
const log = (m) => logTo('log', m);
function show(view) {
  for (const v of ['login', 'list', 'edit', 'sections', 'landing', 'versions']) $('view-' + v).hidden = v !== view;
  $('topnav').hidden = view === 'login';
  document.querySelectorAll('#topnav button').forEach((b) => b.classList.toggle('active', b.dataset.view === (view === 'edit' ? 'list' : view)));
}

/* ---------------- images ---------------- */
async function loadBitmap(blob) { return createImageBitmap(blob, { imageOrientation: 'from-image' }); }
function render(bmp, w, h, sx = 0, sy = 0, sw = bmp.width, sh = bmp.height) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
  return c;
}
const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob((b) => res(b), type, q));
async function scaled(bmp, max, type = 'image/webp', q = 0.86) {
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  let b = await toBlob(render(bmp, w, h), type, q);
  if (type === 'image/webp' && b && b.type !== 'image/webp') b = await toBlob(render(bmp, w, h), 'image/jpeg', q);
  return { blob: b, w, h };
}
const extOf = (blob) => (blob.type === 'image/webp' ? 'webp' : 'jpg');

/* ---------------- navigation ---------------- */
function navHtml(lang, dirs, secs) {
  const pre = '../'.repeat(dirs);
  return '<nav class="main-navigation"> ' + secs.map((s) => `<a href="${pre}${s.id}/index.html">${esc(s[lang])}</a>`).join(' ') + ' </nav>';
}
function withNav(path, html, secs) {         // path like bg/stage/x/index.html
  const parts = path.split('/'); const lang = parts[0]; const dirs = parts.length - 2;
  return html.replace(/<nav class="main-navigation">[\s\S]*?<\/nav>/, () => navHtml(lang, dirs, secs));
}

/* ---------------- templates & page building ---------------- */
const tpl = {};
async function template(lang) {
  if (!tpl[lang]) { const r = await fetch(`templates/post.${lang}.html`, { cache: 'no-store' }); if (!r.ok) throw new Error('Missing template ' + lang); tpl[lang] = await r.text(); }
  return tpl[lang];
}
function topBlock(lang, section, c, videos, backName) {
  const name = backName || sec(section)[lang];
  const parts = [`<a href="../index.html">&larr; ${esc(name)}</a>`, `<h1>${esc(c.title)}</h1>`];
  if (c.subtitle) parts.push(section === 'video' ? `<h2 class="subtitle">${inline(c.subtitle)}</h2>` : `<h2>${inline(c.subtitle)}</h2>`);
  if (c.year) parts.push(`<p class="sponsor-name">${esc(c.year)}</p>`);
  const credits = (c.credits || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (credits.length) parts.push(`<div class="grid c2"><div class="prose"><ul class="authors">${credits.map((l) => `<li>${inline(l)}</li>`).join('')}</ul></div></div>`);
  for (const v of videos) {
    const d = paragraphs(v[lang] || '');
    parts.push(d
      ? `<div class="grid c2 top-margin">${vid(v.url)}<div class="authors-wrapper"><div class="prose">${d}</div></div></div>`
      : `<div class="top-margin">${vid(v.url)}</div>`);
  }
  const text = paragraphs(c.text);
  if (text) parts.push(`<div class="prose">${text}</div>`);
  return parts.join('\n');
}
async function buildPage(lang, post, otherHref) {
  let h = await template(lang);
  const c = post[lang];
  const rel = post.parent ? '../../../../' : '../../../';
  if (post.parent) h = h.replaceAll('../../../', rel).replace('href="../../index.html"', 'href="../../../index.html"').replace('href="../../contact/', 'href="../../../contact/');
  const items = post.images.map((im, i) =>
    `<div class="item"><img src="${rel}${im.view}" alt="${esc(c.title)} ${i + 1}" loading="lazy" data-album-image="true" data-index="${i}" data-full="${rel}${im.full}" decoding="async" fetchpriority="auto" width="${im.w}" height="${im.h}"></div>`).join('');
  const desc = (c.subtitle || c.title).replace(/[*\[\]]/g, '');
  const og = post.ogImage ? `${rel}${post.ogImage}` : '';
  const out = h.replaceAll('{{TITLE}}', esc(c.title)).replaceAll('{{DESC}}', esc(desc)).replaceAll('{{OGIMAGE}}', og)
    .replaceAll('{{OTHER}}', otherHref).replace('{{TOP}}', () => topBlock(lang, post.section, c, post.videos, post.parent ? post.parentTitles[lang] : ''))
    .replace('{{ITEMS}}', () => items);
  return withNav(`${lang}/${post.section}/${post.parent ? post.parent + '/' : ''}${post.slug}/index.html`, out, sections);
}
const card = (slug, title, cover, up = '../../') =>
  `<a href="${slug}/index.html" class="card"> <div class="card-title"> <h3>${esc(title)}</h3> </div> <img src="${up}${cover}" alt="${esc(title)}" loading="lazy" decoding="async" fetchpriority="auto" width="400" height="400"> </a>`;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cardRe = (slug) => new RegExp(`<a href="${reEsc(slug)}/index\\.html" class="card">[\\s\\S]*?</a>`);
function gridBounds(html) {
  const open = html.indexOf('<div class="grid c3">');
  if (open < 0) throw new Error('Gallery grid not found in the section page');
  const start = open + '<div class="grid c3">'.length;
  const main = html.indexOf('</main>');
  const end = html.lastIndexOf('</a>', main) + 4;
  return { start, end: end < start ? start : end };
}
function putCard(html, slug, cardHtml) {
  const re = cardRe(slug);
  if (re.test(html)) return html.replace(re, () => cardHtml);
  const b = gridBounds(html);
  return html.slice(0, b.start) + cardHtml + html.slice(b.start);       // new posts go first
}
const dropCard = (html, slug) => html.replace(cardRe(slug), '');
function allCards(html) {
  const b = gridBounds(html); const seg = html.slice(b.start, b.end);
  return { b, cards: [...seg.matchAll(/<a href="([^"\/]+)\/index\.html" class="card">[\s\S]*?<\/a>/g)].map((m) => ({ slug: m[1], html: m[0] })) };
}
function reorderCards(html, order) {
  const { b, cards } = allCards(html);
  const by = new Map(cards.map((c) => [c.slug, c.html]));
  const seq = order.filter((s) => by.has(s)).concat(cards.map((c) => c.slug).filter((s) => !order.includes(s)));
  return html.slice(0, b.start) + seq.map((s) => by.get(s)).join('') + html.slice(b.end);
}

/* ---------------- commit ---------------- */
async function commit(entries, message) {
  const ref = await (await gh(repoPath(`/git/ref/heads/${cfg.branch}`))).json();
  const head = ref.object.sha;
  const base = (await (await gh(repoPath(`/git/commits/${head}`))).json()).tree.sha;
  const tree = await pool(entries, 6, async (e) => {
    if (e.remove) return { path: e.path, mode: '100644', type: 'blob', sha: null };
    const body = e.bytes ? { content: b64(e.bytes), encoding: 'base64' } : { content: e.text, encoding: 'utf-8' };
    const blob = await (await gh(repoPath('/git/blobs'), { method: 'POST', body })).json();
    return { path: e.path, mode: '100644', type: 'blob', sha: blob.sha };
  });
  const t = await (await gh(repoPath('/git/trees'), { method: 'POST', body: { base_tree: base, tree } })).json();
  const c = await (await gh(repoPath('/git/commits'), { method: 'POST', body: { message, tree: t.sha, parents: [head] } })).json();
  await gh(repoPath(`/git/refs/heads/${cfg.branch}`), { method: 'PATCH', body: { sha: c.sha } });
  return c.sha;
}
/* put an entry in the list, replacing an earlier entry for the same path */
function put(entries, e) { const i = entries.findIndex((x) => x.path === e.path); if (i >= 0) entries[i] = e; else entries.push(e); }

/* ---------------- importing existing pages ---------------- */
function mdOf(node) {
  let out = '';
  node.childNodes.forEach((n) => {
    if (n.nodeType === 3) out += n.textContent.replace(/\s+/g, ' ');
    else if (n.nodeType === 1) {
      const t = n.tagName.toLowerCase();
      if (t === 'br') out += '\n';
      else if (t === 'a') {
        const text = mdOf(n).trim(), href = n.getAttribute('href') || '';
        const dec = (x) => { try { return decodeURI(x); } catch (e) { return x; } };
        const same = text === href || dec(text) === dec(href);
        out += same ? ` ${href} ` : `[${text}](${href})`;
      } else if (t === 'em' || t === 'i') out += `*${mdOf(n).trim()}*`;
      else if (t === 'strong' || t === 'b') out += `**${mdOf(n).trim()}**`;
      else out += mdOf(n);
    }
  });
  return out;
}
const cleanMd = (s) => s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/^\n+|\n+$/g, '');
function parsePage(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const main = doc.querySelector('main'); if (!main) throw new Error('No main content found');
  const h1 = main.querySelector('h1'); if (!h1) throw new Error('No title found');
  const c = { title: h1.textContent.trim(), subtitle: '', year: '', credits: '', text: '' };
  const h2 = main.querySelector('h2'); const desc = main.querySelector('p.description');
  c.subtitle = cleanMd(mdOf(h2 || desc || document.createElement('i')));
  const yr = main.querySelector('p.sponsor-name'); if (yr) c.year = yr.textContent.trim();
  c.credits = [...main.querySelectorAll('ul.authors li')].map((li) => cleanMd(mdOf(li))).filter(Boolean).join('\n');
  const videos = [...main.querySelectorAll('.video-wrapper')].map((w) => {
    const grid = w.closest('.grid.c2'); const dsc = grid && grid.querySelector('.authors-wrapper .prose');
    const fr = w.querySelector('iframe');
    return { url: fr ? fr.getAttribute('src') : '', description: dsc ? [...dsc.querySelectorAll('p')].map((p) => cleanMd(mdOf(p))).join('\n\n') : '' };
  }).filter((v) => v.url);
  const paras = [];
  main.querySelectorAll('.prose').forEach((pr) => {
    if (pr.closest('.authors-wrapper')) return;
    pr.querySelectorAll(':scope > p').forEach((p) => { const t = cleanMd(mdOf(p)); if (t) paras.push(t); });
  });
  c.text = paras.join('\n\n');
  const imgs = [...main.querySelectorAll('.item img')].map((im, i) => ({
    id: 'imp' + (i + 1), view: norm(im.getAttribute('src')), full: norm(im.getAttribute('data-full') || im.getAttribute('src')),
    w: +im.getAttribute('width') || 400, h: +im.getAttribute('height') || 400,
  }));
  const og = doc.querySelector('meta[property="og:image"]');
  return { c, videos, imgs, og: og ? norm(og.getAttribute('content')) : '' };
}
async function importPost(p) {
  const rp = p.parent ? `${p.section}/${p.parent}` : p.section;
  const bgHtml = await getText(`bg/${rp}/${p.slug}/index.html`);
  const enHtml = await tryText(`en/${rp}/${p.slug}/index.html`);
  const bg = parsePage(bgHtml), en = enHtml ? parsePage(enHtml) : null;
  const videos = bg.videos.map((v, i) => ({ url: v.url, bg: v.description, en: en && en.videos[i] ? en.videos[i].description : '' }));
  return {
    v: 2, section: p.section, slug: p.slug, parent: p.parent || null, imported: true, bg: bg.c, en: en ? en.c : null,
    videos, images: bg.imgs, cover: p.cover, coverId: null, ogImage: bg.og,
    assetDir: `assets/posts/${p.section}-${p.parent ? p.parent + '-' : ''}${p.slug}`,
  };
}

/* ---------------- publish ---------------- */
function readForm() {
  const g = (id) => $(id).value;
  const lang = (l) => ({ title: g(l + '-title').trim(), subtitle: keepSub[l], year: g(l + '-year').trim(), credits: g(l + '-credits'), text: g(l + '-text') });
  return {
    section: g('f-section'), slug: slugify(g('f-slug')), bg: lang('bg'), en: lang('en'),
    videos: [...document.querySelectorAll('#videos .vrow')].map((r) => ({ url: r.querySelector('.v-url').value.trim(), bg: r.querySelector('.v-bg').value, en: r.querySelector('.v-en').value })).filter((v) => v.url),
  };
}
const published = (section) => section && section !== DRAFTS;
async function removeFromSection(entries, tree, section, slug) {
  for (const p of tree) if (p.startsWith(`bg/${section}/${slug}/`) || p.startsWith(`en/${section}/${slug}/`)) put(entries, { path: p, remove: true });
  for (const l of LANGS) {
    const ip = `${l}/${section}/index.html`; const html = await tryText(ip);
    if (html && cardRe(slug).test(html)) put(entries, { path: ip, text: dropCard(html, slug) });
  }
}
async function publish() {
  const f = readForm();
  if (!f.bg.title) return alert('Please enter a Bulgarian title.');
  if (!f.slug) return alert('Please enter an address (slug).');
  const prevSection = editing ? editing.section : null;
  const par = editing && editing.parent || null;
  if (!par && (!editing || f.section !== prevSection) && allPosts.some((p) => p.section === f.section && p.slug === f.slug && !p.nested)) return alert('A post with this address already exists in that section.');
  const hasCover = images.length || (editing && editing.data && editing.data.cover);
  if (published(f.section) && !hasCover) return alert('Please add at least one image. It is used as the preview in the gallery. (Or save the post in "Draft posts" for now.)');
  const hasEn = !!f.en.title;
  $('publish').disabled = true; $('log').textContent = '';
  try {
    const prev = editing ? editing.data : null;
    const dir = (prev && prev.assetDir) || `assets/posts/${f.section === DRAFTS ? 'draft' : f.section}-${f.slug}`;
    const rp = par ? `${f.section}/${par}` : f.section, up = par ? '../../../' : '../../';
    const entries = [];
    const post = { v: 2, section: f.section, slug: f.slug, parent: par, bg: f.bg, en: hasEn ? f.en : null, videos: f.videos, images: [], assetDir: dir, imported: !!(prev && prev.imported) };
    const tree = await getTree();

    log('Processing images…');
    for (const im of images) {
      if (im.existing) { post.images.push({ id: im.id, view: im.view, full: im.full, w: im.w, h: im.h }); continue; }
      const bmp = await loadBitmap(im.file);
      const full = await scaled(bmp, FULL_MAX), view = await scaled(bmp, VIEW_MAX, 'image/webp', 0.84);
      const fp = `${dir}/${im.id}-full.${extOf(full.blob)}`, vp = `${dir}/${im.id}.${extOf(view.blob)}`;
      entries.push({ path: fp, bytes: await full.blob.arrayBuffer() }, { path: vp, bytes: await view.blob.arrayBuffer() });
      post.images.push({ id: im.id, view: vp, full: fp, w: view.w, h: view.h });
      im.__bmp = bmp;
    }
    // cover: keep the current one unless another image was picked (or there is none yet)
    post.cover = prev ? prev.cover : null; post.ogImage = prev ? prev.ogImage : ''; post.coverId = prev ? prev.coverId : null;
    const wantNew = images.length && ((coverId && (!prev || prev.coverId !== coverId || !prev.cover)) || !post.cover);
    if (wantNew) {
      const cid = coverId && images.some((i) => i.id === coverId) ? coverId : images[0].id;
      const im = images.find((i) => i.id === cid);
      let bmp = im.__bmp || await loadBitmap(await getBlob(im.full));
      const s = Math.min(bmp.width, bmp.height), sx = (bmp.width - s) / 2, sy = (bmp.height - s) / 2;
      const cv = await toBlob(render(bmp, Math.min(COVER, s), Math.min(COVER, s), sx, sy, s, s), 'image/webp', 0.86);
      const og = await scaled(bmp, OG_W, 'image/jpeg', 0.86);
      post.cover = `${dir}/cover-${cid}.${extOf(cv)}`; post.ogImage = `${dir}/og-${cid}.jpg`; post.coverId = cid;
      entries.push({ path: post.cover, bytes: await cv.arrayBuffer() }, { path: post.ogImage, bytes: await og.blob.arrayBuffer() });
    }

    // leaving the old section (moved or unpublished)
    if (prev && published(prevSection) && prevSection !== f.section) { log('Moving from ' + sec(prevSection).en + '…'); await removeFromSection(entries, tree, prevSection, f.slug); }

    if (published(f.section)) {
      log('Building pages…');
      if (par) {
        post.parentTitles = {};
        for (const l of LANGS) { const sh = await tryText(`${l}/${rp}/index.html`); const m = sh && sh.match(/<h1>([\s\S]*?)<\/h1>/); post.parentTitles[l] = m ? m[1].trim() : sec(f.section)[l]; }
      }
      const pre = par ? '../../../../' : '../../../';
      const otherBg = hasEn ? `${pre}en/${rp}/${f.slug}/index.html` : `${pre}en/${rp}/index.html`;
      put(entries, { path: `bg/${rp}/${f.slug}/index.html`, text: await buildPage('bg', post, otherBg) });
      if (hasEn) put(entries, { path: `en/${rp}/${f.slug}/index.html`, text: await buildPage('en', post, `${pre}bg/${rp}/${f.slug}/index.html`) });
      else for (const p of tree) if (p.startsWith(`en/${rp}/${f.slug}/`)) put(entries, { path: p, remove: true });
      for (const l of LANGS) {
        const ip = `${l}/${rp}/index.html`; let html = await getText(ip);
        if (l === 'en' && !hasEn) { if (cardRe(f.slug).test(html)) html = dropCard(html, f.slug); else continue; }
        else if (par) html = cardRe(f.slug).test(html) ? html.replace(cardRe(f.slug), () => card(f.slug, post[l].title, post.cover, up)) : html;
        else html = putCard(html, f.slug, card(f.slug, post[l].title, post.cover));
        put(entries, { path: ip, text: html });
      }
    }

    // files that are no longer used
    if (prev) {
      for (const old of prev.images || []) if (!post.images.some((i) => i.id === old.id)) for (const p of [old.view, old.full]) if (p && p.startsWith('assets/posts/')) put(entries, { path: p, remove: true });
      if (prev.cover && prev.cover !== post.cover && prev.cover.startsWith('assets/posts/')) put(entries, { path: prev.cover, remove: true });
      if (prev.ogImage && prev.ogImage !== post.ogImage && prev.ogImage.startsWith('assets/posts/')) put(entries, { path: prev.ogImage, remove: true });
      if (prevSection !== f.section && tree.includes(`cms-data/${prevSection}/${f.slug}.json`)) put(entries, { path: `cms-data/${prevSection}/${f.slug}.json`, remove: true });
    }
    put(entries, { path: `cms-data/${f.section}/${par ? par + '~' : ''}${f.slug}.json`, text: JSON.stringify(post, null, 2) });

    log(`Uploading ${entries.length} files…`);
    await commit(entries, `CMS: ${editing ? 'update' : 'add'} ${f.section}/${f.slug}`);
    log(published(f.section) ? 'Done. The site updates within a minute or two (hard refresh if you still see the old page).' : 'Done. Saved as a draft. It is not visible on the website.');
    await refresh();
    editing = { section: f.section, slug: f.slug, parent: par, data: post };
    lockEditor(); $('edit-heading').textContent = 'Edit post'; $('import-note').hidden = true;
    images = images.map((im, i) => ({ id: im.id, existing: true, view: post.images[i].view, full: post.images[i].full, w: post.images[i].w, h: post.images[i].h, url: im.url }));
    coverId = null; renderImages(); renderCoverCurrent();
  } catch (e) {
    log('Error: ' + e.message);
    if (e.status === 403 || e.status === 404) log('The token probably cannot write to the website repository. On GitHub open the token (Settings > Developer settings > Fine-grained tokens), choose Edit, make sure the repository is selected and set Contents to "Read and write", then update it and try again.');
  } finally { $('publish').disabled = false; }
}
function lockEditor() { $('f-slug').disabled = true; $('delete').hidden = !!(editing && editing.parent); $('f-section').disabled = !!(editing && editing.parent); }

async function removePost(section, slug) {
  if (!confirm(`Delete “${slug}” from ${sec(section).en}? This removes its pages and, for posts made here, its images.`)) return;
  $('list-log').textContent = 'Deleting…';
  try {
    const tree = await getTree(); const entries = [];
    if (published(section)) await removeFromSection(entries, tree, section, slug);
    const jp = `cms-data/${section}/${slug}.json`;
    if (tree.includes(jp)) {
      let dir = null; try { dir = JSON.parse(await getText(jp)).assetDir; } catch (e) {}
      put(entries, { path: jp, remove: true });
      for (const d of [dir, `assets/posts/${section}-${slug}`].filter(Boolean)) for (const p of tree) if (p.startsWith(d + '/')) put(entries, { path: p, remove: true });
    }
    await commit(entries, `CMS: delete ${section}/${slug}`);
    $('list-log').textContent = 'Deleted.'; $('list-log').className = 'msg ok';
    await showList();
  } catch (e) { $('list-log').className = 'msg'; $('list-log').textContent = e.message + (e.status === 403 ? ' (The token needs Contents: Read and write on the website repository.)' : ''); }
}

/* ---------------- sections & posts list ---------------- */
async function loadSections() {
  const t = await tryText('cms-data/sections.json');
  if (t) { try { const j = JSON.parse(t); if (Array.isArray(j.sections) && j.sections.length) sections = j.sections; } catch (e) {} }
}
async function refresh() {
  await loadSections();
  const posts = [];
  const tree = await getTree();
  const data = new Set(tree.filter((t) => t.startsWith('cms-data/')));
  await Promise.all(sections.map(async (s) => {
    const html = await tryText(`bg/${s.id}/index.html`); if (!html) return;
    const found = [];
    for (const m of html.matchAll(/<a href="([^"\/]+)\/index\.html" class="card">[\s\S]*?<h3>([\s\S]*?)<\/h3>[\s\S]*?<img src="\.\.\/\.\.\/([^"]+)"/g)) {
      const slug = m[1];
      const isSeries = tree.some((p) => p.startsWith(`bg/${s.id}/${slug}/`) && p.split('/').length === 5 && p.endsWith('/index.html'));
      found.push({ section: s.id, slug, title: m[2].trim(), cover: m[3], hasData: data.has(`cms-data/${s.id}/${slug}.json`), series: isSeries });
    }
    posts.push(...found);
    for (const sp of found.filter((x) => x.series)) {
      const sh = await tryText(`bg/${s.id}/${sp.slug}/index.html`); if (!sh) continue;
      for (const m of sh.matchAll(/<a href="([^"\/]+)\/index\.html" class="card">[\s\S]*?<h3>([\s\S]*?)<\/h3>[\s\S]*?<img src="(?:\.\.\/)+([^"]+)"/g))
        posts.push({ section: s.id, slug: m[1], title: m[2].trim(), cover: m[3], nested: true, hasData: data.has(`cms-data/${s.id}/${sp.slug}~${m[1]}.json`), parent: sp.slug, parentTitle: sp.title, path: `${s.id}/${sp.slug}/${m[1]}` });
    }
  }));
  // drafts
  const drafts = tree.filter((p) => p.startsWith(`cms-data/${DRAFTS}/`) && p.endsWith('.json'));
  await Promise.all(drafts.map(async (p) => {
    try { const d = JSON.parse(await getText(p)); posts.push({ section: DRAFTS, slug: d.slug, title: d.bg.title, cover: d.cover || '', hasData: true }); } catch (e) {}
  }));
  const order = allSections().map((s) => s.id);
  posts.forEach((p, i) => { p.__i = i; });
  posts.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || a.__i - b.__i);
  allPosts = posts;
}
function renderList() {
  const tabs = $('section-tabs'); tabs.innerHTML = '';
  for (const t of [{ id: 'all', en: 'All' }, ...allSections()]) {
    const b = document.createElement('button'); b.textContent = t.en + (t.id === DRAFTS ? ' (hidden)' : ''); b.className = listSection === t.id ? 'active' : '';
    b.onclick = () => { if (reorder && !confirm('Leave without saving the new order?')) return; reorder = null; openSeries = null; listSection = t.id; renderList(); }; tabs.appendChild(b);
  }
  $('reorder').hidden = listSection === 'all' || listSection === DRAFTS || !!reorder; $('reorder-bar').hidden = !reorder;
  const box = $('posts'); box.innerHTML = '';
  if (openSeries) { const bk = document.createElement('p'); bk.innerHTML = '<button class="link">← Back</button> <b></b>'; bk.querySelector('b').textContent = openSeries.title; bk.querySelector('button').onclick = () => { openSeries = null; renderList(); }; box.appendChild(bk); }
  let posts = allPosts.filter((p) => listSection === 'all' || p.section === listSection);
  if (openSeries) posts = allPosts.filter((p) => p.section === openSeries.section && p.parent === openSeries.slug);
  else posts = posts.filter((p) => !p.nested);
  if (reorder) { const m = new Map(posts.map((p) => [p.slug, p])); posts = reorder.map((s) => m.get(s)).filter(Boolean); }
  if (!posts.length) box.innerHTML = '<p class="muted">No posts here yet.</p>';
  for (const p of posts) {
    const d = document.createElement('div'); d.className = 'post'; d.dataset.slug = p.slug;
    const badge = esc(sec(p.section).en) + (p.nested ? ` · in “${esc(p.parentTitle)}”` : p.series ? ' · series' : p.hasData ? '' : ' · imported');
    const canEdit = !p.series, canDelete = !p.nested && !p.series;
    d.innerHTML = `<img alt="" data-src="${esc(p.cover)}"><b>${esc(p.title)}</b><span class="badge">${badge}</span>` +
      (reorder ? '<div class="mv"><button class="lft" title="Earlier">←</button><button class="rgt" title="Later">→</button></div>'
        : `<div class="acts">${canEdit ? '<button class="link e">Edit</button>' : ''}${canDelete ? '<button class="link d">Delete</button>' : ''}${p.series ? '<button class="link o">Open</button>' : ''}</div>`);
    if (reorder) {
      d.draggable = true;
      d.ondragstart = (e) => { d.classList.add('drag'); e.dataTransfer.setData('text/plain', p.slug); };
      d.ondragend = () => d.classList.remove('drag');
      d.ondragover = (e) => { e.preventDefault(); d.classList.add('over'); };
      d.ondragleave = () => d.classList.remove('over');
      d.ondrop = (e) => { e.preventDefault(); const from = e.dataTransfer.getData('text/plain'); const i = reorder.indexOf(from), j = reorder.indexOf(p.slug); if (i >= 0 && j >= 0 && i !== j) { reorder.splice(j, 0, reorder.splice(i, 1)[0]); renderList(); } };
      d.querySelector('.lft').onclick = () => { const i = reorder.indexOf(p.slug); if (i > 0) { [reorder[i - 1], reorder[i]] = [reorder[i], reorder[i - 1]]; renderList(); } };
      d.querySelector('.rgt').onclick = () => { const i = reorder.indexOf(p.slug); if (i < reorder.length - 1) { [reorder[i + 1], reorder[i]] = [reorder[i], reorder[i + 1]]; renderList(); } };
    } else {
      if (canDelete) d.querySelector('.d').onclick = () => removePost(p.section, p.slug);
      if (canEdit) d.querySelector('.e').onclick = () => openEditor(p);
      if (p.series) { d.querySelector('.o').onclick = () => { openSeries = p; renderList(); }; d.querySelector('b').style.cursor = 'pointer'; d.querySelector('b').onclick = d.querySelector('.o').onclick; }
    }
    box.appendChild(d);
    if (p.cover) getBlob(p.cover).then((b) => { d.querySelector('img').src = URL.createObjectURL(b); }).catch(() => {});
  }
}
async function showList() {
  show('list'); $('posts').innerHTML = '<p class="muted">Loading…</p>';
  try { await refresh(); renderList(); } catch (e) { $('posts').innerHTML = `<p class="msg">${esc(e.message)}</p>`; }
}
async function saveOrder() {
  $('save-order').disabled = true; $('list-log').className = 'msg'; $('list-log').textContent = 'Saving…';
  try {
    const entries = [];
    for (const l of LANGS) {
      const ip = `${l}/${listSection}/index.html`; const html = await getText(ip);
      put(entries, { path: ip, text: reorderCards(html, reorder) });
    }
    await commit(entries, `CMS: reorder ${listSection}`);
    reorder = null; $('list-log').className = 'msg ok'; $('list-log').textContent = 'Order saved. The site updates within a minute or two.';
    await refresh(); renderList();
  } catch (e) { $('list-log').textContent = e.message; }
  $('save-order').disabled = false;
}

/* ---------------- editor ---------------- */
function fillSections() {
  $('f-section').innerHTML = allSections().map((s) => `<option value="${s.id}">${esc(s.en)}${s.id === DRAFTS ? ' (hidden from the website)' : ''} (${esc(s.bg)})</option>`).join('');
}
let slugTouched = false;
function resetForm() {
  keepSub = { bg: '', en: '' };
  for (const l of LANGS) for (const k of ['title', 'year', 'credits', 'text']) $(`${l}-${k}`).value = '';
  $('videos').innerHTML = ''; $('f-slug').value = ''; $('f-slug').disabled = false; $('f-section').disabled = false;
  images = []; coverId = null; slugTouched = false; $('log').hidden = true; $('log').textContent = '';
  $('import-note').hidden = true; $('delete').hidden = true; $('cover-current').hidden = true;
}
let keepSub = { bg: '', en: '' };
function fillForm(d) {
  keepSub = { bg: (d.bg && d.bg.subtitle) || '', en: (d.en && d.en.subtitle) || '' };
  $('f-section').value = d.section; $('f-slug').value = d.slug;
  for (const l of LANGS) if (d[l]) for (const k of ['title', 'year', 'credits', 'text']) $(`${l}-${k}`).value = d[l][k] || '';
  (d.videos || []).forEach((v) => addVideo(typeof v === 'string' ? { url: v } : v));
  images = (d.images || []).map((i) => ({ id: i.id, existing: true, view: i.view, full: i.full, w: i.w, h: i.h }));
  renderImages(); renderCoverCurrent();
  images.forEach((im) => getBlob(im.view).then((b) => { im.url = URL.createObjectURL(b); renderImages(); }).catch(() => {}));
}
async function openEditor(p) {
  resetForm(); fillSections();
  if (!p) {
    editing = null; $('edit-heading').textContent = 'New post';
    if (listSection !== 'all') $('f-section').value = listSection;
    show('edit'); renderImages(); return;
  }
  show('edit'); $('edit-heading').textContent = 'Edit post'; $('publish').disabled = true;
  try {
    let d;
    if (p.hasData) d = JSON.parse(await getText(`cms-data/${p.section}/${p.parent ? p.parent + '~' : ''}${p.slug}.json`));
    else { d = await importPost(p); $('import-note').hidden = false; }
    editing = { section: p.section, slug: p.slug, parent: p.parent || null, data: d };
    fillForm(d); lockEditor();
  } catch (e) { alert('This page cannot be opened for editing here: ' + e.message); showList(); }
  $('publish').disabled = false;
}
function renderCoverCurrent() {
  const box = $('cover-current'); const d = editing && editing.data;
  if (!d || !d.cover) { box.hidden = true; return; }
  box.hidden = false; box.innerHTML = `<img alt=""><span>Current cover${coverId ? ' (will be replaced by the one you picked)' : ''}.</span> ${coverId ? '<button class="link keep">Keep the current cover</button>' : ''}`;
  getBlob(d.cover).then((b) => { const i = box.querySelector('img'); if (i) i.src = URL.createObjectURL(b); }).catch(() => {});
  const k = box.querySelector('.keep'); if (k) k.onclick = () => { coverId = null; renderImages(); renderCoverCurrent(); };
}
function addVideo(v = {}) {
  const r = document.createElement('div'); r.className = 'vrow';
  r.innerHTML = `<div class="vhead"><b>Video</b><button class="link rm">Remove</button></div>
    <label>Link <input class="v-url" placeholder="https://www.youtube.com/watch?v=..." autocomplete="off"></label>
    <div class="grid2"><label>Description (Bulgarian)<textarea class="v-bg" rows="4"></textarea></label><label>Description (English) <small class="muted">optional</small><textarea class="v-en" rows="4"></textarea></label></div>`;
  r.querySelector('.v-url').value = v.url || ''; r.querySelector('.v-bg').value = v.bg || ''; r.querySelector('.v-en').value = v.en || '';
  r.querySelector('.rm').onclick = () => r.remove();
  $('videos').appendChild(r);
}
function addFiles(list) {
  for (const f of list) {
    if (!f.type.startsWith('image/')) continue;
    images.push({ id: 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), file: f, url: URL.createObjectURL(f) });
  }
  if (!coverId && images.length && !(editing && editing.data && editing.data.cover)) coverId = images[0].id;
  renderImages(); renderCoverCurrent();
}
function renderImages() {
  const box = $('images'); box.innerHTML = '';
  images.forEach((im, i) => {
    const d = document.createElement('div'); d.className = 'img';
    d.innerHTML = `<img alt="" src="${im.url || ''}"><div class="bar"><label><input type="radio" name="cover" ${im.id === coverId ? 'checked' : ''}> cover</label><span><button class="l" title="Move earlier">←</button><button class="r" title="Move later">→</button><button class="x" title="Remove">✕</button></span></div>`;
    d.querySelector('input').onchange = () => { coverId = im.id; renderCoverCurrent(); };
    d.querySelector('.l').onclick = () => { if (i > 0) { [images[i - 1], images[i]] = [images[i], images[i - 1]]; renderImages(); } };
    d.querySelector('.r').onclick = () => { if (i < images.length - 1) { [images[i + 1], images[i]] = [images[i], images[i + 1]]; renderImages(); } };
    d.querySelector('.x').onclick = () => { images.splice(i, 1); if (coverId === im.id) coverId = null; renderImages(); renderCoverCurrent(); };
    box.appendChild(d);
  });
}

/* ---------------- sections view ---------------- */
async function showSections(keepLog) {
  show('sections'); if (!keepLog) { $('sec-log').hidden = true; $('sec-log').textContent = ''; }
  try { await loadSections(); } catch (e) {}
  const box = $('section-list'); box.innerHTML = '';
  for (const s of allSections()) {
    const d = document.createElement('div'); d.className = 's';
    d.innerHTML = `<span><b>${esc(s.en)}</b> · ${esc(s.bg)} <span class="muted">${s.id === DRAFTS ? '(hidden, only visible here)' : '/' + esc(s.id) + '/'}</span></span>`;
    box.appendChild(d);
  }
}
async function addSection() {
  const bg = $('s-bg').value.trim(), en = $('s-en').value.trim(); let id = slugify($('s-id').value || en);
  if (!bg || !en) return alert('Please enter the name in both languages.');
  if (!id || id === DRAFTS || allSections().some((s) => s.id === id)) return alert('That address is already used or not allowed. Please choose another.');
  $('add-section').disabled = true; $('sec-log').textContent = ''; const L = (m) => logTo('sec-log', m);
  try {
    await loadSections();
    const next = sections.concat([{ id, bg, en }]);
    const entries = []; const tree = await getTree();
    L('Creating the section pages…');
    for (const l of LANGS) {
      const baseId = (sections.find((s) => s.id === 'stage') || sections[0]).id;
      const base = await getText(`${l}/${baseId}/index.html`);
      const name = { bg, en }[l];
      let h = base.replace(/<title>[^<]*<\/title>/, `<title>${esc(name)}</title>`)
        .replace(/(<meta (?:name="title"|property="og:title"|property="twitter:title") content=")[^"]*(")/g, (m, a, b) => a + esc(name) + b)
        .replace(/<h1>[^<]*<\/h1>/, `<h1>${esc(name)}</h1>`)
        .replace(/(<div class="grid c3">)[\s\S]*?(<\/div>\s*<\/section>\s*<\/main>)/, '$1$2');
      const other = l === 'bg' ? 'en' : 'bg';
      h = h.replace(new RegExp(`\\.\\./\\.\\./${other}/[\\w-]+/index\\.html`), `../../${other}/${id}/index.html`);
      put(entries, { path: `${l}/${id}/index.html`, text: h });
    }
    L('Adding the new menu item to every page…');
    const pages = tree.filter((p) => /^(bg|en)\/.*\.html$/.test(p));
    await pool(pages, 8, async (p) => {
      const html = await getText(p); const out = withNav(p, html, next);
      if (out !== html) put(entries, { path: p, text: out });
    });
    for (const e of entries.filter((x) => x.path.endsWith('/index.html') && x.path.split('/')[1] === id)) e.text = withNav(e.path, e.text, next);
    put(entries, { path: 'cms-data/sections.json', text: JSON.stringify({ sections: next }, null, 2) });
    L(`Uploading ${entries.length} files…`);
    await commit(entries, `CMS: add section ${id}`);
    sections = next; L('Done. The new section appears in the menu within a minute or two.');
    $('s-bg').value = $('s-en').value = $('s-id').value = ''; delete $('s-id').dataset.t; showSections(true);
  } catch (e) { L('Error: ' + e.message); }
  $('add-section').disabled = false;
}

/* ---------------- landing page ---------------- */
async function showLanding() {
  show('landing'); $('l-log').hidden = true; $('l-log').textContent = ''; $('l-preview').innerHTML = ''; $('l-images').innerHTML = '';
  landing = { post: null, imgPath: null, w: 0, h: 0, blob: null }; $('l-save').disabled = true;
  try {
    if (!allPosts.length) await refresh();
    const html = await getText('bg/index.html');
    const m = html.match(/<a href="([^"]*)" class="fullscreen-link">[\s\S]*?<img src="\.\.\/([^"]+)"[^>]*alt="([^"]*)"/);
    $('landing-now').innerHTML = m ? `<img alt="" id="l-now-img"><div><b>${esc(m[3])}</b><br><span class="muted">${esc(m[1].replace(/\/index\.html$/, ''))}</span></div>` : '';
    if (m) getBlob(m[2]).then((b) => { $('l-now-img').src = URL.createObjectURL(b); }).catch(() => {});
    const posts = allPosts.filter((p) => published(p.section) && !p.series);
    $('l-post').innerHTML = '<option value="">Choose a post…</option>' + posts.map((p) => `<option value="${esc(p.path || p.section + '/' + p.slug)}">${esc(sec(p.section).en)} · ${p.nested ? esc(p.parentTitle) + ' · ' : ''}${esc(p.title)}</option>`).join('');
    $('l-hint').textContent = '';
  } catch (e) { $('l-hint').textContent = e.message; }
}
async function pickLandingPost() {
  const path = $('l-post').value; $('l-images').innerHTML = ''; $('l-preview').innerHTML = ''; landing = { post: null, imgPath: null, w: 0, h: 0, blob: null }; $('l-save').disabled = true;
  if (!path) return;
  $('l-hint').textContent = 'Loading photos…';
  try {
    const html = await getText(`bg/${path}/index.html`); const pg = parsePage(html);
    const en = await tryText(`en/${path}/index.html`);
    landing.post = { path, bg: pg.c.title, en: en ? parsePage(en).c.title : pg.c.title };
    $('l-hint').textContent = pg.imgs.length ? 'Click the photo to use. Photos imported from the old site are small (about 400 px), so for a sharp full-screen picture upload a larger one.' : 'This post has no photos. Upload one below.';
    pg.imgs.forEach((im) => {
      const d = document.createElement('div'); d.className = 'img pick'; d.innerHTML = '<img alt="">'; $('l-images').appendChild(d);
      getBlob(im.full).then((b) => { d.querySelector('img').src = URL.createObjectURL(b); }).catch(() => {});
      d.onclick = () => { document.querySelectorAll('#l-images .img').forEach((x) => x.classList.remove('sel')); d.classList.add('sel'); landing.imgPath = im.full; landing.blob = null; landing.w = im.w; landing.h = im.h; $('l-save').disabled = false; previewLanding(d.querySelector('img').src); };
    });
  } catch (e) { $('l-hint').textContent = e.message; }
}
function previewLanding(src) {
  $('l-preview').innerHTML = `<img alt="" src="${src}">`;
  const i = $('l-preview').querySelector('img'); i.onload = () => { if (i.naturalWidth < 1500) $('l-hint').textContent = `This photo is ${i.naturalWidth} px wide, so it may look soft full screen. A photo of 2000 px or more is best.`; };
}
async function landingUpload(file) {
  if (!file) return;
  const bmp = await loadBitmap(file); const full = await scaled(bmp, FULL_MAX);
  landing.blob = full.blob; landing.w = full.w; landing.h = full.h; landing.imgPath = null;
  document.querySelectorAll('#l-images .img').forEach((x) => x.classList.remove('sel'));
  previewLanding(URL.createObjectURL(full.blob)); $('l-save').disabled = !landing.post; if (!landing.post) $('l-hint').textContent = 'Now choose the post to link to.';
}
async function saveLanding() {
  if (!landing.post || (!landing.imgPath && !landing.blob)) return;
  $('l-save').disabled = true; $('l-log').textContent = '';
  try {
    const entries = []; let imgPath = landing.imgPath;
    if (landing.blob) { imgPath = `assets/landing/${Date.now().toString(36)}.${extOf(landing.blob)}`; entries.push({ path: imgPath, bytes: await landing.blob.arrayBuffer() }); }
    for (const l of LANGS) {
      const ip = `${l}/index.html`; const html = await getText(ip);
      const title = esc(landing.post[l] || landing.post.bg);
      const block = `<a href="${landing.post.path}/index.html" class="fullscreen-link"> <img src="../${imgPath}" srcset="" alt="${title}" sizes="100vw" loading="eager" decoding="async" fetchpriority="auto" width="${landing.w}" height="${landing.h}"><span class="feature-title">${title}</span> </a>`;
      if (!/<a href="[^"]*" class="fullscreen-link">/.test(html)) throw new Error('Landing block not found in ' + ip);
      put(entries, { path: ip, text: html.replace(/<a href="[^"]*" class="fullscreen-link">[\s\S]*?<\/a>/, () => block) });
    }
    logTo('l-log', `Uploading ${entries.length} files…`);
    await commit(entries, 'CMS: landing page');
    logTo('l-log', 'Done. The landing page updates within a minute or two.');
  } catch (e) { logTo('l-log', 'Error: ' + e.message); }
  $('l-save').disabled = false;
}

/* ---------------- versions ---------------- */
const nextVersion = (v) => {
  const m = /^(\d+)\.(\d+)\.([a-z])$/.exec(v || ''); if (!m) return '';
  return m[3] === 'z' ? `${m[1]}.${String(+m[2] + 1).padStart(2, '0')}.a` : `${m[1]}.${m[2]}.${String.fromCharCode(m[3].charCodeAt(0) + 1)}`;
};
async function siteVersion() { const t = await tryText('version.json'); try { return t ? JSON.parse(t) : null; } catch (e) { return null; } }
async function showVersions() {
  show('versions'); $('v-log').hidden = true; $('v-log').textContent = '';
  const cur = await siteVersion(); $('v-current').textContent = cur ? cur.version : 'unknown'; $('v-name').value = nextVersion(cur && cur.version);
  const box = $('v-list'); box.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const refs = await (await gh(repoPath('/git/matching-refs/tags/v'))).json();
    const rows = await pool(refs, 6, async (r) => {
      const name = r.ref.replace('refs/tags/', ''); let note = '', date = '';
      if (r.object.type === 'tag') { try { const t = await (await gh(repoPath(`/git/tags/${r.object.sha}`))).json(); note = t.message || ''; date = (t.tagger && t.tagger.date) || ''; } catch (e) {} }
      return { name, note: note.trim(), date, ref: r };
    });
    rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.name.localeCompare(a.name, undefined, { numeric: true }));
    box.innerHTML = rows.length ? '' : '<p class="muted">No saved versions yet.</p>';
    for (const r of rows) {
      const d = document.createElement('div'); d.className = 's';
      d.innerHTML = `<span><b>${esc(r.name.replace(/^v/, ''))}</b> <span class="muted">${esc(r.date ? r.date.slice(0, 10) : '')}</span><br>${esc(r.note)}</span><button class="link restore">Go back to this version</button>`;
      d.querySelector('.restore').onclick = () => restoreVersion(r);
      box.appendChild(d);
    }
  } catch (e) { box.innerHTML = `<p class="msg">${esc(e.message)}</p>`; }
}
async function saveVersion() {
  const name = $('v-name').value.trim().replace(/^v/, ''), note = $('v-note').value.trim();
  if (!/^[\w.-]+$/.test(name)) return alert('Please enter a version name such as 1.01.c');
  $('v-save').disabled = true; $('v-log').textContent = ''; const L = (m) => logTo('v-log', m);
  try {
    const entries = [{ path: 'version.json', text: JSON.stringify({ version: name, date: new Date().toISOString().slice(0, 10), note }, null, 2) + '\n' }];
    const cl = (await tryText('CHANGELOG.md')) || '# Changelog\n';
    const head = cl.startsWith('# Changelog') ? '# Changelog\n' : '';
    const rest = cl.startsWith('# Changelog') ? cl.slice('# Changelog'.length).replace(/^\n+/, '') : cl;
    entries.push({ path: 'CHANGELOG.md', text: `${head}\n## ${name} (${new Date().toISOString().slice(0, 10)})\n${note || 'Saved version'}\n\n${rest}` });
    L('Saving…');
    const sha = await commit(entries, `Version ${name}`);
    const tag = await (await gh(repoPath('/git/tags'), { method: 'POST', body: { tag: 'v' + name, message: note || `Version ${name}`, object: sha, type: 'commit' } })).json();
    await gh(repoPath('/git/refs'), { method: 'POST', body: { ref: 'refs/tags/v' + name, sha: tag.sha } });
    L('Done. Version ' + name + ' saved.'); $('v-note').value = ''; await showVersions(); $('v-log').hidden = false; $('v-log').textContent = 'Done. Version ' + name + ' saved.';
  } catch (e) { L('Error: ' + (e.status === 422 ? 'a version with this name already exists. ' : '') + e.message); }
  $('v-save').disabled = false;
}
async function restoreVersion(r) {
  if (!confirm(`Go back to version ${r.name.replace(/^v/, '')}? The website returns to exactly how it was then. Posts, photos and settings made after that version will no longer be on the site. They stay in the history, so you can return to a newer saved version later.`)) return;
  $('v-log').textContent = ''; const L = (m) => logTo('v-log', m);
  try {
    L('Restoring…');
    let csha = r.ref.object.sha;
    if (r.ref.object.type === 'tag') csha = (await (await gh(repoPath(`/git/tags/${csha}`))).json()).object.sha;
    const tree = (await (await gh(repoPath(`/git/commits/${csha}`))).json()).tree.sha;
    const head = (await (await gh(repoPath(`/git/ref/heads/${cfg.branch}`))).json()).object.sha;
    const c = await (await gh(repoPath('/git/commits'), { method: 'POST', body: { message: `Restore ${r.name}`, tree, parents: [head] } })).json();
    await gh(repoPath(`/git/refs/heads/${cfg.branch}`), { method: 'PATCH', body: { sha: c.sha } });
    L(`Done. The website is back at version ${r.name.replace(/^v/, '')}. It updates within a minute or two.`);
    await refresh().catch(() => {}); const cur = await siteVersion(); $('v-current').textContent = cur ? cur.version : 'unknown';
  } catch (e) { L('Error: ' + e.message); }
}

/* ---------------- login & wiring ---------------- */
async function connect() {
  const repo = $('repo').value.trim(), branch = $('branch').value.trim() || 'main', token = $('token').value.trim() || cfg.token;
  $('login-msg').className = 'msg'; $('login-msg').textContent = 'Checking…';
  cfg = { repo, branch, token };
  try {
    const r = await (await gh(repoPath(''))).json();
    if (r.permissions && !r.permissions.push) throw new Error('This token can read the repository but not write to it.');
    save(); $('who').textContent = repo; $('logout').hidden = false; showList();
  } catch (e) { $('login-msg').textContent = e.status === 401 ? 'The token was not accepted.' : e.status === 404 ? 'Repository not found, or the token has no access to it.' : e.message; }
}
function init() {
  fillSections();
  $('connect').onclick = connect;
  $('logout').onclick = () => { cfg = {}; try { localStorage.removeItem('cms-cfg'); } catch (e) {} $('logout').hidden = true; $('who').textContent = ''; show('login'); };
  $('new-post').onclick = () => openEditor(null);
  $('cancel').onclick = showList;
  $('publish').onclick = publish;
  $('delete').onclick = () => editing && removePost(editing.section, editing.slug).then(() => {});
  $('add-video').onclick = () => addVideo();
  $('pick').onclick = () => $('files').click();
  $('files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
  const drop = $('drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };
  $('bg-title').oninput = () => { if (!slugTouched && !editing) $('f-slug').value = slugify($('bg-title').value); };
  $('f-slug').oninput = () => { slugTouched = true; };
  document.querySelectorAll('#topnav button').forEach((b) => b.onclick = () => {
    reorder = null;
    if (b.dataset.view === 'list') showList(); else if (b.dataset.view === 'sections') showSections(); else if (b.dataset.view === 'versions') showVersions(); else showLanding();
  });
  $('reorder').onclick = () => { reorder = allPosts.filter((p) => p.section === listSection && !p.nested).map((p) => p.slug); renderList(); };
  $('cancel-order').onclick = () => { reorder = null; renderList(); };
  $('save-order').onclick = saveOrder;
  $('add-section').onclick = addSection;
  $('s-en').oninput = () => { if (!$('s-id').dataset.t) $('s-id').value = slugify($('s-en').value); };
  $('s-id').oninput = () => { $('s-id').dataset.t = '1'; };
  $('l-post').onchange = pickLandingPost;
  $('l-upload').onclick = () => $('l-file').click();
  $('l-file').onchange = (e) => { landingUpload(e.target.files[0]); e.target.value = ''; };
  $('l-save').onclick = saveLanding;
  $('v-save').onclick = saveVersion;
  $('adminver').textContent = 'v' + ADMIN_VERSION;
  if (cfg.token && cfg.repo) { $('repo').value = cfg.repo; $('branch').value = cfg.branch || 'main'; $('who').textContent = cfg.repo; $('logout').hidden = false; showList().catch(() => show('login')); }
  else show('login');
}
init();
})();
