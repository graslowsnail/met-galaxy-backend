CREATE TABLE "met-galaxy_game_player" (
	"userId" uuid PRIMARY KEY NOT NULL,
	"username" varchar(20) NOT NULL,
	"createdAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "met-galaxy_game_result" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "met-galaxy_game_result_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"puzzleDate" date NOT NULL,
	"puzzleOffset" integer NOT NULL,
	"browserId" varchar(64) NOT NULL,
	"userId" uuid,
	"clicks" integer NOT NULL,
	"moves" jsonb NOT NULL,
	"finishedAt" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "chk_game_result_clicks" CHECK ("met-galaxy_game_result"."clicks" > 0)
);
--> statement-breakpoint
ALTER TABLE "met-galaxy_game_player" ADD CONSTRAINT "met-galaxy_game_player_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "met-galaxy_game_result" ADD CONSTRAINT "met-galaxy_game_result_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "neon_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_game_player_username" ON "met-galaxy_game_player" USING btree (lower("username"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_game_result_user" ON "met-galaxy_game_result" USING btree ("puzzleDate","puzzleOffset","userId");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_game_result_guest" ON "met-galaxy_game_result" USING btree ("puzzleDate","puzzleOffset","browserId") WHERE "met-galaxy_game_result"."userId" IS NULL;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'met_galaxy_api') THEN
    GRANT SELECT, INSERT, UPDATE ("username") ON "met-galaxy_game_player" TO met_galaxy_api;
    GRANT SELECT, INSERT, UPDATE ("userId") ON "met-galaxy_game_result" TO met_galaxy_api;
  END IF;
END
$$;
