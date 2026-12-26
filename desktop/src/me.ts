const ME = 'replays.me';

/** The Steam name of whoever uses the app, chosen in "Este sou eu". */
export function savedMe() {
  try {
    return localStorage.getItem(ME);
  } catch {
    return null;
  }
}

export function rememberMe(name: string | null) {
  try {
    if (name) localStorage.setItem(ME, name);
    else localStorage.removeItem(ME);
  } catch {
    /* sem storage: vale só nesta abertura */
  }
  return name;
}
