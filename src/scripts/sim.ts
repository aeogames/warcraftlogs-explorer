import { data } from "./model.ts";

const MELEE = 1;
/** Fire damage isn't reduced by armor. */
const FIRE = new Set([18435, 18392, 1297588]);
/** Defense at which a level-63 boss can no longer crit (vanilla table). */
export const CRIT_CAP_DEFENSE = 440;

/**
 * Vanilla table vs a level-63 boss: below 440, 0.04% crit per missing point; above 440, each point adds
 * 0.04% to miss, dodge and parry (0.12% per point of avoidance).
 */
export function defenseEffect(defense: number): { crit: number; avoid: number } {
  return {
    crit: Math.max(0, (CRIT_CAP_DEFENSE - defense) * 0.0004),
    avoid: Math.max(0, (defense - CRIT_CAP_DEFENSE) * 0.0012),
  };
}

/** Vanilla armor reduction against a level-63 attacker, capped at 75%. */
export const armorDR = (armor: number): number => {
  const a = Math.max(0, armor);
  return Math.min(0.75, a / (a + 400 + 85 * (63 + 4.5 * (63 - 59))));
};

export interface Stats {
  hp: number;
  armor: number;
  defense: number;
}

interface Fight {
  t: number[];
  dmg: number[];
  physical: boolean[];
  /** Indices of landed melee swings (crits included): the ones the defense model can change. */
  landed: number[];
  /** Indices of logged melee crits. Replayed as normal hits; the user's defense decides crits. */
  crits: number[];
  swings: number;
  avgNormal: number;
  armor: number;
  hp: number;
}

const fights: Fight[] = data.tanks.map((tank) => {
  const e = tank.events;
  const landed: number[] = [];
  const crits: number[] = [];
  const normals: number[] = [];
  const physical = e.ability.map((a) => !FIRE.has(a));
  e.ability.forEach((a, i) => {
    if (a !== MELEE) return;
    const o = e.outcome[i];
    const d = e.taken[i] ?? 0;
    if (d > 0 && (o === "hit" || o === "block" || o === "crushing" || o === "crit")) landed.push(i);
    if (o === "crit") crits.push(i);
    if (o === "hit") normals.push(d);
  });
  const avgNormal = normals.length > 0 ? normals.reduce((a, b) => a + b, 0) / normals.length : tank.avgLandedMelee;
  return { t: e.t, dmg: e.taken, physical, landed, crits, swings: tank.swings, avgNormal, armor: tank.liveArmor, hp: tank.maxHP };
});

/** Small deterministic PRNG so results don't jitter between renders. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function worstWindow(t: number[], dmg: number[], seconds: number): number {
  let best = 0;
  let sum = 0;
  let j = 0;
  for (let i = 0; i < t.length; i++) {
    sum += dmg[i] ?? 0;
    while ((t[i] ?? 0) - (t[j] ?? 0) > seconds) {
      sum -= dmg[j] ?? 0;
      j++;
    }
    best = Math.max(best, sum);
  }
  return best;
}

function replay(f: Fight, s: Stats, seed: number): number[] {
  const scale = (1 - armorDR(s.armor)) / (1 - armorDR(f.armor));
  const dmg = f.dmg.map((d, i) => (f.physical[i] ? d * scale : d));
  for (const i of f.crits) dmg[i] = f.avgNormal * scale;
  const { crit, avoid } = defenseEffect(s.defense);
  if ((crit > 0 || avoid > 0) && f.landed.length > 0) {
    // Chances are per swing; spread them over the landed swings they can replace.
    const pAvoid = Math.min(1, (avoid * f.swings) / f.landed.length);
    const pCrit = Math.min(1 - pAvoid, (crit * f.swings) / f.landed.length);
    const rand = mulberry32(seed);
    for (const i of f.landed) {
      const r = rand();
      if (r < pAvoid) dmg[i] = 0;
      else if (r < pAvoid + pCrit) dmg[i] = 2 * f.avgNormal * scale;
    }
  }
  return dmg;
}

const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};

export interface Result {
  /** Worst-window damage in each logged fight, replayed against these stats. */
  bursts: number[];
  /** Median fight's worst-window damage divided by max health. */
  pressure: number;
  avgMeleeHit: number;
}

export function simulate(s: Stats, windowSec: number): Result {
  const seeds = s.defense !== CRIT_CAP_DEFENSE ? [1, 2, 3, 4] : [1];
  // The average hit comes from the same replayed swings as the bursts, so armor (per fight),
  // defense crits and defense avoidance all move it the same way they move the verdict.
  let meleeSum = 0;
  let meleeLanded = 0;
  const bursts = fights.map((f, fi) => {
    let total = 0;
    for (const seed of seeds) {
      const dmg = replay(f, s, seed * 7919 + fi);
      total += worstWindow(f.t, dmg, windowSec);
      for (const i of f.landed) {
        const d = dmg[i] ?? 0;
        if (d <= 0) continue; // avoided by extra defense
        meleeSum += d;
        meleeLanded++;
      }
    }
    return total / seeds.length;
  });
  return {
    bursts,
    pressure: median(bursts) / Math.max(1, s.hp),
    avgMeleeHit: meleeLanded > 0 ? meleeSum / meleeLanded : 0,
  };
}

/** What each logged warrior actually took: their own worst window over their own health. */
export function loggedPressure(windowSec: number): number[] {
  return fights.map((f) => worstWindow(f.t, f.dmg, windowSec) / Math.max(1, f.hp)).sort((a, b) => a - b);
}

export type Verdict = "comfortable" | "typical" | "edge" | "destroyed";

export interface Bands {
  p50: number;
  p90: number;
  max: number;
}

export function bandsFor(logged: number[]): Bands {
  const q = (p: number): number => logged[Math.min(logged.length - 1, Math.floor(p * (logged.length - 1)))] ?? 0;
  return { p50: q(0.5), p90: q(0.9), max: logged[logged.length - 1] ?? 0 };
}

export function verdictFor(pressure: number, b: Bands): Verdict {
  if (pressure <= b.p50) return "comfortable";
  if (pressure <= b.p90) return "typical";
  if (pressure <= b.max) return "edge";
  return "destroyed";
}
