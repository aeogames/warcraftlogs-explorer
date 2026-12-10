/**
 * Aggregates cached Onyxia fights (see fetch-onyxia.ts) into tank damage-taken and stat summaries.
 * Writes data/onyxia-tanks.md and data/onyxia-tanks.json.
 */
import { readdir, writeFile } from "node:fs/promises";
import { CACHE_DIR, readAbilityNames, readCachedFight } from "./fetch-onyxia.ts";
import type { CachedFight } from "./fetch-onyxia.ts";
import { getNumber, getString, records } from "./json.ts";
import type { JsonRecord } from "./json.ts";

const MELEE_ABILITY = 1;
/** A player must eat this many Onyxia auto-attack swings in a fight to count as one of her tanks. */
const MIN_TANK_SWINGS = 15;

export const HIT_TYPE_LABELS: Record<number, string> = {
  0: "miss",
  1: "hit",
  2: "crit",
  4: "block",
  7: "dodge",
  8: "parry",
  10: "immune",
  14: "resist",
  15: "crushing",
};
const hitLabel = (hitType: number): string => HIT_TYPE_LABELS[hitType] ?? `unknown(${hitType})`;


export interface Hit {
  /** Seconds since pull. */
  t: number;
  ability: number;
  hitType: number;
  taken: number; // amount + absorbed: what landed on the tank, including shield absorbs
  unmitigated: number;
  armor: number | undefined;
  maxHP: number | undefined;
}

export interface TankFight {
  code: string;
  fightID: number;
  guild: string | undefined;
  name: string;
  className: string;
  spec: string;
  durationSec: number;
  meleeSwings: number;
  isMainTank: boolean;
  hits: Hit[];
  stats: { strength?: number; agility?: number; stamina?: number; armor?: number };
  liveArmor: number | undefined;
  maxHP: number | undefined;
  auras: string[];
  /** Equipped item ids at pull (0 = empty slot excluded). */
  gear: { id: number; enchant: number | undefined }[];
}

export function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  if (hi === undefined) return undefined;
  return sorted.length % 2 === 0 && lo !== undefined ? (lo + hi) / 2 : hi;
}

function quantile(values: number[], q: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

const mean = (values: number[]): number | undefined =>
  values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0) / values.length;

const fmt = (n: number | undefined, digits = 0): string =>
  n === undefined ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const pct = (n: number, d: number): string => (d === 0 ? "–" : `${((100 * n) / d).toFixed(1)}%`);

function specFor(fight: CachedFight, playerID: number): string {
  for (const role of ["tanks", "healers", "dps"]) {
    const list = fight.playerDetails[role];
    if (!Array.isArray(list)) continue;
    for (const p of records(list)) {
      if (getNumber(p, "id") !== playerID) continue;
      const specs = p["specs"];
      const spec = Array.isArray(specs) ? records(specs)[0] : undefined;
      return spec ? (getString(spec, "spec") ?? "?") : "?";
    }
  }
  return "?";
}

export function tankFightsFrom(fight: CachedFight): TankFight[] {
  const onyxia = new Set(fight.onyxiaIDs);
  const byTarget = new Map<number, JsonRecord[]>();
  for (const e of fight.damage) {
    const source = getNumber(e, "sourceID");
    const target = getNumber(e, "targetID");
    if (source === undefined || target === undefined || !onyxia.has(source)) continue;
    const list = byTarget.get(target) ?? [];
    list.push(e);
    byTarget.set(target, list);
  }

  const swingsOf = (events: JsonRecord[]): number =>
    events.filter((e) => getNumber(e, "abilityGameID") === MELEE_ABILITY).length;
  const candidates = [...byTarget.entries()].filter(([, events]) => swingsOf(events) >= MIN_TANK_SWINGS);
  const mainTankID = candidates.reduce<[number, number] | undefined>((best, [id, events]) => {
    const swings = swingsOf(events);
    return best === undefined || swings > best[1] ? [id, swings] : best;
  }, undefined)?.[0];

  return candidates.map(([playerID, events]) => {
    const player = fight.players.find((p) => getNumber(p, "id") === playerID);
    const info = fight.combatantInfo.find((c) => getNumber(c, "sourceID") === playerID);
    const hits: Hit[] = events.map((e) => ({
      t: ((getNumber(e, "timestamp") ?? fight.fight.startTime) - fight.fight.startTime) / 1000,
      ability: getNumber(e, "abilityGameID") ?? -1,
      hitType: getNumber(e, "hitType") ?? -1,
      taken: (getNumber(e, "amount") ?? 0) + (getNumber(e, "absorbed") ?? 0),
      unmitigated: getNumber(e, "unmitigatedAmount") ?? 0,
      armor: getNumber(e, "armor"),
      maxHP: getNumber(e, "maxHitPoints"),
    }));
    const armors = hits.map((h) => h.armor).filter((a): a is number => a !== undefined && a > 0);
    const hps = hits.map((h) => h.maxHP).filter((a): a is number => a !== undefined && a > 0);
    return {
      code: fight.ref.code,
      fightID: fight.ref.fightID,
      guild: fight.ref.guild,
      name: player ? (getString(player, "name") ?? "?") : "?",
      className: player ? (getString(player, "subType") ?? "?") : "?",
      spec: specFor(fight, playerID),
      durationSec: (fight.fight.endTime - fight.fight.startTime) / 1000,
      meleeSwings: swingsOf(events),
      isMainTank: playerID === mainTankID,
      hits,
      stats: info
        ? {
            strength: getNumber(info, "strength"),
            agility: getNumber(info, "agility"),
            stamina: getNumber(info, "stamina"),
            armor: getNumber(info, "armor"),
          }
        : {},
      liveArmor: median(armors),
      gear:
        info && Array.isArray(info["gear"])
          ? records(info["gear"])
              .map((g) => ({ id: getNumber(g, "id") ?? 0, enchant: getNumber(g, "permanentEnchant") }))
              .filter((g) => g.id > 0)
          : [],
      auras: info && Array.isArray(info["auras"]) ? records(info["auras"]).map((a) => getString(a, "name")).filter((n): n is string => n !== undefined) : [],
      // Median, not max: temporary-HP effects (Last Stand, etc.) briefly raise maxHitPoints.
      maxHP: median(hps),
    };
  });
}

/** Vanilla armor DR against a level-63 attacker. */
export const armorReduction = (armor: number): number => armor / (armor + 400 + 85 * (63 + 4.5 * (63 - 59)));

function outcomeTable(tanks: TankFight[]): { counts: Map<string, number>; total: number } {
  const counts = new Map<string, number>();
  let total = 0;
  for (const t of tanks)
    for (const h of t.hits) {
      if (h.ability !== MELEE_ABILITY) continue;
      counts.set(hitLabel(h.hitType), (counts.get(hitLabel(h.hitType)) ?? 0) + 1);
      total++;
    }
  return { counts, total };
}

/**
 * Vanilla vs a +3 level boss (weapon skill 315), each defense point moves miss and crit-taken by 0.04%:
 *   miss% = 5 + (def - 315) * 0.04      crit% = 5 - (def - 315) * 0.04  (crit floors at 0 => 440 "uncrittable")
 * Only meaningful pooled; assumes Forever keeps vanilla tables.
 */
const defenseFromMissRate = (missRate: number): number => 315 + (missRate * 100 - 5) / 0.04;
const defenseFromCritRate = (critRate: number): number => 315 + (5 - critRate * 100) / 0.04;

async function main(): Promise<void> {
  const files = (await readdir(CACHE_DIR)).filter((f) => f.endsWith(".json"));
  const fights = await Promise.all(files.map((f) => readCachedFight(new URL(f, CACHE_DIR))));
  const names = await readAbilityNames();

  const tanks = fights.flatMap(tankFightsFrom);
  const mains = tanks.filter((t) => t.isMainTank);
  const out: string[] = [];
  const json: Record<string, unknown> = {};

  out.push(`# Onyxia (WoW Forever) — tank damage taken & stats`, "");
  out.push(
    `Sample: ${fights.length} kills from the top of the encounter's **speed** rankings ` +
      `(fastest kills, so skewed toward well-geared guilds). ` +
      `${tanks.length} tank-fights (players taking ≥${MIN_TANK_SWINGS} Onyxia auto-attacks), ` +
      `${mains.length} of them the fight's main tank (most swings).`,
    "",
  );

  // --- hit type verification ---
  const melee = tanks.flatMap((t) => t.hits.filter((h) => h.ability === MELEE_ABILITY));
  const normalUnmit = mean(melee.filter((h) => h.hitType === 1).map((h) => h.unmitigated));
  const normalTaken = mean(melee.filter((h) => h.hitType === 1).map((h) => h.taken));
  const crushTaken = mean(melee.filter((h) => h.hitType === 15).map((h) => h.taken));
  const crushUnmit = mean(melee.filter((h) => h.hitType === 15).map((h) => h.unmitigated));
  const resistNonZero = tanks.flatMap((t) => t.hits).filter((h) => h.hitType === 14 && h.taken > 0).length;
  out.push(`## Hit-type sanity check`, "");
  out.push(
    `- hitType 15 vs 1 on melee: taken ratio ${fmt(crushTaken && normalTaken ? crushTaken / normalTaken : undefined, 2)}x (≈1.5x ⇒ crushing blow). ` +
      `Unmitigated ratio is ${fmt(crushUnmit && normalUnmit ? crushUnmit / normalUnmit : undefined, 2)}x, i.e. \`unmitigatedAmount\` is recorded before the crush/crit multiplier.`,
    `- hitType 14 events with damage > 0: ${resistNonZero} (0 ⇒ full resist).`,
    "",
  );

  // --- per-ability damage on tanks ---
  out.push(`## Average hit on tanks, by Onyxia ability (landed hits only)`, "");
  out.push(`"Taken" = amount + absorbed. Mitigation = 1 − taken / unmitigated (armor, stance, block, partial resists). ` +
    `Because \`unmitigatedAmount\` is pre-crush/crit, physical rows understate true mitigation slightly; the stats table below computes it on normal hits only.`, "");
  out.push(`| Ability | Landed hits | Avg taken | Median taken | Avg unmitigated | Mitigation | p95 taken | Max taken |`);
  out.push(`|---|---:|---:|---:|---:|---:|---:|---:|`);
  const landedTypes = new Set([1, 2, 4, 15]);
  const abilityRows: Record<string, unknown>[] = [];
  const byAbility = new Map<number, Hit[]>();
  for (const h of tanks.flatMap((t) => t.hits)) {
    if (!landedTypes.has(h.hitType) || h.taken <= 0) continue;
    const list = byAbility.get(h.ability) ?? [];
    list.push(h);
    byAbility.set(h.ability, list);
  }
  for (const [ability, hits] of [...byAbility.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const taken = hits.map((h) => h.taken);
    const unmit = hits.map((h) => h.unmitigated).filter((u) => u > 0);
    const t = mean(taken) ?? 0;
    const u = mean(unmit) ?? 0;
    const row = {
      ability: names.get(ability) ?? `spell ${ability}`,
      abilityID: ability,
      landed: hits.length,
      avgTaken: t,
      medianTaken: median(taken),
      avgUnmitigated: u,
      mitigation: u > 0 ? 1 - t / u : undefined,
      p95Taken: quantile(taken, 0.95),
      maxTaken: taken.reduce((a, b) => Math.max(a, b), 0),
    };
    abilityRows.push(row);
    out.push(
      `| ${row.ability} (${ability}) | ${row.landed} | ${fmt(row.avgTaken)} | ${fmt(row.medianTaken)} | ${fmt(row.avgUnmitigated)} | ` +
        `${row.mitigation === undefined ? "–" : `${(row.mitigation * 100).toFixed(1)}%`} | ${fmt(row.p95Taken)} | ${fmt(row.maxTaken)} |`,
    );
  }
  json["abilities"] = abilityRows;
  out.push("");

  // --- melee by outcome, main tanks, split by class (blocks vs hits otherwise compare different classes) ---
  const classes = [...new Set(mains.map((t) => t.className))].sort();
  out.push(`## Onyxia melee on main tanks, by outcome and class`, "");
  out.push(`Each cell: share of that class's swings · avg damage taken for that outcome.`, "");
  out.push(`| Outcome | ${classes.join(" | ")} |`, `|---|${classes.map(() => "---:").join("|")}|`);
  const mainMelee = mains.flatMap((t) => t.hits.filter((h) => h.ability === MELEE_ABILITY));
  const outcomeOrder = ["miss", "dodge", "parry", "block", "crit", "crushing", "hit", "immune"];
  for (const label of outcomeOrder) {
    const cells = classes.map((cls) => {
      const swings = mains.filter((t) => t.className === cls).flatMap((t) => t.hits.filter((h) => h.ability === MELEE_ABILITY));
      const matching = swings.filter((h) => hitLabel(h.hitType) === label);
      const avg = mean(matching.map((h) => h.taken));
      return `${pct(matching.length, swings.length)}${avg ? ` · ${fmt(avg)}` : ""}`;
    });
    out.push(`| ${label} | ${cells.join(" | ")} |`);
  }
  out.push("");
  out.push(`| Class | Avg taken per swing (incl. avoided) | Avg taken per landed swing |`, `|---|---:|---:|`);
  for (const cls of classes) {
    const swings = mains.filter((t) => t.className === cls).flatMap((t) => t.hits.filter((h) => h.ability === MELEE_ABILITY));
    out.push(`| ${cls} | ${fmt(mean(swings.map((h) => h.taken)))} | ${fmt(mean(swings.filter((h) => h.taken > 0).map((h) => h.taken)))} |`);
  }
  const landedMain = mainMelee.filter((h) => h.taken > 0);
  const totalMainDuration = mains.reduce((a, t) => a + t.durationSec, 0);
  out.push(
    "",
    `- Avg melee damage per **swing** (incl. avoided): ${fmt(mean(mainMelee.map((h) => h.taken)))}; per **landed** swing: ${fmt(mean(landedMain.map((h) => h.taken)))}.`,
    `- Swings per main tank per fight: ${fmt(mean(mains.map((t) => t.meleeSwings)), 1)} (fights avg ${fmt(totalMainDuration / Math.max(1, mains.length), 0)}s, ` +
      `but the MT only tanks P1 + P3).`,
    "",
  );

  // --- outcomes by class (main tanks) ---
  out.push(`## Melee outcome rates by main-tank class (pooled)`, "");
  out.push(`| Class | Tanks | Swings | Miss | Dodge | Parry | Block | Crit | Crush | Normal hit |`, `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`);
  const classOutcomes: Record<string, unknown> = {};
  for (const cls of classes) {
    const group = mains.filter((t) => t.className === cls);
    const { counts, total } = outcomeTable(group);
    const c = (k: string): number => counts.get(k) ?? 0;
    classOutcomes[cls] = { tanks: group.length, swings: total, ...Object.fromEntries(counts) };
    out.push(
      `| ${cls} | ${group.length} | ${total} | ${pct(c("miss"), total)} | ${pct(c("dodge"), total)} | ${pct(c("parry"), total)} | ` +
        `${pct(c("block"), total)} | ${pct(c("crit"), total)} | ${pct(c("crushing"), total)} | ${pct(c("hit"), total)} |`,
    );
  }
  json["outcomesByClass"] = classOutcomes;
  out.push("");

  // --- stats ---
  out.push(`## Main-tank stats (median [p25–p75])`, "");
  out.push(
    `Armor (live) and max HP are read from the damage events themselves, so they include buffs active during the fight. ` +
      `Str/Agi/Sta/armor (pull) come from the CombatantInfo snapshot at pull. ` +
      `Defense skill, dodge/parry/block % are **not** exposed by the API (those fields come back as 0).`,
    "",
  );
  out.push(`| Class | Tanks | Max HP | Armor (live) | Armor (pull) | Stamina | Agility | Strength | Armor DR vs lvl 63 | Observed melee mitigation |`);
  out.push(`|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`);
  const iqr = (values: number[]): string =>
    values.length === 0 ? "–" : `${fmt(median(values))} [${fmt(quantile(values, 0.25))}–${fmt(quantile(values, 0.75))}]`;
  const defined = (values: (number | undefined)[]): number[] => values.filter((v): v is number => v !== undefined && v > 0);
  const statRows: Record<string, unknown>[] = [];
  for (const cls of [...classes, "All (class mix)"]) {
    const group = cls === "All (class mix)" ? mains : mains.filter((t) => t.className === cls);
    const armor = defined(group.map((t) => t.liveArmor));
    const meleeHits = group.flatMap((t) => t.hits.filter((h) => h.ability === MELEE_ABILITY && h.hitType === 1 && h.unmitigated > 0));
    const observed = 1 - (mean(meleeHits.map((h) => h.taken)) ?? 0) / (mean(meleeHits.map((h) => h.unmitigated)) ?? 1);
    const medArmor = median(armor);
    statRows.push({
      className: cls,
      tanks: group.length,
      maxHP: median(defined(group.map((t) => t.maxHP))),
      liveArmor: medArmor,
      stamina: median(defined(group.map((t) => t.stats.stamina))),
      agility: median(defined(group.map((t) => t.stats.agility))),
      strength: median(defined(group.map((t) => t.stats.strength))),
      observedMeleeMitigation: observed,
    });
    out.push(
      `| ${cls} | ${group.length} | ${iqr(defined(group.map((t) => t.maxHP)))} | ${iqr(armor)} | ${iqr(defined(group.map((t) => t.stats.armor)))} | ` +
        `${iqr(defined(group.map((t) => t.stats.stamina)))} | ${iqr(defined(group.map((t) => t.stats.agility)))} | ${iqr(defined(group.map((t) => t.stats.strength)))} | ` +
        `${medArmor === undefined ? "–" : `${(armorReduction(medArmor) * 100).toFixed(1)}%`} | ${(observed * 100).toFixed(1)}% |`,
    );
  }
  json["statsByClass"] = statRows;
  out.push("");

  // --- inferred defense ---
  out.push(`## Inferred defense skill (pooled, rough)`, "");
  out.push(
    `Vanilla rules vs a level-63 boss: miss% = 5% + (def − 315) × 0.04%, crit% = 5% − (def − 315) × 0.04%. ` +
      `Pooled over all main-tank swings per class, so it's the average tank's defense. ` +
      `Assumes Forever keeps vanilla combat tables; runes/talents (Vanguard, Shieldsworn, Survival of the Fittest for druids' crit) skew this. ` +
      `The two routes disagree by far more than sampling error, so the vanilla model doesn't fit cleanly: treat the implied values ` +
      `as a wide, unreliable range, not a measurement. Miss route can be inflated by hit-reduction debuffs on Onyxia; crit route by crit-reduction talents/runes. ` +
      `Untried alternative: sum defense from gear + enchant IDs in CombatantInfo against an item DB (Forever's custom item IDs make that uncertain).`,
    "",
  );
  out.push(`| Class | Swings | Miss rate | Crit rate | Tanks taking 0 crits | Implied defense range |`, `|---|---:|---:|---:|---:|---:|`);
  for (const cls of classes) {
    const { counts, total } = outcomeTable(mains.filter((t) => t.className === cls));
    const miss = (counts.get("miss") ?? 0) / Math.max(1, total);
    const crit = (counts.get("crit") ?? 0) / Math.max(1, total);
    const group = mains.filter((t) => t.className === cls);
    const zeroCrit = group.filter((t) => !t.hits.some((h) => h.ability === MELEE_ABILITY && h.hitType === 2)).length;
    const fromMiss = defenseFromMissRate(miss);
    const fromCrit = Math.min(440, defenseFromCritRate(crit));
    const se = Math.sqrt((miss * (1 - miss)) / Math.max(1, total));
    out.push(
      `| ${cls} | ${total} | ${(miss * 100).toFixed(2)}% ± ${(se * 100).toFixed(2)} | ${(crit * 100).toFixed(2)}% | ` +
        `${pct(zeroCrit, group.length)} of ${group.length} | ~${fmt(Math.min(fromMiss, fromCrit))}–${fmt(Math.max(fromMiss, fromCrit))} (miss ±${fmt((se * 100) / 0.04)}) |`,
    );
  }
  out.push("");

  // --- per-tank listing ---
  out.push(`## Per main tank`, "");
  out.push(`| Report | Guild | Tank | Class/Spec | Swings | Avoided | Avg landed melee | Max HP | Armor |`, `|---|---|---|---|---:|---:|---:|---:|---:|`);
  for (const t of [...mains].sort((a, b) => a.className.localeCompare(b.className))) {
    const m = t.hits.filter((h) => h.ability === MELEE_ABILITY);
    const avoided = m.filter((h) => h.hitType === 0 || h.hitType === 7 || h.hitType === 8).length;
    out.push(
      `| [${t.code}#${t.fightID}](https://forever.warcraftlogs.com/reports/${t.code}?fight=${t.fightID}) | ${t.guild ?? ""} | ${t.name} | ${t.className}/${t.spec} | ` +
        `${t.meleeSwings} | ${pct(avoided, m.length)} | ${fmt(mean(m.filter((h) => h.taken > 0).map((h) => h.taken)))} | ${fmt(t.maxHP)} | ${fmt(t.liveArmor)} |`,
    );
  }
  json["tanks"] = tanks.map(({ hits, ...rest }) => ({ ...rest, hits: hits.length }));

  const outDir = new URL("../data/", import.meta.url);
  await writeFile(new URL("onyxia-tanks.md", outDir), out.join("\n") + "\n");
  await writeFile(new URL("onyxia-tanks.json", outDir), JSON.stringify(json, null, 2));
  console.log(out.slice(0, 80).join("\n"));
}

if (import.meta.main) await main();
