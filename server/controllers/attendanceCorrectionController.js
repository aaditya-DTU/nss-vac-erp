const { isObjectIdOrHexString } = require('mongoose');
const AttendanceCorrection = require('../models/AttendanceCorrection');
const Attendance = require('../models/Attendance');
const Event = require('../models/Event');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { notify } = require('../utils/ledger');
const {
  attendanceError, writeAttendance, eventCreditRecords, ensureEventCredit,
  isDuplicateAttendance, publishEventCredit,
} = require('../utils/eventAttendance');

const EVENT_FIELDS = 'title location startTime endTime hoursWorth pointsWorth';

function completedEvents() {
  return { status: { $ne: 'cancelled' }, $or: [{ endTime: { $lte: new Date() } }, { status: 'completed' }] };
}

exports.eligibleEvents = async (req, res, next) => {
  try {
    const events = await Event.find(completedEvents()).select(EVENT_FIELDS).sort({ startTime: -1 }).lean();
    const attended = await Attendance.find({ student: req.user._id, event: { $in: events.map((event) => event._id) } })
      .distinct('event');
    const attendedIds = new Set(attended.map(String));
    res.json({ success: true, events: events.map((event) => ({ ...event, checkedIn: attendedIds.has(String(event._id)) })) });
  } catch (err) {
    next(err);
  }
};

exports.listMine = async (req, res, next) => {
  try {
    const requests = await AttendanceCorrection.find({ student: req.user._id })
      .populate('event', EVENT_FIELDS).sort({ createdAt: -1 }).lean();
    res.json({ success: true, requests });
  } catch (err) {
    next(err);
  }
};

exports.createRequest = async (req, res, next) => {
  try {
    const { eventId, issue, explanation } = req.body;
    if (!isObjectIdOrHexString(eventId) || !['missed_checkin', 'missing_credit'].includes(issue)) {
      return res.status(400).json({ success: false, message: 'Choose an event and a correction type.' });
    }
    if (typeof explanation !== 'string' || !explanation.trim() || explanation.trim().length > 1000) {
      return res.status(400).json({ success: false, message: 'Enter an explanation of 1 to 1,000 characters.' });
    }
    if (!await Event.exists({ _id: eventId, ...completedEvents() })) {
      return res.status(400).json({ success: false, message: 'You can request a correction for a completed event only.' });
    }

    const student = req.user._id;
    const checkedIn = Boolean(await Attendance.exists({ event: eventId, student }));
    if ((issue === 'missing_credit') !== checkedIn) {
      return res.status(409).json({
        success: false,
        message: checkedIn ? 'You already have a check-in. Report missing credit instead.' : 'Report a missed check-in when there is no attendance record.',
      });
    }

    await AttendanceCorrection.init();
    const request = await AttendanceCorrection.create({ event: eventId, student, issue, explanation });
    await request.populate('event', EVENT_FIELDS);
    res.status(201).json({ success: true, request });
  } catch (err) {
    if (isDuplicateAttendance(err)) {
      return res.status(409).json({ success: false, message: 'You already have a pending correction for this event.' });
    }
    next(err);
  }
};

exports.listRequests = async (req, res, next) => {
  try {
    const { status = 'pending', page = '1' } = req.query;
    const pageNumber = Number(page);
    const limit = 20;
    const offset = (pageNumber - 1) * limit;
    if (!['pending', 'approved', 'rejected'].includes(status) || !Number.isSafeInteger(pageNumber) || pageNumber < 1 || !Number.isSafeInteger(offset)) {
      return res.status(400).json({ success: false, message: 'Invalid request filter.' });
    }
    const order = status === 'pending' ? 1 : -1;
    const [requests, total] = await Promise.all([
      AttendanceCorrection.find({ status }).populate('event', EVENT_FIELDS).populate('student', 'name rollNo')
        .sort({ createdAt: order, _id: order }).skip(offset).limit(limit).lean(),
      AttendanceCorrection.countDocuments({ status }),
    ]);
    res.json({ success: true, requests, total, pages: Math.ceil(total / limit) });
  } catch (err) {
    next(err);
  }
};

async function findRequest(id) {
  if (!isObjectIdOrHexString(id)) return null;
  return AttendanceCorrection.findById(id).populate('event', EVENT_FIELDS)
    .populate('student', 'name rollNo branch year isActive').populate('reviewedBy', 'name').lean();
}

exports.getRequest = async (req, res, next) => {
  try {
    const request = await findRequest(req.params.id);
    if (!request) return res.status(404).json({ success: false, message: 'Correction request not found.' });
    if (!request.event || !request.student) {
      return res.json({ success: true, request, attendance: null, credits: [], registered: false });
    }
    const event = request.event._id;
    const student = request.student._id;
    const [attendance, creditRecords, registration] = await Promise.all([
      Attendance.findOne({ event, student }).populate('markedBy', 'name').lean(),
      eventCreditRecords(student, [event]),
      Event.exists({ _id: event, registeredStudents: student }),
    ]);
    const credits = [...creditRecords.awards, ...creditRecords.reversals].sort((a, b) => a.createdAt - b.createdAt);
    res.json({ success: true, request, attendance, credits, registered: Boolean(registration) });
  } catch (err) {
    next(err);
  }
};

async function applyCorrection(request, adminId, session) {
  const event = await Event.findOne({ _id: request.event, ...completedEvents() }).session(session);
  if (!event) throw attendanceError(409, 'This event is no longer eligible for a correction.');
  const student = await User.exists({ _id: request.student, role: 'student', isActive: true }).session(session);
  if (!student) throw attendanceError(409, 'The student account is no longer active.');

  // Touch the attendance row so an approval and a check-in removal cannot both commit against stale records.
  const mayAddAttendance = request.issue === 'missed_checkin';
  const attendance = await Attendance.findOneAndUpdate({ event: event._id, student: request.student }, {
    $set: { updatedAt: new Date() },
    $setOnInsert: { method: 'manual', markedBy: adminId },
  }, { session, new: true, upsert: mayAddAttendance, includeResultMetadata: true });
  if (!attendance.value) throw attendanceError(409, 'The check-in is missing. Ask the student to report a missed check-in.');

  const credit = await ensureEventCredit({
    event, studentId: request.student, awardedBy: adminId, session,
    note: `Attendance correction: ${event.title}`,
  });
  return {
    credit,
    resolution: {
      attendanceAdded: !attendance.lastErrorObject.updatedExisting,
      creditAdded: Boolean(credit),
      hoursAwarded: credit?.hours ?? 0,
      pointsAwarded: credit?.points ?? 0,
    },
  };
}

async function saveReview(id, status, reviewNote, adminId, session) {
  const request = await AttendanceCorrection.findById(id).session(session);
  if (!request) throw attendanceError(404, 'Correction request not found.');
  if (request.status !== 'pending') throw attendanceError(409, 'This correction request was already reviewed.');

  const { credit, resolution } = status === 'approved' ? await applyCorrection(request, adminId, session) : {};
  request.set({ status, reviewNote, reviewedAt: new Date(), reviewedBy: adminId, resolution });
  await request.save({ session });
  await new AuditLog({
    actor: adminId, action: `attendance.correction.${status}`, targetType: 'AttendanceCorrection', targetId: request._id,
    meta: { student: request.student, event: request.event, resolution },
  }).save({ session });

  const event = await Event.findById(request.event).select('title').session(session);
  const notification = await notify({
    userId: request.student, title: `Attendance correction ${status}`,
    message: `Your correction request for ${event?.title || 'the event'} was ${status}.`,
    link: '/attendance-corrections', session,
  });
  return { request, credit, notification };
}

exports.reviewRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { status, reviewNote = '' } = req.body;
    if (!isObjectIdOrHexString(id)) return res.status(404).json({ success: false, message: 'Correction request not found.' });
    if (!['approved', 'rejected'].includes(status) || typeof reviewNote !== 'string' || reviewNote.trim().length > 1000) {
      return res.status(400).json({ success: false, message: 'Choose a decision and limit your note to 1,000 characters.' });
    }
    if (status === 'rejected' && !reviewNote.trim()) {
      return res.status(400).json({ success: false, message: 'Explain the rejection so the student knows why.' });
    }

    const review = () => writeAttendance((session) => saveReview(id, status, reviewNote, req.user._id, session));
    const { request, credit, notification } = await review().catch((err) => {
      if (status === 'approved' && isDuplicateAttendance(err)) return review();
      throw err;
    });
    const io = req.app.get('io');
    if (credit) await publishEventCredit(io, request.student, [credit]);
    if (io) io.to(`user:${request.student}`).emit('notification:new', notification);
    res.json({ success: true, request });
  } catch (err) {
    if (err.statusCode && err.statusCode < 500) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
};
