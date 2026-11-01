CREATE TABLE `conversation_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`revision` integer NOT NULL,
	`title` text,
	`first_user_text` text,
	`pinned` integer NOT NULL,
	`archived` integer NOT NULL,
	`project_id` text,
	`run_status` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `summaries_owner_history_idx` ON `conversation_summaries` (`owner_id`,`archived`,`pinned`,`updated_at`,`id`);--> statement-breakpoint
CREATE INDEX `summaries_owner_project_idx` ON `conversation_summaries` (`owner_id`,`archived`,`project_id`,`pinned`,`updated_at`,`id`);
--> statement-breakpoint
INSERT INTO conversation_summaries (id, owner_id, revision, title, first_user_text, pinned, archived, project_id, run_status, updated_at) SELECT c.id, c.owner_id, json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.revision'),
 CASE WHEN json_type(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.title') = 'text' THEN json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.title') END,
 (SELECT json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.text') FROM json_each(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.messages') WHERE json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.role') = 'user' ORDER BY CAST(key AS INTEGER) LIMIT 1),
 COALESCE(json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.pinned'), 0), COALESCE(json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.archived'), 0),
 json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.projectId'), json_extract(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.run.status'), c.updated_at
  FROM conversations c WHERE json_type(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.revision') = 'integer' AND json_type(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.messages') = 'array';
--> statement-breakpoint
CREATE TRIGGER conversation_summaries_insert AFTER INSERT ON conversations BEGIN
 DELETE FROM conversation_summaries WHERE id = NEW.id;
 INSERT INTO conversation_summaries (id, owner_id, revision, title, first_user_text, pinned, archived, project_id, run_status, updated_at) SELECT NEW.id, NEW.owner_id, json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.revision'),
 CASE WHEN json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.title') = 'text' THEN json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.title') END,
 (SELECT json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.text') FROM json_each(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.messages') WHERE json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.role') = 'user' ORDER BY CAST(key AS INTEGER) LIMIT 1),
 COALESCE(json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.pinned'), 0), COALESCE(json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.archived'), 0),
 json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.projectId'), json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.run.status'), NEW.updated_at
  WHERE json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.revision') = 'integer' AND json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.messages') = 'array';
 END;
--> statement-breakpoint
CREATE TRIGGER conversation_summaries_update AFTER UPDATE ON conversations BEGIN
 DELETE FROM conversation_summaries WHERE id = NEW.id;
 INSERT INTO conversation_summaries (id, owner_id, revision, title, first_user_text, pinned, archived, project_id, run_status, updated_at) SELECT NEW.id, NEW.owner_id, json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.revision'),
 CASE WHEN json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.title') = 'text' THEN json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.title') END,
 (SELECT json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.text') FROM json_each(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.messages') WHERE json_extract(CASE WHEN type = 'object' THEN value ELSE '{}' END, '$.role') = 'user' ORDER BY CAST(key AS INTEGER) LIMIT 1),
 COALESCE(json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.pinned'), 0), COALESCE(json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.archived'), 0),
 json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.projectId'), json_extract(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.run.status'), NEW.updated_at
  WHERE json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.revision') = 'integer' AND json_type(CASE WHEN json_valid(NEW.state) THEN NEW.state ELSE '{}' END, '$.messages') = 'array';
 END;
