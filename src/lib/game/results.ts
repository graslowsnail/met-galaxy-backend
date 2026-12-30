import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { gamePlayers, gameResults } from "../../db/schema.js";
import { gameDataDir } from "./data.js";

// Par stays hidden until this many different players have finished a puzzle.
export const PAR_MIN_PLAYERS = 100;
const LEADERBOARD_SIZE = 10;

export type PuzzleKey = { date: string; offset: number };
type Finish = { browserId: string; userId: string | null; clicks: number; moves: { id: number; kind: "step" | "back" }[] };

const forPuzzle = ({ date, offset }: PuzzleKey) => and(eq(gameResults.puzzleDate, date), eq(gameResults.puzzleOffset, offset));

// Demo data is for looking at the screens only. It is loaded only with GAME_DEMO=1 and never saved.
const demoFile = path.join(gameDataDir, "results.demo.json");
const demo: Record<string, { clicks: number }[]> =
  process.env.GAME_DEMO === "1" && fs.existsSync(demoFile) ? JSON.parse(fs.readFileSync(demoFile, "utf8")) : {};

export async function clicksOnFile(puzzle: PuzzleKey, player: { browserId: string; userId: string | null }): Promise<number | null> {
  const [row] = await db.select({ clicks: gameResults.clicks }).from(gameResults)
    .where(and(forPuzzle(puzzle), player.userId ? eq(gameResults.userId, player.userId) : eq(gameResults.browserId, player.browserId)))
    .orderBy(asc(gameResults.id)).limit(1);
  return row?.clicks ?? null;
}

/** Saves a finish and returns the score that counts, which is always the player's first. */
export async function record(puzzle: PuzzleKey, finish: Finish): Promise<{ clicks: number; added: boolean }> {
  const { browserId, userId, clicks, moves } = finish;
  const known = await clicksOnFile(puzzle, finish);
  if (known !== null) return { clicks: known, added: false };

  // Someone who finished as a guest and then signed in keeps that score.
  if (userId) {
    const [claimed] = await db.update(gameResults).set({ userId })
      .where(and(forPuzzle(puzzle), eq(gameResults.browserId, browserId), isNull(gameResults.userId)))
      .returning({ clicks: gameResults.clicks });
    if (claimed) return { clicks: claimed.clicks, added: false };
  }

  const added = await db.insert(gameResults)
    .values({ puzzleDate: puzzle.date, puzzleOffset: puzzle.offset, browserId, userId, clicks, moves })
    .onConflictDoNothing().returning({ clicks: gameResults.clicks });
  if (added.length) return { clicks, added: true };
  // The same finish arrived twice at once and the other request saved it.
  return { clicks: (await clicksOnFile(puzzle, finish)) ?? clicks, added: false };
}

export async function statsFor(puzzle: PuzzleKey, yourClicks: number | null = null) {
  const demoClicks = (demo[`${puzzle.date}:${puzzle.offset}`] ?? []).map((e) => e.clicks);
  // Par is the rounded average of the first players to finish, so it never moves once it appears.
  const [rows, [first]] = await Promise.all([
    db.select({ clicks: gameResults.clicks, players: sql<number>`count(*)::int` })
      .from(gameResults).where(forPuzzle(puzzle)).groupBy(gameResults.clicks),
    db.execute<{ par: number | null }>(sql`
      SELECT round(avg(clicks))::int AS par FROM (
        SELECT ${gameResults.clicks} FROM ${gameResults} WHERE ${forPuzzle(puzzle)}
        ORDER BY ${gameResults.id} LIMIT ${PAR_MIN_PLAYERS}
      ) AS first_finishes`),
  ]);

  const histogram: Record<number, number> = {};
  for (const { clicks, players } of rows) histogram[clicks] = players;
  for (const clicks of demoClicks) histogram[clicks] = (histogram[clicks] ?? 0) + 1;

  const counts = Object.entries(histogram).map(([clicks, n]) => [Number(clicks), n] as const);
  const players = counts.reduce((s, [, n]) => s + n, 0);
  const mean = counts.reduce((s, [clicks, n]) => s + clicks * n, 0) / Math.max(1, players);
  const worse = yourClicks === null ? null : counts.reduce((s, [clicks, n]) => s + (clicks > yourClicks ? n : 0), 0);
  return {
    players,
    par: players < PAR_MIN_PLAYERS ? null : demoClicks.length ? Math.round(mean) : first?.par ?? null,
    parUnlockAt: PAR_MIN_PLAYERS,
    histogram,
    average: players ? Math.round(mean * 10) / 10 : null,
    yourClicks,
    betterThanPct: worse === null || players < 2 ? null : Math.floor((100 * worse) / players) /* round down: never claim 100% */,
    synthetic: demoClicks.length > 0,
  };
}

/** Today's best named players, plus the signed-in player's own place when it is lower down. */
export async function leaderboardFor(puzzle: PuzzleKey, userId: string | null) {
  const [rows, you] = await Promise.all([
    db.execute<{ userId: string; name: string; clicks: number; rank: number; position: number }>(sql`
      SELECT * FROM (
        SELECT ${gameResults.userId}, ${gamePlayers.username} AS name, ${gameResults.clicks},
          (rank() OVER (ORDER BY ${gameResults.clicks}))::int AS rank,
          (row_number() OVER (ORDER BY ${gameResults.clicks}, ${gameResults.id}))::int AS position
        FROM ${gameResults} JOIN ${gamePlayers} ON ${gamePlayers.userId} = ${gameResults.userId}
        WHERE ${forPuzzle(puzzle)}
      ) AS ranked
      WHERE position <= ${LEADERBOARD_SIZE} OR "userId" = ${userId}::uuid
      ORDER BY position`),
    userId === null ? null : Promise.all([
      db.select({ name: gamePlayers.username }).from(gamePlayers).where(eq(gamePlayers.userId, userId)),
      clicksOnFile(puzzle, { browserId: "", userId }),
    ]),
  ]);
  return {
    rows: rows.map(({ name, clicks, rank, userId: id }) => ({ name, clicks, rank, you: id === userId })),
    you: you && { name: you[0][0]?.name ?? null, clicks: you[1] },
  };
}

export async function isUsernameTaken(username: string): Promise<boolean> {
  const rows = await db.select({ userId: gamePlayers.userId }).from(gamePlayers)
    .where(eq(sql`lower(${gamePlayers.username})`, sql`lower(${username})`));
  return rows.length > 0;
}

/** Returns false when another player already has that username. */
export async function setUsername(userId: string, username: string): Promise<boolean> {
  try {
    await db.insert(gamePlayers).values({ userId, username })
      .onConflictDoUpdate({ target: gamePlayers.userId, set: { username } });
    return true;
  } catch (error) {
    const { cause } = error as { cause?: { code?: string } };
    if (cause?.code === "23505") return false;
    throw error;
  }
}
