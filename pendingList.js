export const pendingByActor = new Map();


export function KeyFromToken(token, decoded) {
  return decoded?.sub ? `u:${decoded.sub}`
       : decoded?.tenantId ? `t:${decoded.tenantId}`
       : `u:anon`; // fallback if you must
}

// set, get, remove
export function setPendingList(key, ids) {
  pendingByActor.set(key, ids.slice());
}
export function getPendingList(key) {
  return pendingByActor.get(key) ?? [];
}
export function removeFromList(key, id) {
  const cur = getPendingList(key);
  pendingByActor.set(key, cur.filter(x => x !== id));
}

export const shortId = (id) => id.length > 12 ? `${id.slice(0,6)}…${id.slice(-4)}` : id;
export const idFromIndex = (list, index1) => list?.[index1 - 1];

const ELLIPSIS = "…";
export function parseShortId(s) {
  const str = String(s || "").trim();
  const parts = str.includes(ELLIPSIS) ? str.split(ELLIPSIS) : str.split("...");
  if (parts.length !== 2) return null;
  const [pre, suf] = parts.map(x => x.trim());
  if (pre.length < 3 || suf.length < 3) return null;
  return { pre, suf };
}
