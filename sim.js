// Pravah twin: a small discrete-time digital twin of a battery-swap cluster.
// Runs one synthetic day (96 x 15-minute steps) under two policies on the SAME random demand:
//   baseline = today's rules (charge as soon as a charger is free, no van moves, no driver nudges)
//   pravah   = forecast -> plan (tariff-aware charging, van rebalancing, driver nudges) -> act
// All data is synthetic. Every assumption is a named constant below.
(function (root) {
  "use strict";

  const STEP_MIN = 15;
  const STEPS = 96;
  const CHARGE_STEPS = 10;          // 2.5 h to charge a pack (assumed)
  const PACK_KWH = 2.0;             // assumed usable pack energy
  const PATIENCE_STEPS = 2;         // a driver waits up to 30 min, then leaves (lost swap)
  const VAN_CAP = 10;               // charged packs per van trip
  const VAN_KMPH = 18;              // city van speed
  const ROAD_FACTOR = 1.3;          // road km vs straight-line km
  const NUDGE_RADIUS_KM = 3;
  // Illustrative time-of-day tariff (Rs/kWh). Peak 18:00-22:00, off-peak 22:00-06:00.
  const tariff = (h) => (h >= 18 && h < 22 ? 10 : h >= 22 || h < 6 ? 6 : 8);
  const isPeak = (h) => h >= 18 && h < 22;

  // Hourly demand shapes (relative). Commuter-heavy stations peak in the morning, market-heavy ones in the evening.
  const COMMUTER = [1, .5, .3, .3, .6, 2, 5, 8, 9, 7, 4, 3, 3, 3, 3, 4, 5, 6, 5, 4, 3, 2, 1.5, 1];
  const MARKET = [.5, .3, .2, .2, .3, .8, 1.5, 3, 4, 5, 6, 7, 7, 6, 6, 7, 8, 9, 9, 8, 6, 4, 2, 1];
  const norm = (a) => { const s = a.reduce((x, y) => x + y, 0); return a.map((v) => v / s); };
  const C_N = norm(COMMUTER), M_N = norm(MARKET);

  // Synthetic cluster (fictional names; x,y in km). mkt = share of market-type demand.
  const STATIONS = [
    { name: "Old Market Chowk", x: 3.2, y: 3.6, mkt: 0.9, daily: 150, packs: 36, chargers: 14 },
    { name: "Metro Gate 2", x: 4.6, y: 2.4, mkt: 0.3, daily: 120, packs: 36, chargers: 14 },
    { name: "Bus Depot Road", x: 1.4, y: 1.8, mkt: 0.1, daily: 130, packs: 34, chargers: 14 },
    { name: "Mandi Gate", x: 2.2, y: 5.2, mkt: 0.8, daily: 110, packs: 31, chargers: 11 },
    { name: "Sector 9 Petrol Pump", x: 5.8, y: 4.4, mkt: 0.4, daily: 70, packs: 48, chargers: 17 },
    { name: "Hospital Lane", x: 6.8, y: 2.0, mkt: 0.6, daily: 90, packs: 36, chargers: 14 },
    { name: "Railway Colony", x: 0.8, y: 3.6, mkt: 0.2, daily: 100, packs: 29, chargers: 11 },
    { name: "Ring Road Dhaba", x: 8.4, y: 3.4, mkt: 0.3, daily: 60, packs: 48, chargers: 17 },
    { name: "Cloth Bazaar", x: 4.0, y: 5.6, mkt: 1.0, daily: 140, packs: 36, chargers: 14 },
    { name: "Industrial Area Ph-1", x: 9.6, y: 1.4, mkt: 0.0, daily: 120, packs: 36, chargers: 14 },
    { name: "Village Chaupal", x: 10.6, y: 5.0, mkt: 0.5, daily: 50, packs: 43, chargers: 14 },
    { name: "College Road", x: 7.2, y: 6.0, mkt: 0.5, daily: 80, packs: 41, chargers: 14 },
    { name: "Labour Chowk", x: 2.6, y: 0.6, mkt: 0.1, daily: 110, packs: 31, chargers: 11 },
    { name: "New Colony Park", x: 5.6, y: 0.8, mkt: 0.3, daily: 60, packs: 46, chargers: 17 },
  ];

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rng) {
    const u = rng() || 1e-9, v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function poisson(rng, l) {
    if (l <= 0) return 0;
    if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * gauss(rng)));
    const L = Math.exp(-l); let k = 0, p = 1;
    do { k++; p *= rng(); } while (p > L);
    return k - 1;
  }

  // Expected arrivals per station per step (the "forecast" Pravah sees: it knows the usual shape, not today's surprise).
  function expected(st, mult) {
    const out = new Array(STEPS);
    for (let t = 0; t < STEPS; t++) {
      const h = Math.floor(t / 4);
      const w = st.mkt * M_N[h] + (1 - st.mkt) * C_N[h];
      out[t] = (st.daily * mult * w) / 4;
    }
    return out;
  }

  // Same scenario for both policies: today's arrivals + one random number per driver for nudge compliance.
  function makeScenario(seed, mult) {
    const rng = mulberry32(seed);
    const fc = STATIONS.map((s) => expected(s, mult));
    const dayFactor = STATIONS.map(() => Math.max(0.6, 1 + 0.18 * gauss(rng))); // unforecast local surprise
    const arrivals = STATIONS.map((s, i) => fc[i].map((l) => poisson(rng, l * dayFactor[i])));
    const coin = STATIONS.map(() => Array.from({ length: STEPS }, () => Array.from({ length: 60 }, rng)));
    return { fc, arrivals, coin, dayFactor };
  }

  function run(scn, policy, opt) {
    const pravah = policy === "pravah";
    const N = STATIONS.length;
    const near = STATIONS.map((a, i) => STATIONS.map((b, j) => ({ j, d: dist(a, b) }))
      .filter((o) => o.j !== i).sort((p, q) => p.d - q.d));
    const S = STATIONS.map((s) => ({
      charged: s.packs, depleted: 0, charging: [], queue: [], inbound: [],
    }));
    const k = { served: 0, lost: 0, waitMin: 0, kwh: 0, peakKwh: 0, cost: 0, vanKm: 0, nudged: 0, detourKm: 0, stockoutSteps: 0 };
    const trace = { charged: [], queue: [], lostByHour: new Array(24).fill(0), loadKw: [], netCharged: [], vans: [], nudges: [] };
    const vanFree = new Array(opt.vans).fill(0);

    for (let t = 0; t < STEPS; t++) {
      const h = Math.floor(t / 4);
      // 1. charging finishes, vans arrive
      for (const st of S) {
        st.charging = st.charging.map((r) => r - 1);
        const done = st.charging.filter((r) => r <= 0).length;
        st.charging = st.charging.filter((r) => r > 0);
        st.charged += done;
        st.inbound = st.inbound.filter((v) => { if (v.at <= t) { st.charged += v.qty; return false; } return true; });
      }
      // 2. arrivals (+ Pravah driver nudges to a nearby station that has stock)
      const incoming = S.map(() => 0);
      for (let i = 0; i < N; i++) {
        const a = scn.arrivals[i][t];
        for (let d = 0; d < a; d++) {
          const avail = S[i].charged - S[i].queue.length - incoming[i];
          if (pravah && avail <= 0 && scn.coin[i][t][d % 60] < opt.compliance) {
            const alt = near[i].find((o) => o.d <= NUDGE_RADIUS_KM &&
              S[o.j].charged - S[o.j].queue.length - incoming[o.j] > 2);
            if (alt) {
              incoming[alt.j]++; k.nudged++; k.detourKm += alt.d * ROAD_FACTOR;
              trace.nudges.push({ t, from: i, to: alt.j });
              continue;
            }
          }
          incoming[i]++;
        }
      }
      // 3. serve queues FIFO, age the rest, lose the impatient
      for (let i = 0; i < N; i++) {
        const st = S[i];
        for (let d = 0; d < incoming[i]; d++) st.queue.push(0);
        const n = Math.min(st.charged, st.queue.length);
        for (let q = 0; q < n; q++) { k.waitMin += st.queue[q] * STEP_MIN; }
        st.queue = st.queue.slice(n);
        st.charged -= n; st.depleted += n; k.served += n;
        if (st.charged === 0) k.stockoutSteps++;
        st.queue = st.queue.map((a) => a + 1);
        const gone = st.queue.filter((a) => a > PATIENCE_STEPS).length;
        st.queue = st.queue.filter((a) => a <= PATIENCE_STEPS);
        k.lost += gone; trace.lostByHour[h] += gone;
      }
      // 4. start charging
      for (let i = 0; i < N; i++) {
        const st = S[i];
        const free = STATIONS[i].chargers - st.charging.length;
        let start = Math.min(free, st.depleted);
        if (pravah && isPeak(h) && start > 0) {
          // defer peak-tariff charging when stock already covers the forecast until those packs would be ready
          let need = st.queue.length;
          for (let u = t + 1; u <= Math.min(STEPS - 1, t + CHARGE_STEPS); u++) need += scn.fc[i][u] * opt.safety;
          const supply = st.charged + st.charging.length + st.inbound.reduce((x, v) => x + v.qty, 0);
          start = supply >= need ? 0 : Math.min(start, Math.ceil(need - supply));
        }
        for (let c = 0; c < start; c++) st.charging.push(CHARGE_STEPS);
        st.depleted -= start;
      }
      // 5. Pravah van rebalancing every hour from 05:00 to 22:00
      if (pravah && t % 4 === 0 && h >= 5 && h < 22) {
        const H = 8; // look 2 h ahead
        const bal = S.map((st, i) => {
          let need = st.queue.length;
          for (let u = t; u < Math.min(STEPS, t + H); u++) need += scn.fc[i][u] * opt.safety;
          const ready = st.charged + st.charging.filter((r) => r <= H).length + st.inbound.reduce((x, v) => x + v.qty, 0);
          return ready - need;
        });
        for (let v = 0; v < opt.vans; v++) {
          if (vanFree[v] > t) continue;
          const def = bal.map((b, i) => ({ i, b })).filter((o) => o.b < -2).sort((p, q) => p.b - q.b)[0];
          if (!def) break;
          const src = near[def.i].filter((o) => bal[o.j] > 6 && S[o.j].charged > 6)[0];
          if (!src) { bal[def.i] = 0; continue; }
          const qty = Math.min(VAN_CAP, Math.floor(bal[src.j] - 4), Math.ceil(-def.b), S[src.j].charged - 4);
          if (qty < 2) { bal[def.i] = 0; continue; }
          const km = src.d * ROAD_FACTOR;
          const travel = Math.ceil((km / VAN_KMPH * 60 + 10) / STEP_MIN);
          S[src.j].charged -= qty;
          S[def.i].inbound.push({ at: t + travel, qty });
          bal[src.j] -= qty; bal[def.i] += qty;
          vanFree[v] = t + 2 * travel;
          k.vanKm += 2 * km;
          trace.vans.push({ from: src.j, to: def.i, depart: t, arrive: t + travel, qty });
        }
      }
      // 6. energy + snapshot
      let packsCharging = 0;
      for (const st of S) packsCharging += st.charging.length;
      const kwh = packsCharging * PACK_KWH / CHARGE_STEPS;
      k.kwh += kwh; k.cost += kwh * tariff(h); if (isPeak(h)) k.peakKwh += kwh;
      trace.loadKw.push(kwh * (60 / STEP_MIN));
      trace.charged.push(S.map((s) => s.charged));
      trace.queue.push(S.map((s) => s.queue.length));
      trace.netCharged.push(S.reduce((x, s) => x + s.charged, 0));
    }
    // drivers still queued at midnight count as lost
    for (const st of S) { k.lost += st.queue.length; trace.lostByHour[23] += st.queue.length; }
    const demand = k.served + k.lost;
    k.avgWait = k.served ? k.waitMin / k.served : 0;
    k.lostPct = demand ? (100 * k.lost) / demand : 0;
    return { k, trace };
  }

  function simulate({ seed = 42, mult = 1.0, vans = 2, compliance = 0.7, safety = 1.15 } = {}) {
    const scn = makeScenario(seed, mult);
    const opt = { vans, compliance, safety };
    return { scn, baseline: run(scn, "baseline", opt), pravah: run(scn, "pravah", opt) };
  }

  const api = { STATIONS, STEPS, STEP_MIN, simulate, tariff, isPeak, dist };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PravahSim = api;
})(this);
