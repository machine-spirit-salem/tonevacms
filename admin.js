/* Site admin: creates, edits and deletes posts in the website repo through the GitHub API. */
(() => {
'use strict';

const SECTIONS = [
  { id: 'stage',      bg: 'Сцена',    en: 'Stage' },
  { id: 'video',      bg: 'Видео',    en: 'Video' },
  { id: 'drawings',   bg: 'Рисунки',  en: 'Drawings' },
  { id: 'portraits',  bg: 'Портрети', en: 'Portraits' },
  { id: 'exhibition', bg: 'Изложби',  en: 'Exhibitions' },
];
const LANGS = ['bg', 'en'];
const FULL_MAX = 2400, VIEW_MAX = 1200, COVER = 900, OG_W = 1200;
const $ = (id) => document.getElementById(id);

/* ---------------- state ---------------- */
let cfg = load();            // { repo, branch, token }
let editing = null;          // null for a new post, or {section, slug, data, hasData}
let images = [];             // editor images [{id, file?, existing?, full?, view?, w, h, url}]
let coverId = null;
let listSection = 'all';
let allPosts = [];

function load() { try { return JSON.parse(localStorage.getItem('cms-cfg')) || {}; } catch (e) { return {}; } }
function save() { try { localStorage.setItem('cms-cfg', JSON.stringify(cfg)); } catch (e) {} }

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
async function getText(path) {
  const r = await gh(repoPath(`/contents/${encodeURI(path)}?ref=${encodeURIComponent(cfg.branch)}`),
    { headers: { Accept: 'application/vnd.github.raw+json' } });
  return r.text();
}
async function getBlob(path) {
  const r = await gh(repoPath(`/contents/${encodeURI(path)}?ref=${encodeURIComponent(cfg.branch)}`),
    { headers: { Accept: 'application/vnd.github.raw+json' } });
  return r.blob();
}
async function tryText(path) { try { return await getText(path); } catch (e) { if (e.status === 404) return null; throw e; } }

/* ---------------- helpers ---------------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const sec = (id) => SECTIONS.find((s) => s.id === id);
const BG = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sht',ъ:'a',ь:'y',ю:'yu',я:'ya' };
function slugify(s) {
  return s.toLowerCase().split('').map((c) => BG[c] !== undefined ? BG[c] : c).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
function paragraphs(t) {
  return t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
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
function log(msg) { const l = $('log'); l.hidden = false; l.textContent += msg + '\n'; l.scrollTop = l.scrollHeight; }
function show(view) { for (const v of ['login', 'list', 'edit']) $('view-' + v).hidden = v !== view; }

/* ---------------- images ---------------- */
async function loadBitmap(blob) { return createImageBitmap(blob, { imageOrientation: 'from-image' }); }
function render(bmp, w, h, sx = 0, sy = 0, sw = bmp.width, sh = bmp.height) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
  return c;
}
function toBlob(canvas, type, q) {
  return new Promise((res) => canvas.toBlob((b) => res(b), type, q));
}
async function scaled(bmp, max, type = 'image/webp', q = 0.86) {
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  let b = await toBlob(render(bmp, w, h), type, q);
  if (type === 'image/webp' && b && b.type !== 'image/webp') b = await toBlob(render(bmp, w, h), 'image/jpeg', q); // old browsers
  return { blob: b, w, h };
}
const extOf = (blob) => (blob.type === 'image/webp' ? 'webp' : 'jpg');

/* ---------------- templates & page building ---------------- */
const tpl = {};
async function template(lang) {
  if (!tpl[lang]) { const r = await fetch(`templates/post.${lang}.html`, { cache: 'no-store' }); if (!r.ok) throw new Error('Missing template ' + lang); tpl[lang] = await r.text(); }
  return tpl[lang];
}
function topBlock(lang, section, c, videos) {
  const name = sec(section)[lang];
  const parts = [`<a href="../index.html">&larr; ${esc(name)}</a>`, `<h1>${esc(c.title)}</h1>`];
  if (c.subtitle) parts.push(section === 'video' ? `<h2 class="subtitle">${esc(c.subtitle)}</h2>` : `<h2>${esc(c.subtitle)}</h2>`);
  if (c.year) parts.push(`<p class="sponsor-name">${esc(c.year)}</p>`);
  const credits = c.credits.split('\n').map((l) => l.trim()).filter(Boolean);
  if (credits.length) parts.push(`<div class="grid c2"><div class="prose"><ul class="authors">${credits.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div></div>`);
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
  const items = post.images.map((im, i) =>
    `<div class="item"><img src="../../../${im.view}" alt="${esc(c.title)} ${i + 1}" loading="lazy" data-album-image="true" data-index="${i}" data-full="../../../${im.full}" decoding="async" fetchpriority="auto" width="${im.w}" height="${im.h}"></div>`).join('');
  const desc = c.subtitle || c.title;
  const og = post.images.length ? `../../../${post.ogImage}` : '';
  return h.replaceAll('{{TITLE}}', esc(c.title)).replaceAll('{{DESC}}', esc(desc)).replaceAll('{{OGIMAGE}}', og)
    .replaceAll('{{OTHER}}', otherHref).replace('{{TOP}}', () => topBlock(lang, post.section, c, post.videos))
    .replace('{{ITEMS}}', () => items);
}
const card = (slug, title, cover) =>
  `<a href="${slug}/index.html" class="card"> <div class="card-title"> <h3>${esc(title)}</h3> </div> <img src="../../${cover}" alt="${esc(title)}" loading="lazy" decoding="async" fetchpriority="auto" width="400" height="400"> </a>`;
const cardRe = (slug) => new RegExp(`<a href="${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/index\\.html" class="card">[\\s\\S]*?</a>`);
function gridBounds(html) {
  const open = html.indexOf('<div class="grid c3">');
  if (open < 0) throw new Error('Gallery grid not found in the section page');
  const start = open + '<div class="grid c3">'.length;
  const main = html.indexOf('</main>');
  const end = html.lastIndexOf('</a>', main) + 4;       // after the last card
  return { start, end: end < start ? start : end };
}
function putCard(html, slug, cardHtml, position) {
  const re = cardRe(slug);
  if (re.test(html)) return html.replace(re, () => cardHtml);
  const b = gridBounds(html);
  return position === 'end' ? html.slice(0, b.end) + cardHtml + html.slice(b.end) : html.slice(0, b.start) + cardHtml + html.slice(b.start);
}
const dropCard = (html, slug) => html.replace(cardRe(slug), '');

/* ---------------- commit ---------------- */
async function commit(entries, message) {
  const ref = await (await gh(repoPath(`/git/ref/heads/${cfg.branch}`))).json();
  const head = ref.object.sha;
  const base = (await (await gh(repoPath(`/git/commits/${head}`))).json()).tree.sha;
  const tree = [];
  for (const e of entries) {
    if (e.remove) { tree.push({ path: e.path, mode: '100644', type: 'blob', sha: null }); continue; }
    const body = e.bytes ? { content: b64(e.bytes), encoding: 'base64' } : { content: e.text, encoding: 'utf-8' };
    const blob = await (await gh(repoPath('/git/blobs'), { method: 'POST', body })).json();
    tree.push({ path: e.path, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const t = await (await gh(repoPath('/git/trees'), { method: 'POST', body: { base_tree: base, tree } })).json();
  const c = await (await gh(repoPath('/git/commits'), { method: 'POST', body: { message, tree: t.sha, parents: [head] } })).json();
  await gh(repoPath(`/git/refs/heads/${cfg.branch}`), { method: 'PATCH', body: { sha: c.sha } });
  return c.sha;
}

/* ---------------- publish ---------------- */
function readForm() {
  const g = (id) => $(id).value;
  const lang = (l) => ({ title: g(l + '-title').trim(), subtitle: g(l + '-subtitle').trim(), year: g(l + '-year').trim(), credits: g(l + '-credits'), text: g(l + '-text') });
  return {
    section: g('f-section'), slug: slugify(g('f-slug')),
    bg: lang('bg'), en: lang('en'),
    videos: [...document.querySelectorAll('#videos .vrow')].map((r) => ({ url: r.querySelector('.v-url').value.trim(), bg: r.querySelector('.v-bg').value, en: r.querySelector('.v-en').value })).filter((v) => v.url),
    position: g('f-position'),
  };
}
async function publish() {
  const f = readForm();
  if (!f.bg.title) return alert('Please enter a Bulgarian title.');
  if (!f.slug) return alert('Please enter an address (slug).');
  if (!editing && allPosts.some((p) => p.section === f.section && p.slug === f.slug)) return alert('A post with this address already exists in this section.');
  if (!images.length && !f.videos.length) { if (!confirm('This post has no images and no videos. Publish anyway?')) return; }
  const hasEn = !!f.en.title;
  $('publish').disabled = true; $('log').textContent = '';
  try {
    const dir = `assets/posts/${f.section}-${f.slug}`;
    const entries = [], post = { section: f.section, slug: f.slug, bg: f.bg, en: hasEn ? f.en : null, videos: f.videos, images: [] };

    // images
    log('Processing images…');
    const prev = editing && editing.data ? editing.data : null;
    for (const im of images) {
      if (im.existing) { post.images.push({ id: im.id, view: im.view, full: im.full, w: im.w, h: im.h }); continue; }
      const bmp = await loadBitmap(im.file);
      const full = await scaled(bmp, FULL_MAX), view = await scaled(bmp, VIEW_MAX, 'image/webp', 0.84);
      const fp = `${dir}/${im.id}-full.${extOf(full.blob)}`, vp = `${dir}/${im.id}.${extOf(view.blob)}`;
      entries.push({ path: fp, bytes: await full.blob.arrayBuffer() }, { path: vp, bytes: await view.blob.arrayBuffer() });
      post.images.push({ id: im.id, view: vp, full: fp, w: view.w, h: view.h });
      im.__bmp = bmp;
    }
    // cover
    let coverPath = null;
    if (post.images.length) {
      const cid = images.some((i) => i.id === coverId) ? coverId : images[0].id;
      const keep = prev && prev.coverId === cid && prev.cover && prev.ogImage;
      if (keep) { coverPath = prev.cover; post.ogImage = prev.ogImage; }
      else {
        const im = images.find((i) => i.id === cid);
        let bmp = im.__bmp;
        if (!bmp) bmp = await loadBitmap(await getBlob(im.full));
        const s = Math.min(bmp.width, bmp.height), sx = (bmp.width - s) / 2, sy = (bmp.height - s) / 2;
        const cv = await toBlob(render(bmp, Math.min(COVER, s), Math.min(COVER, s), sx, sy, s, s), 'image/webp', 0.86);
        const og = await scaled(bmp, OG_W, 'image/jpeg', 0.86);
        coverPath = `${dir}/cover-${cid}.${extOf(cv)}`; post.ogImage = `${dir}/og-${cid}.jpg`;
        entries.push({ path: coverPath, bytes: await cv.arrayBuffer() }, { path: post.ogImage, bytes: await og.blob.arrayBuffer() });
      }
      post.coverId = cid; post.cover = coverPath;
    }

    // pages
    log('Building pages…');
    const bgHref = (l) => hasEn ? `../../../en/${f.section}/${f.slug}/index.html` : `../../../en/${f.section}/index.html`;
    entries.push({ path: `bg/${f.section}/${f.slug}/index.html`, text: await buildPage('bg', post, bgHref()) });
    if (hasEn) entries.push({ path: `en/${f.section}/${f.slug}/index.html`, text: await buildPage('en', post, `../../../bg/${f.section}/${f.slug}/index.html`) });
    else if (prev && prev.en) entries.push({ path: `en/${f.section}/${f.slug}/index.html`, remove: true });

    // section index pages
    const cv = coverPath || (prev && prev.cover) || '';
    for (const l of LANGS) {
      const ip = `${l}/${f.section}/index.html`;
      let html = await getText(ip);
      if (l === 'en' && !hasEn) { if (cardRe(f.slug).test(html)) html = dropCard(html, f.slug); else continue; }
      else html = putCard(html, f.slug, card(f.slug, post[l].title, cv), f.position);
      entries.push({ path: ip, text: html });
    }

    // removed images (edit)
    if (prev) for (const old of prev.images || []) if (!post.images.some((i) => i.id === old.id)) entries.push({ path: old.view, remove: true }, { path: old.full, remove: true });
    if (prev && prev.cover && prev.cover !== post.cover) entries.push({ path: prev.cover, remove: true }, { path: prev.ogImage, remove: true });

    post.v = 1;
    entries.push({ path: `cms-data/${f.section}/${f.slug}.json`, text: JSON.stringify(post, null, 2) });

    log(`Uploading ${entries.length} files…`);
    await commit(entries, `CMS: ${editing ? 'update' : 'add'} ${f.section}/${f.slug}`);
    log('Done. The site updates within a minute or two (hard refresh if you still see the old page).');
    await refresh();
    editing = { section: f.section, slug: f.slug, data: post, hasData: true };
    $('edit-heading').textContent = 'Edit post'; $('f-section').disabled = true; $('f-slug').disabled = true;
    $('position-row').hidden = true; $('delete').hidden = false;
    images = images.map((im, i) => ({ id: im.id, existing: true, view: post.images[i].view, full: post.images[i].full, w: post.images[i].w, h: post.images[i].h, url: im.url }));
    renderImages();
  } catch (e) {
    log('Error: ' + e.message);
    if (e.status === 403 || e.status === 404) log('The token probably cannot write to the website repository. On GitHub open the token (Settings > Developer settings > Fine-grained tokens), choose Edit, make sure the repository is selected and set Contents to "Read and write", then update it and try again.');
  } finally { $('publish').disabled = false; }
}

async function removePost(section, slug) {
  if (!confirm(`Delete “${slug}” from ${section}? This removes its pages and, for posts made here, its images.`)) return;
  $('log').textContent = ''; log('Deleting…');
  try {
    const ref = await (await gh(repoPath(`/git/ref/heads/${cfg.branch}`))).json();
    const commitInfo = await (await gh(repoPath(`/git/commits/${ref.object.sha}`))).json();
    const tree = await (await gh(repoPath(`/git/trees/${commitInfo.tree.sha}?recursive=1`))).json();
    const prefixes = [`bg/${section}/${slug}/`, `en/${section}/${slug}/`, `assets/posts/${section}-${slug}/`, `cms-data/${section}/${slug}.json`];
    const entries = tree.tree.filter((t) => t.type === 'blob' && prefixes.some((p) => t.path === p || t.path.startsWith(p))).map((t) => ({ path: t.path, remove: true }));
    for (const l of LANGS) {
      const ip = `${l}/${section}/index.html`; const html = await tryText(ip);
      if (html && cardRe(slug).test(html)) entries.push({ path: ip, text: dropCard(html, slug) });
    }
    await commit(entries, `CMS: delete ${section}/${slug}`);
    log('Deleted.'); await refresh(); showList();
  } catch (e) { log('Error: ' + e.message); alert(e.message + (e.status === 403 ? '\n\nThe token needs Contents: Read and write on the website repository.' : '')); }
}

/* ---------------- list ---------------- */
async function refresh() {
  allPosts = [];
  const tree = await (await gh(repoPath(`/git/trees/${encodeURIComponent(cfg.branch)}?recursive=1`))).json();
  const data = new Set(tree.tree.filter((t) => t.path.startsWith('cms-data/')).map((t) => t.path));
  await Promise.all(SECTIONS.map(async (s) => {
    const html = await tryText(`bg/${s.id}/index.html`); if (!html) return;
    for (const m of html.matchAll(/<a href="([^"\/]+)\/index\.html" class="card">[\s\S]*?<h3>([\s\S]*?)<\/h3>[\s\S]*?<img src="\.\.\/\.\.\/([^"]+)"/g)) {
      allPosts.push({ section: s.id, slug: m[1], title: m[2].trim(), cover: m[3], hasData: data.has(`cms-data/${s.id}/${m[1]}.json`) });
    }
  }));
}
function renderList() {
  const tabs = $('section-tabs'); tabs.innerHTML = '';
  for (const t of [{ id: 'all', bg: 'All' }, ...SECTIONS.map((s) => ({ id: s.id, bg: s.en }))]) {
    const b = document.createElement('button'); b.textContent = t.bg; b.className = listSection === t.id ? 'active' : '';
    b.onclick = () => { listSection = t.id; renderList(); }; tabs.appendChild(b);
  }
  const box = $('posts'); box.innerHTML = '';
  const posts = allPosts.filter((p) => listSection === 'all' || p.section === listSection);
  if (!posts.length) box.innerHTML = '<p class="muted">No posts here yet.</p>';
  for (const p of posts) {
    const d = document.createElement('div'); d.className = 'post';
    d.innerHTML = `<img alt="" data-src="${esc(p.cover)}"><b>${esc(p.title)}</b><span class="badge">${esc(sec(p.section).en)}${p.hasData ? '' : ' · imported (delete only)'}</span><div class="acts">${p.hasData ? '<button class="link e">Edit</button>' : ''}<button class="link d">Delete</button></div>`;
    d.querySelector('.d').onclick = () => removePost(p.section, p.slug);
    if (p.hasData) d.querySelector('.e').onclick = () => openEditor(p);
    box.appendChild(d);
    getBlob(p.cover).then((b) => { d.querySelector('img').src = URL.createObjectURL(b); }).catch(() => {});
  }
}
async function showList() {
  show('list'); $('posts').innerHTML = '<p class="muted">Loading…</p>';
  try { await refresh(); renderList(); } catch (e) { $('posts').innerHTML = `<p class="msg">${esc(e.message)}</p>`; }
}

/* ---------------- editor ---------------- */
function fillSections() {
  $('f-section').innerHTML = SECTIONS.map((s) => `<option value="${s.id}">${s.en} (${s.bg})</option>`).join('');
}
function setLang(l) {
  document.querySelectorAll('.lt').forEach((b) => b.classList.toggle('active', b.dataset.lang === l));
  for (const x of LANGS) $('lang-' + x).hidden = x !== l;
}
let slugTouched = false;
function resetForm() {
  for (const l of LANGS) for (const k of ['title', 'subtitle', 'year', 'credits', 'text']) $(`${l}-${k}`).value = '';
  $('videos').innerHTML = ''; $('f-slug').value = ''; $('f-position').value = 'start';
  images = []; coverId = null; slugTouched = false; setLang('bg'); $('log').hidden = true; $('log').textContent = '';
}
async function openEditor(p) {
  resetForm(); fillSections();
  if (!p) {
    editing = null; $('edit-heading').textContent = 'New post'; $('delete').hidden = true;
    $('f-section').disabled = false; $('f-slug').disabled = false; $('position-row').hidden = false;
    if (listSection !== 'all') $('f-section').value = listSection;
    show('edit'); renderImages(); return;
  }
  show('edit'); $('edit-heading').textContent = 'Edit post'; $('publish').disabled = true;
  try {
    const d = JSON.parse(await getText(`cms-data/${p.section}/${p.slug}.json`));
    editing = { section: p.section, slug: p.slug, data: d, hasData: true };
    $('f-section').value = d.section; $('f-slug').value = d.slug; $('f-section').disabled = true; $('f-slug').disabled = true;
    $('position-row').hidden = true; $('delete').hidden = false;
    for (const l of LANGS) if (d[l]) for (const k of ['title', 'subtitle', 'year', 'credits', 'text']) $(`${l}-${k}`).value = d[l][k] || '';
    (d.videos || []).forEach((v) => addVideo(typeof v === 'string' ? { url: v } : v));
    images = (d.images || []).map((i) => ({ id: i.id, existing: true, view: i.view, full: i.full, w: i.w, h: i.h }));
    coverId = d.coverId || (images[0] && images[0].id);
    renderImages();
    images.forEach((im) => getBlob(im.view).then((b) => { im.url = URL.createObjectURL(b); renderImages(); }).catch(() => {}));
  } catch (e) { alert(e.message); showList(); }
  $('publish').disabled = false;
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
  if (!coverId && images.length) coverId = images[0].id;
  renderImages();
}
function renderImages() {
  const box = $('images'); box.innerHTML = '';
  images.forEach((im, i) => {
    const d = document.createElement('div'); d.className = 'img';
    d.innerHTML = `<img alt="" src="${im.url || ''}"><div class="bar"><label><input type="radio" name="cover" ${im.id === coverId ? 'checked' : ''}> cover</label><span><button class="l" title="Move earlier">←</button><button class="r" title="Move later">→</button><button class="x" title="Remove">✕</button></span></div>`;
    d.querySelector('input').onchange = () => { coverId = im.id; };
    d.querySelector('.l').onclick = () => { if (i > 0) { [images[i - 1], images[i]] = [images[i], images[i - 1]]; renderImages(); } };
    d.querySelector('.r').onclick = () => { if (i < images.length - 1) { [images[i + 1], images[i]] = [images[i], images[i + 1]]; renderImages(); } };
    d.querySelector('.x').onclick = () => { images.splice(i, 1); if (coverId === im.id) coverId = images[0] ? images[0].id : null; renderImages(); };
    box.appendChild(d);
  });
}

/* ---------------- login ---------------- */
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

/* ---------------- wiring ---------------- */
function init() {
  fillSections();
  $('connect').onclick = connect;
  $('logout').onclick = () => { cfg = {}; try { localStorage.removeItem('cms-cfg'); } catch (e) {} $('logout').hidden = true; $('who').textContent = ''; show('login'); };
  $('add-video').onclick = () => addVideo();
  $('new-post').onclick = () => openEditor(null);
  $('cancel').onclick = showList;
  $('publish').onclick = publish;
  $('delete').onclick = () => editing && removePost(editing.section, editing.slug);
  $('pick').onclick = () => $('files').click();
  $('files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
  const drop = $('drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); };
  document.querySelectorAll('.lt').forEach((b) => b.onclick = () => setLang(b.dataset.lang));
  $('bg-title').oninput = () => { if (!slugTouched && !editing) $('f-slug').value = slugify($('bg-title').value); };
  $('f-slug').oninput = () => { slugTouched = true; };
  if (cfg.token && cfg.repo) { $('repo').value = cfg.repo; $('branch').value = cfg.branch || 'main'; $('who').textContent = cfg.repo; $('logout').hidden = false; showList().catch(() => show('login')); }
  else show('login');
}
init();
})();
