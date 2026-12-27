const { Schema, model } = require('mongoose');

const semesterRosterSchema = new Schema({
  semester: { type: Schema.Types.ObjectId, ref: 'Semester', required: true },
  student: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  name: String,
  email: String,
  rollNo: String,
  branch: String,
  year: Number,
  section: String,
  totalHours: Number,
  totalPoints: Number,
  isActive: Boolean,
  isVerified: Boolean,
});

semesterRosterSchema.index({ semester: 1, student: 1 }, { unique: true });

module.exports = model('SemesterRoster', semesterRosterSchema);
