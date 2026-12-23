-- RLS restricts substring filtering before visibility checks. Preserve its
-- semantics and scan a narrow ordered index instead of full game records.
CREATE INDEX games_browse_text_order_idx
  ON public.games (verdict_score DESC NULLS LAST, score DESC, id ASC)
  INCLUDE (slug, title, developer, publisher, steam_app_id);
