CREATE TABLE `notices` (
	`key` text PRIMARY KEY NOT NULL,
	`claimed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pending` (
	`part` text PRIMARY KEY NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL
);
