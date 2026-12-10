/**
 * Pulls Onyxia (encounter 251084) kills from the speed rankings and caches, per fight:
 * players, combatant info (stats), and every damage event Onyxia dealt.
 *
 * Usage: pnpm fetch:onyxia [pages]   (50 fights per rankings page)
 */
import { mkdir, readFile, rename, writeFile, access } from "node:fs/promises";
import { gql } from "graphql-request";
import type { GraphQLClient } from "graphql-request";
import { createClient } from "./client.ts";
import { getArray, getNumber, getRecord, getString, records } from "./json.ts";
import type { JsonRecord } from "./json.ts";

export const ENCOUNTER_ID = 251084;
export const ONYXIA_GAME_ID = 10184;
export const CACHE_DIR = new URL("../data/cache/", import.meta.url);
export const ABILITIES_FILE = new URL("../data/abilities.json", import.meta.url);

interface FightRef {
  code: string;
  fightID: number;
  guild: string | undefined;
  durationMs: number;
}

export interface CachedFight {
  ref: FightRef;
  fight: { startTime: number; endTime: number };
  onyxiaIDs: number[];
  players: JsonRecord[];
  playerDetails: JsonRecord;
  combatantInfo: JsonRecord[];
  damage: JsonRecord[];
}

const RANKINGS = gql`
  query ($encounter: Int!, $page: Int!) {
    rateLimitData { limitPerHour pointsSpentThisHour }
    worldData { encounter(id: $encounter) { fightRankings(metric: speed, page: $page) } }
  }
`;

const REPORT_META = gql`
  query ($code: String!, $fights: [Int]!) {
    reportData {
      report(code: $code) {
        fights(fightIDs: $fights) { id startTime endTime }
        npcs: masterData { actors(type: "NPC") { id gameID } }
        players: masterData { actors(type: "Player") { id name subType } }
        playerDetails(fightIDs: $fights)
        combatantInfo: events(fightIDs: $fights, dataType: CombatantInfo, limit: 1000) { data }
      }
    }
  }
`;

const DAMAGE_PAGE = gql`
  query ($code: String!, $fights: [Int]!, $source: Int!, $start: Float!, $end: Float!) {
    reportData {
      report(code: $code) {
        events(
          fightIDs: $fights
          dataType: DamageDone
          hostilityType: Enemies
          sourceID: $source
          includeResources: true
          startTime: $start
          endTime: $end
          limit: 10000
        ) { data nextPageTimestamp }
      }
    }
  }
`;

async function listFights(client: GraphQLClient, pages: number): Promise<FightRef[]> {
  const seen = new Set<string>();
  const refs: FightRef[] = [];
  for (let page = 1; page <= pages; page++) {
    const res = await client.request<unknown>(RANKINGS, { encounter: ENCOUNTER_ID, page });
    if (page === 1) console.log("rate limit:", JSON.stringify(getRecord(res, "rateLimitData")));
    const rankings = getRecord(getRecord(getRecord(res, "worldData"), "encounter"), "fightRankings");
    for (const r of records(getArray(rankings, "rankings"))) {
      const report = getRecord(r, "report");
      const code = getString(report, "code");
      const fightID = getNumber(report, "fightID");
      if (code === undefined || fightID === undefined) continue;
      const key = `${code}-${fightID}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const guild = r["guild"];
      refs.push({
        code,
        fightID,
        guild: guild !== null && typeof guild === "object" && "name" in guild && typeof guild.name === "string" ? guild.name : undefined,
        durationMs: getNumber(r, "duration") ?? 0,
      });
    }
    if (rankings["hasMorePages"] !== true) break;
  }
  return refs;
}

async function fetchFight(client: GraphQLClient, ref: FightRef): Promise<CachedFight> {
  const meta = await client.request<unknown>(REPORT_META, { code: ref.code, fights: [ref.fightID] });
  const report = getRecord(getRecord(meta, "reportData"), "report");
  const fightRec = records(getArray(report, "fights"))[0];
  const startTime = fightRec ? getNumber(fightRec, "startTime") : undefined;
  const endTime = fightRec ? getNumber(fightRec, "endTime") : undefined;
  if (startTime === undefined || endTime === undefined) throw new Error(`Fight ${ref.fightID} missing in ${ref.code}`);

  const onyxiaIDs = records(getArray(getRecord(report, "npcs"), "actors"))
    .filter((a) => getNumber(a, "gameID") === ONYXIA_GAME_ID)
    .map((a) => getNumber(a, "id"))
    .filter((id): id is number => id !== undefined);

  const damage: JsonRecord[] = [];
  for (const source of onyxiaIDs) {
    let cursor: number | null = startTime;
    while (cursor !== null) {
      const res = await client.request<unknown>(DAMAGE_PAGE, {
        code: ref.code,
        fights: [ref.fightID],
        source,
        start: cursor,
        end: endTime,
      });
      const events = getRecord(getRecord(getRecord(res, "reportData"), "report"), "events");
      damage.push(...records(getArray(events, "data")));
      const next = events["nextPageTimestamp"];
      cursor = typeof next === "number" ? next : null;
    }
  }

  const playerDetailsRoot = getRecord(report, "playerDetails");
  return {
    ref,
    fight: { startTime, endTime },
    onyxiaIDs,
    players: records(getArray(getRecord(report, "players"), "actors")),
    playerDetails: getRecord(getRecord(playerDetailsRoot, "data"), "playerDetails"),
    combatantInfo: records(getArray(getRecord(report, "combatantInfo"), "data")),
    damage,
  };
}

const ABILITIES = gql`
  query ($code: String!) {
    reportData { report(code: $code) { masterData { abilities { gameID name } } } }
  }
`;

/** Onyxia's ability ids are the same in every report, so a handful of reports is enough to name them. */
async function saveAbilityNames(client: GraphQLClient, refs: FightRef[]): Promise<void> {
  if (refs.length === 0) return;
  // Merge into what's already known rather than rebuilding from this run's reports alone.
  const names: Record<string, string> = Object.fromEntries(
    [...(await readAbilityNames().catch(() => new Map<number, string>())).entries()].map(([id, name]) => [String(id), name]),
  );
  for (const ref of refs) {
    const res = await client.request<unknown>(ABILITIES, { code: ref.code });
    const abilities = getArray(getRecord(getRecord(getRecord(res, "reportData"), "report"), "masterData"), "abilities");
    for (const a of records(abilities)) {
      const id = getNumber(a, "gameID");
      const name = getString(a, "name");
      if (id !== undefined && name !== undefined) names[String(id)] = name;
    }
  }
  await writeFile(ABILITIES_FILE, JSON.stringify(names));
}

export async function readAbilityNames(): Promise<Map<number, string>> {
  const parsed: unknown = JSON.parse(await readFile(ABILITIES_FILE, "utf8"));
  const names = new Map<number, string>();
  if (parsed === null || typeof parsed !== "object") return names;
  for (const [id, name] of Object.entries(parsed)) if (typeof name === "string") names.set(Number(id), name);
  return names;
}

async function exists(url: URL): Promise<boolean> {
  try {
    await access(url);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const pages = Number(process.argv[2] ?? "2");
  if (!Number.isInteger(pages) || pages < 1) throw new Error(`pages must be a positive integer, got "${process.argv[2]}"`);
  await mkdir(CACHE_DIR, { recursive: true });
  const client = await createClient();
  const refs = await listFights(client, pages);
  console.log(`${refs.length} unique fights from ${pages} rankings page(s)`);

  let fetched = 0;
  for (const ref of refs) {
    const file = new URL(`${ref.code}-${ref.fightID}.json`, CACHE_DIR);
    if (await exists(file)) continue;
    try {
      const data = await fetchFight(client, ref);
      // Write then rename, so an interrupted run never leaves a truncated file that later runs would skip.
      const tmp = new URL(`${ref.code}-${ref.fightID}.json.tmp`, CACHE_DIR);
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, file);
      fetched++;
      process.stdout.write(`\rfetched ${fetched} (${ref.code}#${ref.fightID}, ${data.damage.length} events)   `);
    } catch (err) {
      console.error(`\nfailed ${ref.code}#${ref.fightID}:`, err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }
  console.log(`\ndone; fetched ${fetched} new fights`);
  await saveAbilityNames(client, refs.slice(0, 5));
  const rate = await client.request<unknown>(gql`{ rateLimitData { pointsSpentThisHour } }`);
  console.log("rate limit after:", JSON.stringify(rate));
}

if (import.meta.main) {
  await main();
}

export async function readCachedFight(file: URL): Promise<CachedFight> {
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  if (!isCachedFight(parsed)) throw new Error(`Bad cache file ${file.pathname}`);
  return parsed;
}

function isCachedFight(value: unknown): value is CachedFight {
  return (
    value !== null &&
    typeof value === "object" &&
    "ref" in value &&
    "fight" in value &&
    "onyxiaIDs" in value &&
    "players" in value &&
    "playerDetails" in value &&
    "combatantInfo" in value &&
    "damage" in value &&
    Array.isArray(value.damage) &&
    Array.isArray(value.players) &&
    Array.isArray(value.combatantInfo)
  );
}
