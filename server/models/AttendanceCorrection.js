const mongoose = require('mongoose');

const attendanceCorrectionSchema = new mongoose.Schema({
  event: { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  issue: { type: String, enum: ['missed_checkin', 'missing_credit'], required: true },
  explanation: { type: String, required: true, trim: true, maxlength: 1000 },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: Date,
  reviewNote: { type: String, trim: true, maxlength: 1000 },
  resolution: {
    attendanceAdded: Boolean,
    creditAdded: Boolean,
    hoursAwarded: Number,
    pointsAwarded: Number,
  },
}, { timestamps: true });

attendanceCorrectionSchema.index(
  { event: 1, student: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);
attendanceCorrectionSchema.index({ status: 1, createdAt: 1, _id: 1 });
attendanceCorrectionSchema.index({ student: 1, createdAt: -1 });

module.exports = mongoose.model('AttendanceCorrection', attendanceCorrectionSchema);
