CREATE TABLE `mcp_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`scope` text NOT NULL,
	`enabled` integer NOT NULL,
	`enabled_tools` text NOT NULL,
	`header_name` text NOT NULL,
	`secret` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `mcp_executions` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`hash` text NOT NULL,
	`record` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_execution_owner_request` ON `mcp_executions` (`owner_id`,`id`);