import { Router } from "express";
import { userIdOf } from "../lib/auth.js";
import { clicksOnFile, isUsernameTaken, leaderboardFor, PAR_MIN_PLAYERS, record, setUsername, statsFor, type PuzzleKey } from "../lib/game/results.js";
import { createPages, PAGE } from "../lib/game/pages.js";
import { loadSnapshot, type Card } from "../lib/game/data.js";
import { gameWriteRateLimit } from "../middleware/gameGuards.js";

type Move = { id: number; kind: "step" | "back" };

export default function createGameRouter() {
  const router = Router();
  const { snapshot, space, byId } = loadSnapshot();
  const { tilesFor } = createPages(space);
  console.log(`Loaded ${snapshot.cards.length} artworks and ${snapshot.puzzles.length} puzzles`);

  // Stands for the first page, wherever an artwork id is expected. No artwork has this id.
  const START = 0;
  if (byId.has(START)) throw new Error("An artwork has id 0, which is reserved for the first page");
  /** The page's artwork as an index, or null for the first page. */
  const indexOf = (id: number) => (id === START ? null : byId.get(id)!);

  const slim = (c: Card) => ({ id: c.id, title: c.title, artist: c.artist, img: c.img });

  // Every player sees the same puzzle until midnight UTC.
  const today = () => new Date().toISOString().slice(0, 10);
  const dayNumber = (date: string) => Math.floor(Date.parse(date + "T00:00:00Z") / 86_400_000);
  const FIRST_PUZZLE = dayNumber("2026-12-30"); // launch day is puzzle #1
  const puzzleFor = (date: string, offset = 0) => {
    const list = snapshot.puzzles;
    return list[(((dayNumber(date) + offset) % list.length) + list.length) % list.length]!;
  };
  // ?n= lets us try other sample puzzles locally. Results are kept per puzzle.
  const offsetOf = (raw: unknown) => (Number.isInteger(Number(raw)) && Math.abs(Number(raw)) < 1000 ? Number(raw) : 0);

  // Replays a route. A move is either a step to one of the tiles on the current page, or a jump back
  // to any earlier artwork on the path or to the first page (the path is cut back to it). Every move costs one click, and
  // the round ends the moment the target is reached. A page is set by how many clicks it took to
  // reach it (`at`), so jumping back shows the very page you left.
  type Replay = { valid: true; solved: boolean; clicks: number; path: number[] } | { valid: false; reason: string; badStep?: number };
  function replay(moves: Move[], target: number): Replay {
    const stack = [{ id: START, at: 0 }];
    const goal = byId.get(target)!;
    for (const [s, m] of moves.entries()) {
      const top = stack[stack.length - 1]!;
      if (top.id === target) return { valid: false, reason: "Moves after reaching the target", badStep: s };
      const earlier = stack.findIndex((stop) => stop.id === m.id);
      if (m.kind === "step") {
        const to = byId.get(m.id);
        if (to === undefined || earlier >= 0 || !tilesFor(indexOf(top.id), goal, top.at).includes(to)) {
          return { valid: false, reason: `Move ${s + 1} is not available`, badStep: s };
        }
        stack.push({ id: m.id, at: s + 1 });
      } else {
        if (earlier < 0 || earlier === stack.length - 1) return { valid: false, reason: `Move ${s + 1} is not on your path`, badStep: s };
        stack.length = earlier + 1;
      }
    }
    return { valid: true, solved: stack[stack.length - 1]!.id === target, clicks: moves.length, path: stack.slice(1).map((stop) => stop.id) };
  }

  const parseMoves = (raw: unknown): Move[] | null =>
    Array.isArray(raw) && raw.length <= 500 && raw.every((m) => m && Number.isInteger(m.id) && (m.kind === "step" || m.kind === "back"))
      ? (raw as Move[]) : null;

  // The puzzle stays playable when the database is unreachable.
  const parFor = async (puzzle: PuzzleKey) => {
    try {
      const { par, players } = await statsFor(puzzle);
      return { par, players };
    } catch (error) {
      console.error("Could not read game results:", error);
      return { par: null, players: 0 };
    }
  };

  router.get("/puzzle/today", async (req, res) => {
    const date = today();
    const offset = offsetOf(req.query.n);
    const p = puzzleFor(date, offset);
    const { par, players } = await parFor({ date, offset });
    res.json({
      date, number: dayNumber(date) - FIRST_PUZZLE + 1 + offset, k: PAGE, offset,
      par, players, parUnlockAt: PAR_MIN_PLAYERS, // par is null until enough people have played
      target: snapshot.cards[byId.get(p.target)!],
    });
  });

  // One artwork and the tiles on its page, or the first page for id 0 (no artwork). ?n= is which puzzle, ?c= is how many clicks it took to get here.
  router.get("/node/:id", (req, res) => {
    const id = Number(req.params.id);
    if (id !== START && !byId.has(id)) return res.status(404).json({ error: "Unknown artwork" });
    const i = indexOf(id), c = Number(req.query.c);
    const clicks = i !== null && Number.isInteger(c) ? Math.min(500, Math.max(0, c)) : 0;
    const target = byId.get(puzzleFor(today(), offsetOf(req.query.n)).target)!;
    res.json({ card: i === null ? null : snapshot.cards[i], neighbors: tilesFor(i, target, clicks).map((j) => slim(snapshot.cards[j]!)) });
  });

  const withPar = (clicks: number, par: number | null) => ({ par, overPar: par === null ? null : clicks - par });

  // Checks a played route without recording it.
  router.post("/check", async (req, res) => {
    const date = today(), offset = offsetOf(req.body?.n);
    const p = puzzleFor(date, offset);
    const moves = parseMoves(req.body?.moves);
    if (!moves) return res.status(400).json({ error: "moves must be a list of {id, kind}" });
    const r = replay(moves, p.target);
    if (!r.valid) return res.json(r);
    const par = r.solved ? (await parFor({ date, offset })).par : null;
    res.json({ ...r, ...withPar(r.clicks, par) });
  });

  // Replay each submission independently of any earlier /check request.
  router.post("/result", gameWriteRateLimit, async (req, res) => {
    const date = today(), offset = offsetOf(req.body?.n);
    const p = puzzleFor(date, offset);
    const moves = parseMoves(req.body?.moves);
    const player = req.body?.player;
    if (!moves || typeof player !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(player)) {
      return res.status(400).json({ error: "moves and a player id are required" });
    }
    const r = replay(moves, p.target);
    if (!r.valid || !r.solved) return res.status(422).json({ error: "That route does not reach today's target" });
    const puzzle = { date, offset };
    // The player's score is the one on file, which may be an earlier attempt.
    const { clicks, added } = await record(puzzle, { browserId: player, userId: await userIdOf(req), clicks: r.clicks, moves: moves.map(({ id, kind }) => ({ id, kind })) });
    const stats = await statsFor(puzzle, clicks);
    res.json({ ...r, clicks, firstAttempt: added, ...withPar(clicks, stats.par), stats });
  });

  router.get("/stats/today", async (req, res) => {
    const puzzle = { date: today(), offset: offsetOf(req.query.n) };
    const player = typeof req.query.player === "string" ? req.query.player : undefined;
    res.json(await statsFor(puzzle, player ? await clicksOnFile(puzzle, { browserId: player, userId: null }) : null));
  });

  // Only the real daily puzzle has a leaderboard, not the ?n= samples.
  router.get("/leaderboard/today", async (req, res) => {
    res.json(await leaderboardFor({ date: today(), offset: 0 }, await userIdOf(req)));
  });

  const parseUsername = (raw: unknown) => {
    const name = typeof raw === "string" ? raw.normalize("NFKC").trim() : "";
    return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]{2,19}$/u.test(name) ? name : null;
  };
  const INVALID_USERNAME = "Use 3 to 20 letters, numbers, dots, dashes or underscores for your username";
  const USERNAME_TAKEN = "That username is taken. Try another one.";

  // Lets sign-up reject a username before the account is created. It does not reserve it.
  router.get("/player/available", gameWriteRateLimit, async (req, res) => {
    const name = parseUsername(req.query.name);
    if (!name) return res.status(400).json({ error: INVALID_USERNAME });
    if (await isUsernameTaken(name)) return res.status(409).json({ error: USERNAME_TAKEN });
    res.json({ name });
  });

  router.put("/player", gameWriteRateLimit, async (req, res) => {
    const userId = await userIdOf(req);
    if (!userId) return res.status(401).json({ error: "Sign in to choose a username" });
    const name = parseUsername(req.body?.name);
    if (!name) return res.status(400).json({ error: INVALID_USERNAME });
    if (!(await setUsername(userId, name))) return res.status(409).json({ error: USERNAME_TAKEN });
    res.json({ name });
  });

  return router;
}
