'use strict';

// ── State ────────────────────────────────────────────────────────────────────
const State = {
  apiKey: localStorage.getItem('inspectionApiKey') || '',
  serverUrl: localStorage.getItem('inspectionServerUrl') || window.location.origin,
  currentTab: 'dashboard',
  inspectionPage: 1,
  debounceTimer: null,
  properties: [],
  units: [],
};

// ── API Client ───────────────────────────────────────────────────────────────
const API = {
  async request(method, path, body = null) {
    const url = `${State.serverUrl}${path}`;
    const options = {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': State.apiKey,
      },
    };
    if (body) options.body = JSON.stringify(body);

    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.message || data.error || `HTTP ${res.status}`);
    }
    return data;
  },

  get: (path) => API.request('GET', path),
  post: (path, body) => API.request('POST', path, body),
  put: (path, body) => API.request('PUT', path, body),
  delete: (path) => API.request('DELETE', path),
};

// ── Toast Notifications ──────────────────────────────────────────────────────
function toast(message, type = 'info') {
  const el = document.getElementById('toast');
  const inner = document.getElementById('toastInner');
  const colors = { info: '#3AB5D9', success: '#3fb950', error: '#f85149', warning: '#d29922' };
  const icons = { info: 'ℹ️', success: '✅', error: '❌', warning: '⚠️' };

  inner.style.borderColor = colors[type] || colors.info;
  inner.textContent = `${icons[type] || ''} ${message}`;
  el.style.display = 'block';

  clearTimeout(el._timer);
  el._timer = setTimeout(() => { el.style.display = 'none'; }, 4000);
}

// ── App Namespace ─────────────────────────────────────────────────────────────
const App = {

  // ── Init ──────────────────────────────────────────────────────
  init() {
    if (State.apiKey) {
      this.showApp();
    } else {
      document.getElementById('setupScreen').classList.remove('hidden');
    }
  },

  async saveApiKey() {
    const key = document.getElementById('setupApiKey').value.trim();
    const errEl = document.getElementById('setupError');
    errEl.style.display = 'none';

    if (!key) {
      errEl.textContent = 'Please enter an API key.';
      errEl.style.display = 'block';
      return;
    }

    // Test the key
    State.apiKey = key;
    try {
      await API.get('/health');
      localStorage.setItem('inspectionApiKey', key);
      this.showApp();
    } catch (err) {
      errEl.textContent = `Connection failed: ${err.message}. Check your API key and server URL.`;
      errEl.style.display = 'block';
      State.apiKey = '';
    }
  },

  showApp() {
    document.getElementById('setupScreen').classList.add('hidden');
    document.getElementById('appShell').style.display = 'flex';
    this.switchTab('dashboard');
  },

  logout() {
    localStorage.removeItem('inspectionApiKey');
    State.apiKey = '';
    document.getElementById('setupScreen').classList.remove('hidden');
    document.getElementById('appShell').style.display = 'none';
  },

  refresh() {
    this.switchTab(State.currentTab);
  },

  // ── Tab Switching ──────────────────────────────────────────────
  switchTab(tabId, el) {
    State.currentTab = tabId;

    // Update nav
    document.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.dataset.tab === tabId);
    });

    // Update content
    document.querySelectorAll('.tab-content').forEach((tc) => {
      tc.classList.toggle('active', tc.id === `tab-${tabId}`);
    });

    // Update topbar title
    const titles = {
      dashboard: 'Dashboard',
      upload: 'Upload Inspection Photos',
      inspections: 'Inspections',
      standards: 'Properties & Standards',
      cleaners: 'Cleaner Performance',
      settings: 'Settings',
    };
    document.getElementById('topbarTitle').textContent = titles[tabId] || tabId;

    // Load data for the tab
    switch (tabId) {
      case 'dashboard': this.loadDashboard(); break;
      case 'upload': this.loadUpload(); break;
      case 'inspections': this.loadInspections(); break;
      case 'standards': this.loadStandards(); break;
      case 'cleaners': this.loadCleanerStats(); break;
      case 'settings': this.loadSettings(); break;
    }
  },

  debounceLoad() {
    clearTimeout(State.debounceTimer);
    State.debounceTimer = setTimeout(() => this.loadInspections(), 400);
  },

  // ── Dashboard ─────────────────────────────────────────────────
  async loadDashboard() {
    this.renderDashboardStats(null); // Loading state

    try {
      const [inspRes, cleanerRes] = await Promise.allSettled([
        API.get('/inspections?limit=50'),
        API.get('/inspections/stats/cleaners'),
      ]);

      const inspections = inspRes.status === 'fulfilled' ? inspRes.value.data || [] : [];

      // Calculate stats
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const todayInspections = inspections.filter((i) => new Date(i.submitted_at || i.created_at) >= today);
      const passed = todayInspections.filter((i) => i.pass_fail === 'PASS').length;
      const failed = todayInspections.filter((i) => i.pass_fail === 'FAIL').length;
      const passRate = (passed + failed) > 0 ? Math.round((passed / (passed + failed)) * 100) : 0;

      // Count open critical alerts (failed with no resolve)
      const criticalOpen = inspections.filter((i) => i.pass_fail === 'FAIL').length;

      const totalPhotos = inspections.reduce((a, i) => a + parseInt(i.photo_count || 0), 0);

      this.renderDashboardStats({
        todayTotal: todayInspections.length,
        passRate,
        criticalOpen,
        totalPhotos,
      });

      this.renderRecentInspections(inspections.slice(0, 10));
    } catch (err) {
      document.getElementById('dashboardStats').innerHTML =
        `<div class="error-msg">Failed to load dashboard: ${err.message}</div>`;
      console.error(err);
    }
  },

  renderDashboardStats(stats) {
    const el = document.getElementById('dashboardStats');
    if (!stats) {
      el.innerHTML = `
        <div class="stat-card"><div class="loading"><div class="spinner"></div></div></div>
        <div class="stat-card"></div><div class="stat-card"></div><div class="stat-card"></div>`;
      return;
    }

    el.innerHTML = `
      <div class="stat-card accent">
        <div class="stat-label">Inspections Today</div>
        <div class="stat-value">${stats.todayTotal}</div>
        <div class="stat-change">Total submitted today</div>
      </div>
      <div class="stat-card ${stats.passRate >= 80 ? 'green' : stats.passRate >= 60 ? '' : 'red'}">
        <div class="stat-label">Pass Rate</div>
        <div class="stat-value">${stats.passRate}%</div>
        <div class="stat-change">Of completed inspections</div>
      </div>
      <div class="stat-card ${stats.criticalOpen > 0 ? 'red' : 'green'}">
        <div class="stat-label">Failed Inspections</div>
        <div class="stat-value">${stats.criticalOpen}</div>
        <div class="stat-change">Requiring attention</div>
      </div>
      <div class="stat-card blue">
        <div class="stat-label">Photos Processed</div>
        <div class="stat-value">${stats.totalPhotos}</div>
        <div class="stat-change">AI analyzed</div>
      </div>
    `;
  },

  renderRecentInspections(inspections) {
    const el = document.getElementById('recentInspections');
    if (!inspections.length) {
      el.innerHTML = `<div class="empty"><div class="empty-icon">📋</div><p>No recent inspections</p></div>`;
      return;
    }

    el.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Unit</th>
            <th>Property</th>
            <th>Cleaner</th>
            <th>Score</th>
            <th>Result</th>
            <th>Photos</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          ${inspections.map((i) => `
            <tr class="clickable" onclick="App.switchTab('inspections'); setTimeout(() => App.loadInspectionDetail('${i.id}'), 200)">
              <td><strong>${esc(i.unit_name || '—')}</strong></td>
              <td>${esc(i.property_name || '—')}</td>
              <td>${esc(i.cleaner_name || '—')}</td>
              <td>
                ${i.overall_score != null ? `
                  <div>${Math.round(i.overall_score)}/100</div>
                  <div class="score-bar"><div class="score-fill ${scoreClass(i.overall_score)}" style="width:${i.overall_score}%"></div></div>
                ` : '—'}
              </td>
              <td>${passBadge(i.pass_fail)}</td>
              <td>${i.photo_count || 0} ${i.failed_photo_count > 0 ? `<span style="color:var(--red)">(${i.failed_photo_count} fail)</span>` : ''}</td>
              <td>${timeAgo(i.submitted_at || i.created_at)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  },

  // ── Inspections ───────────────────────────────────────────────
  async loadInspections(page = 1) {
    State.inspectionPage = page;
    document.getElementById('inspectionsTable').innerHTML = `<div class="loading"><div class="spinner"></div>Loading...</div>`;
    document.getElementById('inspectionDetail').style.display = 'none';

    const passFail = document.getElementById('filterPassFail')?.value || '';
    const cleaner = document.getElementById('filterCleaner')?.value || '';
    const dateFrom = document.getElementById('filterDateFrom')?.value || '';
    const dateTo = document.getElementById('filterDateTo')?.value || '';

    const params = new URLSearchParams({ page, limit: 20 });
    if (passFail) params.set('pass_fail', passFail);
    if (cleaner) params.set('cleaner_name', cleaner);
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);

    try {
      const { data, pagination } = await API.get(`/inspections?${params}`);
      this.renderInspectionsTable(data, pagination);
    } catch (err) {
      document.getElementById('inspectionsTable').innerHTML =
        `<div class="error-msg">Failed to load inspections: ${err.message}</div>`;
    }
  },

  renderInspectionsTable(inspections, pagination) {
    const el = document.getElementById('inspectionsTable');

    if (!inspections.length) {
      el.innerHTML = `<div class="empty"><div class="empty-icon">🔍</div><p>No inspections found</p></div>`;
      document.getElementById('inspectionsPagination').innerHTML = '';
      return;
    }

    el.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Unit / Property</th>
            <th>Cleaner</th>
            <th>Score</th>
            <th>Result</th>
            <th>Photos</th>
            <th>Submitted</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${inspections.map((i) => `
            <tr class="clickable" onclick="App.loadInspectionDetail('${i.id}')">
              <td>
                <div><strong>${esc(i.unit_name || '—')}</strong></div>
                <div style="font-size:11px;color:var(--text-muted)">${esc(i.property_name || '')}</div>
              </td>
              <td>${esc(i.cleaner_name || '—')}</td>
              <td>
                ${i.overall_score != null ? `
                  <div style="font-weight:600">${Math.round(i.overall_score)}/100</div>
                  <div class="score-bar" style="width:80px"><div class="score-fill ${scoreClass(i.overall_score)}" style="width:${i.overall_score}%"></div></div>
                ` : '<span style="color:var(--text-dim)">—</span>'}
              </td>
              <td>${passBadge(i.pass_fail)}</td>
              <td>
                <span>${i.photo_count || 0} total</span>
                ${parseInt(i.failed_photo_count) > 0 ? `<br><span style="color:var(--red);font-size:11px">${i.failed_photo_count} failed</span>` : ''}
              </td>
              <td style="font-size:12px;color:var(--text-muted)">
                ${i.submitted_at ? new Date(i.submitted_at).toLocaleString() : timeAgo(i.created_at)}
              </td>
              <td onclick="event.stopPropagation()">
                <button class="btn btn-ghost btn-sm" onclick="App.loadInspectionDetail('${i.id}')">View</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;

    // Render pagination
    if (pagination) {
      this.renderPagination('inspectionsPagination', pagination, (p) => this.loadInspections(p));
    }
  },

  renderPagination(containerId, pagination, onPage) {
    const el = document.getElementById(containerId);
    if (!pagination || pagination.totalPages <= 1) { el.innerHTML = ''; return; }

    const { page, totalPages, total, limit } = pagination;
    const start = (page - 1) * limit + 1;
    const end = Math.min(page * limit, total);

    let html = `<span class="pagination-info">${start}–${end} of ${total}</span>`;
    html += `<button ${page <= 1 ? 'disabled' : ''} onclick="(${onPage.toString()})(${page - 1})">‹</button>`;

    const range = paginationRange(page, totalPages);
    for (const p of range) {
      if (p === '...') {
        html += `<span style="color:var(--text-dim);padding:0 4px">…</span>`;
      } else {
        html += `<button class="${p === page ? 'active' : ''}" onclick="(${onPage.toString()})(${p})">${p}</button>`;
      }
    }

    html += `<button ${page >= totalPages ? 'disabled' : ''} onclick="(${onPage.toString()})(${page + 1})">›</button>`;
    el.innerHTML = html;
  },

  async loadInspectionDetail(id) {
    const detailEl = document.getElementById('inspectionDetail');
    const contentEl = document.getElementById('detailContent');
    detailEl.style.display = 'block';
    contentEl.innerHTML = `<div class="loading"><div class="spinner"></div>Loading inspection...</div>`;

    // Scroll to detail
    detailEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

    try {
      const { data } = await API.get(`/inspections/${id}`);
      document.getElementById('detailTitle').textContent = `${data.unit_name} — ${data.property_name}`;
      document.getElementById('detailSubtitle').textContent =
        `Cleaner: ${data.cleaner_name || '—'} | ${data.submitted_at ? new Date(data.submitted_at).toLocaleString() : ''}`;

      contentEl.innerHTML = this.renderInspectionDetailHTML(data);
    } catch (err) {
      contentEl.innerHTML = `<div class="error-msg">Failed to load inspection: ${err.message}</div>`;
    }
  },

  renderInspectionDetailHTML(data) {
    const photos = data.photos || [];

    const summaryBar = `
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:20px;padding:14px;background:var(--bg-hover);border-radius:var(--radius);align-items:center">
        <div>${passBadge(data.pass_fail)}</div>
        ${data.overall_score != null ? `
          <div>
            <div style="font-size:11px;color:var(--text-muted)">Overall Score</div>
            <div style="font-size:20px;font-weight:700">${Math.round(data.overall_score)}/100</div>
          </div>
        ` : ''}
        <div>
          <div style="font-size:11px;color:var(--text-muted)">Photos</div>
          <div style="font-size:14px;font-weight:600">${photos.length} total</div>
        </div>
        <div>
          <div style="font-size:11px;color:var(--text-muted)">Failed Photos</div>
          <div style="font-size:14px;font-weight:600;color:var(--red)">${photos.filter((p) => p.pass_fail === 'FAIL').length}</div>
        </div>
      </div>
    `;

    if (!photos.length) {
      return summaryBar + `<div class="empty"><div class="empty-icon">📷</div><p>No photos in this inspection</p></div>`;
    }

    const photosHTML = photos.map((photo) => {
      const issues = photo.issues_json || [];
      const hasCritical = issues.some((i) => i.severity === 'CRITICAL');

      return `
        <div class="photo-card ${photo.pass_fail === 'PASS' ? 'pass' : photo.pass_fail === 'FAIL' ? 'fail' : ''}">
          ${photo.photo_url && photo.photo_url.startsWith('http')
            ? `<img class="photo-img" src="${esc(photo.photo_url)}" alt="${esc(photo.task_name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div class="photo-img-placeholder" style="display:none">📷</div>`
            : `<div class="photo-img-placeholder">📷</div>`
          }
          <div class="photo-body">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px">
              <div class="photo-task">${esc(photo.task_name || 'Inspection')}</div>
              <div style="text-align:right">
                ${passBadge(photo.pass_fail)}
                ${photo.ai_score != null ? `<div style="font-size:11px;margin-top:3px">${Math.round(photo.ai_score)}/100</div>` : ''}
              </div>
            </div>
            ${photo.ai_score != null ? `
              <div class="score-bar" style="margin-bottom:8px">
                <div class="score-fill ${scoreClass(photo.ai_score)}" style="width:${photo.ai_score}%"></div>
              </div>
            ` : ''}
            ${issues.length > 0 ? `
              <div class="issues-list">
                ${issues.map((issue) => `
                  <div class="issue-item ${issue.severity}">
                    <div class="issue-desc">${severityEmoji(issue.severity)} ${esc(issue.description)}</div>
                    <div class="issue-meta">📍 ${esc(issue.location)} | ${issue.confidence} confidence</div>
                    <div class="issue-fix">🔧 ${esc(issue.suggestedFix)}</div>
                  </div>
                `).join('')}
              </div>
            ` : `<div style="color:var(--green);font-size:12px;margin-top:6px">✅ No issues detected</div>`}
            <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" onclick="App.rerunAnalysis('${data.id}', '${photo.id}')">↻ Re-analyze</button>
              ${photo.alert_id && !photo.resolved_at ? `
                <button class="btn btn-secondary btn-sm" onclick="App.resolveAlert('${photo.alert_id}', this)">✓ Resolve</button>
              ` : ''}
              ${photo.resolved_at ? `<span style="font-size:11px;color:var(--green)">✓ Resolved</span>` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');

    return summaryBar + `<div class="photos-grid">${photosHTML}</div>`;
  },

  hideDetail() {
    document.getElementById('inspectionDetail').style.display = 'none';
  },

  clearInspectionFilters() {
    document.getElementById('filterPassFail').value = '';
    document.getElementById('filterCleaner').value = '';
    document.getElementById('filterDateFrom').value = '';
    document.getElementById('filterDateTo').value = '';
    this.loadInspections();
  },

  async rerunAnalysis(inspectionId, photoId) {
    try {
      const { jobId } = await API.post(`/inspections/${inspectionId}/photos/${photoId}/rerun`);
      toast(`Re-analysis queued (Job: ${jobId})`, 'success');
      // Reload after a delay
      setTimeout(() => this.loadInspectionDetail(inspectionId), 3000);
    } catch (err) {
      toast(`Failed to requeue: ${err.message}`, 'error');
    }
  },

  async resolveAlert(alertId, btn) {
    try {
      btn.disabled = true;
      btn.textContent = 'Resolving...';
      await API.post(`/inspections/alerts/${alertId}/resolve`, { resolved_by: 'Dashboard User' });
      toast('Alert resolved', 'success');
      btn.textContent = '✓ Resolved';
      btn.className = 'btn btn-ghost btn-sm';
      btn.style.color = 'var(--green)';
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '✓ Resolve';
      toast(`Failed to resolve: ${err.message}`, 'error');
    }
  },

  // ── Standards ─────────────────────────────────────────────────
  async loadStandards() {
    document.getElementById('standardsTree').innerHTML = `<div class="loading"><div class="spinner"></div></div>`;

    try {
      const [propsRes, standardsRes] = await Promise.all([
        API.get('/properties'),
        API.get('/standards'),
      ]);

      State.properties = propsRes.data || [];
      const standards = standardsRes.data || [];

      this.renderStandardsTree(State.properties, standards);
    } catch (err) {
      document.getElementById('standardsTree').innerHTML =
        `<div class="error-msg">Failed to load standards: ${err.message}</div>`;
    }
  },

  renderStandardsTree(properties, standards) {
    const el = document.getElementById('standardsTree');

    if (!properties.length) {
      el.innerHTML = `
        <div class="empty">
          <div class="empty-icon">🏠</div>
          <p>No properties yet</p>
          <button class="btn btn-primary" style="margin-top:12px" onclick="App.showAddPropertyModal()">Add Property</button>
        </div>
      `;
      return;
    }

    // Group standards by unit
    const stdsByUnit = {};
    for (const s of standards) {
      if (!stdsByUnit[s.unit_id]) stdsByUnit[s.unit_id] = [];
      stdsByUnit[s.unit_id].push(s);
    }

    el.innerHTML = properties.map((prop) => {
      const units = prop.units || [];
      return `
        <div class="tree-node">
          <div class="tree-prop" onclick="App.toggleProp('prop-${prop.id}')">
            <div>
              <div class="tree-prop-name">🏠 ${esc(prop.name)}</div>
              <div style="font-size:11px;color:var(--text-muted)">${esc(prop.address || '')} | ${prop.unit_count || 0} units | ${esc(prop.slack_channel || '')}</div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-ghost btn-sm" onclick="event.stopPropagation();App.showAddUnitModal('${prop.id}')">+ Unit</button>
              <button class="btn btn-ghost btn-sm" onclick="event.stopPropagation();App.editProperty('${prop.id}')">Edit</button>
              <button class="btn btn-danger btn-sm" onclick="event.stopPropagation();App.deleteProperty('${prop.id}', '${esc(prop.name)}')">Delete</button>
            </div>
          </div>
          <div class="tree-units" id="prop-${prop.id}">
            ${this.renderUnitsInTree(prop.id, stdsByUnit)}
          </div>
        </div>
      `;
    }).join('');

    // Render units from properties data
    for (const prop of properties) {
      const unitsEl = document.getElementById(`prop-${prop.id}`);
      if (unitsEl && !prop.units) {
        this.loadUnitsForProp(prop.id, unitsEl, stdsByUnit);
      }
    }
  },

  renderUnitsInTree(propertyId, stdsByUnit) {
    // Units may be loaded separately - show a loading placeholder
    return `<div id="units-${propertyId}" class="loading-inline" style="padding:8px;color:var(--text-muted);font-size:12px">Loading units...</div>`;
  },

  async loadUnitsForProp(propertyId, el, stdsByUnit) {
    try {
      const { data: units } = await API.get(`/properties/${propertyId}/units`);
      State.units = [...State.units.filter((u) => u.property_id !== propertyId), ...units];

      if (!units.length) {
        el.innerHTML = `<div style="padding:8px;font-size:12px;color:var(--text-dim)">No units yet. <a href="#" onclick="App.showAddUnitModal('${propertyId}');return false">Add one</a></div>`;
        return;
      }

      el.innerHTML = units.map((unit) => {
        const stds = stdsByUnit[unit.id] || [];
        return `
          <div class="tree-unit">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <div>
                <strong>📦 ${esc(unit.name)}</strong>
                <span style="font-size:11px;color:var(--text-muted);margin-left:8px">${unit.standards_count || stds.length} standards | ${unit.total_inspections || 0} inspections</span>
              </div>
              <div style="display:flex;gap:6px">
                <button class="btn btn-ghost btn-sm" onclick="App.showAddStandardModal('${unit.id}')">+ Standard</button>
                <button class="btn btn-danger btn-sm" onclick="App.deleteUnit('${unit.id}', '${esc(unit.name)}')">Delete</button>
              </div>
            </div>
            <div class="tree-standards">
              ${stds.length === 0
                ? `<div style="font-size:11px;color:var(--text-dim);padding:4px">No standards defined.</div>`
                : stds.map((s) => `
                    <div class="tree-standard">
                      <div style="display:flex;justify-content:space-between;align-items:flex-start">
                        <div>
                          <strong>${esc(s.task_name)}</strong>
                          <span class="badge badge-${s.severity.toLowerCase()}" style="margin-left:6px">${s.severity}</span>
                          ${s.towel_count > 0 ? `<span style="font-size:10px;color:var(--text-muted);margin-left:4px">🏨 ${s.towel_count} towels</span>` : ''}
                        </div>
                        <div style="display:flex;gap:4px">
                          <button class="btn btn-ghost btn-sm" onclick="App.editStandard('${s.id}')">Edit</button>
                          <button class="btn btn-danger btn-sm" onclick="App.deleteStandard('${s.id}', '${esc(s.task_name)}')">Del</button>
                        </div>
                      </div>
                      ${s.required_description ? `<div style="font-size:11px;color:var(--text-muted);margin-top:4px">${esc(s.required_description).substring(0, 100)}${s.required_description.length > 100 ? '...' : ''}</div>` : ''}
                    </div>
                  `).join('')
              }
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      el.innerHTML = `<div style="font-size:12px;color:var(--red);padding:8px">Error loading units</div>`;
    }
  },

  toggleProp(id) {
    const el = document.getElementById(id);
    if (el) el.style.display = el.style.display === 'none' ? '' : 'none';
  },

  // ── Cleaner Stats ─────────────────────────────────────────────
  async loadCleanerStats() {
    document.getElementById('cleanerStatsContent').innerHTML = `<div class="loading"><div class="spinner"></div></div>`;

    const dateFrom = document.getElementById('cleanerDateFrom')?.value || '';
    const dateTo = document.getElementById('cleanerDateTo')?.value || '';
    const params = new URLSearchParams();
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);

    try {
      const { data } = await API.get(`/inspections/stats/cleaners?${params}`);
      this.renderCleanerStats(data);
    } catch (err) {
      document.getElementById('cleanerStatsContent').innerHTML =
        `<div class="error-msg">Failed to load cleaner stats: ${err.message}</div>`;
    }
  },

  renderCleanerStats(cleaners) {
    const el = document.getElementById('cleanerStatsContent');

    if (!cleaners.length) {
      el.innerHTML = `<div class="empty"><div class="empty-icon">👷</div><p>No cleaner data available</p></div>`;
      return;
    }

    const maxInspections = Math.max(...cleaners.map((c) => c.total_inspections));

    el.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">
        <div class="card">
          <div class="card-header"><div class="card-title">Pass Rate Ranking</div></div>
          ${cleaners.map((c, i) => {
            const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
            const barColor = c.pass_rate >= 90 ? '#3fb950' : c.pass_rate >= 70 ? '#d29922' : '#f85149';
            return `
              <div class="chart-bar-wrap" style="margin-bottom:12px">
                <div class="chart-bar-label">
                  <span>${medal} ${esc(c.cleaner_name)}</span>
                  <span style="font-weight:600;color:var(--text-primary)">${c.pass_rate || 0}%</span>
                </div>
                <div class="chart-bar-track">
                  <div class="chart-bar-fill" style="width:${c.pass_rate || 0}%;background:${barColor}">
                    ${c.pass_rate >= 20 ? `${c.pass_rate}%` : ''}
                  </div>
                </div>
                <div style="font-size:11px;color:var(--text-dim);margin-top:2px">${c.total_inspections} inspections | avg ${c.avg_score || 0}/100</div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="card">
          <div class="card-header"><div class="card-title">Inspection Volume</div></div>
          ${cleaners.map((c) => {
            const pct = maxInspections > 0 ? Math.round((c.total_inspections / maxInspections) * 100) : 0;
            return `
              <div class="chart-bar-wrap" style="margin-bottom:12px">
                <div class="chart-bar-label">
                  <span>${esc(c.cleaner_name)}</span>
                  <span style="font-weight:600;color:var(--text-primary)">${c.total_inspections}</span>
                </div>
                <div class="chart-bar-track">
                  <div class="chart-bar-fill" style="width:${pct}%;background:var(--accent)">
                    ${pct >= 20 ? `${c.total_inspections}` : ''}
                  </div>
                </div>
                <div style="font-size:11px;color:var(--text-dim);margin-top:2px">
                  ✅ ${c.passed} passed | ❌ ${c.failed} failed
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><div class="card-title">Detailed Performance</div></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Cleaner</th>
                <th>Total</th>
                <th>Pass</th>
                <th>Fail</th>
                <th>Pass Rate</th>
                <th>Avg Score</th>
                <th>Common Issues</th>
                <th>Last Inspection</th>
              </tr>
            </thead>
            <tbody>
              ${cleaners.map((c) => `
                <tr>
                  <td><strong>${esc(c.cleaner_name)}</strong></td>
                  <td>${c.total_inspections}</td>
                  <td style="color:var(--green)">${c.passed}</td>
                  <td style="color:var(--red)">${c.failed}</td>
                  <td>
                    <span style="font-weight:600;color:${c.pass_rate >= 80 ? 'var(--green)' : c.pass_rate >= 60 ? 'var(--yellow)' : 'var(--red)'}">${c.pass_rate || 0}%</span>
                  </td>
                  <td>${c.avg_score || 0}/100</td>
                  <td style="font-size:11px;max-width:200px">
                    ${(c.common_issues || []).map((issue) => `
                      <div style="margin-bottom:2px;color:var(--text-muted)">• ${esc(issue.description)} (${issue.count}x)</div>
                    `).join('') || '<span style="color:var(--text-dim)">None</span>'}
                  </td>
                  <td style="font-size:11px;color:var(--text-muted)">${c.last_inspection ? timeAgo(c.last_inspection) : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // ── Settings ──────────────────────────────────────────────────
  async loadSettings() {
    document.getElementById('settingsApiKey').value = State.apiKey ? '••••••••' : '';
    document.getElementById('settingsServerUrl').value = State.serverUrl;

    this.loadQueueStats();
    this.loadSystemInfo();
  },

  async loadQueueStats() {
    const el = document.getElementById('queueStats');
    try {
      const { queue } = await API.get('/health');
      if (!queue) {
        el.innerHTML = `<div style="color:var(--text-muted);font-size:12px">Queue stats unavailable</div>`;
        return;
      }
      el.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px">
          ${[
            ['Waiting', queue.waiting, 'var(--yellow)'],
            ['Active', queue.active, 'var(--accent)'],
            ['Completed', queue.completed, 'var(--green)'],
            ['Failed', queue.failed, 'var(--red)'],
            ['Delayed', queue.delayed, 'var(--text-muted)'],
          ].map(([label, val, color]) => `
            <div style="text-align:center">
              <div style="font-size:20px;font-weight:700;color:${color}">${val || 0}</div>
              <div style="font-size:11px;color:var(--text-dim)">${label}</div>
            </div>
          `).join('')}
        </div>
      `;
    } catch (err) {
      el.innerHTML = `<div style="color:var(--red);font-size:12px">Failed to load queue stats</div>`;
    }
  },

  async loadSystemInfo() {
    const el = document.getElementById('systemInfo');
    try {
      const health = await API.get('/health');
      el.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px">
          <div><span style="color:var(--text-muted)">Status:</span> <span style="color:${health.status === 'ok' ? 'var(--green)' : 'var(--red)'}">${health.status}</span></div>
          <div><span style="color:var(--text-muted)">Version:</span> ${health.version || '1.0.0'}</div>
          <div><span style="color:var(--text-muted)">Database:</span> <span style="color:${health.services?.database === 'ok' ? 'var(--green)' : 'var(--red)'}">${health.services?.database || 'unknown'}</span></div>
          <div><span style="color:var(--text-muted)">Environment:</span> ${health.environment || 'unknown'}</div>
          <div><span style="color:var(--text-muted)">Uptime:</span> ${formatUptime(health.uptime)}</div>
          <div><span style="color:var(--text-muted)">Time:</span> ${new Date(health.timestamp).toLocaleString()}</div>
        </div>
      `;
    } catch (err) {
      el.innerHTML = `<div style="color:var(--red);font-size:12px">Failed to load system info</div>`;
    }
  },

  updateApiKey() {
    const key = document.getElementById('settingsApiKey').value;
    if (key && !key.startsWith('•')) {
      State.apiKey = key;
      localStorage.setItem('inspectionApiKey', key);
      toast('API key updated', 'success');
    }
  },

  saveSettings() {
    const serverUrl = document.getElementById('settingsServerUrl').value.trim();
    if (serverUrl) {
      State.serverUrl = serverUrl;
      localStorage.setItem('inspectionServerUrl', serverUrl);
    }
    this.updateApiKey();
    toast('Settings saved', 'success');
  },

  // ── Modals ────────────────────────────────────────────────────
  closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  },

  showAddPropertyModal() {
    document.getElementById('propertyId').value = '';
    document.getElementById('propertyName').value = '';
    document.getElementById('propertyAddress').value = '';
    document.getElementById('propertySlack').value = '#inspection-alerts';
    document.getElementById('propertyRules').value = '';
    document.getElementById('propertyModalTitle').textContent = 'Add Property';
    document.getElementById('propertyModal').classList.remove('hidden');
  },

  async editProperty(id) {
    try {
      const { data } = await API.get(`/properties/${id}`);
      document.getElementById('propertyId').value = data.id;
      document.getElementById('propertyName').value = data.name || '';
      document.getElementById('propertyAddress').value = data.address || '';
      document.getElementById('propertySlack').value = data.slack_channel || '#inspection-alerts';
      document.getElementById('propertyRules').value = data.global_standards_json
        ? JSON.stringify(data.global_standards_json, null, 2)
        : '';
      document.getElementById('propertyModalTitle').textContent = 'Edit Property';
      document.getElementById('propertyModal').classList.remove('hidden');
    } catch (err) {
      toast(`Failed to load property: ${err.message}`, 'error');
    }
  },

  async saveProperty() {
    const id = document.getElementById('propertyId').value;
    const name = document.getElementById('propertyName').value.trim();
    const address = document.getElementById('propertyAddress').value.trim();
    const slackChannel = document.getElementById('propertySlack').value.trim();
    const rulesRaw = document.getElementById('propertyRules').value.trim();

    if (!name) { toast('Property name is required', 'error'); return; }

    let globalRules = {};
    if (rulesRaw) {
      try { globalRules = JSON.parse(rulesRaw); }
      catch (_) { toast('Invalid JSON in Global Rules', 'error'); return; }
    }

    try {
      if (id) {
        await API.put(`/properties/${id}`, { name, address, slack_channel: slackChannel, global_standards_json: globalRules });
        toast('Property updated', 'success');
      } else {
        await API.post('/properties', { name, address, slack_channel: slackChannel, global_standards_json: globalRules });
        toast('Property created', 'success');
      }
      this.closeModal('propertyModal');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to save property: ${err.message}`, 'error');
    }
  },

  async deleteProperty(id, name) {
    if (!confirm(`Delete property "${name}" and all its units/standards? This cannot be undone.`)) return;
    try {
      await API.delete(`/properties/${id}`);
      toast('Property deleted', 'success');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to delete: ${err.message}`, 'error');
    }
  },

  showAddUnitModal(propertyId) {
    document.getElementById('unitPropertyId').value = propertyId;
    document.getElementById('unitName').value = '';
    document.getElementById('unitBreezeId').value = '';
    document.getElementById('unitModal').classList.remove('hidden');
  },

  async saveUnit() {
    const propertyId = document.getElementById('unitPropertyId').value;
    const name = document.getElementById('unitName').value.trim();
    const breezeId = document.getElementById('unitBreezeId').value.trim();

    if (!name) { toast('Unit name is required', 'error'); return; }

    try {
      await API.post(`/properties/${propertyId}/units`, { name, breezeway_unit_id: breezeId || null });
      toast('Unit created', 'success');
      this.closeModal('unitModal');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to create unit: ${err.message}`, 'error');
    }
  },

  async deleteUnit(id, name) {
    if (!confirm(`Delete unit "${name}" and all its standards? This cannot be undone.`)) return;
    try {
      await API.delete(`/properties/units/${id}`);
      toast('Unit deleted', 'success');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to delete unit: ${err.message}`, 'error');
    }
  },

  async showAddStandardModal(unitId) {
    document.getElementById('standardId').value = '';
    document.getElementById('standardTaskName').value = '';
    document.getElementById('standardDesc').value = '';
    document.getElementById('standardSeverity').value = 'WARNING';
    document.getElementById('standardTowels').value = '0';
    document.getElementById('standardModalTitle').textContent = 'Add Standard';

    await this.populatePropertySelect();
    if (unitId) {
      // Find and pre-select the unit
      const unit = State.units.find((u) => u.id === unitId);
      if (unit) {
        document.getElementById('standardProperty').value = unit.property_id || '';
        await this.loadUnitsForSelect();
        document.getElementById('standardUnit').value = unitId;
      }
    }

    document.getElementById('standardModal').classList.remove('hidden');
  },

  async editStandard(id) {
    try {
      const { data } = await API.get(`/standards/${id}`);
      document.getElementById('standardId').value = data.id;
      document.getElementById('standardTaskName').value = data.task_name || '';
      document.getElementById('standardDesc').value = data.required_description || '';
      document.getElementById('standardSeverity').value = data.severity || 'WARNING';
      document.getElementById('standardTowels').value = data.towel_count || 0;
      document.getElementById('standardModalTitle').textContent = 'Edit Standard';

      await this.populatePropertySelect();
      document.getElementById('standardProperty').value = data.property_id || '';
      await this.loadUnitsForSelect();
      document.getElementById('standardUnit').value = data.unit_id || '';

      document.getElementById('standardModal').classList.remove('hidden');
    } catch (err) {
      toast(`Failed to load standard: ${err.message}`, 'error');
    }
  },

  async populatePropertySelect() {
    const sel = document.getElementById('standardProperty');
    try {
      const { data } = await API.get('/properties');
      State.properties = data;
      sel.innerHTML = `<option value="">Select property...</option>` +
        data.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    } catch (err) {
      sel.innerHTML = `<option value="">Failed to load properties</option>`;
    }
  },

  async loadUnitsForSelect() {
    const propId = document.getElementById('standardProperty').value;
    const sel = document.getElementById('standardUnit');
    sel.innerHTML = `<option value="">Loading...</option>`;

    if (!propId) {
      sel.innerHTML = `<option value="">Select property first</option>`;
      return;
    }

    try {
      const { data } = await API.get(`/properties/${propId}/units`);
      State.units = [...State.units.filter((u) => u.property_id !== propId), ...data.map((u) => ({ ...u, property_id: propId }))];
      sel.innerHTML = `<option value="">Select unit...</option>` +
        data.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
    } catch (err) {
      sel.innerHTML = `<option value="">Failed to load units</option>`;
    }
  },

  async saveStandard() {
    const id = document.getElementById('standardId').value;
    const unitId = document.getElementById('standardUnit').value;
    const taskName = document.getElementById('standardTaskName').value.trim();
    const desc = document.getElementById('standardDesc').value.trim();
    const severity = document.getElementById('standardSeverity').value;
    const towels = parseInt(document.getElementById('standardTowels').value || '0', 10);

    if (!unitId) { toast('Please select a unit', 'error'); return; }
    if (!taskName) { toast('Task name is required', 'error'); return; }

    const body = {
      unit_id: unitId,
      task_name: taskName,
      required_description: desc || null,
      severity,
      towel_count: towels,
      active: true,
    };

    try {
      if (id) {
        await API.put(`/standards/${id}`, body);
        toast('Standard updated', 'success');
      } else {
        await API.post('/standards', body);
        toast('Standard created', 'success');
      }
      this.closeModal('standardModal');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to save standard: ${err.message}`, 'error');
    }
  },

  async deleteStandard(id, name) {
    if (!confirm(`Delete standard "${name}"?`)) return;
    try {
      await API.delete(`/standards/${id}`);
      toast('Standard deleted', 'success');
      this.loadStandards();
    } catch (err) {
      toast(`Failed to delete standard: ${err.message}`, 'error');
    }
  },

  // ── Upload ─────────────────────────────────────────────────────
  async loadUpload() {
    const propSel = document.getElementById('uploadProperty');
    const unitSel = document.getElementById('uploadUnit');

    propSel.innerHTML = `<option value="">Loading properties...</option>`;
    unitSel.innerHTML = `<option value="">Select property first</option>`;

    try {
      const props = await fetch(`${State.serverUrl}/upload/properties`, {
        headers: { 'X-Api-Key': State.apiKey },
      }).then((r) => r.json());

      propSel.innerHTML = `<option value="">Select property...</option>` +
        props.map((p) => `<option value="${p.id}" data-units='${JSON.stringify(p.units || [])}'>${esc(p.name)}</option>`).join('');
    } catch (err) {
      propSel.innerHTML = `<option value="">Failed to load properties</option>`;
    }

    // Reset form
    document.getElementById('uploadPhotoSlots').innerHTML = '';
    document.getElementById('uploadSubmitArea').style.display = 'none';
    document.getElementById('uploadResult').style.display = 'none';
    document.getElementById('uploadCleaner').value = '';
    document.getElementById('uploadNotes').value = '';
    document.getElementById('uploadFileInput').value = '';

    // Load task name suggestions
    if (!document.getElementById('taskNameSuggestions')) {
      fetch(`${State.serverUrl}/upload/task-names`, { headers: { 'X-Api-Key': State.apiKey } })
        .then((r) => r.json())
        .then((names) => {
          const dl = document.createElement('datalist');
          dl.id = 'taskNameSuggestions';
          dl.innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
          document.body.appendChild(dl);
        })
        .catch(() => {});
    }
  },

  onUploadPropertyChange() {
    const propSel = document.getElementById('uploadProperty');
    const unitSel = document.getElementById('uploadUnit');
    const selected = propSel.options[propSel.selectedIndex];

    if (!selected || !selected.value) {
      unitSel.innerHTML = `<option value="">Select property first</option>`;
      return;
    }

    let units = [];
    try { units = JSON.parse(selected.dataset.units || '[]'); } catch (_) {}

    unitSel.innerHTML = `<option value="">Default (auto-create unit)</option>` +
      units.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
  },

  // Called from the "+ Add Photo" button — opens file picker
  addPhotoSlot() {
    document.getElementById('uploadFileInput').click();
  },

  _addFileSlot(file) {
    const slotsEl = document.getElementById('uploadPhotoSlots');
    const idx = Date.now() + Math.random(); // unique key

    const slot = document.createElement('div');
    slot.className = 'photo-slot';
    slot.dataset.key = idx;
    slot._file = file;

    const autoName = file.name.replace(/\.[^.]+$/, '').replace(/[-_]/g, ' ');
    const taskName = autoName.charAt(0).toUpperCase() + autoName.slice(1);

    slot.innerHTML = `
      <div style="display:flex;gap:10px;align-items:flex-start">
        <div class="photo-slot-thumb" id="thumb-${idx}">
          <div style="width:72px;height:72px;background:var(--bg-hover);border-radius:6px;display:flex;align-items:center;justify-content:center;font-size:24px">📷</div>
        </div>
        <div style="flex:1">
          <input type="text" class="form-input" value="${esc(taskName)}" placeholder="Task name (e.g. Master Bedroom)"
            list="taskNameSuggestions" style="font-size:13px;margin-bottom:6px">
          <div style="font-size:11px;color:var(--text-muted)">${esc(file.name)} (${(file.size / 1024).toFixed(0)} KB)</div>
        </div>
        <button class="btn btn-ghost btn-sm" style="color:var(--red)" onclick="this.closest('.photo-slot').remove(); App._updateUploadCount()">✕</button>
      </div>
    `;

    // Generate thumbnail
    const reader = new FileReader();
    reader.onload = (e) => {
      const thumb = slot.querySelector('.photo-slot-thumb');
      if (thumb) thumb.innerHTML = `<img src="${e.target.result}" style="width:72px;height:72px;border-radius:6px;object-fit:cover">`;
    };
    reader.readAsDataURL(file);

    slotsEl.appendChild(slot);
    this._updateUploadCount();
  },

  _updateUploadCount() {
    const slots = document.querySelectorAll('#uploadPhotoSlots .photo-slot');
    const submitArea = document.getElementById('uploadSubmitArea');
    const countEl = document.getElementById('uploadPhotoCount');

    submitArea.style.display = slots.length > 0 ? 'flex' : 'none';
    if (countEl) countEl.textContent = `${slots.length} photo${slots.length !== 1 ? 's' : ''} selected`;
  },

  onFileSelect(event) {
    const files = Array.from(event.target.files || []);
    files.forEach((f) => this._addFileSlot(f));
    event.target.value = ''; // reset so same file can be added again
  },

  onDragOver(event) {
    event.preventDefault();
    document.getElementById('uploadDropZone')?.classList.add('drag-over');
  },

  onDragLeave(event) {
    document.getElementById('uploadDropZone')?.classList.remove('drag-over');
  },

  onDrop(event) {
    event.preventDefault();
    document.getElementById('uploadDropZone')?.classList.remove('drag-over');
    const files = Array.from(event.dataTransfer.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) { toast('Please drop image files only', 'warning'); return; }
    files.forEach((f) => this._addFileSlot(f));
  },

  async submitUpload() {
    const propertyId = document.getElementById('uploadProperty').value;
    const unitId = document.getElementById('uploadUnit').value;
    const cleanerName = document.getElementById('uploadCleaner').value.trim();
    const notes = document.getElementById('uploadNotes').value.trim();

    if (!propertyId) { toast('Please select a property', 'error'); return; }

    const slots = Array.from(document.querySelectorAll('#uploadPhotoSlots .photo-slot'));
    if (slots.length === 0) { toast('Please add at least one photo', 'error'); return; }

    const files = [];
    const taskNames = [];

    for (const slot of slots) {
      if (!slot._file) continue;
      files.push(slot._file);
      const taskInput = slot.querySelector('input[type="text"]');
      taskNames.push((taskInput && taskInput.value.trim()) || 'General Inspection');
    }

    if (files.length === 0) { toast('No valid photos found — please re-add photos', 'error'); return; }

    const btn = document.getElementById('uploadSubmitBtn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Uploading…';

    try {
      const formData = new FormData();
      formData.append('property_id', propertyId);
      if (unitId) formData.append('unit_id', unitId);
      if (cleanerName) formData.append('cleaner_name', cleanerName);
      if (notes) formData.append('notes', notes);
      formData.append('task_names', JSON.stringify(taskNames));
      files.forEach((f) => formData.append('photos', f));

      const res = await fetch(`${State.serverUrl}/upload`, {
        method: 'POST',
        headers: { 'X-Api-Key': State.apiKey },
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      // Show success result
      document.getElementById('uploadPhotoSlots').innerHTML = '';
      document.getElementById('uploadSubmitArea').style.display = 'none';

      const resultEl = document.getElementById('uploadResult');
      resultEl.style.display = 'block';
      resultEl.innerHTML = `
        <div class="upload-result-card">
          <div style="font-size:18px;font-weight:700;color:var(--green);margin-bottom:8px">✅ Upload successful!</div>
          <div style="color:var(--text-muted);font-size:13px;margin-bottom:12px">${esc(data.message)}</div>
          <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">
            <div class="stat-card" style="flex:1;min-width:120px">
              <div class="stat-value">${data.photo_count}</div>
              <div class="stat-label">Photos Queued</div>
            </div>
            <div class="stat-card" style="flex:1;min-width:120px">
              <div class="stat-value" style="font-size:13px;font-family:monospace">${(data.inspection_id || '').substring(0, 8)}…</div>
              <div class="stat-label">Inspection ID</div>
            </div>
          </div>
          <p style="font-size:12px;color:var(--text-dim)">AI analysis is running in the background. Check the Inspections tab in a few moments for results.</p>
          <div style="display:flex;gap:8px;margin-top:12px">
            <button class="btn btn-primary btn-sm" onclick="App.switchTab('inspections')">View Inspections →</button>
            <button class="btn btn-secondary btn-sm" onclick="App.loadUpload()">Upload More</button>
          </div>
        </div>
      `;

      toast(`${data.photo_count} photo(s) queued for AI analysis`, 'success');
    } catch (err) {
      toast(`Upload failed: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '🚀 Analyse Photos';
    }
  },
};

// ── Utility Functions ─────────────────────────────────────────────────────────

function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function passBadge(status) {
  if (!status || status === 'PENDING') return `<span class="badge badge-pending">PENDING</span>`;
  if (status === 'PASS') return `<span class="badge badge-pass">✓ PASS</span>`;
  if (status === 'FAIL') return `<span class="badge badge-fail">✕ FAIL</span>`;
  return `<span class="badge">${status}</span>`;
}

function scoreClass(score) {
  if (score >= 70) return 'good';
  if (score >= 50) return 'ok';
  return 'bad';
}

function severityEmoji(sev) {
  const map = { CRITICAL: '🔴', WARNING: '🟡', INFO: '🔵' };
  return map[sev] || '⚪';
}

function timeAgo(dateStr) {
  if (!dateStr) return '—';
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

function formatUptime(seconds) {
  if (!seconds) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function paginationRange(current, total) {
  const delta = 2;
  const range = [];
  const left = current - delta;
  const right = current + delta;

  for (let i = 1; i <= total; i++) {
    if (i === 1 || i === total || (i >= left && i <= right)) {
      range.push(i);
    }
  }

  const result = [];
  let prev = null;
  for (const page of range) {
    if (prev !== null && page - prev > 1) result.push('...');
    result.push(page);
    prev = page;
  }
  return result;
}

// ── Bootstrap ─────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  App.init();

  // Close modal on overlay click
  document.querySelectorAll('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.add('hidden');
    });
  });

  // Enter key on API key setup
  document.getElementById('setupApiKey').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') App.saveApiKey();
  });
});
