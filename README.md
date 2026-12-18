# Clearlist

A simple, secure to-do list web app with user accounts — built for the ATF AI Challenge warm-up exercise.

**Built by Team IntegraFlow.**

**Live app:** https://clearlist-c8w4.onrender.com

> Hosted on Render's free tier: if nobody has used the app for ~15 minutes, the first page load can take up to a minute while the server wakes up. After that it is fast.

## What we built

Anyone can sign up with an email and password, then create to-do lists and tick items off. Everything is stored on the server, so the same lists appear on every browser and device you log in from.

### Required features

| Area | What works |
|---|---|
| **Accounts** | Sign up, log in and log out. Sessions survive page refreshes for 30 days (or until you log out). Clear errors for wrong credentials, duplicate accounts, invalid email, short password and empty fields. |
| **Access control** | Signed-out visitors are sent to the login page and the API returns `401` for every list/item route. Every database query is scoped to the logged-in user, so editing a URL or API request to point at someone else's list or item returns `404` — it can never be read or changed. |
| **Lists** | Create, rename (pencil icon) and delete (bin icon, with a confirmation dialog). The sidebar shows only your own lists, each with its number of **open** items. |
| **Items** | Add, edit text, mark done / not done, delete. Done items are struck through, greyed out and moved to the bottom of the list. |
| **Data** | All lists and items live in PostgreSQL on the server. Nothing is kept only in the browser (the browser stores only the dark-mode preference). |

### Stretch goals included

- **Due dates** on items, with overdue open items highlighted.
- **Filter** a list by All / Open / Done, plus a **Clear completed** button (with confirmation).
- **Automated tests in CI** — GitHub Actions runs the API test suite against a real PostgreSQL on every push.
- **Accessibility** — full keyboard use (Enter to save, Escape to cancel edits, skip link, visible focus rings), labelled controls for screen readers, live regions for counts and messages.
- **Dark mode** — follows the system setting, with a toggle in the header.

## Stack

- **Back end:** Node.js 22, Express 5, PostgreSQL (`pg`)
- **Front end:** plain HTML, CSS and JavaScript (no build step) — a small single-page app with hash routing
- **Auth:** our own email + password accounts
- **Tests:** Node's built-in test runner + Supertest, run on GitHub Actions

## Hosting

- **Web service:** Render (free plan, Oregon), auto-deploys on every push to the deployed branch
- **Database:** Render PostgreSQL 16 (free plan)
- HTTPS is provided by Render; the app also redirects any plain-HTTP request to HTTPS and sends HSTS.
- `render.yaml` is a Render Blueprint describing the same setup, so it can be recreated in one click.

## Security

- **Passwords** are hashed with bcrypt (cost 12) and never stored or logged in plain text.
- **Sessions** use a random 256-bit token in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. Only a SHA-256 hash of the token is stored in the database; logging out deletes it.
- **Authorisation** is enforced in SQL (`... WHERE user_id = $current_user`), not in the browser. Tests cover a second user trying to read, rename, delete and add to another user's list and items.
- **CSRF:** writes must come from the same origin and carry a JSON body.
- **XSS:** the front end inserts user text with `textContent` only, and a strict Content-Security-Policy (via Helmet) blocks inline and third-party scripts.
- **Brute force:** login and sign-up are rate-limited.
- **Secrets** (the database URL) live in Render's environment variables, never in the repository. See `.env.example` for the variables.

## Run it locally

You need **Node.js 20+** and **PostgreSQL 14+**.

```bash
git clone https://github.com/hwbutias/Clearlist-.git
cd Clearlist-
npm install

# Create a database and user (adjust to your Postgres setup)
createuser clearlist --pwprompt          # enter: clearlist
createdb clearlist --owner clearlist

cp .env.example .env                     # edit DATABASE_URL if yours differs
npm run dev                              # starts on http://localhost:3000
```

Tables are created automatically when the server starts (you can also run `npm run migrate`).

Prefer Docker for the database? This gives you a matching Postgres:

```bash
docker run -d --name clearlist-db -p 5432:5432 \
  -e POSTGRES_USER=clearlist -e POSTGRES_PASSWORD=clearlist -e POSTGRES_DB=clearlist postgres:16
```

### Run the tests

The tests need their own, throwaway database (they wipe it first):

```bash
createdb clearlist_test --owner clearlist
TEST_DATABASE_URL=postgres://clearlist:clearlist@localhost:5432/clearlist_test npm test
```

### Environment variables

| Name | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `PORT` | no | Port to listen on (default `3000`) |
| `NODE_ENV` | no | Set to `production` when deployed behind HTTPS (turns on Secure cookies, HTTPS redirect and HSTS) |
| `PGSSL` | no | `require` or `disable` to override the automatic database TLS choice |

## Project layout

```
src/
  server.js     starts the server, runs migrations, prunes expired sessions
  app.js        Express app: security headers, CSRF check, static files, errors
  routes.js     JSON API: /api/auth/*, /api/lists/*, /api/items/*
  auth.js       password hashing and cookie sessions
  migrate.js    database schema (idempotent)
  db.js         PostgreSQL connection pool
  validate.js   input validation helpers
public/         the front end (index.html, app.js, styles.css)
test/           API integration tests
```

### API overview

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/signup` | Create an account and log in |
| POST | `/api/auth/login` · `/api/auth/logout` | Log in / out |
| GET | `/api/auth/me` | Current user (or `null`) |
| GET / POST | `/api/lists` | Your lists (with open counts) / create a list |
| GET / PATCH / DELETE | `/api/lists/:id` | A list and its items / rename / delete |
| POST | `/api/lists/:id/items` | Add an item |
| DELETE | `/api/lists/:id/items/done` | Clear completed items |
| PATCH / DELETE | `/api/items/:id` | Edit text, done or due date / delete |

## Known issues and limitations

- **Cold starts:** Render's free plan puts the server to sleep after ~15 minutes without traffic. A scheduled GitHub Action (`.github/workflows/keepalive.yml`) visits the app every 10 minutes to keep it awake; if GitHub delays that job, the first request can still take a few seconds.
- **Free database lifetime:** Render's free PostgreSQL expires 30 days after creation (mid-January 2027). It needs upgrading to a paid plan to keep the data beyond that.
- **No password reset or email verification** — there is no email sending; an account's email is not confirmed.
- **No list sharing or drag-and-drop reordering** — items are ordered open-first, then by when they were added.
- **Rate limiting is per server instance** (in memory), which is fine for a single instance but would need a shared store if scaled out.
- Due dates are calendar dates without a time; "overdue" is judged by the viewer's local date.
