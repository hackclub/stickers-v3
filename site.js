// Shared by every page: the background, who is signed in, and a few helpers.

// ---------- background clouds: a small wrapping tile, repeated 3 x 3 and stretched by css ----------
{
  const tile = new Image();
  tile.onload = () => {
    for (const cv of document.querySelectorAll('.clouds canvas')) {
      cv.width = cv.height = tile.width * 3;
      const c = cv.getContext('2d');
      c.fillStyle = c.createPattern(tile, 'repeat');
      c.fillRect(0, 0, cv.width, cv.height);
    }
  };
  tile.src = '/baked/cloud.webp';
}

/** el('p.note', { title: 'hi' }, 'text', otherElement). Text is always added as text, never as html. */
export function el(what, props = {}, ...kids) {
  const [tag, ...classes] = what.split('.');
  const node = document.createElement(tag);
  if (classes.length) node.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== 'list') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

export class ApiError extends Error {
  constructor(message, status, fields = {}) {
    super(message);
    Object.assign(this, { status, fields });
  }
}
/** Talks to the server. A plain object is sent as JSON, a file as it is. */
export async function api(path, { method = 'GET', body } = {}) {
  const raw = body instanceof Blob;
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      body: body && !raw ? JSON.stringify(body) : body,
      headers: body && !raw ? { 'content-type': 'application/json' } : {},
    });
  } catch {
    throw new ApiError("We can't reach the server. Check your connection and try again.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiError(
      data.error || 'Something went wrong. Try again in a minute.',
      res.status,
      data.fields
    );
  return data;
}

export const signInUrl = (
  kind = 'login',
  next = location.pathname + location.search + location.hash
) => `/auth/${kind}?next=${encodeURIComponent(next)}`;
export const hours = (seconds) => {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
export const day = (ms) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const STATUS = {
  draft: 'Draft',
  shipped: 'Waiting for review',
  changes: 'Needs changes',
  approved: 'Approved',
  rejected: 'Rejected',
};

/** The signed-in person, or null */
export const me = api('me').then(
  (r) => r.user,
  () => null
);

me.then((user) => {
  // the home page skips its opening animation for people who are signed in, and remembers so it knows before it draws
  document.documentElement.classList.toggle('signed-in', Boolean(user));
  try {
    if (user) localStorage.signedIn = 1;
    else localStorage.removeItem('signedIn');
  } catch {
    /* storage is turned off */
  }
  for (const a of document.querySelectorAll('[data-account]')) {
    a.textContent = user ? 'your projects' : 'sign in';
    a.href = user ? '/dashboard.html' : signInUrl('login', '/dashboard.html');
  }
  // no need to ask someone who is signed in to sign up
  if (user) {
    const pitch = document.querySelector('.pitch');
    pitch?.replaceChildren(
      el('a.go', { href: '/dashboard.html' }, 'Your projects'),
      pitch.querySelector('.cert-peek')
    );
    document
      .querySelector('.cert-show .go')
      ?.replaceWith(el('a.go', { href: '/dashboard.html' }, 'Your projects'));
  }
  if (user?.reviewer)
    document.querySelector('header nav')?.prepend(el('a', { href: '/review.html' }, 'review'));
  if (user?.admin)
    document.querySelector('header nav')?.prepend(el('a', { href: '/admin.html' }, 'admin'));
});
