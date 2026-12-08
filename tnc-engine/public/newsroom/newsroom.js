(() => {
  const API = '';
  const titles = {
    overview: '營運總覽',
    articles: '新聞管理',
    sources: '新聞來源',
    ai: 'AI 編輯中心',
    headline: '頭條管理',
    social: '社群發布',
    automation: '自動化排程',
    logs: '系統執行紀錄',
    emergency: '緊急停止開關',
  };

  let view = 'overview';
  let token = localStorage.getItem('tnc_engine_admin_token') || '';

  const $ = (id) => document.getElementById(id);
  const viewEl = $('view');
  $('admin-token').value = token;

  function authHeaders() {
    return {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  async function api(path, options = {}) {
    const res = await fetch(`${API}${path}`, {
      ...options,
      headers: { ...authHeaders(), ...(options.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
    return data;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function setStopBadge(on) {
    const el = $('stop-badge');
    el.textContent = on ? 'EMERGENCY STOP ON' : 'STOP OFF';
    el.classList.toggle('on', !!on);
  }

  async function renderOverview() {
    const data = await api('/v1/admin/overview');
    const o = data.overview;
    const ops = data.ops || {};
    const today = ops.today || {};
    const quotas = ops.quotas || {};
    const schedule = ops.schedule || {};
    setStopBadge(o.emergencyStop);
    viewEl.innerHTML = `
      <div class="grid">
        <div class="card"><h3>今日採集</h3><div class="value">${today.collected || 0}</div></div>
        <div class="card"><h3>AI 成功編輯</h3><div class="value">${today.aiEdited || 0}</div></div>
        <div class="card"><h3>模板編輯</h3><div class="value">${today.templateEdited || 0}</div></div>
        <div class="card"><h3>正式發布</h3><div class="value">${today.published || 0}</div></div>
        <div class="card"><h3>Threads 發文</h3><div class="value">${today.threadsPosted || 0}</div></div>
        <div class="card"><h3>重複攔截</h3><div class="value">${today.deduped || 0}</div></div>
        <div class="card"><h3>AI 剩餘／成本</h3><div class="value" style="font-size:.95rem">${quotas.aiRemaining ?? '—'} · $${quotas.aiCostUsdToday ?? 0}/${quotas.aiCostLimitUsd ?? 5}</div></div>
        <div class="card"><h3>Threads 剩餘</h3><div class="value">${quotas.threadsRemaining ?? '—'}</div></div>
        <div class="card"><h3>下次執行</h3><div class="value" style="font-size:.95rem">${esc(schedule.nextPipelineAt || '未排程')}</div></div>
      </div>
      <div class="card">
        <h3>自動化狀態（真實後端）</h3>
        <p class="muted">採集 ${schedule.autoCollectEnabled ? 'ON' : 'OFF'} · 測試模式 ${schedule.pipelineTestMode ? 'ON' : 'OFF'} · 總開關 ${schedule.autoPublishMaster ? 'ON' : 'OFF'} · 定時發布 ${schedule.scheduledPublishEnabled ? 'ON' : 'OFF'}</p>
        <p class="muted">上次執行：${esc(schedule.lastPipelineRunAt || '—')}（${esc(schedule.lastPipelineStatus || '—')}）</p>
      </div>
      <div class="channels">
        <div class="channel live"><strong>Threads</strong><div class="state">${o.threadsTokenConfigured ? '已連線（官方 API）' : '未設定 Token'}</div></div>
        <div class="channel ${o.workersAiConfigured ? 'live' : ''}"><strong>Workers AI</strong><div class="state">${o.workersAiConfigured ? '已綁定' : '未綁定'}</div></div>
        <div class="channel"><strong>Instagram</strong><div class="state">預留架構 · 未授權，顯示未連線</div></div>
        <div class="channel"><strong>Facebook</strong><div class="state">預留架構 · 未授權，顯示未連線</div></div>
      </div>
      <div class="card">
        <h3>來源健康狀態</h3>
        <table><thead><tr><th>來源</th><th>啟用</th><th>上次成功</th><th>錯誤</th></tr></thead><tbody>
          ${(ops.sources || []).map((s) => `<tr>
            <td>${esc(s.name)}</td>
            <td>${s.enabled ? '是' : '否'}</td>
            <td>${esc(s.last_success_at || '—')}</td>
            <td>${esc(s.last_error || '—')}</td>
          </tr>`).join('') || '<tr><td colspan="4" class="empty">尚無來源</td></tr>'}
        </tbody></table>
      </div>
      <div class="card">
        <h3>最近社群任務</h3>
        ${renderSocialTable(data.recentSocial || [])}
      </div>`;
  }

  function renderSocialTable(posts) {
    if (!posts.length) return '<div class="empty">尚無社群發布紀錄</div>';
    return `<table><thead><tr><th>平台</th><th>狀態</th><th>文章</th><th>外部 ID</th><th>更新</th></tr></thead><tbody>
      ${posts.map((p) => `<tr>
        <td>${esc(p.platform)}</td>
        <td><span class="pill ${esc(p.status)}">${esc(p.status)}</span></td>
        <td>${esc(p.article_id)}</td>
        <td>${esc(p.external_id || '—')}</td>
        <td>${esc(p.updated_at || '')}</td>
      </tr>`).join('')}
    </tbody></table>`;
  }

  async function renderArticles() {
    const data = await api('/v1/admin/articles?status=all&includeTest=1');
    viewEl.innerHTML = `
      <div class="card stack">
        <div class="notice">建立新聞後可發布至官網。測試文章請勾選測試模式；公開驗收後必須清除。發布走真實 API，不模擬成功。</div>
        <label><input type="checkbox" id="a-test" checked /> 測試文章（is_test，不進正式官網）</label>
        <div class="row">
          <div class="field"><label>標題</label><input id="a-title" /></div>
          <div class="field"><label>分類</label>
            <select id="a-category">
              <option>即時</option><option>社會</option><option>國際</option><option>科技</option>
              <option>娛樂</option><option>體育</option><option>生活</option>
            </select>
          </div>
        </div>
        <div class="field"><label>摘要</label><textarea id="a-excerpt"></textarea></div>
        <div class="field"><label>內文</label><textarea id="a-content" style="min-height:220px"></textarea></div>
        <div class="row">
          <div class="field"><label>封面 URL</label><input id="a-cover" placeholder="https://" /></div>
          <div class="field"><label>來源</label><input id="a-source" placeholder="來源名稱" /></div>
          <div class="field"><label>作者</label><input id="a-author" value="TNC 編輯" /></div>
        </div>
        <div class="row">
          <label><input type="checkbox" id="a-sensitive" /> 重大敏感（需審核）</label>
          <button class="btn btn-primary" id="create-article">建立草稿</button>
        </div>
      </div>
      <div class="card">
        <h3>新聞列表</h3>
        <table>
          <thead><tr><th>標題</th><th>分類</th><th>狀態</th><th>置頂</th><th>操作</th></tr></thead>
          <tbody>
            ${(data.articles || []).map((a) => `<tr>
              <td><strong>${esc(a.title)}</strong><div class="muted">${esc(a.url || '')}${a.isTest ? ' · TEST' : ''}</div></td>
              <td>${esc(a.category)}</td>
              <td><span class="pill ${esc(a.status || (a.published ? 'published' : 'draft'))}">${esc(a.status || (a.published ? 'published' : 'draft'))}</span></td>
              <td>${a.pinned ? '是' : '否'}</td>
              <td class="row">
                <button class="btn btn-secondary" data-publish="${esc(a.id)}">發布</button>
                <button class="btn btn-secondary" data-pin="${esc(a.id)}" data-pinned="${a.pinned ? '0' : '1'}">${a.pinned ? '解除置頂' : '置頂'}</button>
                <button class="btn btn-secondary" data-retract="${esc(a.id)}">下架</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="5" class="empty">尚無新聞</td></tr>'}
          </tbody>
        </table>
      </div>`;

    $('create-article').onclick = async () => {
      try {
        await api('/v1/admin/articles', {
          method: 'POST',
          body: JSON.stringify({
            title: $('a-title').value,
            excerpt: $('a-excerpt').value,
            content: $('a-content').value,
            coverUrl: $('a-cover').value || null,
            category: $('a-category').value,
            sourceName: $('a-source').value || null,
            author: $('a-author').value || 'TNC 編輯',
            sensitive: $('a-sensitive').checked,
            isTest: $('a-test').checked,
            status: $('a-sensitive').checked ? 'review' : 'draft',
          }),
        });
        await renderArticles();
      } catch (e) {
        alert(e.message);
      }
    };

    viewEl.querySelectorAll('[data-publish]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          const result = await api(`/v1/admin/articles/${btn.dataset.publish}/publish`, { method: 'PATCH', body: '{}' });
          alert(`已發布\nURL: ${result.article.url}\nThreads queued: ${result.threadsQueued}`);
          await renderArticles();
        } catch (e) {
          alert(e.message);
        }
      };
    });

    viewEl.querySelectorAll('[data-pin]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/v1/admin/articles/${btn.dataset.pin}/pin`, {
            method: 'PATCH',
            body: JSON.stringify({ pinned: btn.dataset.pinned === '1' }),
          });
          await renderArticles();
        } catch (e) {
          alert(e.message);
        }
      };
    });

    viewEl.querySelectorAll('[data-retract]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/v1/admin/articles/${btn.dataset.retract}/retract`, {
            method: 'PATCH',
            body: '{}',
          });
          await renderArticles();
        } catch (e) {
          alert(e.message);
        }
      };
    });
  }

  async function renderSources() {
    const data = await api('/v1/admin/sources');
    viewEl.innerHTML = `<div class="card stack">
      <h3>新聞來源</h3>
      <p class="muted">優先政府開放資料與具合法利用授權來源；含更新頻率、授權與健康狀態。</p>
      <div class="row">
        <button class="btn btn-secondary" id="run-collect">立即採集（測試模式）</button>
      </div>
      <table><thead><tr><th>名稱</th><th>類型</th><th>授權</th><th>頻率(分)</th><th>啟用</th><th>健康</th></tr></thead><tbody>
      ${(data.sources || []).map((s) => `<tr>
        <td>${esc(s.name)}</td>
        <td>${esc(s.kind || '')}</td>
        <td>${esc(s.license || '')}</td>
        <td>${esc(s.poll_minutes || '')}</td>
        <td>${s.enabled ? '是' : '否'}</td>
        <td>${esc(s.last_error ? `錯誤：${s.last_error}` : (s.last_success_at || '尚未採集'))}</td>
      </tr>`).join('')}
      </tbody></table></div>`;
    $('run-collect').onclick = async () => {
      try {
        const result = await api('/v1/admin/collect', { method: 'POST', body: JSON.stringify({ mode: 'test' }) });
        alert(JSON.stringify(result.result || result, null, 2));
        await renderSources();
      } catch (e) { alert(e.message); }
    };
  }

  async function renderAi() {
    const ops = await api('/v1/admin/ops');
    const q = (ops.ops && ops.ops.quotas) || {};
    viewEl.innerHTML = `<div class="card stack">
      <h3>AI 編輯中心</h3>
      <p class="muted">Cloudflare Workers AI：分類、標題、摘要、內文與來源標註。正式媒體語氣，禁止捏造與未授權圖片。</p>
      <div class="notice">今日 AI 用量：${q.aiUsed || 0} / ${q.aiLimit || 0}（剩餘 ${q.aiRemaining || 0}）</div>
      <div class="row">
        <button class="btn btn-primary" id="run-pipeline-test">執行測試流水線</button>
      </div>
      <p class="muted">測試流水線會採集→去重→AI 編輯；文章標記 is_test，不會進入正式官網／Sitemap。</p>
    </div>`;
    $('run-pipeline-test').onclick = async () => {
      try {
        const result = await api('/v1/admin/pipeline/run', { method: 'POST', body: JSON.stringify({ mode: 'test' }) });
        alert(JSON.stringify(result.result || result, null, 2));
      } catch (e) { alert(e.message); }
    };
  }

  async function renderHeadline() {
    const data = await api('/v1/admin/articles?status=published');
    const articles = data.articles || [];
    viewEl.innerHTML = `<div class="card">
      <h3>頭條管理</h3>
      <p class="muted">最新成功發布新聞自動成為首頁頭條；可手動置頂／解除置頂。</p>
      <table><thead><tr><th>標題</th><th>發布時間</th><th>置頂</th><th>操作</th></tr></thead><tbody>
      ${articles.map((a) => `<tr>
        <td>${esc(a.title)}</td><td>${esc(a.date)}</td><td>${a.pinned ? '置頂中' : '—'}</td>
        <td><button class="btn btn-secondary" data-pin="${esc(a.id)}" data-pinned="${a.pinned ? '0' : '1'}">${a.pinned ? '解除置頂' : '設為置頂'}</button></td>
      </tr>`).join('') || '<tr><td colspan="4" class="empty">尚無已發布新聞</td></tr>'}
      </tbody></table></div>`;
    viewEl.querySelectorAll('[data-pin]').forEach((btn) => {
      btn.onclick = async () => {
        await api(`/v1/admin/articles/${btn.dataset.pin}/pin`, {
          method: 'PATCH',
          body: JSON.stringify({ pinned: btn.dataset.pinned === '1' }),
        });
        await renderHeadline();
      };
    });
  }

  async function renderSocial() {
    const data = await api('/v1/admin/social');
    viewEl.innerHTML = `<div class="card"><h3>社群發布</h3>
      <div class="channels" style="margin-bottom:16px">
        <div class="channel live"><strong>Threads @twtnc</strong><div class="state">官方 API · 真實發文</div></div>
        <div class="channel"><strong>Instagram</strong><div class="state">未授權 · 顯示未連線</div></div>
        <div class="channel"><strong>Facebook</strong><div class="state">未授權 · 顯示未連線</div></div>
      </div>
      ${renderSocialTable(data.posts || [])}
    </div>`;
  }

  async function renderAutomation() {
    const data = await api('/v1/admin/settings');
    const map = Object.fromEntries((data.settings || []).map((s) => [s.key, s.value]));
    viewEl.innerHTML = `<div class="card stack">
      <h3>自動化排程</h3>
      <p class="muted">Cron 每 5 分鐘。正式自動發布需「採集 + 定時發布 + 總開關」同時啟用；預設測試模式避免進入正式庫。</p>
      <label><input type="checkbox" id="collect" ${map.auto_collect_enabled === 'true' ? 'checked' : ''}/> 啟用自動採集</label>
      <label><input type="checkbox" id="testmode" ${map.pipeline_test_mode !== 'false' ? 'checked' : ''}/> 測試模式（is_test，不進正式官網）</label>
      <label><input type="checkbox" id="master" ${map.auto_publish_master === 'true' ? 'checked' : ''}/> 自動發布總開關</label>
      <label><input type="checkbox" id="sched" ${map.scheduled_publish_enabled === 'true' ? 'checked' : ''}/> 啟用定時自動發布</label>
      <label><input type="checkbox" id="auto-threads" ${map.auto_threads_enabled !== 'false' ? 'checked' : ''}/> 官網發布後自動建立 Threads 任務</label>
      <div class="field"><label>Threads 每日額度</label><input id="quota" type="number" value="${esc(map.threads_daily_limit || '50')}" /></div>
      <div class="field"><label>AI 每日額度</label><input id="ai-quota" type="number" value="${esc(map.ai_daily_limit || '200')}" /></div>
      <button class="btn btn-primary" id="save-auto">儲存</button>
    </div>`;
    $('save-auto').onclick = async () => {
      await api('/v1/admin/settings', {
        method: 'POST',
        body: JSON.stringify({
          auto_collect_enabled: $('collect').checked,
          pipeline_test_mode: $('testmode').checked,
          auto_publish_master: $('master').checked,
          scheduled_publish_enabled: $('sched').checked,
          auto_threads_enabled: $('auto-threads').checked,
          threads_daily_limit: Number($('quota').value || 50),
          ai_daily_limit: Number($('ai-quota').value || 200),
        }),
      });
      alert('已儲存');
    };
  }

  async function renderLogs() {
    const data = await api('/v1/admin/jobs');
    viewEl.innerHTML = `<div class="card"><h3>系統執行紀錄</h3>
      <table><thead><tr><th>時間</th><th>類型</th><th>狀態</th><th>細節</th></tr></thead><tbody>
      ${(data.jobs || []).map((j) => `<tr>
        <td>${esc(j.created_at)}</td><td>${esc(j.job_type)}</td>
        <td><span class="pill ${esc(j.status)}">${esc(j.status)}</span></td>
        <td><code>${esc(j.detail_json || '')}</code></td>
      </tr>`).join('') || '<tr><td colspan="4" class="empty">尚無紀錄</td></tr>'}
      </tbody></table></div>`;
  }

  async function renderEmergency() {
    const data = await api('/v1/admin/overview');
    setStopBadge(data.overview.emergencyStop);
    viewEl.innerHTML = `<div class="card stack">
      <h3>緊急停止開關</h3>
      <p class="muted">啟用後將阻擋新聞發布與 Threads 發文任務。</p>
      <div class="notice">目前狀態：${data.overview.emergencyStop ? '已緊急停止' : '正常運作'}</div>
      <div class="row">
        <button class="btn btn-danger" id="stop-on">啟用緊急停止</button>
        <button class="btn btn-secondary" id="stop-off">解除緊急停止</button>
      </div>
    </div>`;
    $('stop-on').onclick = async () => {
      await api('/v1/admin/emergency-stop', { method: 'POST', body: JSON.stringify({ enabled: true }) });
      await renderEmergency();
    };
    $('stop-off').onclick = async () => {
      await api('/v1/admin/emergency-stop', { method: 'POST', body: JSON.stringify({ enabled: false }) });
      await renderEmergency();
    };
  }

  const renderers = {
    overview: renderOverview,
    articles: renderArticles,
    sources: renderSources,
    ai: renderAi,
    headline: renderHeadline,
    social: renderSocial,
    automation: renderAutomation,
    logs: renderLogs,
    emergency: renderEmergency,
  };

  async function render() {
    $('view-title').textContent = titles[view];
    if (!token) {
      viewEl.innerHTML = `<div class="card"><div class="empty">請先在左側貼上 ENGINE_ADMIN_TOKEN（僅存在於此瀏覽器）。</div></div>`;
      return;
    }
    try {
      await renderers[view]();
    } catch (e) {
      viewEl.innerHTML = `<div class="card"><div class="empty">載入失敗：${esc(e.message)}</div></div>`;
    }
  }

  document.querySelectorAll('#nav button').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('#nav button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      view = btn.dataset.view;
      render();
    };
  });

  $('save-token').onclick = () => {
    token = $('admin-token').value.trim();
    localStorage.setItem('tnc_engine_admin_token', token);
    render();
  };
  $('refresh-btn').onclick = () => render();
  render();
})();
