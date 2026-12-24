type Observation = {trendingReason?:string; momentum?:number; currentPlayers?:number};
// The stored log change is rounded. Do not invent the prior sample time.
export function growthEvidence({trendingReason, momentum, currentPlayers}:Observation) {
  if (!['Trending Up','Past Momentum'].includes(trendingReason ?? '') || !momentum ||
      !Number.isFinite(momentum) || momentum<=0 || !currentPlayers || !Number.isSafeInteger(currentPlayers)) return null;
  const previous = Math.round((currentPlayers+1)*Math.exp(-momentum)-1);
  if (previous<1 || previous>=currentPlayers) return null;
  const percent = Math.round(1000*(currentPlayers/previous-1))/10;
  if (percent<1) return null;
  const change = '+'+percent.toLocaleString('en-US')+'%';
  return {change, caption:'≈'+change+' from ~'+previous.toLocaleString('en-US', { maximumSignificantDigits: 4 })+' players'};
}

export function growthCaption(observation:Observation) {
  return growthEvidence(observation)?.caption ?? null;
}
