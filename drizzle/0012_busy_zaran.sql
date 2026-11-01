CREATE TABLE `document_garbage` (
	`id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE `documents` ADD `storage_version` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `derived_sha256` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `extraction_version` integer;