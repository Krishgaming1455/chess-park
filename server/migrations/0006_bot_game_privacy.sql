-- Keep bot fights private in history until the user explicitly shares them
ALTER TABLE games ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0;
