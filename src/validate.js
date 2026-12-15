'use strict';

class HttpError extends Error {
  constructor(status, message, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function requireText(value, field, label, max) {
  const v = str(value);
  if (!v) throw new HttpError(400, `${label} can't be empty.`, field);
  if (v.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer.`, field);
  return v;
}

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new HttpError(404, 'Not found.');
  return n;
}

// Accepts "YYYY-MM-DD", null or "" (clears the date). Returns undefined if absent.
function parseDueDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, 'Due date must be a valid date.', 'due_date');
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'Due date must be a valid date.', 'due_date');
  }
  return value;
}

module.exports = { HttpError, EMAIL_RE, str, requireText, parseId, parseDueDate };
