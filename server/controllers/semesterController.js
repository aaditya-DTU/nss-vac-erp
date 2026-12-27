const { connection, isObjectIdOrHexString } = require('mongoose');
const { Semester, SemesterState } = require('../models/Semester');
const SemesterRoster = require('../models/SemesterRoster');
const User = require('../models/User');
const Task = require('../models/Task');
const Event = require('../models/Event');
const AuditLog = require('../models/AuditLog');
const { currentSemester, prepareRollover, rolloverError } = require('../utils/semesterRollover');

const TERM_FIELDS = 'name startDate endBefore archivedAt archiveCounts importCounts previous';

function respondToError(err, res, next) {
  if (err.statusCode) return res.status(err.statusCode).json({ success: false, message: err.message });
  next(err);
}

exports.overview = async (req, res, next) => {
  try {
    const [current, archives] = await Promise.all([
      currentSemester(),
      Semester.find({ archivedAt: { $exists: true } }).select(TERM_FIELDS).sort({ startDate: -1 }).lean(),
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, current, archives });
  } catch (err) {
    next(err);
  }
};

exports.preview = async (req, res, next) => {
  try {
    const plan = await prepareRollover(req.body);
    const { previous, next: upcoming, counts, archiveCounts, pendingSubmissions, previewId, rows, deactivations } = plan;
    res.set('Cache-Control', 'private, no-store');
    res.json({
      success: true, previous, upcoming, counts, archiveCounts, pendingSubmissions, previewId,
      rows: rows.map(({ studentId, ...row }) => row),
      deactivations: deactivations.map(({ _id, ...student }) => student),
    });
  } catch (err) {
    respondToError(err, res, next);
  }
};

async function saveRollover(input, actor, session) {
  const applied = await Semester.findOne({ previewId: input.previewId, startedBy: actor }).select(TERM_FIELDS).session(session).lean();
  if (applied) return { current: applied, archiveId: applied.previous };

  const plan = await prepareRollover(input, session);
  if (plan.previewId !== input.previewId) throw rolloverError(409, 'The roster or semester records changed. Preview the rollover again.');
  if (plan.counts.conflicts) throw rolloverError(409, 'Resolve the roster conflicts and preview the corrected file before applying.');
  if (plan.deactivations.length && input.confirmDeactivations !== true) {
    throw rolloverError(409, 'Review the omitted accounts and apply the rollover with sign-in changes.');
  }

  const archiveFields = {
    endBefore: plan.next.startDate, archivedAt: new Date(), archivedBy: actor, archiveCounts: plan.archiveCounts,
  };
  const archive = plan.current
    ? await Semester.findOneAndUpdate({ _id: plan.current._id, archivedAt: { $exists: false } }, archiveFields, { new: true, session })
    : await new Semester({ ...plan.previous, ...archiveFields }).save({ session });
  if (!archive) throw rolloverError(409, 'The previous semester was already archived. Reload the page.');

  const { additions, updates, unchanged, reactivations } = plan.counts;
  const current = await new Semester({
    ...plan.next, previous: archive._id, startedBy: actor, previewId: input.previewId,
    importCounts: { additions, updates, unchanged, reactivations, deactivations: plan.deactivations.length },
  }).save({ session });
  await SemesterState.updateOne({ _id: 'current' }, { $set: { current: current._id } }, { session, upsert: true });

  if (plan.archivedStudents.length) {
    const snapshots = plan.archivedStudents.map(({ _id, name, email, rollNo, branch, year, section, totalHours, totalPoints, isActive, isVerified }) => ({
      semester: archive._id, student: _id, name, email, rollNo, branch, year, section, totalHours, totalPoints, isActive, isVerified,
    }));
    await SemesterRoster.insertMany(snapshots, { session });
  }

  await User.bulkWrite(plan.rows.map((row) => {
    if (!row.studentId) {
      return { insertOne: { document: { ...row.student, role: 'student', rosterSemester: current._id, rosterPending: true } } };
    }
    const { email, ...fields } = row.student;
    const update = { $set: { ...fields, rosterSemester: current._id } };
    if (row.action === 'reactivate') {
      update.$set.isActive = true;
      update.$unset = { rosterDeactivatedIn: '' };
    }
    return { updateOne: { filter: { _id: row.studentId }, update } };
  }), { session });

  const deactivatedStudentIds = plan.deactivations.map((student) => student._id);
  if (deactivatedStudentIds.length) {
    await User.updateMany({ _id: { $in: deactivatedStudentIds } }, {
      $set: { isActive: false, rosterDeactivatedIn: current._id },
    }, { session });
  }

  if (plan.tasks.length) {
    await Task.updateMany({ _id: { $in: plan.tasks.map((task) => task._id) } }, { status: 'archived', archivedSemester: archive._id }, { session });
  }
  if (plan.events.length) {
    await Event.bulkWrite(plan.events.map((event) => ({
      updateOne: {
        filter: { _id: event._id },
        update: { $set: { status: event.status === 'cancelled' ? 'cancelled' : 'completed', archivedSemester: archive._id, isAttendanceOpen: false } },
      },
    })), { session });
  }

  await new AuditLog({
    actor, action: 'semester.rollover', targetType: 'Semester', targetId: current._id,
    meta: { previous: archive._id, archived: plan.archiveCounts, imported: current.importCounts },
  }).save({ session });
  return { current, archiveId: archive._id, deactivatedStudentIds };
}

exports.apply = async (req, res, next) => {
  try {
    if (typeof req.body.previewId !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.previewId)) {
      throw rolloverError(400, 'Generate a preview before applying the rollover.');
    }
    await Promise.all([Semester, SemesterState, SemesterRoster, User, Task, Event, AuditLog].map((model) => model.init()));
    const { deactivatedStudentIds = [], ...result } = await connection.transaction((session) => saveRollover(req.body, req.user._id, session));
    const io = req.app.get('io');
    if (io && deactivatedStudentIds.length) {
      try {
        io.in(deactivatedStudentIds.map((id) => `user:${id}`)).disconnectSockets(true);
      } catch (err) {
        console.error('Could not disconnect deactivated student sockets:', err.message);
      }
    }
    res.json({ success: true, ...result });
  } catch (err) {
    if (err.code === 11000) return respondToError(rolloverError(409, 'An account or semester changed during the rollover. Generate a new preview.'), res, next);
    if (err.code === 20 && err.message.includes('Transaction numbers are only allowed')) {
      return respondToError(rolloverError(503, 'Applying a semester rollover requires a MongoDB replica set or sharded cluster.'), res, next);
    }
    respondToError(err, res, next);
  }
};

exports.getArchive = async (req, res, next) => {
  try {
    const { id } = req.params;
    const semester = isObjectIdOrHexString(id) && await Semester.findOne({ _id: id, archivedAt: { $exists: true } }).select(TERM_FIELDS).lean();
    if (!semester) throw rolloverError(404, 'Semester archive not found.');
    const [students, tasks, events] = await Promise.all([
      SemesterRoster.find({ semester: semester._id }).select('-semester -__v').sort({ rollNo: 1, name: 1 }).lean(),
      Task.find({ archivedSemester: semester._id }).select('title deadline stats').sort({ deadline: 1, _id: 1 }).lean(),
      Event.find({ archivedSemester: semester._id }).select('title endTime location status').sort({ endTime: 1, _id: 1 }).lean(),
    ]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, semester, students, tasks, events });
  } catch (err) {
    respondToError(err, res, next);
  }
};
