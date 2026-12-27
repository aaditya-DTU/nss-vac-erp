const PointsLedger = require('../models/PointsLedger');
const User = require('../models/User');
const Notification = require('../models/Notification');

// Central place where NSS hours/points are ever credited. Writing here and
// updating the User cache atomically is what keeps the leaderboard and the
// certificate-eligibility check trustworthy — nothing should mutate
// User.totalHours/totalPoints directly anywhere else in the codebase.
async function awardCredit({ studentId, source, refId, points = 0, hours = 0, note, awardedBy, io, session }) {
  const entry = await new PointsLedger({ student: studentId, source, refId, points, hours, note, awardedBy }).save({ session });

  const updatedUser = await User.findByIdAndUpdate(
    studentId,
    { $inc: { totalPoints: points, totalHours: hours } },
    { new: true, session }
  );

  if (io && updatedUser) {
    emitLedgerUpdate(io, updatedUser, { points, hours });
  }

  return entry;
}

function emitLedgerUpdate(io, user, delta) {
  io.to(`user:${user._id}`).emit('ledger:update', {
    totalPoints: user.totalPoints,
    totalHours: user.totalHours,
    delta,
  });
}

async function reverseCredit({ studentId, originalEntry, note, awardedBy, io, session }) {
  return awardCredit({
    studentId,
    source: 'reversal',
    refId: originalEntry._id,
    points: -originalEntry.points,
    hours: -originalEntry.hours,
    note: note || `Reversal of ledger entry ${originalEntry._id}`,
    awardedBy,
    io,
    session,
  });
}

async function notify({ userId, title, message, type = 'general', link, io, session }) {
  const n = await new Notification({ user: userId, title, message, type, link }).save({ session });
  if (io) io.to(`user:${userId}`).emit('notification:new', n);
  return n;
}

module.exports = { awardCredit, reverseCredit, notify, emitLedgerUpdate };
