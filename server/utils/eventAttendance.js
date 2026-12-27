const { connection } = require('mongoose');
const Attendance = require('../models/Attendance');
const PointsLedger = require('../models/PointsLedger');
const User = require('../models/User');
const { awardCredit, emitLedgerUpdate } = require('./ledger');

function attendanceError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

async function writeAttendance(work, { allowStandalone = false } = {}) {
  try {
    return await connection.transaction(work);
  } catch (err) {
    if (err.code !== 20 || !err.message.includes('Transaction numbers are only allowed')) throw err;
    // Standalone databases cannot commit changes across these collections atomically.
    if (allowStandalone) return work(null);
    throw attendanceError(503, 'Reviewing attendance corrections requires a MongoDB replica set.');
  }
}

async function eventCreditRecords(studentId, eventIds, session = null) {
  const awards = await PointsLedger.find({ student: studentId, source: 'event', refId: { $in: eventIds } })
    .sort({ createdAt: 1 }).session(session).lean();
  const reversals = awards.length ? await PointsLedger.find({
    student: studentId, source: 'reversal', refId: { $in: awards.map((entry) => entry._id) },
  }).sort({ createdAt: 1 }).session(session).lean() : [];

  const reversedIds = new Set(reversals.map((entry) => String(entry.refId)));
  return { awards, reversals, active: awards.filter((entry) => !reversedIds.has(String(entry._id))) };
}

async function ensureEventCredit({ event, studentId, awardedBy, note, session }) {
  const { active } = await eventCreditRecords(studentId, [event._id], session);
  if (active.length) return null;

  return awardCredit({
    studentId, source: 'event', refId: event._id, points: event.pointsWorth,
    hours: event.hoursWorth, note, awardedBy, session,
  });
}

async function recordEventAttendance({ event, studentId, method, markedBy, distanceFromVenueMeters, session }) {
  const attendance = await new Attendance({
    event: event._id, student: studentId, method, markedBy, distanceFromVenueMeters,
  }).save({ session });
  const credit = await ensureEventCredit({
    event, studentId, awardedBy: markedBy, session,
    note: method === 'manual' ? `Attended (manual): ${event.title}` : `Attended: ${event.title}`,
  });
  return { attendance, credit };
}

async function publishEventCredit(io, studentId, entries) {
  if (!io || !entries.length) return;
  try {
    const user = await User.findById(studentId).select('totalPoints totalHours');
    if (!user) return;
    const delta = entries.reduce((totals, entry) => ({
      points: totals.points + entry.points, hours: totals.hours + entry.hours,
    }), { points: 0, hours: 0 });
    emitLedgerUpdate(io, user, delta);
  } catch (err) {
    console.error('Could not publish event credit update:', err.message);
  }
}

function isDuplicateAttendance(err) {
  return err.code === 11000 && err.keyPattern?.event === 1 && err.keyPattern?.student === 1;
}

module.exports = {
  attendanceError, writeAttendance, eventCreditRecords, ensureEventCredit,
  recordEventAttendance, publishEventCredit, isDuplicateAttendance,
};
