-- Run once on each database BEFORE deploying the updated source.
-- Check SHOW COLUMNS FROM edusource_corner_db.users first.
-- If one column already exists, omit that ADD COLUMN clause.
-- Existing accounts are preserved; NULL means not provided.
ALTER TABLE edusource_corner_db.users
  ADD COLUMN school_name VARCHAR(160) NULL,
  ADD COLUMN school_id VARCHAR(64) NULL;

SHOW COLUMNS FROM edusource_corner_db.users;
