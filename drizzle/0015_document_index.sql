CREATE TABLE document_index (
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,
 fingerprint TEXT NOT NULL,
 chunk_count INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE document_chunks (
 id INTEGER PRIMARY KEY,
 document_id TEXT NOT NULL REFERENCES document_index(document_id) ON DELETE CASCADE,
 document_key TEXT GENERATED ALWAYS AS (replace(lower(document_id), '-', '')) STORED,
 ordinal INTEGER NOT NULL,
 start_line INTEGER NOT NULL,
 end_line INTEGER NOT NULL,
 text TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX document_chunks_document ON document_chunks(document_id, ordinal);
--> statement-breakpoint
CREATE VIRTUAL TABLE document_fts USING fts5(document_key, text, content='document_chunks', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='2 3 4');
--> statement-breakpoint
CREATE TRIGGER document_chunks_insert AFTER INSERT ON document_chunks BEGIN
 INSERT INTO document_fts(rowid,document_key,text) VALUES(new.id,new.document_key,new.text);
END;
--> statement-breakpoint
CREATE TRIGGER document_chunks_delete AFTER DELETE ON document_chunks BEGIN
 INSERT INTO document_fts(document_fts,rowid,document_key,text) VALUES('delete',old.id,old.document_key,old.text);
END;
--> statement-breakpoint
CREATE TRIGGER document_index_invalidate AFTER UPDATE ON documents BEGIN
 DELETE FROM document_index WHERE document_id=old.id;
END;
