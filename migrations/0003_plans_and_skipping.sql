ALTER TABLE `mappings` ADD `plan_ids_json` text;--> statement-breakpoint
ALTER TABLE `mappings` ADD `skip_words_json` text;--> statement-breakpoint
CREATE TABLE `mapping_skip` (
	`mapping_id` text NOT NULL,
	`plan_id` text NOT NULL,
	`skipped_by` text,
	`skipped_at` integer NOT NULL,
	PRIMARY KEY(`mapping_id`, `plan_id`),
	FOREIGN KEY (`mapping_id`) REFERENCES `mappings`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skipped_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
