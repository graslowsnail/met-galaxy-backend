# Daily puzzle

The backend serves the daily puzzle at `/api/game` alongside the artwork routes. Gameplay uses a fixed set of artwork records and image vectors in memory. Each player sees the same choices for the same puzzle, artwork and click count.

## Local setup

1. Put a matching pair of `snapshot.json` and `vectors.i8` in `game-data/` at the backend repository root. You can move these files from the old frontend's `game-service/data/` folder.
2. Apply the database migrations. Set `NEON_AUTH_BASE_URL` to the Neon Auth URL to recognise signed-in players. Without it everyone plays as a guest.
3. Run `npm run dev` from the backend root. Check [today's puzzle](http://localhost:8080/api/game/puzzle/today).
4. Start the frontend with `npm run dev` and open [the game](http://localhost:3000/daily). The game uses the frontend's existing `NEXT_PUBLIC_API_URL`.

Use `GAME_DATA_DIR` to select another directory. The backend reads the snapshot at startup. If it cannot load the files, game requests return HTTP 503 and other routes remain available. Restart the backend after replacing the files.

## Building a snapshot

If you have an export containing `meta.jsonl` and `embeddings.f32` (768 floats per image), run these commands from the backend root with NumPy and SciPy installed. Use a fresh export directory for each dataset because the nearest-neighbor calculation resumes previous work.

```sh
mkdir -p game-data
python scripts/game/knn.py /path/to/export
python scripts/game/build_snapshot.py /path/to/export game-data/snapshot.json
```

The builder writes both files. The export tool and game data are kept outside Git.

## How the tiles are chosen

`src/lib/game/pages.ts` picks the 48 tiles on each page. A round opens on 48 random objects, the same for everyone on that puzzle, with no starting artwork. `TUNING.opening` is the share of them that leads toward the target. Every page after it has look-alikes of what you clicked, leads that are closer to the target than you are, and a few wildcards, drawn from a slice of the collection that gets slimmer with every click. The numbers to tune are in `TUNING`. To see how hard a setting is, play it with made-up players.

```sh
npx tsx scripts/game/simulate.ts 5
npx tsx scripts/game/simulate.ts 5 '{"shrink":0.6}'
```

## Endpoints

- `GET /api/game/puzzle/today`: target card, par. Chosen by UTC date. `number` counts from launch day, 2026-12-30, which is #1. `?n=` shifts to another sample puzzle for local testing.
- `GET /api/game/node/:id`: one artwork and the 48 tiles on its page. `?n=` is the puzzle and `?c=` how many clicks it took to get there. Id `0` is the first page (`card` is null). 404 for an unknown id.
- `POST /api/game/check`: `{ "moves": [{ "id": 123, "kind": "step" | "back" }] }`. A `step` must be a tile on the current page and not already on the path. A `back` must be an earlier artwork on the path, or `0` for the first page, and cuts the path back to it. Every move costs one click. Returns `{ valid, solved, clicks, par, overPar, path }`, or `{ valid: false, reason, badStep }`.
- `POST /api/game/result`: `{ "moves": [...], "player": "<anonymous id>", "n": 0 }`. Replays the route and, if it reaches the target, records the score (the first finish per player and puzzle counts). With a sign-in token it is saved to the account, and an earlier guest score from the same browser moves to that account. Returns the replay plus `stats`.
- `GET /api/game/stats/today?player=&n=`: `players`, `par`, `histogram` (clicks to players), `average`, `yourClicks`, `betterThanPct`, `synthetic`.
- `GET /api/game/leaderboard/today`: `rows` (the top 10 players with a username as `rank`, `name`, `clicks` and `you`, plus your own row when it is lower) and `you` (`name` and `clicks`, or null for a guest). Equal clicks share a rank. `?n=` samples have no leaderboard.
- `GET /api/game/player/available?name=`: checks a username before sign-up without reserving it. 400 if it is invalid, 409 if it is taken.
- `PUT /api/game/player`: `{ "name": "..." }`. Sets the signed-in player's username: 401 for a guest, 400 if it is invalid, 409 if it is taken.

`/result` and the `/player` routes share a limit of 100 requests per IP address every 10 minutes.

## Accounts

The browser sends the Neon Auth token as `Authorization: Bearer <token>`. `src/lib/auth.ts` checks its signature against Neon's public keys. A missing, expired or invalid token makes the request a guest's, so sign-in problems never lose a score. Players are listed only once they have a username. Deleting a user in Neon Auth deletes their username and results.

## Par

The par players see is the community par, never the true shortest route. It is `null` until 100 different players have finished a puzzle. After that it is fixed at the rounded average of their clicks. The shortest route in the snapshot is used only to choose puzzles.

## Results storage and demo data

Results are in `met-galaxy_game_result` and usernames in `met-galaxy_game_player`. For guests the browser supplies the player ID, so clearing browser storage resets that identity. If the database is unreachable the puzzle still works, but finished games are not saved.

To preview the unlocked par and score chart locally, run the following commands in the backend repository.

```sh
npx tsx scripts/game/seed-demo.ts
GAME_DEMO=1 npm run dev
```

The UI labels simulated scores as demo data. They stay in `results.demo.json`.

## Deployment

Mount the snapshot files at runtime and point `GAME_DATA_DIR` at the directory. Git and Docker exclude `game-data/`. The game shares the API's port and CORS settings.

### Railway

Do this before deploying the game so the first deploy starts with its data in place.

1. Attach a volume to the backend service with the mount path `/app/game-data`. This is the default data directory, so `GAME_DATA_DIR` is not needed.
2. Set `RAILWAY_RUN_UID=0` on the service. Railway mounts volumes as root and the image runs as `nodejs`, so without it the app cannot write to the volume.
3. Upload `snapshot.json` and `vectors.i8` to the root of the volume. This needs an SSH key registered with `railway ssh keys add`, which can be removed afterwards:

   ```sh
   railway volume files upload game-data/snapshot.json /snapshot.json
   railway volume files upload game-data/vectors.i8 /vectors.i8
   ```

4. Set `NEON_AUTH_BASE_URL` on the service and run the database migrations.
5. After deploying, check `/api/game/puzzle/today`, then finish a puzzle and confirm it appears in `/api/game/stats/today`.

Do not upload a local `results.demo.json`. A service with a volume cannot use replicas and is briefly unavailable during each deploy.
