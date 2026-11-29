export function preparedCatalogueKey(state) {
  const params = new URLSearchParams({ sort: state.sort });
  if (state.query) params.set("q", state.query);
  if (state.genre) params.set("genre", state.genre);
  if (state.platform !== "All") params.set("platform", state.platform);
  if (state.year) params.set("year", state.year);
  if (state.monetization !== "All") params.set("monetization", state.monetization);
  return params.toString();
}
