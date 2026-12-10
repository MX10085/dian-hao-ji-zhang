/* 界面交互与本地存储：多车辆 + 每日自动备份 */
(function () {
  'use strict';
  const $ = Util.$, $$ = Util.$$;
  const STORE_KEY = 'energy-tracker.v1';
  const BACKUP_KEY = 'energy-tracker.backups.v1';
  const APP_VERSION = 'v1.4';

  const DEFAULT_SETTINGS = {
    vehicleName: '极核 AE6+',
    companionDate: '',
    batteryCapacityWh: 1863,
    chargerEfficiency: 0.88,
    defaultPrice: 0.6,
    unit: 'kWh/100km'
  };
  const DEFAULTS = {
    vehicles: [{ id: 'v1', name: '极核 AE6+', settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), records: [] }],
    activeVehicleId: 'v1',
    autoDownload: false
  };

  const SAMPLE = [
    { date: '2026-07-20', time: '20:13', mileage: 1240, socStart: 5, socEnd: 100, energyKwh: 1.82, price: 0.6, cost: 1.09, full: true, type: '家充', note: '首次完整记录' },
    { date: '2026-07-23', time: '21:02', mileage: 1295, socStart: 12, socEnd: 100, energyKwh: 1.71, price: 0.6, cost: 1.03, full: true, type: '家充', note: '' },
    { date: '2026-07-27', time: '20:40', mileage: 1350, socStart: 15, socEnd: 100, energyKwh: 1.68, price: 0.6, cost: 1.01, full: true, type: '家充', note: '高温天' },
    { date: '2026-08-01', time: '19:55', mileage: 1408, socStart: 10, socEnd: 100, energyKwh: 1.75, price: 0.6, cost: 1.05, full: true, type: '家充', note: '' },
    { date: '2026-08-05', time: '22:30', mileage: 1460, socStart: 45, socEnd: 80, energyKwh: 0.74, price: 0.9, cost: 0.67, full: false, type: '小区充电桩', note: '补电至80%' },
    { date: '2026-08-09', time: '21:18', mileage: 1510, socStart: 8, socEnd: 100, energyKwh: 1.79, price: 0.6, cost: 1.07, full: true, type: '家充', note: '' }
  ];

  const SAMPLE_EXPENSES = [
    { date: '2026-07-28', time: '20:59', type: '保养', cost: 50, note: '链条润滑' },
    { date: '2026-08-06', time: '18:30', type: '保险', cost: 120, note: '交强险' }
  ];

  let state = load();
  let pendingImport = null;
  let toastTimer = null;
  let recordsExpanded = false;
  const COLLAPSE_LIMIT = 3;
  const zoomState = {};

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULTS));
      const data = JSON.parse(raw);
      if (Array.isArray(data.vehicles) && data.vehicles.length) {
        return {
          vehicles: data.vehicles.map(function (v) {
            const settings = Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), v.settings || {});
            if (settings.unit === 'Wh/km') settings.unit = 'kWh/100km';
            return {
              id: v.id || Util.uid(),
              name: (v.name || '').trim() || settings.vehicleName || '我的车',
              settings: settings,
              records: Array.isArray(v.records) ? v.records : []
            };
          }),
          activeVehicleId: data.activeVehicleId || data.vehicles[0].id,
          autoDownload: !!data.autoDownload
        };
      }
      /* 旧版单车辆数据迁移 */
      const settings = Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), data.settings || {});
      if (settings.unit === 'Wh/km') settings.unit = 'kWh/100km';
      return {
        vehicles: [{ id: 'v1', name: settings.vehicleName || '我的车', settings: settings, records: Array.isArray(data.records) ? data.records : [] }],
        activeVehicleId: 'v1',
        autoDownload: false
      };
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULTS));
    }
  }

  function save() {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  }

  function currentVehicle() {
    return state.vehicles.find(function (v) { return v.id === state.activeVehicleId; }) || state.vehicles[0];
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2600);
  }

  function unitLabel() {
    return currentVehicle().settings.unit === 'kWh/100km' ? '度/百公里' : 'Wh/km';
  }

  function dispEfficiency(whPerKm) {
    if (whPerKm == null) return null;
    return currentVehicle().settings.unit === 'kWh/100km' ? whPerKm / 10 : whPerKm;
  }

  function round2(v) {
    if (v === null || v === undefined || isNaN(v)) return null;
    return Math.round(v * 100) / 100;
  }

  function companionDays() {
    const s = currentVehicle().settings.companionDate;
    if (!s) return null;
    const d = Util.parseDate(s);
    if (!d) return null;
    const today = new Date();
    const diff = Util.daysBetween(d, today);
    return diff != null && diff >= 0 ? diff + 1 : null;
  }

  /* ---------- 每日自动备份 ---------- */
  function loadBackups() {
    try { return JSON.parse(localStorage.getItem(BACKUP_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveBackups(list) {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(list));
  }
  function createBackup(download) {
    const list = loadBackups();
    list.unshift({ date: Util.todayStr(), savedAt: new Date().toISOString(), data: JSON.parse(JSON.stringify(state)) });
    if (list.length > 15) list.length = 15;
    saveBackups(list);
    renderBackupList();
    if (download) {
      Util.download('energy-backup-' + Util.todayStr() + '.json', JSON.stringify(list[0].data, null, 2), 'application/json');
      toast('已自动下载今日备份');
    }
    /* 同步备份到 NAS（Node-RED /api/backup） */
    const syncInfo = findBackupSyncInfo();
    if (syncInfo.url) {
      pushBackupToNodeRed(syncInfo).then(function (ok) {
        localStorage.setItem('energy-tracker.nasbackup', JSON.stringify({ time: new Date().toISOString(), ok: ok }));
        renderNasBackupStatus();
      });
    }
  }
  function ensureDailyBackup(force) {
    if (force) { createBackup(state.autoDownload); toast('已备份'); return; }
    const list = loadBackups();
    if (list.length && list[0].date === Util.todayStr()) return;
    createBackup(state.autoDownload);
  }
  function renderBackupList() {
    const el = $('#backup-list');
    const list = loadBackups();
    if (!list.length) { el.innerHTML = '<p class="muted">还没有备份记录</p>'; return; }
    el.innerHTML = list.slice(0, 10).map(function (b, i) {
      return '<div class="rec-row backup-row" data-idx="' + i + '">' +
        '<div class="rec-main">' +
        '<div class="rec-top"><span class="rec-date">' + Util.esc(b.date) + '</span></div>' +
        '<div class="rec-sub">' + Util.esc(fmtLocalTime(b.savedAt)) + '</div></div>' +
        '<div class="rec-actions">' +
        '<button type="button" class="edit" data-act="restore" title="恢复">↩</button>' +
        '<button type="button" class="edit" data-act="export" title="导出">↓</button>' +
        '<button type="button" class="del" data-act="del" title="删除">🗑</button></div></div>';
    }).join('');
  }
  function restoreBackup(idx) {
    const list = loadBackups();
    const b = list[idx];
    if (!b) return;
    if (!confirm('恢复 ' + b.date + ' 的备份？当前数据会被覆盖。')) return;
    state = JSON.parse(JSON.stringify(b.data));
    if (!Array.isArray(state.vehicles) || !state.vehicles.length) {
      const settings = Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), state.settings || {});
      state = {
        vehicles: [{ id: 'v1', name: settings.vehicleName || '我的车', settings: settings, records: state.records || [] }],
        activeVehicleId: 'v1',
        autoDownload: false
      };
    }
    if (typeof state.autoDownload !== 'boolean') state.autoDownload = false;
    save();
    renderAll();
    toast('已恢复 ' + b.date + ' 的备份');
  }
  function deleteBackup(idx) {
    const list = loadBackups();
    list.splice(idx, 1);
    saveBackups(list);
    renderBackupList();
    toast('已删除备份');
  }
  function exportBackup(idx) {
    const list = loadBackups();
    const b = list[idx];
    if (!b) return;
    Util.download('energy-backup-' + b.date + '.json', JSON.stringify(b.data, null, 2), 'application/json');
    toast('已导出 ' + b.date + ' 的备份');
  }

  /* ---------- 记录页（概览 + 充电记录） ---------- */
  function renderDashboard() {
    const v = currentVehicle();
    const s = TrackerCalc.summary(v.records, v.settings);
    const fmtEff = function (val) {
      const d = dispEfficiency(val);
      return d == null ? '—' : Util.fmt(d, 1);
    };
    const days = companionDays();
    const hs = loadHassStatus();
    const hsFresh = hs && (Date.now() - hs.time) < 2 * 3600 * 1000;
    const curMile = hsFresh && hs.mileage != null ? hs.mileage : s.lastMileage;
    $('#stats').innerHTML =
      statCard('爱车相伴', days != null ? days : '—', '天', days != null) +
      statCard('总里程(表显)', Util.fmt(curMile, 1), 'km', true) +
      statCard('本月充电花费', Util.fmt(s.thisMonthCost, 2), '元', s.thisMonthCost > 0) +
      statCard('累计充电', Util.fmt(s.totalWallKwh, 2), 'kWh', true) +

      statCard('平均电耗', fmtEff(s.avgWallWhPerKm), unitLabel(), true) +
      statCard('每公里成本', Util.fmt(s.avgCostPerKm, 3), '元');

    renderBatteryHealth(TrackerCalc.batteryHealth(v.records, v.settings));

    const segs = TrackerCalc.computeSegments(v.records, v.settings);
    const rawLinePts = segs
      .filter(function (x) { return x.whPerKm != null && x.distanceKm != null; })
      .map(function (x) { return { x: (x.record.date || '') + ' ' + (x.record.time || ''), y: x.whPerKm }; });
    const lineMean = rawLinePts.length ? rawLinePts.reduce(function (acc, p) { return acc + p.y; }, 0) / rawLinePts.length : null;
    attachZoomSafe('#chart-wh', rawLinePts, function (slice, body) {
      TrackerCharts.lineChart(body, slice, {
        fmt: function (val) { return Util.fmt(dispEfficiency(val), 1); },
        mean: lineMean
      });
    }, 2, 183);

    renderChargeList();
  }

  function statCard(k, v, unit, hot, rawHtml) {
    return '<div class="stat' + (hot ? ' hot' : '') + '"><div class="k">' + Util.esc(k) + '</div>' +
      '<div class="v">' + (v == null ? '—' : (rawHtml ? v : Util.esc(v))) + (unit ? '<small>' + Util.esc(unit) + '</small>' : '') + '</div></div>';
  }

  function renderChargeList() {
    const list = $('#record-list');
    const v = currentVehicle();
    const charges = v.records.filter(function (r) { return r.kind !== 'expense'; });
    const sorted = TrackerCalc.sortRecords(charges).reverse(); /* 新的在前 */
    const segs = TrackerCalc.computeSegments(charges, v.settings);
    const byId = {};
    segs.forEach(function (s) { byId[s.record.id] = s; });

    $('#record-empty').style.display = charges.length ? 'none' : 'block';
    const shown = recordsExpanded ? sorted : sorted.slice(0, COLLAPSE_LIMIT);
    list.innerHTML = shown.map(function (rec) { return chargeRowHtml(rec, byId[rec.id]); }).join('');
    const btn = $('#btn-toggle-records');
    if (charges.length > COLLAPSE_LIMIT) {
      btn.classList.remove('hidden');
      btn.textContent = recordsExpanded ? '收起' : '展开全部（' + charges.length + '）';
    } else {
      btn.classList.add('hidden');
    }
  }

  function chargeRowHtml(rec, seg) {
    const eff = seg && seg.whPerKm != null ? Util.fmt(dispEfficiency(seg.whPerKm), 1) + ' ' + unitLabel() : '';
    const sub = [];
    if (rec.mileage != null) sub.push('里程 ' + Util.fmt(rec.mileage, 1) + ' km');
    if (rec.full) sub.push('充满');
    if (rec.socEnd != null) sub.push('充至 ' + rec.socEnd + '%');
    if (rec.note) sub.push(rec.note);
    const source = rec.source === 'node-red' ? '自动记录' : '手动记录';
    const sourceClass = rec.source === 'node-red' ? 'auto' : 'manual';
    const meta = [rec.type || '充电'];
    if (rec.battery && rec.battery !== '未知') meta.push(rec.battery);
    return '<div class="rec-row" data-id="' + Util.esc(rec.id) + '" tabindex="0" aria-label="点按显示编辑和删除操作">' +
      '<div class="rec-main">' +
      '<div class="rec-top"><span class="rec-date">' + Util.esc(rec.date) + (rec.time ? ' ' + Util.esc(rec.time) : '') + '</span></div>' +
      '<div class="rec-meta"><span class="source-dot ' + sourceClass + '"></span>' + Util.esc(source) + ' · ' + Util.esc(meta.join(' · ')) + '</div>' +
      (seg && seg.distanceKm != null ? '<div class="rec-trip">本次行驶 ' + Util.fmt(seg.distanceKm, 1) + ' km</div>' : '') +
      '<div class="rec-sub">' + Util.esc(sub.join(' · ')) + '</div></div>' +
      '<div class="rec-nums">' +
      '<div class="num">' + Util.fmt(rec.energyKwh, 2) + ' <small>kWh</small></div>' +
      '<div class="num dim">' + Util.fmt(rec.cost, 2) + ' 元</div>' +
      '<div class="num dim">' + Util.esc(eff || '') + '</div></div>' +
      recActions() + '</div>';
  }

  function recActions() {
    return '<div class="rec-actions" aria-hidden="true">' +
      '<button type="button" class="edit" data-act="edit" title="编辑">编辑</button>' +
      '<button type="button" class="del" data-act="del" title="删除">删除</button></div>';
  }

  /* ---------- 费用页 ---------- */
  function renderExpenses() {
    const v = currentVehicle();
    const exps = v.records.filter(function (r) { return r.kind === 'expense'; });
    const sorted = TrackerCalc.sortRecords(exps);
    $('#expense-count').textContent = '共 ' + exps.length + ' 条';
    $('#expense-empty').style.display = exps.length ? 'none' : 'block';
    $('#expense-list').innerHTML = sorted.map(expenseRowHtml).join('');
    renderExpenseStats();
  }

  function expenseRowHtml(rec) {
    return '<div class="rec-row" data-id="' + Util.esc(rec.id) + '">' +
      '<div class="rec-main">' +
      '<div class="rec-top"><span class="rec-date">' + Util.esc(rec.date) + (rec.time ? ' ' + Util.esc(rec.time) : '') + '</span>' +
      '<span class="badge exp">' + Util.esc(rec.type || '费用') + '</span></div>' +
      '<div class="rec-sub">' + Util.esc(rec.note || '') + '</div></div>' +
      '<div class="rec-nums"><div class="num">' + Util.fmt(rec.cost, 2) + ' <small>元</small></div></div>' +
      recActions() + '</div>';
  }

  function renderExpenseStats() {
    const es = TrackerCalc.expenseStats(currentVehicle().records);
    const cmap = TrackerCharts.colorMap(['充电费'].concat(es.categories.map(function (c) { return c.type; })));
    let rows = '<table><thead><tr><th>项目</th><th class="num">笔数</th><th class="num">金额（元）</th></tr></thead><tbody>';
    rows += '<tr><td><span class="cat-dot" style="background:' + cmap['充电费'] + '"></span>充电费</td><td class="num">' + es.chargeCount + '</td><td class="num">' + Util.fmt(es.chargeTotal, 2) + '</td></tr>';
    es.categories.forEach(function (c) {
      rows += '<tr><td><span class="cat-dot" style="background:' + cmap[c.type] + '"></span>' + Util.esc(c.type) + '</td><td class="num">' + c.count + '</td><td class="num">' + Util.fmt(c.total, 2) + '</td></tr>';
    });
    rows += '<tr class="total"><td>合计</td><td class="num"></td><td class="num">' + Util.fmt(es.totalSpend, 2) + '</td></tr>';
    rows += '</tbody></table>';
    $('#expense-cat-table').innerHTML = rows;

    const monthItems = es.monthTotals.map(function (m) {
      return { label: String(parseInt(m.month.slice(5), 10)) + '月', value: m.total };
    });
    const monthMean = monthItems.length ? monthItems.reduce(function (acc, m) { return acc + m.value; }, 0) / monthItems.length : null;
    attachZoomSafe('#chart-monthly', monthItems, function (slice, body) {
      TrackerCharts.barChart(body, slice, {
        fmt: function (val) { return Util.fmt(val, 2); },
        mean: monthMean
      });
    }, 2, 183);

    TrackerCharts.donutChart($('#chart-breakdown'), es.breakdown, { fmt: function (val) { return Util.fmt(val, 2); } });

    const budgetEl = $('#budget-info');
    if (budgetEl) {
      const bv = currentVehicle();
      const budget = Number(bv.settings.monthlyBudget) || 0;
      const nowD = new Date();
      const thisKey = nowD.getFullYear() + '-' + String(nowD.getMonth() + 1).padStart(2, '0');
      const monthRec = es.monthTotals.find(function (m) { return m.month === thisKey; });
      const spend = monthRec ? monthRec.total : 0;
      if (budget > 0) {
        const pct = spend / budget * 100;
        budgetEl.className = pct > 100 ? 'budget-info over' : 'budget-info';
        budgetEl.innerHTML = '本月支出 <b>' + Util.fmt(spend, 2) + '</b> 元 / 预算 ' + Util.fmt(budget, 2) + ' 元（' + Util.fmt(pct, 0) + '%）' +
          (pct > 100 ? '，<span>已超支 ' + Util.fmt(spend - budget, 2) + ' 元</span>' : '，剩余 ' + Util.fmt(budget - spend, 2) + ' 元');
      } else {
        budgetEl.textContent = '';
      }
    }
  }

  /* ---------- 电池健康 ---------- */
  function renderBatteryHealth(bh) {
    const el = $('#battery-health');
    if (!bh.hasData) {
      el.className = 'stats health-stats';
      el.innerHTML = '<p class="muted">暂无足够数据：需要有「充电前后电量 %」和有效充电量的记录才能估算（电量差小于 20% 的充电会被跳过）。</p>';
      const batteryEl = $('#battery-breakdown');
      if (batteryEl) batteryEl.innerHTML = '';
      TrackerCharts.lineChart($('#chart-health'), [], {});
      return;
    }
    const batteryEl = $('#battery-breakdown');
    const batteryNames = [];
    currentVehicle().records.forEach(function (r) {
      if (r.kind !== 'expense' && /^电池 [A-Z]$/.test(r.battery || '') && batteryNames.indexOf(r.battery) < 0) {
        batteryNames.push(r.battery);
      }
    });
    batteryNames.sort();
    const batteryRows = batteryNames.map(function (name) {
      const rows = currentVehicle().records.filter(function (r) { return r.kind !== 'expense' && r.battery === name; });
      const stat = TrackerCalc.batteryHealth(rows, currentVehicle().settings);
      return { name: name, count: rows.length, stat: stat };
    }).filter(function (x) { return x.count > 0; });
    if (batteryRows.length) {
      el.className = 'battery-card-grid';
      el.innerHTML = batteryRows.map(function (x) {
        const soh = x.stat.soh != null ? Util.fmt(x.stat.soh, 1) + '%' : '—';
        const capacity = x.stat.latestWh != null ? Util.fmt(x.stat.latestWh, 0) + ' Wh' : '数据不足';
        return '<div class="battery-card"><div class="battery-name">' + Util.esc(x.name) + '</div>' +
          '<div class="battery-soh">' + soh + '</div><div class="battery-meta">' + capacity + ' · ' + x.count + ' 次记录</div></div>';
      }).join('');
      if (batteryEl) batteryEl.innerHTML = '<div class="battery-overall">总体估算 ' + Util.fmt(bh.latestWh, 0) + ' Wh · SOH ' + Util.fmt(bh.soh, 1) + '%</div>';
    } else {
      el.className = 'stats health-stats';
      el.innerHTML =
        statCard('当前估算容量', Util.fmt(bh.latestWh, 0) + ' / <span class="nominal">' + Util.fmt(bh.nominalWh, 0) + '</span>', 'Wh', true, true) +
        statCard('健康度 SOH', Util.fmt(bh.soh, 1), '%', bh.soh < 80) +
        statCard('年均衰减', bh.lossPerYearWh != null ? (bh.lossPerYearWh > 0 ? '+' : '') + Util.fmt(bh.lossPerYearWh, 1) : '—', 'Wh/年');
      if (batteryEl) batteryEl.innerHTML = '';
    }
    const estPts = bh.estimates.map(function (e) { return { x: e.date, y: e.estWh }; });
    const estMean = estPts.length ? estPts.reduce(function (acc, p) { return acc + p.y; }, 0) / estPts.length : null;
    attachZoomSafe('#chart-health', estPts, function (slice, body) {
      TrackerCharts.lineChart(body, slice, {
        fmt: function (val) { return Util.fmt(val, 0); },
        mean: estMean,
        colorMode: 'low-bad',
        warnText: '低于平时',
        goodText: '高于平时'
      });
    }, 2, 183);
  }

  /* ---------- 记一笔（充电） ---------- */
  function openRecordForm(rec) {
    const v = currentVehicle();
    $('#dialog-title').textContent = rec ? '编辑记录' : '记一笔';
    $('#f-id').value = rec ? rec.id : '';
    $('#f-date').value = rec ? (rec.date || Util.todayStr()) : Util.todayStr();
    $('#f-time').value = rec ? (rec.time || '') : Util.nowTimeStr();
    $('#f-mileage').value = rec && rec.mileage != null ? rec.mileage : '';
    $('#f-socStart').value = rec && rec.socStart != null ? rec.socStart : '';
    $('#f-socEnd').value = rec && rec.socEnd != null ? rec.socEnd : (rec ? '' : 100);
    $('#f-energy').value = rec && rec.energyKwh != null ? rec.energyKwh : '';
    $('#f-price').value = rec && rec.price != null ? rec.price : (rec ? '' : v.settings.defaultPrice);
    $('#f-cost').value = rec && rec.cost != null ? rec.cost : '';
    $('#f-full').checked = rec ? !!rec.full : true;
    const sel = $('#f-type');
    if (rec && rec.type) {
      if (!Array.prototype.some.call(sel.options, function (o) { return o.value === rec.type; })) {
        const opt = document.createElement('option');
        opt.value = rec.type;
        opt.textContent = rec.type;
        sel.appendChild(opt);
      }
      sel.value = rec.type;
    } else {
      sel.value = '家充';
    }
    $('#f-battery').value = rec && rec.battery ? rec.battery : '未知';
    $('#f-note').value = rec ? (rec.note || '') : '';
    $('#btn-del').classList.toggle('hidden', !rec);
    document.getElementById('record-dialog').showModal();
  }

  function autoFill(trigger) {
    const s = currentVehicle().settings;
    let energy = Util.toNum($('#f-energy').value);
    let price = Util.toNum($('#f-price').value);
    let cost = Util.toNum($('#f-cost').value);
    /* 反推：费用+单价 → 充电量（充电量为空时） */
    if (energy == null && cost != null && price != null && price > 0) {
      energy = round2(cost / price);
      $('#f-energy').value = energy;
    }
    /* 反推：费用+充电量 → 单价（单价为空时） */
    if (price == null && cost != null && energy != null && energy > 0) {
      price = round2(cost / energy);
      $('#f-price').value = price;
    }
    /* 充电量+单价 → 费用：不在编辑费用字段时就实时跟随 */
    if (trigger !== 'cost' && energy != null && price != null) {
      cost = round2(energy * price);
      $('#f-cost').value = cost;
    }
    /* 无充电量时按电量差估算 */
    if (energy == null) {
      const s0 = Util.toNum($('#f-socStart').value);
      const e0 = Util.toNum($('#f-socEnd').value);
      if (s0 != null && e0 != null && e0 > s0) {
        energy = round2(s.batteryCapacityWh / 1000 * (e0 - s0) / 100 / s.chargerEfficiency);
        $('#f-energy').value = energy;
        if (price == null) { price = s.defaultPrice; $('#f-price').value = price; }
        if (trigger !== 'cost') $('#f-cost').value = round2(energy * price);
      }
    }
  }

  function collectRecord() {
    const s = currentVehicle().settings;
    const energy = Util.toNum($('#f-energy').value);
    const price = Util.toNum($('#f-price').value);
    const cost = Util.toNum($('#f-cost').value);
    const rec = {
      id: $('#f-id').value || Util.uid(),
      date: $('#f-date').value || Util.todayStr(),
      time: $('#f-time').value || '',
      mileage: Util.toNum($('#f-mileage').value),
      socStart: Util.toNum($('#f-socStart').value),
      socEnd: Util.toNum($('#f-socEnd').value),
      energyKwh: energy,
      price: price,
      cost: cost,
      full: $('#f-full').checked,
      type: $('#f-type').value,
      battery: $('#f-battery').value || '未知',
      note: $('#f-note').value.trim()
    };
    if (rec.energyKwh == null && rec.cost != null && rec.price != null && rec.price > 0) {
      rec.energyKwh = round2(rec.cost / rec.price);
    }
    if (rec.cost == null && rec.energyKwh != null && rec.price != null) {
      rec.cost = round2(rec.energyKwh * rec.price);
    }
    if (rec.price == null && rec.energyKwh != null && rec.energyKwh > 0 && rec.cost != null) {
      rec.price = round2(rec.cost / rec.energyKwh);
    }
    if (rec.energyKwh == null && rec.socStart != null && rec.socEnd != null && rec.socEnd > rec.socStart) {
      rec.energyKwh = round2(s.batteryCapacityWh / 1000 * (rec.socEnd - rec.socStart) / 100 / s.chargerEfficiency);
      if (rec.price == null) rec.price = s.defaultPrice;
      if (rec.cost == null) rec.cost = round2(rec.energyKwh * rec.price);
    }
    if (rec.price == null) rec.price = s.defaultPrice;
    return rec;
  }

  function saveRecord(ev) {
    ev.preventDefault();
    const rec = collectRecord();
    if (rec.mileage == null || rec.mileage < 0) { toast('请填写总里程'); return; }
    const v = currentVehicle();
    const idx = v.records.findIndex(function (r) { return r.id === rec.id; });
    if (idx >= 0) v.records[idx] = rec; else v.records.push(rec);
    save();
    renderAll();
    document.getElementById('record-dialog').close();
    toast(idx >= 0 ? '已保存' : '已记一笔');
  }

  /* ---------- 记费用 ---------- */
  function openExpenseForm(rec, presetType) {
    $('#expense-dialog-title').textContent = rec ? '编辑费用' : '记费用';
    $('#e-id').value = rec ? rec.id : '';
    $('#e-date').value = rec ? (rec.date || Util.todayStr()) : Util.todayStr();
    $('#e-time').value = rec ? (rec.time || '') : Util.nowTimeStr();
    $('#e-type').value = rec ? (rec.type || '其他') : (presetType || '保养');
    $('#e-cost').value = rec && rec.cost != null ? rec.cost : '';
    $('#e-note').value = rec ? (rec.note || '') : '';
    $('#btn-del-expense').classList.toggle('hidden', !rec);
    document.getElementById('expense-dialog').showModal();
  }

  function saveExpense(ev) {
    ev.preventDefault();
    const cost = Util.toNum($('#e-cost').value);
    if (cost == null || cost < 0) { toast('请填写金额'); return; }
    const rec = {
      id: $('#e-id').value || Util.uid(),
      date: $('#e-date').value || Util.todayStr(),
      time: $('#e-time').value || '',
      type: $('#e-type').value.trim() || '其他',
      cost: cost,
      note: $('#e-note').value.trim(),
      kind: 'expense'
    };
    const v = currentVehicle();
    const idx = v.records.findIndex(function (r) { return r.id === rec.id; });
    if (idx >= 0) v.records[idx] = rec; else v.records.push(rec);
    save();
    renderAll();
    document.getElementById('expense-dialog').close();
    toast(idx >= 0 ? '已保存' : '已记费用');
  }

  function deleteRecord(id) {
    if (!confirm('删除这条记录？')) return;
    const v = currentVehicle();
    v.records = v.records.filter(function (r) { return r.id !== id; });
    save();
    renderAll();
    toast('已删除');
  }

  /* ---------- 导入 ---------- */
  async function handleFiles(files) {
    const results = [];
    for (const f of Array.from(files || [])) {
      try {
        const text = await Util.readFileAsText(f);
        results.push(TrackerImporter.importText(text, { sourceName: f.name }));
      } catch (e) {
        results.push({ error: String(e && e.message ? e.message : e) });
      }
    }
    pendingImport = { records: [], expenses: [], vehicles: [], warnings: [], settings: null, savedAt: '' };
    results.forEach(function (r) {
      if (r.error) { pendingImport.warnings.push(r.error); return; }
      (r.records || []).forEach(function (x) { pendingImport.records.push(x); });
      (r.expenses || []).forEach(function (x) { pendingImport.expenses.push(x); });
      (r.vehicles || []).forEach(function (x) { pendingImport.vehicles.push(x); });
      (r.warnings || []).forEach(function (w) { pendingImport.warnings.push(w); });
      if (r.settings) pendingImport.settings = r.settings;
      if (r.savedAt) pendingImport.savedAt = r.savedAt;
    });
    renderImportResult();
    document.getElementById('import-dialog').showModal();
  }

  function renderImportResult() {
    const el = $('#import-result');
    const p = pendingImport;
    const lines = [];
    if (p.vehicles.length) {
      const total = p.vehicles.reduce(function (s, v) { return s + v.records.length; }, 0);
      lines.push('<p>解析成功：包含 ' + p.vehicles.length + ' 辆车、' + total + ' 条记录。</p>');
    } else if (p.records.length || p.expenses.length) {
      lines.push('<p>解析成功：' + p.records.length + ' 条充电/能耗记录' + (p.expenses.length ? '，' + p.expenses.length + ' 条费用记录' : '') + '</p>');
      if (p.settings) lines.push('<p>备份内包含车辆设置，将一并恢复。</p>');
    } else {
      lines.push('<p>没有解析出任何记录。</p>');
    }
    if (p.warnings.length) {
      lines.push('<p class="warn">注意：</p><ul>' + p.warnings.map(function (w) { return '<li>' + Util.esc(w) + '</li>'; }).join('') + '</ul>');
    }
    el.innerHTML = lines.join('');
    $('#btn-import-confirm').classList.toggle('hidden', !(p.records.length || p.expenses.length || p.vehicles.length));
  }

  function confirmImport() {
    if (!pendingImport) return;
    const p = pendingImport;
    if (p.vehicles && p.vehicles.length) {
      let added = 0, skipped = 0;
      p.vehicles.forEach(function (nv) {
        const vid = nv.id || Util.uid();
        const recs = (nv.records || []).map(function (r) { if (!r.id) r.id = Util.uid(); return r; });
        const ex = state.vehicles.find(function (v) { return v.id === vid && nv.id; });
        if (ex) {
          const before = ex.records.length;
          const fresh = recs.filter(function (r) { return !ex.records.some(function (x) { return x.id === r.id; }); });
          ex.records = ex.records.concat(fresh);
          if (nv.settings) ex.settings = Object.assign({}, ex.settings, nv.settings);
          skipped += recs.length - fresh.length;
          added += fresh.length;
        } else {
          state.vehicles.push({
            id: vid,
            name: nv.name || '导入的车',
            settings: Object.assign({}, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), nv.settings || {}),
            records: recs
          });
          added += recs.length;
          if (!state.activeVehicleId) state.activeVehicleId = vid;
        }
      });
      save();
      renderAll();
      pendingImport = null;
      document.getElementById('import-dialog').close();
      toast('导入完成：' + added + ' 条记录' + (skipped ? '，跳过 ' + skipped + ' 条重复' : ''));
      return;
    }
    let skipped = 0;
    const dedupe = function (list) {
      const v = currentVehicle();
      return list.filter(function (r) {
        if (r.id && v.records.some(function (x) { return x.id === r.id; })) {
          skipped++;
          return false;
        }
        if (!r.id) r.id = Util.uid();
        return true;
      });
    };
    const v = currentVehicle();
    v.records = v.records.concat(dedupe(p.records), dedupe(p.expenses));
    if (p.settings) v.settings = Object.assign({}, v.settings, p.settings);
    save();
    renderAll();
    pendingImport = null;
    document.getElementById('import-dialog').close();
    toast(skipped ? '导入完成，跳过 ' + skipped + ' 条重复记录' : '导入完成');
  }

  /* ---------- 设置 ---------- */
  function renderSettings() {
    const f = $('#settings-form');
    const s = currentVehicle().settings;
    f.vehicleName.value = s.vehicleName;
    f.companionDate.value = s.companionDate || '';
    f.batteryCapacityWh.value = s.batteryCapacityWh;
    f.chargerEfficiency.value = s.chargerEfficiency;
    f.defaultPrice.value = s.defaultPrice;
    f.unit.value = s.unit;
    f.monthlyBudget.value = s.monthlyBudget || '';
    const dl = $('#auto-download');
    if (dl) dl.checked = !!state.autoDownload;
    const ver = $('#app-version');
    if (ver) ver.textContent = APP_VERSION;
    renderVehiclePanel();
  }

  function saveSettings(ev) {
    ev.preventDefault();
    const f = $('#settings-form');
    const s = currentVehicle().settings;
    s.vehicleName = f.vehicleName.value.trim() || '我的车';
    s.companionDate = f.companionDate.value || '';
    s.batteryCapacityWh = Util.toNum(f.batteryCapacityWh.value) || 1863;
    s.chargerEfficiency = Util.toNum(f.chargerEfficiency.value) || 0.88;
    s.defaultPrice = Util.toNum(f.defaultPrice.value) || 0;
    s.unit = f.unit.value;
    s.monthlyBudget = Util.toNum(f.monthlyBudget.value) || 0;
    save();
    renderAll();
    toast('设置已保存');
  }

  function renderVehiclePanel() {
    const sel = $('#vehicle-select');
    if (!sel) return;
    sel.innerHTML = state.vehicles.map(function (v) {
      return '<option value="' + Util.esc(v.id) + '"' + (v.id === state.activeVehicleId ? ' selected' : '') + '>' + Util.esc(v.name) + '</option>';
    }).join('');
    const delBtn = $('#btn-vehicle-del');
    if (delBtn) delBtn.disabled = state.vehicles.length <= 1;
  }

  /* ---------- 渲染 ---------- */
  function renderAll() {
    renderVehicle();
    renderDashboard();
    renderExpenses();
    renderSettings();
    renderBackupList();
    renderSyncPanel();
    renderNasBackupStatus();
  }

  function renderVehicle() {
    $('#vehicle-title').textContent = '电耗记账';
    $('#vehicle-sub').textContent = currentVehicle().settings.vehicleName + ' · 本地离线';
    document.title = '电耗记账 · ' + currentVehicle().settings.vehicleName;
  }

  /* ---------- 缩放辅助 ---------- */
  function attachZoomSafe(id, data, renderFn, minPoints, defaultWindowDays) {
    try {
      TrackerCharts.attachZoom($(id), data, function (slice, body) {
        renderFn(slice, body);
      }, {
        minPoints: minPoints || 2,
        win: zoomState[id],
        defaultWindowDays: defaultWindowDays,
        onWin: function (w) { zoomState[id] = { start: w.start, end: w.end }; }
      });
    } catch (err) {
      renderFn(data, $(id));
    }
  }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    /* 本应用自带图表缩放，禁用浏览器页面级缩放 */
    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    document.addEventListener('gesturechange', function (e) { e.preventDefault(); });

    /* 标签页 */
    $('#tabbar').addEventListener('click', function (ev) {
      const btn = ev.target.closest('button[data-tab]');
      if (!btn) return;
      $$('#tabbar button').forEach(function (b) { b.classList.toggle('active', b === btn); });
      $$('.tab').forEach(function (t) { t.classList.toggle('active', t.id === 'tab-' + btn.dataset.tab); });
      window.scrollTo(0, 0);
    });

    /* 记一笔（充电） */
    $('#btn-add-quick').addEventListener('click', function () { openRecordForm(null); });
    $('#btn-toggle-records').addEventListener('click', function () {
      recordsExpanded = !recordsExpanded;
      renderChargeList();
    });
    $('#record-form').addEventListener('submit', saveRecord);
    $('#btn-del').addEventListener('click', function () {
      const id = $('#f-id').value;
      document.getElementById('record-dialog').close();
      deleteRecord(id);
    });
    $$('#record-dialog [data-close]').forEach(function (b) {
      b.addEventListener('click', function () { document.getElementById('record-dialog').close(); });
    });
    ['f-energy', 'f-price', 'f-cost'].forEach(function (id) {
      $('#' + id).addEventListener('input', function () { autoFill(id.slice(2)); });
      $('#' + id).addEventListener('change', function () { autoFill(id.slice(2)); });
    });
    ['f-socStart', 'f-socEnd'].forEach(function (id) {
      $('#' + id).addEventListener('change', function () { autoFill('soc'); });
    });
    $('#f-full').addEventListener('change', function () {
      if (this.checked) $('#f-socEnd').value = 100;
    });
    const toggleRowActions = function (row) {
      if (!row) return;
      const open = !row.classList.contains('actions-open');
      row.parentElement.querySelectorAll('.rec-row.actions-open').forEach(function (r) {
        r.classList.remove('actions-open');
        const a = r.querySelector('.rec-actions');
        if (a) a.setAttribute('aria-hidden', 'true');
      });
      row.classList.toggle('actions-open', open);
      const actions = row.querySelector('.rec-actions');
      if (actions) actions.setAttribute('aria-hidden', open ? 'false' : 'true');
    };
    const handleRowKey = function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      if (ev.target.closest('button')) return;
      ev.preventDefault();
      toggleRowActions(ev.target.closest('.rec-row'));
    };
    $('#record-list').addEventListener('keydown', handleRowKey);
    $('#record-list').addEventListener('click', function (ev) {
      const btn = ev.target.closest('button[data-act]');
      const row = ev.target.closest('.rec-row');
      if (!btn) { toggleRowActions(row); return; }
      const id = row && row.dataset.id;
      if (!id) return;
      if (btn.dataset.act === 'edit') {
        const rec = currentVehicle().records.find(function (r) { return r.id === id; });
        if (rec) openRecordForm(rec);
      } else if (btn.dataset.act === 'del') {
        deleteRecord(id);
      }
    });

    /* 记费用 */
    $('#btn-add-expense').addEventListener('click', function () { openExpenseForm(null); });
    $('#btn-month-report').addEventListener('click', exportMonthReport);
    $('#expense-quick').addEventListener('click', function (ev) {
      const b = ev.target.closest('button[data-type]');
      if (!b) return;
      openExpenseForm(null, b.dataset.type);
    });
    $('#expense-form').addEventListener('submit', saveExpense);
    $('#btn-del-expense').addEventListener('click', function () {
      const id = $('#e-id').value;
      document.getElementById('expense-dialog').close();
      deleteRecord(id);
    });
    $$('#expense-dialog [data-close]').forEach(function (b) {
      b.addEventListener('click', function () { document.getElementById('expense-dialog').close(); });
    });
    $('#expense-list').addEventListener('keydown', handleRowKey);
    $('#expense-list').addEventListener('click', function (ev) {
      const btn = ev.target.closest('button[data-act]');
      const row = ev.target.closest('.rec-row');
      if (!btn) { toggleRowActions(row); return; }
      const id = row && row.dataset.id;
      if (!id) return;
      if (btn.dataset.act === 'edit') {
        const rec = currentVehicle().records.find(function (r) { return r.id === id; });
        if (rec) openExpenseForm(rec);
      } else if (btn.dataset.act === 'del') {
        deleteRecord(id);
      }
    });

    /* 导入 */
    $('#btn-import').addEventListener('click', function () { $('#file-input').click(); });
    $('#btn-pick').addEventListener('click', function () { $('#file-input').click(); });
    $('#file-input').addEventListener('change', function (ev) {
      handleFiles(ev.target.files);
      ev.target.value = '';
    });
    const dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach(function (t) {
      dz.addEventListener(t, function (ev) { ev.preventDefault(); dz.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (t) {
      dz.addEventListener(t, function (ev) { ev.preventDefault(); dz.classList.remove('over'); });
    });
    dz.addEventListener('drop', function (ev) { handleFiles(ev.dataTransfer.files); });
    $('#btn-import-confirm').addEventListener('click', confirmImport);
    $$('#import-dialog [data-close]').forEach(function (b) {
      b.addEventListener('click', function () { document.getElementById('import-dialog').close(); });
    });

    /* 导出 */
    $('#btn-export').addEventListener('click', function () {
      Util.download('energy-backup-' + Util.todayStr() + '.json', TrackerImporter.toOwnJSON(state.vehicles, state.activeVehicleId), 'application/json');
      toast('备份已下载');
    });
    $('#btn-export-csv').addEventListener('click', function () {
      Util.download('energy-records-' + Util.todayStr() + '.csv', TrackerImporter.toOwnCSV(currentVehicle().records), 'text/csv;charset=utf-8');
      toast('CSV 已导出');
    });

    /* 设置 */
    $('#settings-form').addEventListener('submit', saveSettings);
    $('#btn-sample').addEventListener('click', function () {
      const v = currentVehicle();
      if (v.records.length) {
        if (!confirm('已有记录，示例数据将追加到当前车辆列表里，继续？')) return;
      }
      SAMPLE.forEach(function (s) {
        v.records.push(Object.assign({ id: Util.uid() }, s));
      });
      SAMPLE_EXPENSES.forEach(function (s) {
        v.records.push(Object.assign({ id: Util.uid(), kind: 'expense' }, s));
      });
      save();
      renderAll();
      toast('已加载 ' + (SAMPLE.length + SAMPLE_EXPENSES.length) + ' 条示例数据');
    });

    /* 车辆管理 */
    $('#vehicle-select').addEventListener('change', function () {
      const id = this.value;
      if (state.vehicles.some(function (v) { return v.id === id; })) {
        state.activeVehicleId = id;
        save();
        renderAll();
        toast('已切换车辆');
      }
    });
    $('#btn-vehicle-add').addEventListener('click', function () {
      const name = prompt('车辆名称', '新车');
      if (!name || !name.trim()) return;
      const v = { id: Util.uid(), name: name.trim(), settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), records: [] };
      state.vehicles.push(v);
      state.activeVehicleId = v.id;
      save();
      renderAll();
      toast('已添加车辆：' + v.name);
    });
    $('#btn-vehicle-rename').addEventListener('click', function () {
      const v = currentVehicle();
      const name = prompt('新的车辆名称', v.name);
      if (!name || !name.trim()) return;
      v.name = name.trim();
      v.settings.vehicleName = v.name;
      save();
      renderAll();
      toast('已重命名');
    });
    $('#btn-vehicle-del').addEventListener('click', function () {
      if (state.vehicles.length <= 1) { toast('至少保留一辆车'); return; }
      const v = currentVehicle();
      if (!confirm('删除车辆「' + v.name + '」及其全部记录？此操作不可恢复。')) return;
      state.vehicles = state.vehicles.filter(function (x) { return x.id !== v.id; });
      state.activeVehicleId = state.vehicles[0].id;
      save();
      renderAll();
      toast('已删除车辆');
    });

    /* 每日自动备份 */
    $('#btn-backup-now').addEventListener('click', function () { ensureDailyBackup(true); });
    $('#auto-download').addEventListener('change', function () {
      state.autoDownload = this.checked;
      save();
      if (this.checked) ensureDailyBackup(true);
    });
    $('#backup-list').addEventListener('click', function (ev) {
      const btn = ev.target.closest('button[data-act]');
      if (!btn) return;
      const row = ev.target.closest('.backup-row');
      const idx = row ? Number(row.dataset.idx) : -1;
      if (idx < 0) return;
      if (btn.dataset.act === 'restore') restoreBackup(idx);
      else if (btn.dataset.act === 'export') exportBackup(idx);
      else if (btn.dataset.act === 'del') deleteBackup(idx);
    });
  }

  /* ---------- Node-RED 自动记录同步 ---------- */
  const LEGACY_SYNC_KEY = 'energy-tracker.nodered';
  const SYNC_KEY = 'energy-tracker.nodered.v2';

  function fmtLocalTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).replace('T', ' ').slice(0, 16);
    const pad = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function splitEndpointToken(raw, explicitToken) {
    if (!raw) return { url: '', token: explicitToken || '' };
    try {
      const u = new URL(raw);
      const queryToken = u.searchParams.get('token') || '';
      u.searchParams.delete('token');
      return { url: u.toString(), token: explicitToken || queryToken };
    } catch (e) { return { url: raw, token: explicitToken || '' }; }
  }
  function loadSyncStore() {
    let store = {};
    try { store = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}') || {}; } catch (e) {}
    if (!store.byVehicle) store.byVehicle = {};
    if (!store.migrated) {
      try {
        const old = JSON.parse(localStorage.getItem(LEGACY_SYNC_KEY) || '{}');
        if (old && old.url && !store.byVehicle[state.activeVehicleId]) {
          const migrated = splitEndpointToken(old.url, old.token || '');
          store.byVehicle[state.activeVehicleId] = { url: migrated.url, token: migrated.token, lastSuccess: old.lastSync || '', lastCount: old.lastCount || 0 };
        }
      } catch (e) {}
      store.migrated = true;
      localStorage.setItem(SYNC_KEY, JSON.stringify(store));
      localStorage.removeItem(LEGACY_SYNC_KEY);
    }
    return store;
  }
  function saveSyncStore(store) { localStorage.setItem(SYNC_KEY, JSON.stringify(store)); }
  function loadSyncInfo(vehicleId) {
    const store = loadSyncStore();
    return Object.assign({}, store.byVehicle[vehicleId || state.activeVehicleId] || {});
  }
  function saveSyncInfo(patch, vehicleId) {
    const id = vehicleId || state.activeVehicleId;
    const store = loadSyncStore();
    const next = Object.assign({}, store.byVehicle[id] || {}, patch || {});
    const clean = splitEndpointToken(next.url || '', next.token || '');
    next.url = clean.url; next.token = clean.token;
    store.byVehicle[id] = next;
    saveSyncStore(store);
    return next;
  }
  function currentSyncInput() {
    const clean = splitEndpointToken(($('#sync-url').value || '').trim(), ($('#sync-token').value || '').trim());
    return { url: clean.url, token: clean.token };
  }
  function saveCurrentSyncInput() { return saveSyncInfo(currentSyncInput()); }
  function findBackupSyncInfo() {
    const current = loadSyncInfo();
    if (current.url) return current;
    const store = loadSyncStore();
    const ids = Object.keys(store.byVehicle);
    for (let i = 0; i < ids.length; i++) {
      const info = store.byVehicle[ids[i]];
      if (info && info.url) return info;
    }
    return {};
  }
  function buildApiUrl(raw, pathname, params) {
    let u;
    try { u = new URL(raw); } catch (e) { throw new Error('接口地址格式不正确'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('接口地址必须使用 HTTP 或 HTTPS');
    if (location.protocol === 'https:' && u.protocol === 'http:') throw new Error('当前应用通过 HTTPS 打开，浏览器禁止访问 HTTP 接口；请改用 HTTPS 反向代理地址');
    u.searchParams.delete('token');
    if (pathname) u.pathname = pathname;
    Object.keys(params || {}).forEach(function (k) { u.searchParams.set(k, params[k]); });
    return u.toString();
  }
  function apiFetch(info, pathname, options, params) {
    options = Object.assign({ cache: 'no-store' }, options || {});
    const headers = Object.assign({}, options.headers || {});
    if (info.token) headers.Authorization = 'Bearer ' + info.token;
    options.headers = headers;
    return fetch(buildApiUrl(info.url, pathname, params), options);
  }
  function syncHttpError(res) {
    if (res.status === 403) return new Error('认证失败（HTTP 403），请检查访问令牌');
    return new Error('HTTP ' + res.status);
  }
  function syncFailure(prefix, e) {
    let message = e && e.message ? e.message : String(e);
    if (e instanceof TypeError && /fetch|network|load/i.test(message)) message = '网络请求失败，请检查 HTTPS 反向代理、CORS 和网络连接';
    return prefix + '：' + message;
  }
  function renderSyncPanel() {
    const urlEl = $('#sync-url'), tokenEl = $('#sync-token'), statusEl = $('#sync-status');
    if (!urlEl || !tokenEl || !statusEl) return;
    const info = loadSyncInfo();
    urlEl.value = info.url || ''; tokenEl.value = info.token || '';
    statusEl.className = 'muted sync-status';
    if (location.protocol === 'https:' && /^http:\/\//i.test(urlEl.value)) {
      statusEl.textContent = '当前保存的是 HTTP 接口地址，请改用 HTTPS 反向代理地址。'; statusEl.classList.add('error');
    } else if (info.lastError && (!info.lastSuccess || info.lastAttempt > info.lastSuccess)) {
      statusEl.textContent = '最近检查失败：' + info.lastError; statusEl.classList.add('error');
    } else if (info.lastSuccess) {
      statusEl.textContent = '连接正常 · 最近同步 ' + fmtLocalTime(info.lastSuccess) + ' · 服务器 ' + (info.lastCount || 0) + ' 条'; statusEl.classList.add('ok');
    } else statusEl.textContent = '';
  }
  function normalizeNodeRedRecord(r) {
    return { id:r.id||Util.uid(), date:r.date||'', time:r.time||'', mileage:r.mileage!=null?Number(r.mileage):null, socStart:r.socStart!=null?Number(r.socStart):null, socEnd:r.socEnd!=null?Number(r.socEnd):null, energyKwh:r.energyKwh!=null?Number(r.energyKwh):null, cost:r.cost!=null?Number(r.cost):null, price:r.price!=null?Number(r.price):null, full:!!r.full, type:r.type||'家充', note:r.note||'', battery:r.battery||'未知', source:'node-red' };
  }
  function hassStatusKey(vehicleId) { return 'energy-tracker.hastatus.' + (vehicleId || state.activeVehicleId); }
  function loadHassStatus() {
    try {
      const key=hassStatusKey(); let value=localStorage.getItem(key);
      if (!value) { value=localStorage.getItem('energy-tracker.hastatus'); if(value){localStorage.setItem(key,value);localStorage.removeItem('energy-tracker.hastatus');} }
      return JSON.parse(value||'null');
    } catch(e){ return null; }
  }
  function saveHassStatus(st, vehicleId) {
    if (!st || st.soc == null) return;
    localStorage.setItem(hassStatusKey(vehicleId), JSON.stringify({soc:Number(st.soc),mileage:st.mileage!=null?Number(st.mileage):null,range:st.range!=null?Number(st.range):null,time:Date.now()}));
  }
  async function refreshHassStatus(info, vehicleId) {
    try { const res=await apiFetch(info,'/api/status'); if(res.ok) saveHassStatus(await res.json(),vehicleId); } catch(e){}
  }
  function mergeNodeRedRecords(arr, vehicleId) {
    const v=state.vehicles.find(function(x){return x.id===vehicleId;})||currentVehicle();
    const index={}; v.records.forEach(function(r,i){if(r.id)index[r.id]=i;});
    let added=0,updated=0,unchanged=0,conflicts=0;
    arr.forEach(function(raw){
      if(!raw||typeof raw!=='object')return;
      const server=normalizeNodeRedRecord(raw),pos=index[server.id];
      if(pos===undefined){index[server.id]=v.records.length;v.records.push(server);added++;return;}
      const local=v.records[pos];
      if(local.source==='node-red'){if(JSON.stringify(local)!==JSON.stringify(server)){v.records[pos]=server;updated++;}else unchanged++;}else conflicts++;
    });
    return {added:added,updated:updated,unchanged:unchanged,conflicts:conflicts};
  }
  function recordSyncResult(vehicleId,info,ok,count,error) {
    const now=new Date().toISOString(),patch={url:info.url,token:info.token,lastAttempt:now};
    if(ok){patch.lastSuccess=now;patch.lastCount=count||0;patch.lastError='';}else patch.lastError=error||'未知错误';
    return saveSyncInfo(patch,vehicleId);
  }
  let autoSyncBusy=false;
  async function autoSyncOnOpen() {
    if(autoSyncBusy)return;
    const vehicleId=state.activeVehicleId,info=loadSyncInfo(vehicleId);
    if(!info.url)return;
    autoSyncBusy=true;
    try{
      const res=await apiFetch(info,null);if(!res.ok)throw syncHttpError(res);
      const arr=await res.json();if(!Array.isArray(arr))throw new Error('返回格式不是数组');
      const merged=mergeNodeRedRecords(arr,vehicleId);
      if(merged.added||merged.updated)save();
      recordSyncResult(vehicleId,info,true,arr.length,'');
      await refreshHassStatus(info,vehicleId);
      if(vehicleId===state.activeVehicleId){renderAll();if(merged.added||merged.updated)toast('自动同步：新增 '+merged.added+' 条，更新 '+merged.updated+' 条');}
    }catch(e){
      recordSyncResult(vehicleId,info,false,0,e&&e.message?e.message:String(e));
      if(vehicleId===state.activeVehicleId)renderSyncPanel();
    }finally{autoSyncBusy=false;}
  }
  function exportMonthReport() {
    const now = new Date();
    const mon = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    const v = currentVehicle();
    const charges = v.records.filter(function (r) { return r.kind !== 'expense' && String(r.date || '').slice(0, 7) === mon; });
    const exps = v.records.filter(function (r) { return r.kind === 'expense' && String(r.date || '').slice(0, 7) === mon; });
    const kwh = charges.reduce(function (s, r) { return s + (r.energyKwh || 0); }, 0);
    const ccost = charges.reduce(function (s, r) { return s + (r.cost || 0); }, 0);
    const ecost = exps.reduce(function (s, r) { return s + (r.cost || 0); }, 0);
    const ms = charges.map(function (r) { return r.mileage; }).filter(function (m) { return m != null; });
    let km = null;
    if (ms.length >= 2) km = Math.max.apply(null, ms) - Math.min.apply(null, ms);
    const lines = [];
    lines.push('电耗记账 · 月度报告 ' + mon);
    lines.push('车辆：' + v.settings.vehicleName);
    lines.push('');
    lines.push('充电次数：' + charges.length + ' 次');
    lines.push('充电度数：' + Util.fmt(kwh, 2) + ' kWh');
    lines.push('充电费用：' + Util.fmt(ccost, 2) + ' 元');
    if (kwh > 0) lines.push('平均电价：' + Util.fmt(ccost / kwh, 3) + ' 元/度');
    if (km != null) lines.push('本月行驶里程（近似）：' + Util.fmt(km, 0) + ' km');
    if (km != null && kwh > 0) lines.push('平均电耗：' + Util.fmt(kwh * 1000 / km, 1) + ' Wh/km');
    lines.push('');
    lines.push('其他费用：' + exps.length + ' 笔，共 ' + Util.fmt(ecost, 2) + ' 元');
    lines.push('本月总支出：' + Util.fmt(ccost + ecost, 2) + ' 元');
    Util.download('月度报告-' + mon + '.txt', lines.join('\n'), 'text/plain;charset=utf-8');
    toast('月度报告已导出');
  }
  async function syncNodeRed() {
    const vehicleId=state.activeVehicleId,info=saveCurrentSyncInput(),statusEl=$('#sync-status');
    if(!info.url){statusEl.textContent='请先填写 Node-RED 接口地址';return;}
    statusEl.className='muted sync-status';statusEl.textContent='同步中…';
    try{
      const res=await apiFetch(info,null);if(!res.ok)throw syncHttpError(res);
      const arr=await res.json();if(!Array.isArray(arr))throw new Error('返回格式不是数组');
      const merged=mergeNodeRedRecords(arr,vehicleId);if(merged.added||merged.updated)save();
      recordSyncResult(vehicleId,info,true,arr.length,'');await refreshHassStatus(info,vehicleId);renderAll();
      let text='同步完成：新增 '+merged.added+' 条，更新 '+merged.updated+' 条';
      if(merged.conflicts)text+='，保留 '+merged.conflicts+' 条手动修改';
      statusEl.textContent=text+'（服务器共 '+arr.length+' 条）';statusEl.classList.add('ok');
      toast(merged.added||merged.updated?'记录已同步':'记录已经是最新');
    }catch(e){
      const message=e&&e.message?e.message:String(e);recordSyncResult(vehicleId,info,false,0,message);
      statusEl.textContent=syncFailure('同步失败',e);statusEl.classList.add('error');
    }
  }
  async function checkNodeRed() {
    const vehicleId=state.activeVehicleId,info=saveCurrentSyncInput(),statusEl=$('#sync-status');
    if(!info.url){statusEl.textContent='请先填写 Node-RED 接口地址';return;}
    statusEl.className='muted sync-status';statusEl.textContent='检查中…';
    try{
      const res=await apiFetch(info,'/api/status');if(!res.ok)throw syncHttpError(res);
      const st=await res.json();saveHassStatus(st,vehicleId);recordSyncResult(vehicleId,info,true,st.count||0,'');
      let text='连接正常：服务器记录 '+(st.count||0)+' 条';
      if(st.pending)text+='，挂起换电（充电前 '+st.pending.soc_before+'%）';
      if(st.session&&st.session.active)text+='，正在充电';
      statusEl.textContent=text;statusEl.classList.add('ok');toast('Node-RED 连接正常');
    }catch(e){
      const message=e&&e.message?e.message:String(e);recordSyncResult(vehicleId,info,false,0,message);
      statusEl.textContent=syncFailure('检查失败',e);statusEl.classList.add('error');
    }
  }
  function pushBackupToNodeRed(info) {
    return apiFetch(info,'/api/backup',{method:'POST',body:JSON.stringify({app:'energy-tracker',savedAt:new Date().toISOString(),vehicles:state.vehicles,activeVehicleId:state.activeVehicleId}),headers:{'Content-Type':'text/plain;charset=UTF-8'}}).then(function(res){return res.ok;}).catch(function(){return false;});
  }
  async function pushBackupNow() {
    const info=saveCurrentSyncInput();if(!info.url){toast('请先填写 Node-RED 接口地址');return;}
    const ok=await pushBackupToNodeRed(info);
    localStorage.setItem('energy-tracker.nasbackup',JSON.stringify({time:new Date().toISOString(),ok:ok}));
    renderNasBackupStatus();toast(ok?'已备份到 NAS':'备份到 NAS 失败');
  }
  function renderNasBackupStatus() {
    const el=$('#nas-backup-status'),sel=$('#nas-backup-select');
    if(sel&&!sel.options.length)sel.innerHTML='<option value="">点击“刷新 NAS 备份”加载</option>';
    if(!el)return;
    try{const info=JSON.parse(localStorage.getItem('energy-tracker.nasbackup')||'null');el.textContent=info?'NAS 备份：'+fmtLocalTime(info.time)+(info.ok?' 成功':' 失败'):'';}catch(e){el.textContent='';}
  }
  async function loadNasBackups() {
    const info=saveCurrentSyncInput(),sel=$('#nas-backup-select');
    if(!info.url){toast('请先填写 Node-RED 接口地址');return;}
    try{
      const res=await apiFetch(info,'/api/backups');if(!res.ok)throw syncHttpError(res);
      const data=await res.json(),list=Array.isArray(data.backups)?data.backups:[];
      sel.innerHTML=list.length?list.map(function(b){const kb=b.size?' · '+Math.max(1,Math.round(b.size/1024))+' KB':'';return '<option value="'+Util.esc(b.file)+'">'+Util.esc(b.date||b.file)+kb+'</option>';}).join(''):'<option value="">没有 NAS 备份</option>';
      toast('已加载 '+list.length+' 份 NAS 备份');
    }catch(e){toast(syncFailure('读取 NAS 备份失败',e));}
  }
  function normalizeRestoredState(data) {
    const src=data&&data.data?data.data:data;
    if(!src||!Array.isArray(src.vehicles)||!src.vehicles.length)throw new Error('备份内容无效');
    const vehicles=src.vehicles.map(function(v){const settings=Object.assign({},JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),v.settings||{});return{id:v.id||Util.uid(),name:(v.name||settings.vehicleName||'我的车').trim(),settings:settings,records:Array.isArray(v.records)?v.records:[]};});
    const active=vehicles.some(function(v){return v.id===src.activeVehicleId;})?src.activeVehicleId:vehicles[0].id;
    return{vehicles:vehicles,activeVehicleId:active,autoDownload:!!state.autoDownload};
  }
  async function restoreNasBackup() {
    const info=saveCurrentSyncInput(),sel=$('#nas-backup-select'),file=sel&&sel.value;
    if(!info.url){toast('请先填写 Node-RED 接口地址');return;}
    if(!file){toast('请先刷新并选择 NAS 备份');return;}
    if(!confirm('从 NAS 恢复 '+file.replace(/^app_backup_|\.json$/g,'')+'？当前数据会先保存一份本地快照。'))return;
    try{
      const res=await apiFetch(info,'/api/backup',null,{file:file});if(!res.ok)throw syncHttpError(res);
      const restored=normalizeRestoredState(await res.json());createBackup(false);state=restored;save();renderAll();toast('已从 NAS 恢复');
    }catch(e){toast(syncFailure('NAS 恢复失败',e));}
  }
  function caretScrollLeft(el, pos) {
    try {
      const cs = getComputedStyle(el);
      const span = document.createElement('span');
      span.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:' + cs.font + ';';
      span.textContent = el.value.slice(0, pos);
      document.body.appendChild(span);
      const w = span.getBoundingClientRect().width;
      document.body.removeChild(span);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      return Math.max(0, w - (el.clientWidth - padL - padR));
    } catch (e) { return el.scrollWidth; }
  }
  function bindSyncEvents() {
    $('#btn-sync-node-red').addEventListener('click',syncNodeRed);
    $('#btn-check-nodered').addEventListener('click',checkNodeRed);
    $('#btn-nas-backup').addEventListener('click',pushBackupNow);
    $('#btn-nas-list').addEventListener('click',loadNasBackups);
    $('#btn-nas-restore').addEventListener('click',restoreNasBackup);
    ['sync-url','sync-token'].forEach(function(id){$('#'+id).addEventListener('change',saveCurrentSyncInput);});
    document.addEventListener('selectionchange',function(){
      const el=document.activeElement;
      if(el&&el.id==='sync-url')setTimeout(function(){el.scrollLeft=caretScrollLeft(el,el.selectionStart!=null?el.selectionStart:el.value.length);},0);
    });
    const syncUrlEl=$('#sync-url');
    ['input','keyup','keydown','click'].forEach(function(t){syncUrlEl.addEventListener(t,function(){const el=this;setTimeout(function(){el.scrollLeft=caretScrollLeft(el,el.selectionStart!=null?el.selectionStart:el.value.length);},0);});});
  }
  /* ---------- PWA ---------- */
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('./sw.js').catch(function () { /* 静默失败 */ });
  }

  bindEvents();
  bindSyncEvents();
  renderAll();
  ensureDailyBackup(false);
  autoSyncOnOpen();
  setInterval(function () { autoSyncOnOpen(); }, 5 * 60 * 1000);
  window.addEventListener('focus', function () { autoSyncOnOpen(); });
  setInterval(function () { ensureDailyBackup(false); }, 60 * 60 * 1000);
})();
