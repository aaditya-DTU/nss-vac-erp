const { createHash } = require('node:crypto');
const { parse } = require('csv-parse/sync');
const User = require('../models/User');
const Task = require('../models/Task');
const Event = require('../models/Event');
const Submission = require('../models/Submission');
const { Semester, SemesterState } = require('../models/Semester');
const { isAllowedEmailDomain } = require('./otpHelpers');

const PROFILE_FIELDS = ['name', 'rollNo', 'branch', 'year', 'section'];
const REQUIRED_COLUMNS = ['name', 'email', 'rollNo', 'branch', 'year', 'section'];
const HEADERS = {
  name: 'name', studentname: 'name', email: 'email', emailaddress: 'email',
  rollno: 'rollNo', rollnumber: 'rollNo', branch: 'branch', year: 'year', section: 'section',
};
const MAX_CSV_BYTES = 1024 * 1024;
const MAX_ROSTER_ROWS = 5000;
const IST_OFFSET_MS = 330 * 60 * 1000;

function rolloverError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function termInput(name, startDate) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw rolloverError(400, 'Enter a semester name of 1 to 100 characters.');
  }
  const date = typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate)
    ? new Date(`${startDate}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== startDate) {
    throw rolloverError(400, 'Enter a valid semester start date.');
  }
  return { name: name.trim(), nameKey: name.trim().toLowerCase(), startDate };
}

function parseRows(csv) {
  if (typeof csv !== 'string' || !csv.trim() || Buffer.byteLength(csv) > MAX_CSV_BYTES) {
    throw rolloverError(400, 'Upload a non-empty CSV file of 1 MB or less.');
  }
  let records;
  try {
    records = parse(csv, {
      bom: true, skip_empty_lines: true, trim: true, info: true, max_record_size: 4096,
      columns(headers) {
        const columns = headers.map((header) => {
          const key = header.toLowerCase().replace(/[^a-z]/g, '');
          return Object.hasOwn(HEADERS, key) ? HEADERS[key] : false;
        });
        if (REQUIRED_COLUMNS.some((column) => columns.filter((value) => value === column).length !== 1)) {
          throw rolloverError(400, 'The CSV needs one column each for name, email, rollNo, branch, year and section.');
        }
        return columns;
      },
    });
  } catch (err) {
    if (err.statusCode) throw err;
    throw rolloverError(400, `Could not read the CSV${err.lines ? ` near line ${err.lines}` : ''}. Check the separators, quotes and column count.`);
  }
  if (!records.length || records.length > MAX_ROSTER_ROWS) {
    throw rolloverError(400, `Include between 1 and ${MAX_ROSTER_ROWS} student rows.`);
  }

  return records.map(({ record, info }) => {
    const student = {
      name: record.name.trim(), email: record.email.trim().toLowerCase(), rollNo: record.rollNo.trim().toUpperCase(),
      branch: record.branch.trim(), year: Number(record.year.trim()), section: record.section.trim(),
    };
    const conflicts = [];
    if (!student.name || student.name.length > 150) conflicts.push('Enter a student name of 1 to 150 characters.');
    if (student.email.length > 254 || !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(student.email) || !isAllowedEmailDomain(student.email)) {
      conflicts.push(`Use a valid @${process.env.ALLOWED_EMAIL_DOMAIN || 'dtu.ac.in'} email address.`);
    }
    if (!student.rollNo || student.rollNo.length > 60) conflicts.push('Enter a roll number of 1 to 60 characters.');
    if (!student.branch || student.branch.length > 80) conflicts.push('Enter a branch of 1 to 80 characters.');
    if (!/^[1-4]$/.test(record.year.trim())) conflicts.push('Year must be 1, 2, 3 or 4.');
    if (!student.section || student.section.length > 40) conflicts.push('Enter a section of 1 to 40 characters.');
    return { line: info.lines, student, conflicts };
  });
}

function groupByKey(items, readKey) {
  const grouped = new Map();
  for (const item of items) {
    const key = readKey(item);
    if (key) {
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(item);
    }
  }
  return grouped;
}

function planRoster(roster, accounts) {
  const incomingEmails = groupByKey(roster, (row) => row.student.email);
  const incomingRolls = groupByKey(roster, (row) => row.student.rollNo);
  const accountEmails = groupByKey(accounts, (account) => account.email?.trim().toLowerCase());
  const accountRolls = groupByKey(accounts, (account) => account.rollNo?.trim().toUpperCase());

  return roster.map((row) => {
    const { email, rollNo } = row.student;
    const conflicts = [...row.conflicts];
    if (incomingEmails.get(email)?.length > 1) conflicts.push('Email is repeated in the CSV.');
    if (incomingRolls.get(rollNo)?.length > 1) conflicts.push('Roll number is repeated in the CSV.');

    const matches = new Set([...(accountEmails.get(email) || []), ...(accountRolls.get(rollNo) || [])]);
    if (matches.size > 1) conflicts.push('The email or roll number points to multiple accounts.');
    const existing = matches.size === 1 ? matches.values().next().value : null;
    if (existing) {
      if (existing.role !== 'student') conflicts.push('This email or roll number belongs to an admin account.');
      else if (!existing.isActive && !existing.rosterDeactivatedIn) conflicts.push('This student account was deactivated outside rollover. Review it in Students before importing.');
      if (existing.email?.trim().toLowerCase() !== email || (existing.rollNo && existing.rollNo.trim().toUpperCase() !== rollNo)) {
        conflicts.push('The email and roll number disagree with the existing account.');
      }
    }

    const current = existing?.role === 'student' ? Object.fromEntries(PROFILE_FIELDS.map((field) => [field, existing[field] ?? ''])) : null;
    const changes = current ? PROFILE_FIELDS.filter((field) => current[field] !== row.student[field]) : [];
    let action = 'unchanged';
    if (conflicts.length) action = 'conflict';
    else if (!existing) action = 'add';
    else if (!existing.isActive) action = 'reactivate';
    else if (changes.length) action = 'update';
    return { ...row, conflicts, action, changes, current, studentId: existing?._id };
  });
}

async function currentSemester(session = null) {
  const state = await SemesterState.findById('current').session(session).lean();
  return state ? Semester.findById(state.current).session(session).lean() : null;
}

async function prepareRollover(input, session = null) {
  const previous = termInput(input.previousName, input.previousStart);
  const next = termInput(input.nextName, input.nextStart);
  const today = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  if (next.startDate <= previous.startDate || next.startDate > today) {
    throw rolloverError(400, 'The new semester must start after the previous semester and on or before today (IST).');
  }
  if (next.nameKey === previous.nameKey) throw rolloverError(400, 'Use a different name for the new semester.');

  const current = await currentSemester(session);
  if (current && (current.name !== previous.name || current.startDate !== previous.startDate)) {
    throw rolloverError(409, 'The current semester changed. Reload the page and start a new preview.');
  }
  const terms = current ? [next] : [previous, next];
  const existingTerm = await Semester.exists({ $or: terms.flatMap((term) => [
    { nameKey: term.nameKey }, { startDate: term.startDate },
  ]) }).session(session);
  if (existingTerm) throw rolloverError(409, 'A semester already uses one of these names or start dates.');

  const roster = parseRows(input.csv);
  const accountRecords = await User.find().select('name email rollNo branch year section role isActive isVerified totalHours totalPoints rosterSemester rosterDeactivatedIn')
    .sort({ _id: 1 }).session(session).lean();
  const accounts = accountRecords.map((account) => ({ isActive: true, ...account }));
  const rows = planRoster(roster, accounts);
  const included = new Set(rows.filter((row) => row.studentId).map((row) => String(row.studentId)));
  const deactivations = accounts
    .filter((account) => account.role === 'student' && account.isActive && !included.has(String(account._id)))
    .map(({ _id, name, email, rollNo }) => ({ _id, name, email, rollNo }));
  const archivedStudents = accounts.filter((account) => account.role === 'student' && (
    !current || String(account.rosterSemester) === String(current._id) || (!account.rosterSemester && account.isActive)
  ));
  const start = new Date(`${previous.startDate}T00:00:00+05:30`);
  const cutoff = new Date(`${next.startDate}T00:00:00+05:30`);
  const range = { $gte: start, $lt: cutoff };
  const tasks = await Task.find({ deadline: range, archivedSemester: null })
    .select('title deadline status').sort({ _id: 1 }).session(session).lean();
  const events = await Event.find({ endTime: range, archivedSemester: null })
    .select('title endTime status isAttendanceOpen').sort({ _id: 1 }).session(session).lean();
  const pendingSubmissions = await Submission.countDocuments({ task: { $in: tasks.map((task) => task._id) }, status: 'pending' }).session(session);
  const counts = {
    additions: rows.filter((row) => row.action === 'add').length,
    updates: rows.filter((row) => row.action === 'update').length,
    unchanged: rows.filter((row) => row.action === 'unchanged').length,
    conflicts: rows.filter((row) => row.action === 'conflict').length,
    deactivations: deactivations.length,
    reactivations: rows.filter((row) => row.action === 'reactivate').length,
  };
  const archiveCounts = { students: archivedStudents.length, tasks: tasks.length, events: events.length };
  const previewId = createHash('sha256').update(JSON.stringify([
    previous, next, current?._id, rows, deactivations, tasks, events, pendingSubmissions,
    archivedStudents.map(({ _id, name, email, rollNo, branch, year, section, isActive, isVerified }) => (
      [_id, name, email, rollNo, branch, year, section, isActive, isVerified]
    )),
  ])).digest('hex');

  return { previous, next, current, rows, deactivations, archivedStudents, tasks, events, pendingSubmissions, counts, archiveCounts, previewId };
}

module.exports = { currentSemester, prepareRollover, rolloverError };
