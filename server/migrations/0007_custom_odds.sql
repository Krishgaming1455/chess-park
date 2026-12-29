-- Custom piece/FEN odds and asymmetric time odds for casual challenges
ALTER TABLE challenges ADD COLUMN initial_fen TEXT;
ALTER TABLE challenges ADD COLUMN white_time_ms INTEGER;
ALTER TABLE challenges ADD COLUMN black_time_ms INTEGER;
ALTER TABLE challenges ADD COLUMN odds_label TEXT;
