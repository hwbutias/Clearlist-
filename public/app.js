'use strict';

/* Clearlist front end: a small single-page app with hash routing.
 * All data lives on the server; this file only renders it and calls the JSON API.
 * The DOM is built with textContent (never innerHTML with user data) to avoid XSS. */

const state = {
  user: null,
  checkedSession: false, // true once we've asked the server who is logged in
  lists: [],
  listId: null,
  list: null,
  items: [],
  filter: 'all',
};

const main = document.getElementById('main');

// ---------- Helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value == null) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list' && !key.includes('-')) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
const ICONS = {
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  back: 'M15 5l-7 7 7 7',
  plus: 'M12 5v14M5 12h14',
};

class ApiError extends Error {
  constructor(status, message, field) { super(message); this.status = status; this.field = field; }
}

async function api(method, url, body) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${url}`, opts);
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/auth/')) {
      state.user = null;
      go('#/login');
    }
    throw new ApiError(res.status, data.error || 'Something went wrong.', data.field);
  }
  return data;
}

let toastTimer;
function toast(message, kind = 'info') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}
const showError = (err) => toast(err.message || 'Something went wrong.', 'error');

function confirmDialog(message, okLabel = 'Delete') {
  const dialog = document.getElementById('confirm-dialog');
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
    dialog.querySelector('[value="cancel"]').focus();
  });
}

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function todayISO() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function formatDue(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const sameYear = y === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function openLabel(n) { return `${n} open`; }

// ---------- Header ----------

function renderHeader() {
  const email = document.getElementById('user-email');
  const logout = document.getElementById('logout-btn');
  email.hidden = logout.hidden = !state.user;
  email.textContent = state.user ? state.user.email : '';
}

document.getElementById('logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/auth/logout'); } catch { /* logged out locally anyway */ }
  Object.assign(state, { user: null, lists: [], listId: null, list: null, items: [] });
  renderHeader();
  go('#/login');
});

// ---------- Theme (dark mode) ----------

const THEME_KEY = 'clearlist-theme';
function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
applyTheme(localStorage.getItem(THEME_KEY));
document.getElementById('theme-toggle').addEventListener('click', () => {
  const current = document.documentElement.dataset.theme
    || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
});

// ---------- Auth views ----------

function renderAuth(mode) {
  const isSignup = mode === 'signup';
  const errorBox = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const email = h('input', {
    id: 'email', name: 'email', type: 'email', autocomplete: 'email', required: true,
    placeholder: 'you@example.com',
  });
  const password = h('input', {
    id: 'password', name: 'password', type: 'password', required: true,
    autocomplete: isSignup ? 'new-password' : 'current-password',
    minLength: isSignup ? 8 : undefined, placeholder: isSignup ? 'At least 8 characters' : '',
  });
  const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, isSignup ? 'Create account' : 'Log in');

  function fail(message, field) {
    errorBox.textContent = message;
    errorBox.hidden = false;
    for (const input of [email, password]) input.removeAttribute('aria-invalid');
    const target = field === 'password' ? password : email;
    if (field) { target.setAttribute('aria-invalid', 'true'); target.focus(); }
  }

  const form = h('form', {
    class: 'auth-form', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const body = { email: email.value.trim(), password: password.value };
      // Client-side checks mirror the server's, for instant feedback.
      if (!body.email && !body.password) return fail('Please enter your email and password.', 'email');
      if (!body.email) return fail('Please enter your email.', 'email');
      if (!body.password) return fail('Please enter your password.', 'password');
      if (isSignup && password.value.length < 8) return fail('Password must be at least 8 characters.', 'password');
      submit.disabled = true;
      try {
        const data = await api('POST', isSignup ? '/auth/signup' : '/auth/login', body);
        state.user = data.user;
        renderHeader();
        go('#/');
      } catch (err) {
        fail(err.message, err.field);
      } finally {
        submit.disabled = false;
      }
    },
  },
  errorBox,
  h('label', { for: 'email' }, 'Email'), email,
  h('label', { for: 'password' }, 'Password'), password,
  submit);

  main.replaceChildren(h('section', { class: 'auth-card' },
    h('h1', {}, isSignup ? 'Create your account' : 'Welcome back'),
    h('p', { class: 'muted' }, isSignup
      ? 'Make lists, tick things off, and see them on every device.'
      : 'Log in to see your lists.'),
    form,
    h('p', { class: 'auth-switch' },
      isSignup ? 'Already have an account? ' : 'New to Clearlist? ',
      h('a', { href: isSignup ? '#/login' : '#/signup' }, isSignup ? 'Log in' : 'Create an account')),
  ));
  email.focus();
}

// ---------- Main app view ----------

function renderApp() {
  const layout = h('div', { class: `layout ${state.listId ? 'has-detail' : ''}` },
    renderSidebar(),
    h('section', { class: 'detail', 'aria-label': 'List items' }, state.listId ? renderDetail() : renderEmptyDetail()));
  main.replaceChildren(layout);
}

function renderSidebar() {
  const input = h('input', {
    name: 'name', placeholder: 'New list name', maxLength: 100, 'aria-label': 'New list name', autocomplete: 'off',
  });
  const form = h('form', {
    class: 'inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) { toast('Give your list a name first.', 'error'); input.focus(); return; }
      try {
        const { list } = await api('POST', '/lists', { name });
        state.lists.push(list);
        input.value = '';
        go(`#/lists/${list.id}`);
      } catch (err) { showError(err); }
    },
  }, input, h('button', { class: 'btn btn-primary', type: 'submit', 'aria-label': 'Add list' }, icon(ICONS.plus), h('span', {}, 'Add list')));

  const items = state.lists.map((l) => h('li', {},
    h('a', {
      href: `#/lists/${l.id}`, class: `list-link ${l.id === state.listId ? 'active' : ''}`,
      'aria-current': l.id === state.listId ? 'page' : false,
    },
    h('span', { class: 'list-name' }, l.name),
    h('span', { class: `badge ${l.open_count ? '' : 'badge-zero'}`, title: `${l.open_count} open of ${l.total_count}` },
      openLabel(l.open_count)))));

  return h('aside', { class: 'sidebar', 'aria-label': 'Your lists' },
    h('h1', { class: 'sidebar-title' }, 'Your lists'),
    form,
    state.lists.length
      ? h('ul', { class: 'lists' }, items)
      : h('p', { class: 'muted empty-hint' }, 'No lists yet. Create your first one above.'));
}

function renderEmptyDetail() {
  return h('div', { class: 'empty-detail' },
    h('p', {}, state.lists.length ? 'Pick a list to see its items.' : 'Create a list to get started.'));
}

function renderDetail() {
  const list = state.list;
  if (!list) return h('p', { class: 'muted' }, 'Loading…');

  // --- Header with rename/delete ---
  const title = h('h2', { class: 'list-title' }, list.name);
  const header = h('div', { class: 'detail-header' },
    h('a', { href: '#/', class: 'icon-btn back-btn', 'aria-label': 'Back to lists' }, icon(ICONS.back)),
    title,
    h('span', { class: 'badge', 'aria-live': 'polite' }, openLabel(list.open_count)),
    h('div', { class: 'detail-actions' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Rename list "${list.name}"`, title: 'Rename list', onclick: startRename }, icon(ICONS.edit)),
      h('button', { type: 'button', class: 'icon-btn danger', 'aria-label': `Delete list "${list.name}"`, title: 'Delete list', onclick: deleteList }, icon(ICONS.trash))));

  function startRename() {
    const input = h('input', { value: list.name, maxLength: 100, 'aria-label': 'List name', class: 'rename-input' });
    const form = h('form', {
      class: 'rename-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) { toast("List name can't be empty.", 'error'); input.focus(); return; }
        try {
          const { list: updated } = await api('PATCH', `/lists/${list.id}`, { name });
          Object.assign(list, updated);
          const idx = state.lists.findIndex((l) => l.id === list.id);
          if (idx >= 0) state.lists[idx] = { ...updated };
          renderApp();
          toast('List renamed.');
        } catch (err) { showError(err); }
      },
    }, input,
    h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save'),
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: renderApp }, 'Cancel'));
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') renderApp(); });
    title.replaceWith(form);
    input.focus();
    input.select();
  }

  async function deleteList() {
    const n = list.total_count;
    const ok = await confirmDialog(
      `Delete "${list.name}"${n ? ` and its ${n} item${n === 1 ? '' : 's'}` : ''}? This can't be undone.`,
      'Delete list');
    if (!ok) return;
    try {
      await api('DELETE', `/lists/${list.id}`);
      state.lists = state.lists.filter((l) => l.id !== list.id);
      toast('List deleted.');
      go('#/');
    } catch (err) { showError(err); }
  }

  // --- Add item ---
  const textInput = h('input', { name: 'text', placeholder: 'Add an item…', maxLength: 500, 'aria-label': 'New item', autocomplete: 'off' });
  const dueInput = h('input', { name: 'due', type: 'date', 'aria-label': 'Due date (optional)', title: 'Due date (optional)' });
  const addForm = h('form', {
    class: 'inline-form add-item',
    onsubmit: async (e) => {
      e.preventDefault();
      const text = textInput.value.trim();
      if (!text) { toast("Item can't be empty.", 'error'); textInput.focus(); return; }
      try {
        const { item } = await api('POST', `/lists/${list.id}/items`, { text, due_date: dueInput.value || null });
        state.items.push(item);
        textInput.value = '';
        dueInput.value = '';
        recount();
        renderApp();
        document.querySelector('.add-item input[name="text"]')?.focus();
      } catch (err) { showError(err); }
    },
  }, textInput, dueInput, h('button', { class: 'btn btn-primary', type: 'submit' }, icon(ICONS.plus), h('span', {}, 'Add')));

  // --- Filters ---
  const counts = {
    all: state.items.length,
    open: state.items.filter((i) => !i.done).length,
    done: state.items.filter((i) => i.done).length,
  };
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter items' },
    ['all', 'open', 'done'].map((f) => h('button', {
      type: 'button', class: `chip ${state.filter === f ? 'active' : ''}`, 'aria-pressed': String(state.filter === f),
      onclick: () => { state.filter = f; renderApp(); },
    }, `${f[0].toUpperCase()}${f.slice(1)} (${counts[f]})`)),
    counts.done ? h('button', { type: 'button', class: 'btn btn-ghost btn-small clear-done', onclick: clearDone }, 'Clear completed') : null);

  async function clearDone() {
    const ok = await confirmDialog(`Remove ${counts.done} completed item${counts.done === 1 ? '' : 's'} from this list?`, 'Clear completed');
    if (!ok) return;
    try {
      const data = await api('DELETE', `/lists/${list.id}/items/done`);
      state.items = state.items.filter((i) => !i.done);
      Object.assign(list, data.list);
      syncSidebarCount();
      renderApp();
      toast('Completed items cleared.');
    } catch (err) { showError(err); }
  }

  // --- Items ---
  const visible = state.items
    .filter((i) => state.filter === 'all' || (state.filter === 'open' ? !i.done : i.done))
    .sort((a, b) => (a.done - b.done) || (new Date(a.created_at) - new Date(b.created_at)) || (a.id - b.id));

  let body;
  if (!state.items.length) body = h('p', { class: 'muted empty-hint' }, 'This list is empty. Add your first item above.');
  else if (!visible.length) body = h('p', { class: 'muted empty-hint' }, state.filter === 'done' ? 'Nothing completed yet.' : 'All done — nice work!');
  else body = h('ul', { class: 'items' }, visible.map(renderItem));

  return h('div', { class: 'detail-inner' }, header, addForm, filters, body);
}

function renderItem(item) {
  const overdue = !item.done && item.due_date && item.due_date < todayISO();
  const checkboxId = `item-${item.id}`;
  const checkbox = h('input', {
    type: 'checkbox', id: checkboxId, checked: item.done, class: 'check',
    onchange: async () => {
      const done = checkbox.checked;
      try {
        const { item: updated } = await api('PATCH', `/items/${item.id}`, { done });
        Object.assign(item, updated);
        recount();
        renderApp();
        document.getElementById(checkboxId)?.focus();
      } catch (err) { checkbox.checked = !done; showError(err); }
    },
  });

  const text = h('label', { for: checkboxId, class: 'item-text' }, item.text);
  const meta = item.due_date
    ? h('span', { class: `due ${overdue ? 'overdue' : ''}` }, overdue ? `Overdue · ${formatDue(item.due_date)}` : `Due ${formatDue(item.due_date)}`)
    : null;

  const li = h('li', { class: `item ${item.done ? 'done' : ''} ${overdue ? 'is-overdue' : ''}` },
    checkbox,
    h('div', { class: 'item-body' }, text, meta),
    h('div', { class: 'item-actions' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit "${item.text}"`, title: 'Edit item', onclick: startEdit }, icon(ICONS.edit)),
      h('button', { type: 'button', class: 'icon-btn danger', 'aria-label': `Delete "${item.text}"`, title: 'Delete item', onclick: deleteItem }, icon(ICONS.trash))));

  function startEdit() {
    const input = h('input', { value: item.text, maxLength: 500, 'aria-label': 'Item text', class: 'edit-input' });
    const due = h('input', { type: 'date', value: item.due_date || '', 'aria-label': 'Due date (optional)' });
    const form = h('form', {
      class: 'edit-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const value = input.value.trim();
        if (!value) { toast("Item can't be empty.", 'error'); input.focus(); return; }
        try {
          const { item: updated } = await api('PATCH', `/items/${item.id}`, { text: value, due_date: due.value || null });
          Object.assign(item, updated);
          renderApp();
        } catch (err) { showError(err); }
      },
    }, input, due,
    h('div', { class: 'edit-buttons' },
      h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, 'Save'),
      h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: renderApp }, 'Cancel')));
    form.addEventListener('keydown', (e) => { if (e.key === 'Escape') renderApp(); });
    li.replaceChildren(form);
    li.classList.add('editing');
    input.focus();
    input.select();
  }

  async function deleteItem() {
    try {
      await api('DELETE', `/items/${item.id}`);
      state.items = state.items.filter((i) => i.id !== item.id);
      recount();
      renderApp();
      toast('Item deleted.');
    } catch (err) { showError(err); }
  }

  return li;
}

function recount() {
  if (!state.list) return;
  state.list.open_count = state.items.filter((i) => !i.done).length;
  state.list.total_count = state.items.length;
  syncSidebarCount();
}

function syncSidebarCount() {
  const entry = state.lists.find((l) => l.id === state.list.id);
  if (entry) {
    entry.open_count = state.list.open_count;
    entry.total_count = state.list.total_count;
  }
}

// ---------- Router ----------

async function ensureUser() {
  if (state.user) return true;
  // Once we know the visitor is signed out, moving between login and sign-up needs no round trip.
  // (Login, sign-up and any 401 response update state.user directly.)
  if (state.checkedSession) return false;
  try {
    const { user } = await api('GET', '/auth/me');
    state.user = user;
    state.checkedSession = true;
    return Boolean(user);
  } catch {
    return false;
  }
}

let routeToken = 0;
async function route() {
  const token = ++routeToken;
  const hash = location.hash || '#/';
  const loggedIn = await ensureUser();
  if (token !== routeToken) return;
  renderHeader();

  if (hash === '#/login' || hash === '#/signup') {
    if (loggedIn) return go('#/');
    document.title = hash === '#/signup' ? 'Sign up · Clearlist' : 'Log in · Clearlist';
    return renderAuth(hash.slice(2));
  }

  // Everything else needs a session; signed-out visitors go to the login page.
  if (!loggedIn) return go('#/login');

  const match = hash.match(/^#\/lists\/(\d+)$/);
  const listId = match ? Number(match[1]) : null;
  if (listId !== state.listId) state.filter = 'all';
  state.listId = listId;
  state.list = null;
  state.items = [];

  try {
    const { lists } = await api('GET', '/lists');
    if (token !== routeToken) return;
    state.lists = lists;
    renderApp();
    if (listId) {
      const data = await api('GET', `/lists/${listId}`);
      if (token !== routeToken) return;
      state.list = data.list;
      state.items = data.items;
      document.title = `${data.list.name} · Clearlist`;
      renderApp();
    } else {
      document.title = 'Your lists · Clearlist';
    }
  } catch (err) {
    if (err.status === 404) { toast('That list does not exist.', 'error'); return go('#/'); }
    if (err.status !== 401) showError(err);
  }
}

window.addEventListener('hashchange', route);
route();
