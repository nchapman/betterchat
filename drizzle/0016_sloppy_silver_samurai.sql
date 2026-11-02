CREATE TABLE `mcp_oauth_grants` (
	`connection_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`auth_generation` integer NOT NULL,
	`grant_version` text NOT NULL,
	`sealed` text NOT NULL,
	`expires_at` integer,
	PRIMARY KEY(`connection_id`, `owner_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `mcp_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `auth_type` text DEFAULT 'header' NOT NULL;--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `oauth_issuer` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `oauth_scopes` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `mcp_connections` ADD `auth_generation` integer DEFAULT 0 NOT NULL;