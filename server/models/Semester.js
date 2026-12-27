const { Schema, model } = require('mongoose');

const semesterSchema = new Schema({
  name: { type: String, required: true },
  nameKey: { type: String, required: true, unique: true },
  startDate: { type: String, required: true, unique: true },
  endBefore: String,
  archivedAt: Date,
  archivedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  previous: { type: Schema.Types.ObjectId, ref: 'Semester' },
  startedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  previewId: { type: String, unique: true, sparse: true },
  archiveCounts: { students: Number, tasks: Number, events: Number },
  importCounts: { additions: Number, updates: Number, unchanged: Number, deactivations: Number, reactivations: Number },
}, { timestamps: true });

const semesterStateSchema = new Schema({
  _id: String,
  current: { type: Schema.Types.ObjectId, ref: 'Semester', required: true },
});

module.exports = {
  Semester: model('Semester', semesterSchema),
  SemesterState: model('SemesterState', semesterStateSchema),
};
