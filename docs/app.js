// Moji Blade v4.0.0 Static Explorer (GitHub Pages ready)

const FONT_LABELS = {
  gothic: 'ゴシック',
  mincho: '明朝体',
  pop: 'POP',
  brush: '行書体',
};

const BUG_LABELS = {
  NORMAL: '正常',
  AXIS_LOCK: '傾かない要塞',
  NO_ROTATION: '初動自壊',
  FLY_AWAY: '初動ぶっ飛び',
};

const ALL_FONTS = ['gothic', 'mincho', 'pop', 'brush'];
const ALL_CATS = ['hiragana', 'katakana', 'kanji', 'alphanumeric', 'symbol', 'other'];

const PRESETS = {
  normal_absorb: {
    scope: 'sim',
    inc: ['吸収系'],
    exc: ['バグ文字'],
    sortKey: 'absorb_best_measured',
    sortDir: 'desc',
  },
  counter_absorb: {
    scope: 'sim',
    inc: ['高火力限定吸収(カウンター)'],
    exc: [],
    sortKey: 'absorb_best_measured',
    sortDir: 'desc',
  },
  crit_absorb: {
    scope: 'sim',
    inc: ['対クリティカル吸収'],
    exc: [],
    sortKey: 'absorb_on_crit_best',
    sortDir: 'desc',
  },
  crit_rate: {
    scope: 'sim',
    inc: [],
    exc: [],
    sortKey: 'crit_rate_measured',
    sortDir: 'desc',
  },
  lifespan: {
    scope: 'sim',
    inc: [],
    exc: [],
    sortKey: 'solo_lifespan_sec',
    sortDir: 'desc',
  },
  bugs: {
    scope: 'all',
    inc: ['バグ文字'],
    exc: [],
    sortKey: 'bug_severity',
    sortDir: 'desc',
  },
  heaviest: {
    scope: 'all',
    inc: [],
    exc: [],
    sortKey: 'mass',
    sortDir: 'desc',
  },
  lightest: {
    scope: 'all',
    inc: [],
    exc: [],
    sortKey: 'mass',
    sortDir: 'asc',
  },
};

const PAGE_SIZE = 100;

const state = {
  meta: null,
  colIdx: {},
  rows: [],
  simShardCache: {},
  geomCache: {},
  filtered: [],
  page: 1,
  scope: 'all',
  fonts: new Set(ALL_FONTS),
  cats: new Set(ALL_CATS),
  tagState: new Map(), // tagId -> 1 (include) | -1 (exclude)
  sortKey: 'lifespan_effective',
  sortDir: 'desc',
  query: '',
  compare: [], // array of row objects (max 2)
  modalKey: null,
  polarMode: 'geom36', // 'geom36' | 'emp12'
  activePreset: null,
};

const el = (id) => document.getElementById(id);

function col(row, name) {
  return row[state.colIdx[name]];
}

function fmtNum(v, digits = 2, suffix = '') {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return Number(v).toFixed(digits) + suffix;
}

function fmtPct(v, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return (Number(v) * 100).toFixed(digits) + '%';
}

function fmtSigned(v, digits = 3) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const n = Number(v);
  return (n > 0 ? '+' : '') + n.toFixed(digits);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function init() {
  try {
    const [metaRes, allRes] = await Promise.all([
      fetch('./data/meta.json'),
      fetch('./data/all_glyphs.json'),
    ]);
    if (!metaRes.ok || !allRes.ok) throw new Error('データJSONの読み込みに失敗しました');

    state.meta = await metaRes.json();
    const allJson = await allRes.json();

    allJson.columns.forEach((name, i) => {
      state.colIdx[name] = i;
    });
    state.rows = allJson.rows;

    el('headerStats').textContent = `収録: ${state.meta.total_glyphs.toLocaleString()} 字 / 実戦計測: ${state.meta.simulated_glyphs.toLocaleString()} 字 (${state.meta.game_version})`;

    renderTagCloud();
    bindEvents();
    loadUrlParams();
    syncControlVisuals();
    applyFiltersAndSort();
  } catch (err) {
    el('tableBody').innerHTML = `<tr><td colspan="12">読込エラー: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function renderTagCloud() {
  const cloud = el('tagCloud');
  cloud.innerHTML = '';
  for (const tag of state.meta.tags) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tag-chip';
    btn.dataset.tagId = String(tag.id);
    btn.title = tag.desc;
    btn.textContent = `${tag.name} (${tag.count.toLocaleString()})`;
    btn.addEventListener('click', () => {
      state.activePreset = null;
      const cur = state.tagState.get(tag.id) || 0;
      const next = cur === 0 ? 1 : cur === 1 ? -1 : 0;
      if (next === 0) state.tagState.delete(tag.id);
      else state.tagState.set(tag.id, next);
      syncControlVisuals();
      applyFiltersAndSort();
    });
    cloud.appendChild(btn);
  }
}

function updateTagChipVisuals() {
  const chips = el('tagCloud').querySelectorAll('.tag-chip');
  for (const chip of chips) {
    const id = Number(chip.dataset.tagId);
    const st = state.tagState.get(id) || 0;
    const tagObj = state.meta.tags[id];
    chip.classList.remove('state-inc', 'state-exc');
    if (st === 1) {
      chip.classList.add('state-inc');
      chip.textContent = `+ ${tagObj.name} (${tagObj.count.toLocaleString()})`;
    } else if (st === -1) {
      chip.classList.add('state-exc');
      chip.textContent = `− ${tagObj.name} (${tagObj.count.toLocaleString()})`;
    } else {
      chip.textContent = `${tagObj.name} (${tagObj.count.toLocaleString()})`;
    }
  }
}

function resolveTagParam(token) {
  if (/^\d+$/.test(token)) {
    const id = Number(token);
    return state.meta.tags[id] ? id : null;
  }
  const found = state.meta.tags.find((t) => t.name === token);
  return found ? found.id : null;
}

function loadUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const q = params.get('q');
  if (q !== null) state.query = q.trim();

  const scope = params.get('scope');
  if (scope === 'all' || scope === 'sim') state.scope = scope;

  const sort = params.get('sort');
  if (sort && Object.hasOwn(state.colIdx, sort)) state.sortKey = sort;

  const dir = params.get('dir');
  if (dir === 'asc' || dir === 'desc') state.sortDir = dir;

  const fonts = params.get('fonts');
  if (fonts) {
    const valid = fonts.split(',').filter((f) => ALL_FONTS.includes(f));
    if (valid.length > 0) state.fonts = new Set(valid);
  }

  const cats = params.get('cats');
  if (cats) {
    const valid = cats.split(',').filter((c) => ALL_CATS.includes(c));
    if (valid.length > 0) state.cats = new Set(valid);
  }

  const inc = params.get('inc');
  if (inc) {
    for (const tok of inc.split(',').filter(Boolean)) {
      const id = resolveTagParam(tok);
      if (id !== null) state.tagState.set(id, 1);
    }
  }
  const exc = params.get('exc');
  if (exc) {
    for (const tok of exc.split(',').filter(Boolean)) {
      const id = resolveTagParam(tok);
      if (id !== null) state.tagState.set(id, -1);
    }
  }
}

function syncUrlParams() {
  try {
    const params = new URLSearchParams();
    if (state.query) params.set('q', state.query);
    if (state.scope !== 'all') params.set('scope', state.scope);
    if (state.sortKey !== 'lifespan_effective') params.set('sort', state.sortKey);
    if (state.sortDir !== 'desc') params.set('dir', state.sortDir);
    if (state.fonts.size < ALL_FONTS.length) {
      params.set('fonts', ALL_FONTS.filter((f) => state.fonts.has(f)).join(','));
    }
    if (state.cats.size < ALL_CATS.length) {
      params.set('cats', ALL_CATS.filter((c) => state.cats.has(c)).join(','));
    }
    const incNames = [];
    const excNames = [];
    for (const [id, st] of state.tagState.entries()) {
      const name = state.meta.tags[id]?.name;
      if (!name) continue;
      if (st === 1) incNames.push(name);
      else if (st === -1) excNames.push(name);
    }
    if (incNames.length) params.set('inc', incNames.join(','));
    if (excNames.length) params.set('exc', excNames.join(','));

    const qs = params.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', newUrl);
  } catch {}
}

function syncControlVisuals() {
  el('searchInput').value = state.query;
  el('scopeToggle').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.scope === state.scope);
  });
  el('fontFilters').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', state.fonts.has(b.dataset.font));
  });
  el('catFilters').querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', state.cats.has(b.dataset.cat));
  });
  if (el('sortSelect').querySelector(`option[value="${state.sortKey}"]`)) {
    el('sortSelect').value = state.sortKey;
  }
  el('presetBar').querySelectorAll('button[data-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === state.activePreset);
  });
  updateSortButton();
  updateTagChipVisuals();
}

function applyPreset(presetId) {
  const p = PRESETS[presetId];
  if (!p) return;
  state.activePreset = presetId;
  state.query = '';
  state.scope = p.scope;
  state.fonts = new Set(ALL_FONTS);
  state.cats = new Set(ALL_CATS);
  state.tagState.clear();
  for (const name of p.inc) {
    const id = resolveTagParam(name);
    if (id !== null) state.tagState.set(id, 1);
  }
  for (const name of p.exc) {
    const id = resolveTagParam(name);
    if (id !== null) state.tagState.set(id, -1);
  }
  state.sortKey = p.sortKey;
  state.sortDir = p.sortDir;
  syncControlVisuals();
  applyFiltersAndSort();
}

function bindEvents() {
  el('presetBar').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-preset]');
    if (!btn) return;
    applyPreset(btn.dataset.preset);
  });

  let searchTimer = null;
  el('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.activePreset = null;
      state.query = e.target.value.trim();
      syncControlVisuals();
      applyFiltersAndSort();
    }, 120);
  });

  el('clearFiltersBtn').addEventListener('click', () => {
    state.activePreset = null;
    state.query = '';
    state.scope = 'all';
    state.fonts = new Set(ALL_FONTS);
    state.cats = new Set(ALL_CATS);
    state.tagState.clear();
    state.sortKey = 'lifespan_effective';
    state.sortDir = 'desc';
    syncControlVisuals();
    applyFiltersAndSort();
  });

  el('scopeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scope]');
    if (!btn) return;
    state.activePreset = null;
    state.scope = btn.dataset.scope;
    syncControlVisuals();
    applyFiltersAndSort();
  });

  el('fontFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-font]');
    if (!btn) return;
    state.activePreset = null;
    const f = btn.dataset.font;
    if (state.fonts.has(f)) {
      if (state.fonts.size > 1) state.fonts.delete(f);
    } else {
      state.fonts.add(f);
    }
    syncControlVisuals();
    applyFiltersAndSort();
  });

  el('catFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    state.activePreset = null;
    const c = btn.dataset.cat;
    if (state.cats.has(c)) {
      if (state.cats.size > 1) state.cats.delete(c);
    } else {
      state.cats.add(c);
    }
    syncControlVisuals();
    applyFiltersAndSort();
  });

  el('sortSelect').addEventListener('change', (e) => {
    state.activePreset = null;
    state.sortKey = e.target.value;
    if (state.sortKey === 'absorb_min_opp_power') state.sortDir = 'asc';
    syncControlVisuals();
    applyFiltersAndSort();
  });

  el('sortDirBtn').addEventListener('click', () => {
    state.activePreset = null;
    state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
    syncControlVisuals();
    applyFiltersAndSort();
  });

  document.querySelectorAll('#glyphTable th.sortable').forEach((th) => {
    th.addEventListener('click', () => {
      state.activePreset = null;
      const k = th.dataset.key;
      if (state.sortKey === k) {
        state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sortKey = k;
        state.sortDir = k === 'absorb_min_opp_power' ? 'asc' : 'desc';
      }
      syncControlVisuals();
      applyFiltersAndSort();
    });
  });

  el('prevPageBtn').addEventListener('click', () => {
    if (state.page > 1) {
      state.page--;
      renderTable();
    }
  });
  el('nextPageBtn').addEventListener('click', () => {
    const maxP = Math.max(1, Math.ceil(state.filtered.length / PAGE_SIZE));
    if (state.page < maxP) {
      state.page++;
      renderTable();
    }
  });

  el('copyWikiBtn').addEventListener('click', copyAtwikiTable);
  el('downloadCsvBtn').addEventListener('click', downloadFilteredCsv);
  el('clearCompareBtn').addEventListener('click', () => {
    state.compare = [];
    renderCompare();
  });

  el('modalCloseBtn').addEventListener('click', closeModal);
  el('modalBackdrop').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });
}

function updateSortButton() {
  const btn = el('sortDirBtn');
  btn.dataset.dir = state.sortDir;
  btn.textContent = state.sortDir === 'desc' ? '降順 ▼' : '昇順 ▲';
  document.querySelectorAll('#glyphTable th.sortable').forEach((th) => {
    th.classList.toggle('sorted-col', th.dataset.key === state.sortKey);
  });
}

function buildSearchMatcher(rawQuery) {
  if (!rawQuery) return null;
  const q = rawQuery.trim();
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(q)) {
    const targetU = q.toUpperCase();
    return (row) => col(row, 'unicode') === targetU;
  }
  const tokens = q.split(/[\s,、]+/).filter(Boolean);
  let charSet;
  if (tokens.length > 1) {
    charSet = new Set(tokens.flatMap((t) => [...t.normalize('NFC')]));
  } else {
    charSet = new Set([...q.normalize('NFC')]);
  }
  return (row) => charSet.has(col(row, 'char'));
}

function applyFiltersAndSort() {
  const matcher = buildSearchMatcher(state.query);
  const incTags = [];
  const excTags = [];
  for (const [id, st] of state.tagState.entries()) {
    if (st === 1) incTags.push(id);
    else if (st === -1) excTags.push(id);
  }

  const out = [];
  for (let i = 0; i < state.rows.length; i++) {
    const r = state.rows[i];
    if (state.scope === 'sim' && !col(r, 'simulated')) continue;
    if (!state.fonts.has(col(r, 'font'))) continue;

    const cat = col(r, 'category');
    const normCat = state.cats.has(cat) ? cat : 'other';
    if (!state.cats.has(normCat)) continue;

    if (matcher && !matcher(r)) continue;

    const tagIds = col(r, 'tag_ids');
    if (incTags.length > 0 && !incTags.every((id) => tagIds.includes(id))) continue;
    if (excTags.length > 0 && excTags.some((id) => tagIds.includes(id))) continue;

    out.push(r);
  }

  const sortCol = state.colIdx[state.sortKey];
  const dir = state.sortDir === 'desc' ? -1 : 1;
  out.sort((a, b) => {
    const va = a[sortCol];
    const vb = b[sortCol];
    const na = va === null || va === undefined || Number.isNaN(va);
    const nb = vb === null || vb === undefined || Number.isNaN(vb);
    if (na && nb) return 0;
    if (na) return 1; // push nulls to bottom regardless of asc/desc
    if (nb) return -1;
    if (va === vb) return 0;
    return va < vb ? -1 * dir : 1 * dir;
  });

  state.filtered = out;
  state.page = 1;
  el('matchCount').textContent = `${out.length.toLocaleString()} 件ヒット / 全 ${state.rows.length.toLocaleString()} 件`;
  syncUrlParams();
  renderTable();
}

function renderTable() {
  const tbody = el('tableBody');
  const total = state.filtered.length;
  const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (state.page > maxPage) state.page = maxPage;
  const start = (state.page - 1) * PAGE_SIZE;
  const slice = state.filtered.slice(start, start + PAGE_SIZE);

  el('pageInfo').textContent = `${state.page} / ${maxPage} ページ (${total.toLocaleString()} 件)`;
  el('prevPageBtn').disabled = state.page <= 1;
  el('nextPageBtn').disabled = state.page >= maxPage;

  if (slice.length === 0) {
    tbody.innerHTML = '<tr><td colspan="12" class="loading-cell">条件に一致する文字がありません。</td></tr>';
    return;
  }

  const tagNames = state.meta.tags;
  const html = slice
    .map((r) => {
      const ch = col(r, 'char');
      const ft = col(r, 'font');
      const sim = col(r, 'simulated');
      const bug = col(r, 'bug_status');
      const bugBadge =
        bug === 'NORMAL'
          ? '<span class="badge badge-ok">正常</span>'
          : `<span class="badge badge-bug">${escapeHtml(BUG_LABELS[bug] || bug)}</span>`;

      const absMeas = col(r, 'absorb_best_measured');
      const absStr =
        absMeas === null
          ? '<span class="neg-num">未計測</span>'
          : `<span class="${absMeas > 0.15 ? 'pos-num' : 'neg-num'}">${fmtSigned(absMeas, 3)}</span>`;

      const absProb = col(r, 'absorb_best_prob');
      const absProbStr =
        absProb === null
          ? '—'
          : `<span class="${absProb >= 0.3 ? 'pos-num' : 'neg-num'}">${fmtPct(absProb, 0)}</span>`;

      const minPow = col(r, 'absorb_min_opp_power');
      const minPowStr = minPow === null ? '—' : `${Math.round(minPow * 100)}%`;

      const critMeas = col(r, 'crit_rate_measured');
      const critGeom = col(r, 'geom_crit_prob');
      const critStr =
        critMeas !== null
          ? `<span class="crit-num">${fmtPct(critMeas)}</span> <small>(実測)</small>`
          : `${fmtPct(critGeom)} <small>(幾何)</small>`;

      const lifeEff = col(r, 'lifespan_effective');
      const lifeKind = sim ? '実測' : '理論';

      const tagIds = col(r, 'tag_ids');
      const displayTags = tagIds
        .filter((id) => !['正常', '実戦シミュ済み'].includes(tagNames[id].name))
        .slice(0, 4)
        .map((id) => `<span class="badge badge-tag">${escapeHtml(tagNames[id].name)}</span>`)
        .join('');

      const simBadge = sim ? '<span class="badge badge-sim">実測</span>' : '';
      const key = `${ch}|${ft}`;

      return `<tr data-key="${escapeHtml(key)}">
        <td class="glyph-cell">${escapeHtml(ch)}</td>
        <td>${escapeHtml(FONT_LABELS[ft] || ft)} ${simBadge}</td>
        <td>${fmtNum(col(r, 'mass'), 3)}</td>
        <td>${fmtNum(lifeEff, 2, 's')} <small>(${lifeKind})</small></td>
        <td>${absStr}</td>
        <td>${absProbStr}</td>
        <td>${minPowStr}</td>
        <td>${fmtNum(col(r, 'geom_absorb_best'), 3)}</td>
        <td>${critStr}</td>
        <td>${bugBadge}</td>
        <td>${displayTags}</td>
        <td><button type="button" class="btn-compare" data-compare-key="${escapeHtml(key)}">比較</button></td>
      </tr>`;
    })
    .join('');

  tbody.innerHTML = html;

  tbody.querySelectorAll('tr[data-key]').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      const cmpBtn = e.target.closest('button[data-compare-key]');
      if (cmpBtn) {
        e.stopPropagation();
        addToCompare(cmpBtn.dataset.compareKey);
        return;
      }
      openDetailModal(tr.dataset.key);
    });
  });
}

function findRowByKey(key) {
  const sep = key.lastIndexOf('|');
  const ch = key.slice(0, sep);
  const ft = key.slice(sep + 1);
  return state.rows.find((r) => col(r, 'char') === ch && col(r, 'font') === ft) || null;
}

function addToCompare(key) {
  const row = findRowByKey(key);
  if (!row) return;
  const exists = state.compare.findIndex((r) => `${col(r, 'char')}|${col(r, 'font')}` === key);
  if (exists >= 0) return;
  if (state.compare.length >= 2) state.compare.shift();
  state.compare.push(row);
  renderCompare();
}

function renderCompare() {
  const panel = el('comparePanel');
  const body = el('compareBody');
  if (state.compare.length === 0) {
    panel.classList.add('hidden');
    body.innerHTML = '';
    return;
  }
  panel.classList.remove('hidden');
  body.innerHTML = `<div class="compare-grid">${state.compare
    .map((r) => {
      const ch = col(r, 'char');
      const ft = col(r, 'font');
      const key = `${ch}|${ft}`;
      const isSim = Boolean(col(r, 'simulated'));
      const tagStr = col(r, 'tag_ids')
        .map((id) => state.meta.tags[id].name)
        .join(' / ');
      return `<div class="compare-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:1.5rem;">${escapeHtml(ch)} <small style="font-size:0.85rem;color:var(--muted);">(${escapeHtml(FONT_LABELS[ft])})</small></strong>
          <button type="button" onclick="window.__openDetail('${escapeHtml(key)}')">詳細図</button>
        </div>
        <div class="kv-grid">
          <div class="kv-item"><div class="kv-label">重量 (質量)</div><div class="kv-val">${fmtNum(col(r, 'mass'), 3)}</div></div>
          <div class="kv-item"><div class="kv-label">単体寿命</div><div class="kv-val">${fmtNum(col(r, 'lifespan_effective'), 2, 's')}</div></div>
          <div class="kv-item"><div class="kv-label">吸収力(順/逆)</div><div class="kv-val">${isSim ? `${fmtSigned(col(r, 'absorb_same_nocrit'), 2)} / ${fmtSigned(col(r, 'absorb_rev_nocrit'), 2)}` : `幾何 ${fmtNum(col(r, 'geom_absorb_best'), 3)}`}</div></div>
          <div class="kv-item"><div class="kv-label">クリ率</div><div class="kv-val">${fmtPct(col(r, 'crit_effective'))}</div></div>
          <div class="kv-item"><div class="kv-label">バグ状態</div><div class="kv-val">${escapeHtml(BUG_LABELS[col(r, 'bug_status')] || col(r, 'bug_status'))}</div></div>
          <div class="kv-item"><div class="kv-label">発動最低相手火力</div><div class="kv-val">${col(r, 'absorb_min_opp_power') !== null ? Math.round(col(r, 'absorb_min_opp_power') * 100) + '%' : '—'}</div></div>
        </div>
        <div style="font-size:0.78rem;color:var(--muted);">${escapeHtml(tagStr)}</div>
      </div>`;
    })
    .join('')}</div>`;
}
window.__openDetail = (k) => openDetailModal(k);

const SIM_COND_KEYS = ['same_nocrit', 'same_crit', 'rev_nocrit', 'rev_crit'];

function expandSimDetail(compact) {
  if (!compact) return null;
  if (compact.matrix) return compact;
  const s = compact.s || [];
  const c = compact.c || [];
  const a = compact.a || [];
  const m = compact.m || [];
  const matrix = {};
  SIM_COND_KEYS.forEach((ck, idx) => {
    const arr = m[idx] || [];
    matrix[ck] = {
      mean_delta_spin: arr[0] ?? 0,
      max_delta_spin: arr[1] ?? 0,
      absorb_prob: arr[2] ?? 0,
      peak_spin_ratio: arr[3] ?? 1,
      min_opp_power_to_absorb: arr[4] ?? null,
      mean_delta_on_crit_taken: arr[5] ?? null,
      absorb_prob_on_crit_taken: arr[6] ?? null,
      crit_dealt_count: arr[7] ?? 0,
      crit_taken_count: arr[8] ?? 0,
      exchanges_count: arr[9] ?? 0,
      tier_mean_delta: arr[10] || [],
      tier_absorb_prob: arr[11] || [],
    };
  });
  return {
    solo_lifespan_sec: s[0] ?? null,
    solo_end_reason: s[1] ?? '',
    solo_max_y: s[2] ?? null,
    solo_max_vy: s[3] ?? null,
    solo_max_tilt_deg: s[4] ?? null,
    total_exchanges: s[5] ?? 0,
    crit_rate_measured: c[0] ?? 0,
    crit_rate_same: c[1] ?? 0,
    crit_rate_rev: c[2] ?? 0,
    absorb_best_mean_delta: a[0] ?? 0,
    absorb_min_opp_power_any: a[1] ?? null,
    matrix,
    sectors_12: compact.e || [],
  };
}

async function getSimDetail(char, font) {
  const buckets = state.meta?.sim_details_buckets || 8;
  const b = char.codePointAt(0) % buckets;
  const sk = `${font}_${b}`;
  if (!state.simShardCache[sk]) {
    const res = await fetch(`./data/sim_details/${sk}.json`);
    if (res.ok) state.simShardCache[sk] = await res.json();
    else state.simShardCache[sk] = {};
  }
  return expandSimDetail(state.simShardCache[sk][char] || null);
}

async function getSectors36(char, font, simDetail) {
  if (simDetail?.sectors_36?.length === 36) return simDetail.sectors_36;
  if (!state.geomCache[font]) {
    const res = await fetch(`./data/sectors_geom_${font}.json`);
    if (res.ok) state.geomCache[font] = await res.json();
    else state.geomCache[font] = {};
  }
  return state.geomCache[font][char] || [];
}

async function openDetailModal(key) {
  const row = findRowByKey(key);
  if (!row) return;
  state.modalKey = key;
  const ch = col(row, 'char');
  const ft = col(row, 'font');
  const isSim = Boolean(col(row, 'simulated'));

  el('detailModal').classList.remove('hidden');
  el('detailContent').innerHTML = '<p>詳細データを読み込み中...</p>';

  const [sd, sectors36] = await Promise.all([
    isSim ? getSimDetail(ch, ft) : Promise.resolve(null),
    getSectors36(ch, ft, null),
  ]);
  if (state.modalKey !== key) return;
  state.polarMode = sd ? 'emp12' : 'geom36';

  const tagHtml = col(row, 'tag_ids')
    .map((id) => {
      const t = state.meta.tags[id];
      return `<span class="badge badge-tag" title="${escapeHtml(t.desc)}">${escapeHtml(t.name)}</span>`;
    })
    .join(' ');

  const condLabels = [
    ['same_nocrit', '順回転 × 被クリなし (相手: ◯)'],
    ['same_crit', '順回転 × 被クリあり (相手: 文)'],
    ['rev_nocrit', '逆回転 × 被クリなし (相手: ◯)'],
    ['rev_crit', '逆回転 × 被クリあり (相手: 文)'],
  ];

  let matrixHtml = '<p style="color:var(--muted);font-size:0.86rem;">※ この文字はPhase 2実戦シミュ未実行のため、幾何36方位マップ・理論寿命・剛体テンソルを表示しています。</p>';
  if (sd && sd.matrix) {
    matrixHtml = `
      <h3 style="margin:14px 0 6px;font-size:0.98rem;">2×2×4 実戦吸収・クリティカル計測マトリクス (相手攻撃力 25% / 50% / 75% / 100%)</h3>
      <div class="table-wrap">
        <table class="matrix-table">
          <thead>
            <tr>
              <th>条件</th>
              <th>平均Δスピン</th>
              <th>最大Δスピン</th>
              <th>吸収確率</th>
              <th>最低発動火力</th>
              <th>被クリ時Δスピン</th>
              <th>25% / 50% / 75% / 100% 各平均Δ</th>
            </tr>
          </thead>
          <tbody>
            ${condLabels
              .map(([ck, label]) => {
                const m = sd.matrix[ck] || {};
                const tiers = (m.tier_mean_delta || []).map((v) => (v === null ? '—' : fmtSigned(v, 2))).join(' / ');
                return `<tr>
                  <td>${escapeHtml(label)}</td>
                  <td class="${(m.mean_delta_spin || 0) > 0.15 ? 'pos-num' : ''}">${fmtSigned(m.mean_delta_spin, 3)}</td>
                  <td>${fmtSigned(m.max_delta_spin, 3)}</td>
                  <td>${fmtPct(m.absorb_prob)}</td>
                  <td>${m.min_opp_power_to_absorb !== null && m.min_opp_power_to_absorb !== undefined ? Math.round(m.min_opp_power_to_absorb * 100) + '%' : '—'}</td>
                  <td>${m.mean_delta_on_crit_taken !== null && m.mean_delta_on_crit_taken !== undefined ? `${fmtSigned(m.mean_delta_on_crit_taken, 2)} (${m.crit_taken_count}回)` : '—'}</td>
                  <td>${tiers}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`;
  }

  el('detailContent').innerHTML = `
    <div class="detail-top">
      <div class="polar-box">
        <div class="polar-tabs">
          <button type="button" id="tabGeom36" class="${state.polarMode === 'geom36' ? 'active' : ''}">幾何36方位</button>
          <button type="button" id="tabEmp12" class="${state.polarMode === 'emp12' ? 'active' : ''}" ${sd ? '' : 'disabled'}>実測12方位</button>
        </div>
        <canvas id="polarCanvas" width="310" height="310"></canvas>
        <div class="polar-legend" id="polarLegend"></div>
      </div>

      <div>
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <span style="font-size:2.6rem;font-weight:800;line-height:1;">${escapeHtml(ch)}</span>
          <div>
            <div style="font-size:1.1rem;font-weight:700;">${escapeHtml(FONT_LABELS[ft])} (${escapeHtml(col(row, 'unicode'))})</div>
            <div style="margin-top:4px;">${tagHtml}</div>
          </div>
          <button type="button" id="modalCompareBtn" class="btn-sort" style="margin-left:auto;">比較リストに追加</button>
        </div>

        <div class="kv-grid">
          <div class="kv-item"><div class="kv-label">重量 (質量)</div><div class="kv-val">${fmtNum(col(row, 'mass'), 4)}</div></div>
          <div class="kv-item"><div class="kv-label">単体寿命 (実測 / 理論)</div><div class="kv-val">${sd ? fmtNum(sd.solo_lifespan_sec, 2, 's') : '未計測'} / ${fmtNum(col(row, 'solo_lifespan_theory_sec'), 2, 's')}</div></div>
          <div class="kv-item"><div class="kv-label">単体終了理由</div><div class="kv-val">${escapeHtml(col(row, 'solo_end_reason') || '—')}</div></div>
          <div class="kv-item"><div class="kv-label">バグ判定 / 慣性比</div><div class="kv-val">${escapeHtml(BUG_LABELS[col(row, 'bug_status')] || col(row, 'bug_status'))} (${fmtNum(col(row, 'inertia_ratio'), 2)})</div></div>
          <div class="kv-item"><div class="kv-label">実測クリ率 / 先端数</div><div class="kv-val">${sd ? fmtPct(sd.crit_rate_measured) : fmtPct(col(row, 'geom_crit_prob')) + ' (幾何)'} / ${col(row, 'crit_tip_count')}個</div></div>
          <div class="kv-item"><div class="kv-label">初速ω / バランス</div><div class="kv-val">${fmtNum(col(row, 'launch_omega'), 2)} / ${fmtNum(col(row, 'stat_balance'), 3)}</div></div>
        </div>
      </div>
    </div>
    ${matrixHtml}
  `;

  el('modalCompareBtn').addEventListener('click', () => addToCompare(key));
  el('tabGeom36').addEventListener('click', () => {
    state.polarMode = 'geom36';
    el('tabGeom36').classList.add('active');
    el('tabEmp12').classList.remove('active');
    drawPolarMap(ch, sectors36, sd?.sectors_12 || null);
  });
  if (sd) {
    el('tabEmp12').addEventListener('click', () => {
      state.polarMode = 'emp12';
      el('tabEmp12').classList.add('active');
      el('tabGeom36').classList.remove('active');
      drawPolarMap(ch, sectors36, sd.sectors_12);
    });
  }

  drawPolarMap(ch, sectors36, sd?.sectors_12 || null);
}

function drawPolarMap(char, sectors36, sectors12) {
  const canvas = el('polarCanvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const cx = w / 2;
  const cy = h / 2;
  ctx.clearRect(0, 0, w, h);

  // Concentric guide circles
  ctx.strokeStyle = '#263246';
  ctx.lineWidth = 1;
  for (const r of [50, 88, 126]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (state.polarMode === 'emp12' && sectors12 && sectors12.length === 12) {
    const totalHits = sectors12.reduce((s, x) => s + x[0], 0) || 1;
    for (let k = 0; k < 12; k++) {
      const [hits, absorbHits, meanDelta, critHits] = sectors12[k];
      const a0 = -((k + 1) * Math.PI * 2) / 12;
      const a1 = -(k * Math.PI * 2) / 12;
      const frac = hits / totalHits;
      const outerR = 54 + Math.min(1, frac * 5.0) * 76;
      const absRatio = hits > 0 ? absorbHits / hits : 0;

      ctx.beginPath();
      ctx.arc(cx, cy, outerR, a0 + 0.03, a1 - 0.03);
      ctx.arc(cx, cy, 52, a1 - 0.03, a0 + 0.03, true);
      ctx.closePath();

      if (hits === 0) ctx.fillStyle = 'rgba(100,116,139,0.12)';
      else if (meanDelta > 0.1 || absRatio >= 0.35) ctx.fillStyle = 'rgba(50,201,133,0.72)';
      else ctx.fillStyle = 'rgba(78,161,255,0.48)';
      ctx.fill();

      if (critHits > 0) {
        const midA = (a0 + a1) * 0.5;
        ctx.fillStyle = '#f5b041';
        ctx.beginPath();
        ctx.arc(cx + Math.cos(midA) * (outerR + 8), cy + Math.sin(midA) * (outerR + 8), 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    el('polarLegend').innerHTML =
      '<b>実測12方位ヒットマップ</b>: 棒の長さ=被弾割合 / <span style="color:#32c985">緑</span>=吸収(スピン純増) / <span style="color:#4ea1ff">青</span>=通常被弾 / <span style="color:#f5b041">●黄点</span>=クリティカル発生方位';
  } else {
    for (let k = 0; k < sectors36.length; k++) {
      const [leverMilli, critHit] = sectors36[k];
      const lever = leverMilli / 1000;
      const a0 = -((k + 1) * Math.PI * 2) / 36;
      const a1 = -(k * Math.PI * 2) / 36;
      const mag = Math.min(1, Math.abs(lever) / 0.9);
      const outerR = 56 + mag * 68;

      ctx.beginPath();
      ctx.arc(cx, cy, outerR, a0 + 0.015, a1 - 0.015);
      ctx.arc(cx, cy, 52, a1 - 0.015, a0 + 0.015, true);
      ctx.closePath();

      if (lever > 0.08) ctx.fillStyle = `rgba(50,201,133,${0.25 + mag * 0.65})`;
      else if (lever < -0.08) ctx.fillStyle = `rgba(245,176,65,${0.25 + mag * 0.65})`;
      else ctx.fillStyle = 'rgba(147,164,190,0.22)';
      ctx.fill();

      if (critHit) {
        const midA = (a0 + a1) * 0.5;
        ctx.fillStyle = '#f45b69';
        ctx.beginPath();
        ctx.arc(cx + Math.cos(midA) * 134, cy + Math.sin(midA) * 134, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    el('polarLegend').innerHTML =
      '<b>幾何36方位エンベロープ</b>: <span style="color:#32c985">緑</span>=左回転(+Y)加速レバー / <span style="color:#f5b041">橙</span>=右回転(-Y)加速レバー / <span style="color:#f45b69">●赤点</span>=クリティカル判定圏';
  }

  ctx.fillStyle = '#e6edf7';
  ctx.font = 'bold 48px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(char, cx, cy + 2);
}

function closeModal() {
  el('detailModal').classList.add('hidden');
}

function copyAtwikiTable() {
  const top = state.filtered.slice(0, 50);
  const tagNames = state.meta.tags;
  const lines = ['|文字|書体|重量|単体寿命|実測吸収|最低火力|クリ率|バグ|タグ|'];
  for (const r of top) {
    const tags = col(r, 'tag_ids')
      .map((id) => tagNames[id].name)
      .filter((n) => n !== '正常')
      .slice(0, 4)
      .join(',');
    const absM = col(r, 'absorb_best_measured');
    const minP = col(r, 'absorb_min_opp_power');
    lines.push(
      `|${col(r, 'char')}|${FONT_LABELS[col(r, 'font')]}|${fmtNum(col(r, 'mass'), 3)}|${fmtNum(col(r, 'lifespan_effective'), 2)}s|${absM === null ? '—' : fmtSigned(absM, 2)}|${minP === null ? '—' : Math.round(minP * 100) + '%'}|${fmtPct(col(r, 'crit_effective'))}|${BUG_LABELS[col(r, 'bug_status')]}|${tags}|`
    );
  }
  navigator.clipboard.writeText(lines.join('\n')).then(() => {
    el('copyStatus').textContent = `atwiki記法 ${top.length}件をコピーしました`;
    setTimeout(() => (el('copyStatus').textContent = ''), 3000);
  });
}

function downloadFilteredCsv() {
  const cols = state.meta ? Object.keys(state.colIdx) : [];
  const tagNames = state.meta.tags;
  const header = cols.filter((c) => c !== 'tag_ids').concat(['tags']);
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [header.join(',')];
  for (const r of state.filtered) {
    const vals = cols
      .filter((c) => c !== 'tag_ids')
      .map((c) => esc(col(r, c)));
    const tStr = col(r, 'tag_ids')
      .map((id) => tagNames[id].name)
      .join(' | ');
    vals.push(esc(tStr));
    lines.push(vals.join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `moji_blade_filtered_${state.filtered.length}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

init();
