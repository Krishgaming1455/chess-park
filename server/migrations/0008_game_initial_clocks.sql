-- Persist initial white/black clock budgets so takeback to ply 0, restart recovery, and rematches preserve asymmetric time odds
ALTER TABLE games ADD COLUMN initial_white_ms INTEGER;
ALTER TABLE games ADD COLUMN initial_black_ms INTEGER;
