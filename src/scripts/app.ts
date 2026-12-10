import * as d3 from "d3";
import { data, fmtInt, fmtPct } from "./model.ts";
import { CRIT_CAP_DEFENSE, bandsFor, defenseEffect, loggedPressure, simulate, verdictFor } from "./sim.ts";
import type { Bands, Stats, Verdict } from "./sim.ts";
import { Tooltip, byId, dur, onWidthChange } from "./ui.ts";

let tooltip: Tooltip;

const VERDICT: Record<Verdict, { label: string; icon: string; color: string }> = {
  comfortable: { label: "Comfortable", icon: "✓", color: "var(--status-good)" },
  typical: { label: "Typical", icon: "•", color: "var(--status-warning)" },
  edge: { label: "On the edge", icon: "!", color: "var(--status-serious)" },
  destroyed: { label: "Getting destroyed", icon: "✕", color: "var(--status-critical)" },
};

const fmtX = (n: number): string => `${n.toFixed(2)}×`;

interface Band {
  verdict: Verdict;
  from: number;
  to: number;
}

function bandList(b: Bands, lo: number, hi: number): Band[] {
  return [
    { verdict: "comfortable", from: lo, to: b.p50 },
    { verdict: "typical", from: b.p50, to: b.p90 },
    { verdict: "edge", from: b.p90, to: b.max },
    { verdict: "destroyed", from: b.max, to: hi },
  ];
}

// ---------------------------------------------------------------- inputs

function readStats(form: HTMLFormElement): { stats: Stats; windowSec: number } {
  const fd = new FormData(form);
  const num = (key: string, fallback: number): number => {
    const v = Number(fd.get(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    stats: {
      hp: num("hp", data.medians.maxHP),
      armor: num("armor", data.medians.liveArmor),
      defense: num("defense", CRIT_CAP_DEFENSE),
    },
    windowSec: num("window", 5),
  };
}

// ---------------------------------------------------------------- strip: you vs logged warriors

function makeStrip(): (logged: number[], bands: Bands, you: number) => void {
  const host = byId("strip", HTMLElement);
  const svg = d3.select(host).append("svg");
  const gBands = svg.append("g");
  const gX = svg.append("g").attr("class", "axis");
  const gDots = svg.append("g");
  const gYou = svg.append("g");
  gYou.append("line").attr("class", "you-line");
  gYou.append("text").attr("class", "you-label").attr("text-anchor", "middle");
  let last: { logged: number[]; bands: Bands; you: number } | undefined;

  function draw(logged: number[], bands: Bands, you: number, animate: boolean): void {
    last = { logged, bands, you };
    const width = host.clientWidth;
    const m = { top: 34, right: 16, bottom: 30, left: 16 };
    const lo = Math.min(logged[0] ?? 0.5, you) * 0.92;
    const hi = Math.max(bands.max, you) * 1.08;
    const x = d3.scaleLinear().domain([lo, hi]).range([m.left, width - m.right]);
    const t = d3.transition().duration(animate ? dur(500) : 0).ease(d3.easeCubicOut);

    // Logged warriors as a dodged dot strip.
    const r = 4;
    const rows: number[] = [];
    const placed = logged.map((v) => {
      const cx = x(v);
      let row = 0;
      while ((rows[row] ?? -Infinity) > cx - 2 * r - 1) row++;
      rows[row] = cx;
      return { v, cx, row };
    });
    // Rows alternate above/below the centre line; size the plot to the busiest column.
    const halfRows = Math.ceil(rows.length / 2);
    const plot = Math.max(96, 20 + (2 * halfRows + 1) * (2 * r + 1) + 8);
    const height = m.top + plot + m.bottom;
    svg.attr("viewBox", `0 0 ${width} ${height}`);
    const midY = m.top + 20 + (plot - 20) / 2;
    gBands
      .selectAll<SVGGElement, Band>("g")
      .data(bandList(bands, lo, hi), (d) => d.verdict)
      .join((enter) => {
        const g = enter.append("g");
        g.append("rect").style("fill", (d) => VERDICT[d.verdict].color).style("fill-opacity", 0.12);
        g.append("text").attr("class", "band-label").text((d) => VERDICT[d.verdict].label);
        return g;
      })
      .call((g) =>
        g
          .select("rect")
          .transition(t)
          .attr("x", (d) => x(d.from))
          .attr("width", (d) => Math.max(0, x(d.to) - x(d.from)))
          .attr("y", m.top)
          .attr("height", height - m.top - m.bottom),
      )
      .call((g) =>
        g
          .select("text")
          .transition(t)
          .attr("x", (d) => x(d.from) + 6)
          .attr("y", m.top + 14)
          .style("opacity", (d) => (x(d.to) - x(d.from) > 90 ? 1 : 0)),
      );

    gX.attr("transform", `translate(0,${height - m.bottom})`)
      .transition(t)
      .call(d3.axisBottom(x).ticks(Math.max(4, Math.floor(width / 110))).tickFormat((d) => fmtX(Number(d))).tickSizeOuter(0));

    gDots
      .selectAll<SVGCircleElement, (typeof placed)[number]>("circle")
      .data(placed, (_, i) => String(i))
      .join("circle")
      .attr("class", "dot")
      .attr("r", r)
      .style("fill", "var(--series-1)")
      .on("pointermove", (e: PointerEvent, d) =>
        tooltip.show(e.clientX, e.clientY, "Logged warrior", [{ value: fmtX(d.v), label: "of their health in worst window" }]),
      )
      .on("pointerleave", () => tooltip.hide())
      .transition(t)
      .attr("cx", (d) => d.cx)
      .attr("cy", (d) => midY + (d.row % 2 === 0 ? 1 : -1) * Math.ceil(d.row / 2) * (2 * r + 1));

    gYou
      .select("line")
      .transition(t)
      .attr("x1", x(you))
      .attr("x2", x(you))
      .attr("y1", m.top - 6)
      .attr("y2", height - m.bottom);
    gYou
      .select("text")
      .transition(t)
      .attr("x", Math.min(width - 40, Math.max(40, x(you))))
      .attr("y", m.top - 12)
      .text(`You ${fmtX(you)}`);
  }

  onWidthChange(host, () => last && draw(last.logged, last.bands, last.you, false));
  return (logged, bands, you) => draw(logged, bands, you, last !== undefined);
}

// ---------------------------------------------------------------- breakpoint curves

interface CurveSpec {
  hostId: string;
  label: string;
  domain: [number, number];
  step: number;
  fmt: (n: number) => string;
  apply: (s: Stats, v: number) => Stats;
  current: (s: Stats) => number;
}

const CURVES: CurveSpec[] = [
  {
    hostId: "curve-hp",
    label: "Max health",
    domain: [6000, 16000],
    step: 250,
    fmt: fmtInt,
    apply: (s, v) => ({ ...s, hp: v }),
    current: (s) => s.hp,
  },
  {
    hostId: "curve-armor",
    label: "Armor",
    domain: [4000, 16000],
    step: 250,
    fmt: fmtInt,
    apply: (s, v) => ({ ...s, armor: v }),
    current: (s) => s.armor,
  },
  {
    hostId: "curve-defense",
    label: "Defense",
    domain: [400, 480],
    step: 2,
    fmt: (n) => String(Math.round(n)),
    apply: (s, v) => ({ ...s, defense: v }),
    current: (s) => s.defense,
  },
];

interface Point {
  v: number;
  p: number;
}

function makeCurve(spec: CurveSpec): (points: Point[], you: Point, bands: Bands, y: d3.ScaleLinear<number, number>) => void {
  const host = byId(spec.hostId, HTMLElement);
  const svg = d3.select(host).append("svg");
  const gBands = svg.append("g");
  const gX = svg.append("g").attr("class", "axis");
  const gY = svg.append("g").attr("class", "axis");
  const path = svg.append("path").attr("class", "curve-line");
  const cross = svg.append("line").attr("class", "ref-line").style("opacity", 0);
  const youDot = svg.append("circle").attr("class", "dot you-dot").attr("r", 6);
  const hit = svg.append("rect").style("fill", "transparent");
  let last: { points: Point[]; you: Point; bands: Bands; yDomain: number[] } | undefined;

  function draw(points: Point[], you: Point, bands: Bands, yDomain: number[], animate: boolean): void {
    last = { points, you, bands, yDomain };
    const width = host.clientWidth;
    const height = 220;
    const m = { top: 10, right: 12, bottom: 28, left: 44 };
    svg.attr("viewBox", `0 0 ${width} ${height}`);
    const x = d3.scaleLinear().domain(spec.domain).range([m.left, width - m.right]);
    const y = d3
      .scaleLinear()
      .domain([yDomain[0] ?? 0, yDomain[1] ?? 2])
      .range([height - m.bottom, m.top]);
    const t = d3.transition().duration(animate ? dur(450) : 0).ease(d3.easeCubicOut);
    const [y0, y1] = y.domain();

    gBands
      .selectAll<SVGRectElement, Band>("rect")
      .data(bandList(bands, y0 ?? 0, y1 ?? 2), (d) => d.verdict)
      .join("rect")
      .style("fill", (d) => VERDICT[d.verdict].color)
      .style("fill-opacity", 0.12)
      .transition(t)
      .attr("x", m.left)
      .attr("width", width - m.left - m.right)
      .attr("y", (d) => y(Math.min(d.to, y1 ?? 2)))
      .attr("height", (d) => Math.max(0, y(Math.max(d.from, y0 ?? 0)) - y(Math.min(d.to, y1 ?? 2))));

    gX.attr("transform", `translate(0,${height - m.bottom})`).call(
      d3.axisBottom(x).ticks(Math.max(3, Math.floor(width / 90))).tickFormat((d) => spec.fmt(Number(d))).tickSizeOuter(0),
    );
    gY.attr("transform", `translate(${m.left},0)`).call(d3.axisLeft(y).ticks(5).tickFormat((d) => fmtX(Number(d))).tickSizeOuter(0));

    const line = d3
      .line<Point>()
      .x((d) => x(d.v))
      .y((d) => y(Math.min(y1 ?? 2, Math.max(y0 ?? 0, d.p))));
    path.transition(t).attr("d", line(points));

    const inRange = you.v >= spec.domain[0] && you.v <= spec.domain[1];
    youDot
      .style("fill", VERDICT[verdictFor(you.p, bands)].color)
      .style("opacity", inRange ? 1 : 0)
      .transition(t)
      .attr("cx", x(Math.min(spec.domain[1], Math.max(spec.domain[0], you.v))))
      .attr("cy", y(Math.min(y1 ?? 2, Math.max(y0 ?? 0, you.p))));

    hit
      .attr("x", m.left)
      .attr("y", m.top)
      .attr("width", width - m.left - m.right)
      .attr("height", height - m.top - m.bottom)
      .on("pointermove", (e: PointerEvent) => {
        const [px] = d3.pointer(e);
        const v = x.invert(px);
        const nearest = points.reduce((best, p) => (Math.abs(p.v - v) < Math.abs(best.v - v) ? p : best), points[0] ?? { v: 0, p: 0 });
        cross.style("opacity", 1).attr("x1", x(nearest.v)).attr("x2", x(nearest.v)).attr("y1", m.top).attr("y2", height - m.bottom);
        tooltip.show(e.clientX, e.clientY, `${spec.label} ${spec.fmt(nearest.v)}`, [
          { value: fmtX(nearest.p), label: "of health in worst window" },
          { value: VERDICT[verdictFor(nearest.p, bands)].label, label: "" },
        ]);
      })
      .on("pointerleave", () => {
        cross.style("opacity", 0);
        tooltip.hide();
      });
  }

  onWidthChange(host, () => last && draw(last.points, last.you, last.bands, last.yDomain, false));
  return (points, you, bands, y) => draw(points, you, bands, y.domain(), last !== undefined);
}

// ---------------------------------------------------------------- mount

export function mount(): void {
  tooltip = new Tooltip(byId("tooltip", HTMLElement));
  const form = byId("inputs", HTMLFormElement);
  const drawStrip = makeStrip();
  const curves = CURVES.map((spec) => ({ spec, draw: makeCurve(spec) }));

  const status = byId("status", HTMLElement);
  const statusIcon = status.querySelector(".status-icon");
  const statusLabel = status.querySelector(".status-label");

  function update(): void {
    const { stats, windowSec } = readStats(form);
    const logged = loggedPressure(windowSec);
    const bands = bandsFor(logged);
    const you = simulate(stats, windowSec);
    const v = VERDICT[verdictFor(you.pressure, bands)];

    status.style.setProperty("--status", v.color);
    if (statusIcon) statusIcon.textContent = v.icon;
    if (statusLabel) statusLabel.textContent = v.label;
    byId("pressure", HTMLElement).textContent = fmtX(you.pressure);
    byId("pressure-label", HTMLElement).textContent = `of your health taken in the worst ${windowSec} s (median fight)`;
    byId("avg-hit", HTMLElement).textContent = fmtInt(you.avgMeleeHit);
    byId("burst-label", HTMLElement).textContent = `Worst ${windowSec} s, median fight`;
    const sorted = [...you.bursts].sort((a, b) => a - b);
    byId("burst", HTMLElement).textContent = fmtInt(sorted[Math.floor(sorted.length / 2)] ?? 0);
    byId("logged-median", HTMLElement).textContent = fmtX(bands.p50);
    const effect = defenseEffect(stats.defense);
    byId("crit-label", HTMLElement).textContent = effect.avoid > 0 ? "Extra avoidance" : "Crit chance";
    byId("crit", HTMLElement).textContent = fmtPct(effect.avoid > 0 ? effect.avoid : effect.crit);

    drawStrip(logged, bands, you.pressure);

    const series = curves.map(({ spec }) => {
      const points: Point[] = [];
      for (let val = spec.domain[0]; val <= spec.domain[1]; val += spec.step) {
        points.push({ v: val, p: simulate(spec.apply(stats, val), windowSec).pressure });
      }
      return points;
    });
    const all = series.flat().map((p) => p.p);
    const y = d3
      .scaleLinear()
      .domain([Math.min(bands.p50 * 0.8, d3.min(all) ?? 0), Math.max(bands.max * 1.1, Math.min(d3.max(all) ?? 2, bands.max * 1.6))])
      .nice();
    curves.forEach(({ spec, draw }, i) => draw(series[i] ?? [], { v: spec.current(stats), p: you.pressure }, bands, y));
  }

  let timer: number | undefined;
  form.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(update, 120);
  });
  form.addEventListener("submit", (e) => e.preventDefault());
  update();
}
