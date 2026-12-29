// A slot identifies a participant only within this match. Never infer identity from a nickname.
function key(match: number, account: number) {
  return 'replays.me.v2.' + account + '.' + match;
}

export function savedMe(match: number, account: number) {
  try {
    const slot = Number(localStorage.getItem(key(match, account)));
    return Number.isInteger(slot) && slot >= 1 && slot <= 12 ? slot : null;
  } catch {
    return null;
  }
}

export function rememberMe(match: number, account: number, slot: number | null) {
  try {
    if (slot === null) localStorage.removeItem(key(match, account));
    else localStorage.setItem(key(match, account), String(slot));
  } catch {
    // The current review still keeps the selection in React state.
  }
}
