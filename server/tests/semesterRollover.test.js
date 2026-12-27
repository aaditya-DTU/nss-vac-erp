process.env.JWT_SECRET = 'test-semester-rollover-secret';
process.env.ALLOWED_EMAIL_DOMAIN = 'dtu.ac.in';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const app = require('../app');
const { connect, clearDatabase, closeDatabase } = require('./testDb');
const { COOKIE_NAME } = require('../utils/authCookie');
const User = require('../models/User');
const Task = require('../models/Task');
const Event = require('../models/Event');
const Attendance = require('../models/Attendance');
const AuditLog = require('../models/AuditLog');
const EmailOtp = require('../models/EmailOtp');
const PasswordResetOtp = require('../models/PasswordResetOtp');
const SemesterRoster = require('../models/SemesterRoster');
const { Semester, SemesterState } = require('../models/Semester');

const base = '/api/semesters';
const draft = {
  previousName: 'Even 2024', previousStart: '2024-01-01', nextName: 'Odd 2024', nextStart: '2024-07-01',
  csv: 'name,email,rollNo,branch,year,section\nReturning,returning@dtu.ac.in,2K23/MC/01,MC,2,B\nNew Student,new@dtu.ac.in,2K24/MC/01,MC,1,A\n',
};

beforeAll(async () => {
  await connect({ replicaSet: true });
  await Promise.all([Semester, SemesterState, SemesterRoster, User, Task, Event, Attendance, AuditLog].map((model) => model.init()));
});
afterEach(clearDatabase);
afterAll(closeDatabase);

function cookie(user) {
  return `${COOKIE_NAME}=${jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET)}`;
}

async function fixtures() {
  const [admin, returning, absent] = await Promise.all([
    User.create({ name: 'Admin', role: 'admin', email: 'admin@dtu.ac.in', password: 'testpass' }),
    User.create({ name: 'Returning', email: 'returning@dtu.ac.in', rollNo: '2K23/MC/01', branch: 'MC', year: 1, section: 'A', totalHours: 4, totalPoints: 12, isVerified: true, password: 'testpass' }),
    User.create({ name: 'Absent', email: 'absent@dtu.ac.in', rollNo: '2K23/MC/02', isVerified: true, password: 'testpass' }),
  ]);
  return { admin, returning, absent };
}

const preview = (admin, input = draft) => request(app).post(`${base}/preview`).set('Cookie', cookie(admin)).send(input);
const apply = (admin, id, input = draft) => request(app).post(`${base}/apply`).set('Cookie', cookie(admin))
  .send({ confirmDeactivations: true, ...input, previewId: id });

test('preview reports conflicts without creating students or archiving records', async () => {
  const { admin, returning } = await fixtures();
  const input = { ...draft, csv: draft.csv + 'Conflicting,new@dtu.ac.in,2K23/MC/01,MC,2,C\n' };
  await preview(returning, input).expect(403);
  await request(app).get(base).expect(401);
  const result = await preview(admin, input).expect(200);
  expect(result.body.counts.conflicts).toBe(3);
  expect(result.body.rows.flatMap((row) => row.conflicts)).toEqual(expect.arrayContaining([
    'Email is repeated in the CSV.', 'Roll number is repeated in the CSV.', 'The email and roll number disagree with the existing account.',
  ]));
  await apply(admin, result.body.previewId, input).expect(409);
  expect(await Semester.countDocuments()).toBe(0);
  expect(await User.findOne({ email: 'new@dtu.ac.in' })).toBeNull();
});

test('rollover snapshots the old roster, archives rows before the IST cutoff, and is safe to retry', async () => {
  const { admin, returning, absent } = await fixtures();
  const cutoff = '2024-07-01T00:00:00+05:30';
  const [task, nextTask, event] = await Promise.all([
    Task.create({ title: 'Previous term report', description: 'Proof', deadline: '2024-06-30', createdBy: admin._id }),
    Task.create({ title: 'First task of next term', description: 'Proof', deadline: cutoff, createdBy: admin._id }),
    Event.create({ title: 'Previous term event', startTime: '2024-06-30T18:00:00+05:30', endTime: '2024-06-30T23:50:00+05:30', isAttendanceOpen: true, status: 'ongoing', createdBy: admin._id }),
  ]);
  const checkIn = await Attendance.create({ event: event._id, student: returning._id });
  const planned = await preview(admin).expect(200);
  expect(planned.body.counts).toEqual({ additions: 1, updates: 1, unchanged: 0, conflicts: 0, deactivations: 1, reactivations: 0 });
  expect(planned.body.deactivations).toEqual([{ name: absent.name, email: absent.email, rollNo: absent.rollNo }]);
  expect(planned.body.archiveCounts).toEqual({ students: 2, tasks: 1, events: 1 });
  expect((await User.findById(returning._id)).section).toBe('A');
  const oldLogin = await request(app).post('/api/auth/login').send({ email: absent.email, password: 'testpass' }).expect(200);
  const oldSession = oldLogin.headers['set-cookie'][0].split(';')[0];
  await apply(admin, planned.body.previewId, { ...draft, confirmDeactivations: false }).expect(409);
  expect((await User.findById(absent._id)).isActive).toBe(true);

  const applied = await apply(admin, planned.body.previewId).expect(200);
  const repeated = await apply(admin, planned.body.previewId).expect(200);
  expect(repeated.body.archiveId).toBe(applied.body.archiveId);
  expect(await AuditLog.countDocuments({ action: 'semester.rollover' })).toBe(1);
  expect(await User.findById(returning._id)).toMatchObject({ year: 2, section: 'B', totalHours: 4, totalPoints: 12, isVerified: true });
  expect(await User.findById(absent._id)).toMatchObject({ isActive: false });
  await request(app).post('/api/auth/login').send({ email: absent.email, password: 'testpass' }).expect(403);
  await request(app).get('/api/auth/me').set('Cookie', oldSession).expect(401);
  await request(app).get('/api/auth/me').set('Cookie', cookie(returning)).expect(200);
  await request(app).get('/api/auth/me').set('Cookie', cookie(admin)).expect(200);
  expect(await User.findOne({ email: 'new@dtu.ac.in' }).select('+password')).toMatchObject({ rosterPending: true, isVerified: false, password: undefined });
  expect((await Task.findById(task._id)).status).toBe('archived');
  expect((await Task.findById(nextTask._id)).status).toBe('published');
  expect(await Event.findById(event._id)).toMatchObject({ status: 'completed', isAttendanceOpen: false });
  expect(await Attendance.exists({ _id: checkIn._id })).toBeTruthy();
  await request(app).post(`/api/events/${event.id}/register`).set('Cookie', cookie(returning)).expect(409);

  const archiveUrl = `${base}/archives/${applied.body.archiveId}`;
  await request(app).get(archiveUrl).set('Cookie', cookie(returning)).expect(403);
  const archive = await request(app).get(archiveUrl).set('Cookie', cookie(admin)).expect(200);
  expect(archive.body.students.find((student) => student.student === returning.id)).toMatchObject({ section: 'A', year: 1, totalHours: 4 });
  expect(archive.body.students.find((student) => student.student === absent.id)).toMatchObject({ isActive: true });
  expect(archive.body.tasks.map((entry) => entry._id)).toEqual([task.id]);
  expect(archive.body.events.map((entry) => entry._id)).toEqual([event.id]);

  const next = {
    ...draft, previousName: 'Odd 2024', previousStart: '2024-07-01', nextName: 'Even 2025', nextStart: '2025-01-01',
    csv: draft.csv + 'Absent,absent@dtu.ac.in,2K23/MC/02,MC,2,C\n',
  };
  const second = await preview(admin, next).expect(200);
  expect(second.body.counts.reactivations).toBe(1);
  const secondApply = await apply(admin, second.body.previewId, next).expect(200);
  expect(secondApply.body.archiveId).toBe(applied.body.current._id);
  expect((await User.findById(absent._id)).rosterDeactivatedIn).toBeUndefined();
  await request(app).post('/api/auth/login').send({ email: absent.email, password: 'testpass' }).expect(200);
  const overview = await request(app).get(base).set('Cookie', cookie(admin)).expect(200);
  expect(overview.body.current.name).toBe('Even 2025');
  expect(overview.body.archives.map((term) => term.name)).toEqual(['Odd 2024', 'Even 2024']);
});

test('a changed preview or failed write leaves the roster and semester untouched', async () => {
  const { admin, returning, absent } = await fixtures();
  const first = await preview(admin).expect(200);
  await User.findByIdAndUpdate(returning._id, { section: 'C' });
  await apply(admin, first.body.previewId).expect(409);
  const fresh = await preview(admin).expect(200);
  const save = jest.spyOn(AuditLog.prototype, 'save').mockRejectedValueOnce(new Error('Simulated write failure'));
  const log = jest.spyOn(console, 'error').mockImplementationOnce(() => {});
  try {
    await apply(admin, fresh.body.previewId).expect(500);
  } finally {
    save.mockRestore();
    log.mockRestore();
  }
  expect(await Semester.countDocuments()).toBe(0);
  expect(await SemesterRoster.countDocuments()).toBe(0);
  expect(await User.findOne({ email: 'new@dtu.ac.in' })).toBeNull();
  expect((await User.findById(returning._id)).section).toBe('C');
  expect((await User.findById(absent._id)).isActive).toBe(true);
});

test('a deactivated student cannot finish a pending registration or restart it', async () => {
  const { admin, absent } = await fixtures();
  await User.findByIdAndUpdate(absent._id, { isVerified: false });
  const otp = '654321';
  await EmailOtp.create({ email: absent.email, otpHash: await bcrypt.hash(otp, 4), expiresAt: new Date(Date.now() + 60000) });
  const planned = await preview(admin).expect(200);
  await apply(admin, planned.body.previewId).expect(200);

  await request(app).post('/api/auth/register').send({ name: absent.name, email: absent.email, password: 'testpass' }).expect(403);
  await request(app).post('/api/auth/resend-otp').send({ email: absent.email }).expect(400);
  const verification = await request(app).post('/api/auth/verify-otp').send({ email: absent.email, otp }).expect(404);
  expect(verification.headers['set-cookie']).toBeUndefined();
});

test('including a student suspended by an admin flags a conflict', async () => {
  const { admin, returning } = await fixtures();
  await request(app).delete(`/api/users/${returning.id}`).set('Cookie', cookie(admin)).expect(200);
  const planned = await preview(admin).expect(200);
  expect(planned.body.rows[0].action).toBe('conflict');
  expect(planned.body.counts.reactivations).toBe(0);
  await apply(admin, planned.body.previewId).expect(409);
  expect((await User.findById(returning._id)).isActive).toBe(false);
});

test('new roster students set their first password using the university email code', async () => {
  const { admin } = await fixtures();
  const planned = await preview(admin).expect(200);
  await apply(admin, planned.body.previewId).expect(200);
  const email = 'new@dtu.ac.in';
  await request(app).post('/api/auth/login').send({ email, password: 'testpass' }).expect(401);
  await request(app).post('/api/auth/register').send({ name: 'New Student', email, password: 'testpass' }).expect(409);

  const otp = '654321';
  await PasswordResetOtp.create({ email, otpHash: await bcrypt.hash(otp, 4), expiresAt: new Date(Date.now() + 60000) });
  const verified = await request(app).post('/api/auth/verify-reset-otp').send({ email, otp }).expect(200);
  await request(app).post('/api/auth/reset-password').send({ resetToken: verified.body.resetToken, newPassword: 'first-password' }).expect(200);
  const login = await request(app).post('/api/auth/login').send({ email, password: 'first-password' }).expect(200);
  expect(login.body.user).toMatchObject({ isVerified: true, rosterPending: false, section: 'A' });
});
