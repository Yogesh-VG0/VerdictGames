export const chartFields = /** @type {const} */ (['developer','publisher','fromYear','toYear','minScore']);

export function chartFilters(state) {
  return Object.fromEntries(chartFields.filter(key => state[key] !== undefined).map(key => [key, state[key]]));
}

export function validChartFilters(fields, year) {
  const { developer, publisher, fromYear, toYear, minScore } = fields;
  return [developer, publisher].every(name => name === undefined ||
    (name.trim().length > 0 && name.length <= 120 && !/\p{Cc}/u.test(name))) &&
    [fromYear, toYear].every(bound => bound === undefined || (!year && /^(19[7-9]\d|20\d\d)$/.test(bound))) &&
    !(fromYear && toYear && fromYear > toYear) &&
    (minScore === undefined || /^(?:[1-9]\d?|100)$/.test(minScore));
}

export const companyKey = name => name.normalize('NFC').toLowerCase().trim();

export function matchesChartFilters(game, fields) {
  const year = game.releaseDate?.slice(0, 4);
  return (!fields.fromYear || year >= fields.fromYear) && (!fields.toYear || year <= fields.toYear) &&
    (!fields.minScore || game.verdictScore >= Number(fields.minScore)) &&
    ['developer', 'publisher'].every(key => !fields[key] || companyKey(game[key] ?? '') === companyKey(fields[key]));
}
