CREATE TABLE `backup_imports` (
	`owner_id` text NOT NULL,
	`request_id` text NOT NULL,
	`hash` text NOT NULL,
	`result` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `backup_imports_owner_request_unique` ON `backup_imports` (`owner_id`,`request_id`);