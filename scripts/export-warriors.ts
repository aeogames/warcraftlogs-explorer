/**
 * Builds the anonymized dataset the Astro site renders: src/data/warriors.json.
 * No player names, guild names or report codes leave this script.
 *
 * Usage: pnpm export:warriors   (reads data/cache, no API calls)
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { CACHE_DIR, readAbilityNames, readCachedFight } from "./fetch-onyxia.ts";
import { armorReduction, median, tankFightsFrom } from "./analyze-onyxia.ts";
import type { Hit, TankFight } from "./analyze-onyxia.ts";

const MELEE = 1;
const OUT_FILE = new URL("../src/data/warriors.json", import.meta.url);

/** Outcome buckets used by the site, in combat-table order. */
const OUTCOMES = ["miss", "dodge", "parry", "block", "crit", "crushing", "hit"] as const;
type Outcome = (typeof OUTCOMES)[number];

function outcomeOf(hitType: number): Outcome | undefined {
  switch (hitType) {
    case 0:
      return "miss";
    case 7:
      return "dodge";
    case 8:
      return "parry";
    case 4:
      return "block";
    case 2:
      return "crit";
    case 15:
      return "crushing";
    case 1:
      return "hit";
    default:
      return undefined; // immune / resist: not part of the melee table
  }
}

type OutcomeCounts = Record<Outcome, number>;

function countOutcomes(hits: Hit[]): OutcomeCounts {
  const counts: OutcomeCounts = { miss: 0, dodge: 0, parry: 0, block: 0, crit: 0, crushing: 0, hit: 0 };
  for (const h of hits) {
    const o = outcomeOf(h.hitType);
    if (o) counts[o]++;
  }
  return counts;
}

const round = (n: number | undefined, digits = 0): number => {
  if (n === undefined || Number.isNaN(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const avg = (values: number[]): number => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
const meleeOf = (t: TankFight): Hit[] => t.hits.filter((h) => h.ability === MELEE);

/** Stable but meaningless ordering, so tank numbers don't leak ranking position or report identity. */
const shuffleKey = (t: TankFight): string => createHash("sha256").update(`${t.code}:${t.fightID}:${t.name}`).digest("hex");

async function main(): Promise<void> {
  const files = (await readdir(CACHE_DIR)).filter((f) => f.endsWith(".json"));
  const fights = await Promise.all(files.map((f) => readCachedFight(new URL(f, CACHE_DIR))));
  const names = await readAbilityNames();
  // "Accurate as of" = when the newest fight was pulled from Warcraft Logs, not when this export ran.
  const pulledAt = new Date(
    Math.max(...(await Promise.all(files.map(async (f) => (await stat(new URL(f, CACHE_DIR))).mtimeMs)))),
  );
  const mains = fights.flatMap(tankFightsFrom).filter((t) => t.isMainTank);
  // A tank with no readable max HP or armor can't be replayed: it would distort every verdict.
  const warriors = mains
    .filter((t) => t.className === "Warrior" && (t.maxHP ?? 0) > 0 && (t.liveArmor ?? 0) > 0)
    .sort((a, b) => shuffleKey(a).localeCompare(shuffleKey(b)));

  const abilityIDs = [...new Set(warriors.flatMap((t) => t.hits.map((h) => h.ability)))];
  const abilityName = (id: number): string => names.get(id) ?? `Spell ${id}`;

  const classComparison = ["Warrior", "Paladin", "Druid"].map((className) => {
    const group = mains.filter((t) => t.className === className);
    const swings = group.flatMap(meleeOf);
    return {
      className,
      tanks: group.length,
      swings: swings.length,
      outcomes: countOutcomes(swings),
      avgPerSwing: round(avg(swings.map((h) => h.taken))),
      avgPerLanded: round(avg(swings.filter((h) => h.taken > 0).map((h) => h.taken))),
    };
  });

  const abilities = abilityIDs
    .map((id) => {
      const landed = warriors.flatMap((t) => t.hits).filter((h) => h.ability === id && h.taken > 0);
      return {
        id,
        name: abilityName(id),
        landed: landed.length,
        avgTaken: round(avg(landed.map((h) => h.taken))),
        avgUnmitigated: round(avg(landed.map((h) => h.unmitigated).filter((u) => u > 0))),
        /** Every landed hit, for the drill-down histogram. */
        hits: landed.map((h) => round(h.taken)),
      };
    })
    .filter((a) => a.landed >= 20)
    .sort((a, b) => b.landed * b.avgTaken - a.landed * a.avgTaken);

  const tanks = warriors.map((t, i) => {
    const melee = meleeOf(t);
    const normal = melee.filter((h) => h.hitType === 1 && h.unmitigated > 0);
    // Parallel arrays keep the bundle small and give a plain, inferable JSON type.
    const events: { t: number[]; ability: number[]; outcome: string[]; taken: number[] } = { t: [], ability: [], outcome: [], taken: [] };
    for (const h of [...t.hits].sort((a, b) => a.t - b.t)) {
      // Zero-damage non-melee events (Bellowing Roar fears, resisted breaths, dodged cleaves) aren't avoided swings.
      if (h.ability !== MELEE && h.taken <= 0) continue;
      events.t.push(round(h.t, 1));
      events.ability.push(h.ability);
      events.outcome.push(h.ability === MELEE ? (outcomeOf(h.hitType) ?? "other") : "spell");
      events.taken.push(round(h.taken));
    }
    return {
      id: `Warrior ${String(i + 1).padStart(3, "0")}`,
      durationSec: round(t.durationSec),
      maxHP: round(t.maxHP),
      liveArmor: round(t.liveArmor),
      pullArmor: round(t.stats.armor),
      stamina: round(t.stats.stamina),
      agility: round(t.stats.agility),
      strength: round(t.stats.strength),
      armorReduction: round(t.liveArmor ? armorReduction(t.liveArmor) : 0, 4),
      observedMitigation: round(normal.length ? 1 - avg(normal.map((h) => h.taken)) / avg(normal.map((h) => h.unmitigated)) : 0, 4),
      swings: melee.length,
      outcomes: countOutcomes(melee),
      avgLandedMelee: round(avg(melee.filter((h) => h.taken > 0).map((h) => h.taken))),
      avgPerSwing: round(avg(melee.map((h) => h.taken))),
      totalTaken: round(t.hits.reduce((a, h) => a + h.taken, 0)),
      events,
    };
  });

  const dataset = {
    generatedAt: new Date().toISOString().slice(0, 10),
    pulledAt: pulledAt.toISOString().slice(0, 10),
    encounter: { id: 251084, name: "Onyxia", zone: "WoW Forever" },
    sample: { kills: fights.length, mainTanks: mains.length, warriors: warriors.length },
    medians: {
      maxHP: round(median(tanks.map((t) => t.maxHP).filter((v) => v > 0))),
      liveArmor: round(median(tanks.map((t) => t.liveArmor).filter((v) => v > 0))),
      stamina: round(median(tanks.map((t) => t.stamina).filter((v) => v > 0))),
    },
    abilityNames: Object.fromEntries(abilityIDs.map((id) => [String(id), abilityName(id)])),
    classComparison,
    abilities,
    tanks,
  };

  await mkdir(new URL(".", OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(dataset));
  const kb = Buffer.byteLength(JSON.stringify(dataset)) / 1024;
  console.log(`wrote ${tanks.length} warriors, ${abilities.length} abilities → src/data/warriors.json (${kb.toFixed(0)} KiB)`);
}

await main();
