export function acceptsProof(request, expected) {
  const supplied = request.headers.get("Authorization") ?? "";
  if (supplied.length !== 71 || !/^[a-f0-9]{64}$/.test(expected ?? "")) return false;
  const value = "Bearer " + expected;
  let difference = 0;
  for (let index = 0; index < value.length; index++) difference |= value.charCodeAt(index) ^ supplied.charCodeAt(index);
  return difference === 0;
}
