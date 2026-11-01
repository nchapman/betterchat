CREATE VIRTUAL TABLE history_fts USING fts5(owner_id UNINDEXED, conversation_id, message_id UNINDEXED, title, body, tokenize='unicode61');
--> statement-breakpoint
CREATE TRIGGER conversations_search_insert AFTER INSERT ON conversations BEGIN
  INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
  SELECT new.owner_id, new.id, '', coalesce(json_extract(new.state, '$.title'), substr(json_extract(new.state, '$.messages[0].text'), 1, 120), 'New conversation'), '' WHERE json_valid(new.state) AND json_extract(CASE WHEN json_valid(new.state) THEN new.state ELSE '{}' END, '$.title') IS NOT NULL;
  INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
  SELECT new.owner_id, new.id, json_extract(value, '$.id'), '', json_extract(value, '$.text') FROM json_each(CASE WHEN json_valid(new.state) THEN new.state ELSE '{}' END, '$.messages');
END;
--> statement-breakpoint
CREATE TRIGGER conversations_search_update AFTER UPDATE OF state ON conversations BEGIN
  DELETE FROM history_fts WHERE conversation_id MATCH ('"' || replace(old.id, '"', '""') || '"');
  INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
  SELECT new.owner_id, new.id, '', coalesce(json_extract(new.state, '$.title'), substr(json_extract(new.state, '$.messages[0].text'), 1, 120), 'New conversation'), '' WHERE json_valid(new.state) AND json_extract(CASE WHEN json_valid(new.state) THEN new.state ELSE '{}' END, '$.title') IS NOT NULL;
  INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
  SELECT new.owner_id, new.id, json_extract(value, '$.id'), '', json_extract(value, '$.text') FROM json_each(CASE WHEN json_valid(new.state) THEN new.state ELSE '{}' END, '$.messages');
END;
--> statement-breakpoint
CREATE TRIGGER conversations_search_delete AFTER DELETE ON conversations BEGIN
  DELETE FROM history_fts WHERE conversation_id MATCH ('"' || replace(old.id, '"', '""') || '"');
END;
--> statement-breakpoint
INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
SELECT owner_id, id, '', coalesce(json_extract(state, '$.title'), substr(json_extract(state, '$.messages[0].text'), 1, 120), 'New conversation'), '' FROM conversations WHERE json_valid(state) AND json_extract(CASE WHEN json_valid(state) THEN state ELSE '{}' END, '$.title') IS NOT NULL;
--> statement-breakpoint
INSERT INTO history_fts(owner_id, conversation_id, message_id, title, body)
SELECT c.owner_id, c.id, json_extract(m.value, '$.id'), '', json_extract(m.value, '$.text') FROM conversations c, json_each(CASE WHEN json_valid(c.state) THEN c.state ELSE '{}' END, '$.messages') m;
