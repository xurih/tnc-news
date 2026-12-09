/* TNC NEWS - News Loader
 * Prefer live feed from tnc-engine (no redeploy required).
 * Fallback to js/news-data.json, then JSONBin.
 */
(function () {
  'use strict';

  var keys = {};
  try { keys = JSON.parse(localStorage.getItem('tnc_admin_keys') || '{}'); } catch (e) {}

  var JSONBIN_KEY = keys.jsonbinKey || '';
  var JSONBIN_BIN = keys.jsonbinBinId
    || (window.TNC_CONFIG && window.TNC_CONFIG.jsonbinBinId)
    || '';
  var ENGINE_URL = (window.TNC_CONFIG && window.TNC_CONFIG.engineUrl)
    || 'https://tnc-engine.xluc640.workers.dev';
  var SITE_URL = (window.TNC_CONFIG && window.TNC_CONFIG.siteUrl)
    || 'https://taiwannc.com';

  var CAT_PAGES = {
    society: '\u793E\u6703',
    international: '\u570B\u969B',
    tech: '\u79D1\u6280',
    entertainment: '\u5A1B\u6A02',
    sports: '\u9AD4\u80B2',
    life: '\u751F\u6D3B'
  };

  function isInPagesDir() {
    return window.location.pathname.indexOf('/pages/') !== -1;
  }

  function dataFileUrl() {
    return (isInPagesDir() ? '../js/news-data.json' : 'js/news-data.json') + '?_=' + Date.now();
  }

  function articleUrl(article) {
    if (article.url) return article.url;
    if (article.slug) return SITE_URL.replace(/\/$/, '') + '/news/' + encodeURIComponent(article.slug);
    var prefix = isInPagesDir() ? 'news/' : 'pages/news/';
    return prefix + encodeURIComponent(article.id) + '.html';
  }

  function getPageCategory() {
    // Cloudflare Assets serves clean URLs (/pages/society) and may 307 away from .html.
    var match = /\/(?:pages\/)?([^/.]+)(?:\.html)?\/?$/i.exec(window.location.pathname || '');
    var slug = match && match[1] ? match[1].toLowerCase() : '';
    if (slug && CAT_PAGES[slug]) return CAT_PAGES[slug];
    var bodyCat = document.body && document.body.getAttribute('data-category');
    return bodyCat && Object.keys(CAT_PAGES).some(function(k) { return CAT_PAGES[k] === bodyCat; })
      ? bodyCat
      : null;
  }

  function matchesCategory(article, cat) {
    if (!article || !cat) return false;
    if (article.category === cat) return true;
    var tags = article.tags || [];
    if (tags.indexOf(cat) !== -1) return true;
    // Soft-map 「即時」 into nav categories by title/tags keywords.
    if (article.category === '\u5373\u6642') {
      var blob = [article.title, article.excerpt, tags.join(' ')].join(' ');
      if (cat === '\u793E\u6703' && /社會|縣|市|警察|防災|救災|民生|教育|醫療|公告|縣政|市政/.test(blob)) return true;
      if (cat === '\u570B\u969B' && /國際|外交|聯合國|美國|中國|海域|大使|海外/.test(blob)) return true;
      if (cat === '\u79D1\u6280' && /科技|AI|半導體|晶片|資安|網路|數位/.test(blob)) return true;
      if (cat === '\u5A1B\u6A02' && /娛樂|電影|音樂|明星|綜藝/.test(blob)) return true;
      if (cat === '\u9AD4\u80B2' && /體育|棒球|籃球|足球|奧運|中華隊/.test(blob)) return true;
      if (cat === '\u751F\u6D3B' && /生活|旅遊|美食|天氣|消費|健康/.test(blob)) return true;
    }
    return false;
  }

  function fmtDate(val) {
    if (!val) return '';
    var d = new Date(val);
    if (isNaN(d.getTime())) return val;
    var m = d.getMonth() + 1;
    var day = d.getDate();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return m + '\u6708' + day + '\u65E5 ' + hh + ':' + mm;
  }

  function esc(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function publishedNews(news) {
    return news.filter(function(n) { return n.published !== false && n.status !== 'draft' && n.status !== 'retracted' && n.status !== 'review'; });
  }

  function sortNews(news) {
    return news.slice().sort(function(a, b) {
      var ap = a.pinned || a.featured ? 1 : 0;
      var bp = b.pinned || b.featured ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    });
  }

  function emptyStateHtml(title, subtitle) {
    return '<div class="tnc-empty-state" style="padding:48px 20px;text-align:center;color:#777">'
      + '<div style="font-size:2rem;margin-bottom:12px;opacity:.45"><i class="fa-regular fa-newspaper"></i></div>'
      + '<h3 style="margin:0 0 8px;color:#bbb;font-size:1.05rem">' + esc(title) + '</h3>'
      + '<p style="margin:0;color:#666;font-size:.9rem;line-height:1.6">' + esc(subtitle) + '</p>'
      + '</div>';
  }

  function renderHero(news) {
    var hero = document.querySelector('.section-hero');
    if (!hero) return;
    var primaryEl = hero.querySelector('.hero-primary');
    var sideEl = hero.querySelector('.hero-side');
    if (!primaryEl || !sideEl) return;

    if (!news.length) {
      primaryEl.innerHTML = emptyStateHtml(
        '目前尚無新聞',
        'TNC NEWS 編採系統運作中，最新核實報導將顯示於此。'
      );
      sideEl.innerHTML = '';
      return;
    }

    var featured = news.filter(function(n) { return n.pinned === true || n.featured === true; });
    var top = featured.length ? featured[0] : news[0];
    var rest = news.filter(function(n) { return n !== top; });
    var sides = rest.slice(0, 3);

    var imgHtml = top.image
      ? '<img src="' + esc(top.image) + '" alt="' + esc(top.title) + '" style="width:100%;height:100%;object-fit:cover;display:block" />'
      : '<div class="placeholder-icon"><i class="fa-regular fa-newspaper"></i></div>';

    primaryEl.innerHTML = '<div class="news-card news-card--hero">'
      + '<a href="' + articleUrl(top) + '" class="card-img card-img--placeholder">' + imgHtml + '</a>'
      + '<div class="card-body">'
      + '<span class="card-tag">' + esc(top.category) + '</span>'
      + '<h2 class="card-title"><a href="' + articleUrl(top) + '">' + esc(top.title) + '</a></h2>'
      + (top.excerpt ? '<p class="card-excerpt">' + esc(top.excerpt) + '</p>' : '')
      + '<div class="card-meta"><span><i class="fa-regular fa-clock"></i> ' + fmtDate(top.date) + '</span>'
      + '<span><i class="fa-regular fa-user"></i> ' + esc(top.author || 'TNC \u7DE8\u8F2F') + '</span></div>'
      + '</div></div>';

    sideEl.innerHTML = sides.map(function(n) {
      var imgS = n.image
        ? '<img src="' + esc(n.image) + '" alt="" style="width:100%;height:100%;object-fit:cover;display:block" />'
        : '<div class="placeholder-icon"><i class="fa-regular fa-newspaper"></i></div>';
      return '<div class="news-card news-card--sm">'
        + '<a href="' + articleUrl(n) + '" class="card-img card-img--placeholder card-img--sm">' + imgS + '</a>'
        + '<div class="card-body">'
        + '<span class="card-tag card-tag--gray">' + esc(n.category) + '</span>'
        + '<h3 class="card-title card-title--sm"><a href="' + articleUrl(n) + '">' + esc(n.title) + '</a></h3>'
        + '<div class="card-meta"><span><i class="fa-regular fa-clock"></i> ' + fmtDate(n.date) + '</span></div>'
        + '</div></div>';
    }).join('');
  }

  function renderBreakingTicker(news) {
    var track = document.querySelector('.ticker-track');
    if (!track) return;
    if (!news.length) {
      track.innerHTML = '<span>TNC NEWS \u7DE8\u63A1\u4E2D\uFF0C\u6682\u7121\u5373\u6642\u65B0\u805E</span>';
      return;
    }
    var breaking = news.filter(function(n) { return n.category === '\u5373\u6642'; }).slice(0, 8);
    var items = breaking.length ? breaking : news.slice(0, 5);
    var txt = items.map(function(n) { return esc(n.title); }).join(' &nbsp;&bull;&nbsp; ');
    track.innerHTML = '<span>' + txt + ' &nbsp;&bull;&nbsp; ' + txt + '</span>';
  }

  function renderCatSection(cat, news) {
    var sec = document.querySelector('.cat-section[data-cat="' + cat + '"]');
    if (!sec) return;
    var grid = sec.querySelector('.cat-grid');
    if (!grid) return;
    var items = news.filter(function(n) { return matchesCategory(n, cat); }).slice(0, 2);
    if (!items.length) {
      grid.innerHTML = emptyStateHtml(cat + '分類暫無新聞', '核實報導發布後將自動更新此區。');
      return;
    }
    grid.innerHTML = items.map(function(n) {
      var imgHtml = n.image
        ? '<img src="' + esc(n.image) + '" alt="" style="width:100%;height:100%;object-fit:cover;display:block" />'
        : '<div class="placeholder-icon"><i class="fa-solid fa-newspaper"></i></div>';
      return '<div class="news-card news-card--list">'
        + '<a href="' + articleUrl(n) + '" class="card-img card-img--placeholder card-img--md">' + imgHtml + '</a>'
        + '<div class="card-body">'
        + '<h3 class="card-title card-title--md"><a href="' + articleUrl(n) + '">' + esc(n.title) + '</a></h3>'
        + (n.excerpt ? '<p class="card-excerpt card-excerpt--sm">' + esc(n.excerpt) + '</p>' : '')
        + '<div class="card-meta"><span><i class="fa-regular fa-clock"></i> ' + fmtDate(n.date) + '</span></div>'
        + '</div></div>';
    }).join('');
  }

  function renderHotList(news) {
    var list = document.querySelector('.hot-list');
    if (!list) return;
    var items = news.slice(0, 5);
    if (!items.length) {
      list.innerHTML = '<li class="hot-item" style="color:#666">目前尚無熱門新聞</li>';
      return;
    }
    list.innerHTML = items.map(function(n, i) {
      return '<li class="hot-item">'
        + '<span class="hot-rank">' + String(i + 1).padStart(2, '0') + '</span>'
        + '<a href="' + articleUrl(n) + '">' + esc(n.title) + '</a>'
        + '</li>';
    }).join('');
  }

  function renderSidebarWidget(cat, news) {
    var iconMap = {
      '\u79D1\u6280': 'fa-microchip',
      '\u5A1B\u6A02': 'fa-film',
      '\u9AD4\u80B2': 'fa-futbol',
      '\u751F\u6D3B': 'fa-leaf',
      '\u793E\u6703': 'fa-people-group',
      '\u570B\u969B': 'fa-earth-asia'
    };
    var icon = iconMap[cat] || 'fa-newspaper';
    var widgets = document.querySelectorAll('.sidebar-widget');
    var target = null;
    widgets.forEach(function(w) {
      var hdr = w.querySelector('.widget-header');
      if (hdr && hdr.textContent.indexOf(cat) > -1) target = w;
    });
    if (!target) return;
    var wlist = target.querySelector('.widget-news-list');
    if (!wlist) return;
    var items = news.filter(function(n) { return matchesCategory(n, cat); }).slice(0, 3);
    if (!items.length) {
      wlist.innerHTML = '<div class="wn-item" style="color:#666;font-size:.85rem">暫無' + esc(cat) + '新聞</div>';
      return;
    }
    wlist.innerHTML = items.map(function(n) {
      return '<div class="wn-item">'
        + '<a href="' + articleUrl(n) + '" class="wn-img" style="overflow:hidden;display:flex;align-items:center;justify-content:center">'
        + (n.image ? '<img src="' + esc(n.image) + '" alt="" style="width:100%;height:100%;object-fit:cover" />' : '<i class="fa-solid ' + icon + '"></i>')
        + '</a>'
        + '<div class="wn-body">'
        + '<p><a href="' + articleUrl(n) + '">' + esc(n.title) + '</a></p>'
        + '<span><i class="fa-regular fa-clock"></i> ' + fmtDate(n.date) + '</span>'
        + '</div></div>';
    }).join('');
  }

  function renderIndex(news) {
    renderHero(news);
    renderBreakingTicker(news);
    renderCatSection('\u793E\u6703', news);
    renderCatSection('\u570B\u969B', news);
    renderCatSection('\u79D1\u6280', news);
    renderCatSection('\u5A1B\u6A02', news);
    renderCatSection('\u9AD4\u80B2', news);
    renderCatSection('\u751F\u6D3B', news);
    renderHotList(news);
    renderSidebarWidget('\u79D1\u6280', news);
    renderSidebarWidget('\u5A1B\u6A02', news);
    renderSidebarWidget('\u9AD4\u80B2', news);
  }

  function renderCategoryPage(cat, news) {
    var catNews = news.filter(function(n) { return matchesCategory(n, cat); });
    renderBreakingTicker(news);

    var stats = document.querySelectorAll('.cat-banner-stat');
    if (stats[0]) stats[0].innerHTML = '<i class="fa-regular fa-newspaper"></i> \u5171 ' + catNews.length + ' \u7BC7\u6587\u7AE0';
    if (stats[1]) stats[1].innerHTML = '<i class="fa-regular fa-clock"></i> \u6700\u5F8C\u66F4\u65B0\uFF1A' + (catNews[0] ? fmtDate(catNews[0].date) : '\u2014');

    var featuredWrap = document.querySelector('.cat-featured .news-card--hero');
    if (featuredWrap) {
      if (!catNews.length) {
        featuredWrap.innerHTML = emptyStateHtml(cat + '尚無新聞', '此分類目前沒有已發布報導。');
      } else {
        var top = catNews[0];
        var imgHtml = top.image
          ? '<img src="' + esc(top.image) + '" alt="' + esc(top.title) + '" style="width:100%;height:100%;object-fit:cover;display:block" />'
          : '<div class="placeholder-icon"><i class="fa-regular fa-newspaper"></i></div>';
        featuredWrap.innerHTML = '<a href="' + articleUrl(top) + '" class="card-img card-img--placeholder">' + imgHtml + '</a>'
          + '<div class="card-body">'
          + '<span class="card-tag">' + esc(top.category) + '</span>'
          + '<h2 class="card-title"><a href="' + articleUrl(top) + '">' + esc(top.title) + '</a></h2>'
          + (top.excerpt ? '<p class="card-excerpt">' + esc(top.excerpt) + '</p>' : '')
          + '<div class="card-meta"><span><i class="fa-regular fa-clock"></i> ' + fmtDate(top.date) + '</span>'
          + '<span><i class="fa-regular fa-user"></i> ' + esc(top.author || 'TNC \u7DE8\u8F2F') + '</span></div>'
          + '</div>';
      }
    }

    var countEl = document.querySelector('.articles-count');
    if (countEl) countEl.textContent = '\u5171 ' + catNews.length + ' \u7BC7';

    var grid = document.querySelector('.articles-grid');
    if (grid) {
      if (!catNews.length) {
        grid.innerHTML = emptyStateHtml('此分類暫無內容', '請稍後再查看最新核實新聞。');
      } else {
        grid.innerHTML = catNews.slice(0, 12).map(function(n) {
          var img = n.image
            ? '<img src="' + esc(n.image) + '" alt="" style="width:100%;height:100%;object-fit:cover;display:block" />'
            : '<i class="fa-solid fa-newspaper"></i>';
          return '<div class="article-card">'
            + '<a href="' + articleUrl(n) + '" class="article-card-img">' + img + '</a>'
            + '<div class="article-card-body">'
            + '<span class="article-card-tag">' + esc(n.category) + '</span>'
            + '<p class="article-card-title"><a href="' + articleUrl(n) + '">' + esc(n.title) + '</a></p>'
            + '<div class="article-card-meta"><span><i class="fa-regular fa-clock"></i> ' + fmtDate(n.date) + '</span></div>'
            + '</div></div>';
        }).join('');
      }
    }

    renderHotList(news);
  }

  function wireSearch(news) {
    var input = document.getElementById('search-input') || document.querySelector('#search-bar input');
    var toggle = document.getElementById('search-toggle');
    if (!input) return;

    function runSearch() {
      var q = (input.value || '').trim().toLowerCase();
      if (!q) {
        renderAll(news);
        return;
      }
      var hits = news.filter(function(n) {
        return [n.title, n.excerpt, n.category, (n.tags || []).join(' ')].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      if (document.querySelector('.section-hero')) {
        renderHero(hits);
        renderHotList(hits);
        var hero = document.querySelector('.section-hero');
        if (hero && !hits.length) {
          var primaryEl = hero.querySelector('.hero-primary');
          if (primaryEl) primaryEl.innerHTML = emptyStateHtml('找不到相關新聞', '請嘗試其他關鍵字。');
        }
      } else {
        var pageCat = getPageCategory();
        if (pageCat) renderCategoryPage(pageCat, hits);
      }
    }

    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSearch();
      }
    });
    if (toggle) toggle.addEventListener('click', function() { setTimeout(function(){ input.focus(); }, 0); });
  }

  function renderAll(news) {
    var published = sortNews(publishedNews(news));
    window.__TNC_NEWS__ = published;

    if (document.querySelector('.section-hero')) {
      renderIndex(published);
      wireSearch(published);
      return;
    }

    var pageCat = getPageCategory();
    if (pageCat) {
      renderCategoryPage(pageCat, published);
      wireSearch(published);
    }
  }

  function fetchFromEngine() {
    return fetch(ENGINE_URL.replace(/\/$/, '') + '/v1/public/feed?_=' + Date.now(), { cache: 'no-store' })
      .then(function(r) {
        if (!r.ok) throw new Error('engine HTTP ' + r.status);
        return r.json();
      })
      .then(function(data) { return data.news || []; });
  }

  function fetchFromJsonbin() {
    if (!JSONBIN_BIN) return Promise.reject(new Error('missing bin id'));
    var headers = JSONBIN_KEY ? { 'X-Master-Key': JSONBIN_KEY } : {};
    return fetch('https://api.jsonbin.io/v3/b/' + JSONBIN_BIN + '/latest', { headers: headers })
      .then(function(r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function(data) { return (data.record && data.record.news) || []; });
  }

  function fetchFromStaticFile() {
    return fetch(dataFileUrl(), { cache: 'no-store' })
      .then(function(r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function(data) { return data.news || []; });
  }

  fetchFromEngine()
    .catch(function() { return fetchFromStaticFile(); })
    .catch(function() { return fetchFromJsonbin(); })
    .then(renderAll)
    .catch(function(err) {
      console.warn('[TNC news-loader] ' + err.message);
      renderAll([]);
    });

})();
