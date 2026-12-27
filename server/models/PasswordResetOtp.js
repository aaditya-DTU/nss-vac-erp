const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// Password codes and registration codes use separate collections. Password
// setup verifies a roster-provisioned account only after its owner sets the
// first password. The password flow never issues a login session.
const passwordResetOtpSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, unique: true },
    otpHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: Date.now },
    // Set once the OTP has been verified, so verify-reset-otp is single-use
    // and a leaked/replayed code can't be used to reset the password twice.
    verified: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// TTL index — expired/abandoned reset requests are garbage collected
// automatically, same pattern as EmailOtp.
passwordResetOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

passwordResetOtpSchema.methods.compareOtp = function (candidate) {
  return bcrypt.compare(candidate, this.otpHash);
};

module.exports = mongoose.model('PasswordResetOtp', passwordResetOtpSchema);
