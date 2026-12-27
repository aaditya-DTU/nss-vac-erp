process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-do-not-use-in-production';

const jwt = require('jsonwebtoken');
const request = require('supertest');
const { connect, clearDatabase, closeDatabase } = require('./testDb');
const app = require('../app');
const User = require('../models/User');
const Event = require('../models/Event');
const Attendance = require('../models/Attendance');
const AttendanceCorrection = require('../models/AttendanceCorrection');
const PointsLedger = require('../models/PointsLedger');
const Notification = require('../models/Notification');
const AuditLog = require('../models/AuditLog');
const { COOKIE_NAME } = require('../utils/authCookie');

const endpoint = '/api/attendance-corrections';

beforeAll(async () => {
  await connect({ replicaSet: true });
  await Promise.all([User, Event, Attendance, AttendanceCorrection, PointsLedger, Notification, AuditLog].map((model) => model.init()));
});
afterEach(clearDatabase);
afterAll(closeDatabase);

function cookie(user) {
  return `${COOKIE_NAME}=${jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET)}`;
}

async function fixture() {
  const [admin, student] = await Promise.all([
    User.create({ name: 'Coordinator', email: 'admin@dtu.ac.in', role: 'admin', password: 'testpass' }),
    User.create({ name: 'Volunteer', email: 'student@dtu.ac.in', rollNo: 'A001', password: 'testpass' }),
  ]);
  const event = await Event.create({
    title: 'Plantation drive', location: 'Campus', createdBy: admin._id, registeredStudents: [student._id],
    startTime: new Date('2025-01-01T10:00:00Z'), endTime: new Date('2025-01-01T12:00:00Z'),
    hoursWorth: 2, pointsWorth: 10,
  });
  return { admin, student, event };
}

function submit(student, event, issue = 'missed_checkin') {
  return request(app).post(endpoint).set('Cookie', cookie(student))
    .send({ eventId: event._id, issue, explanation: 'I attended the event and need my record corrected.' });
}

function review(admin, id, status = 'approved', reviewNote = '') {
  return request(app).patch(`${endpoint}/${id}`).set('Cookie', cookie(admin)).send({ status, reviewNote });
}

test('students only see their own requests and can have one pending correction per event', async () => {
  const { admin, student, event } = await fixture();
  const other = await User.create({ name: 'Another student', email: 'other@dtu.ac.in', password: 'testpass' });
  const responses = await Promise.all([submit(student, event), submit(student, event)]);
  expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
  expect(await Attendance.countDocuments()).toBe(0);
  expect(await PointsLedger.countDocuments()).toBe(0);

  const id = responses.find((res) => res.status === 201).body.request._id;
  await request(app).get(endpoint).set('Cookie', cookie(student)).expect(403);
  await request(app).get(`${endpoint}/${id}`).set('Cookie', cookie(other)).expect(403);
  await review(student, id).expect(403);
  await request(app).get(`${endpoint}/mine`).set('Cookie', cookie(other)).expect(200, { success: true, requests: [] });
  const queue = await request(app).get(endpoint).set('Cookie', cookie(admin)).expect(200);
  expect(queue.body.requests).toHaveLength(1);
  expect(queue.body.requests[0]._id).toBe(id);
});

test('concurrent approval records attendance, credits and notifies the student once', async () => {
  const { admin, student, event } = await fixture();
  const submitted = await submit(student, event).expect(201);
  const id = submitted.body.request._id;
  const decisions = await Promise.all([review(admin, id), review(admin, id)]);
  expect(decisions.map((res) => res.status).sort()).toEqual([200, 409]);

  const details = await request(app).get(`${endpoint}/${id}`).set('Cookie', cookie(admin)).expect(200);
  expect(details.body).toMatchObject({ registered: true, attendance: { method: 'manual' } });
  expect(details.body.request.resolution).toEqual({ attendanceAdded: true, creditAdded: true, hoursAwarded: 2, pointsAwarded: 10 });
  expect(details.body.credits).toHaveLength(1);
  expect(await Attendance.countDocuments()).toBe(1);
  expect(await AuditLog.countDocuments({ action: 'attendance.correction.approved' })).toBe(1);
  expect(await Notification.countDocuments({ user: student._id })).toBe(1);
  expect(await User.findById(student._id)).toMatchObject({ totalHours: 2, totalPoints: 10 });
});

test('a manual check-in and an approval racing for the same student issue one credit', async () => {
  const { admin, student, event } = await fixture();
  const submitted = await submit(student, event).expect(201);
  const manual = request(app).post(`/api/events/${event._id}/attendance/manual`)
    .set('Cookie', cookie(admin)).send({ studentId: student._id });
  const [decision, mark] = await Promise.all([review(admin, submitted.body.request._id), manual]);

  expect(decision.status).toBe(200);
  expect([201, 409]).toContain(mark.status);
  expect(await Attendance.countDocuments()).toBe(1);
  expect(await PointsLedger.countDocuments()).toBe(1);
  expect(await User.findById(student._id)).toMatchObject({ totalHours: 2, totalPoints: 10 });
});

test('missing credit is added to an existing QR check-in without duplicating an existing award', async () => {
  const { admin, student, event } = await fixture();
  const attendance = await Attendance.create({ event: event._id, student: student._id, method: 'qr' });

  const before = await request(app).get('/api/dashboard/student').set('Cookie', cookie(student)).expect(200);
  expect(before.body.participatedEvents[0]).toMatchObject({ hoursWorth: 2, creditedHours: 0, creditedPoints: 0 });

  const first = await submit(student, event, 'missing_credit').expect(201);
  const approved = await review(admin, first.body.request._id).expect(200);
  expect(approved.body.request.resolution).toMatchObject({ attendanceAdded: false, creditAdded: true });

  const second = await submit(student, event, 'missing_credit').expect(201);
  const repeated = await review(admin, second.body.request._id).expect(200);
  expect(repeated.body.request.resolution).toMatchObject({ attendanceAdded: false, creditAdded: false });
  expect(await Attendance.findById(attendance._id)).toMatchObject({ method: 'qr', checkedInAt: attendance.checkedInAt });
  expect(await PointsLedger.countDocuments()).toBe(1);
  expect(await User.findById(student._id)).toMatchObject({ totalHours: 2, totalPoints: 10 });
});

test('a failed approval leaves the request pending and rolls back attendance and credit', async () => {
  const { admin, student, event } = await fixture();
  const submitted = await submit(student, event).expect(201);
  const id = submitted.body.request._id;
  const save = jest.spyOn(AuditLog.prototype, 'save').mockRejectedValueOnce(new Error('Audit write failed'));
  const log = jest.spyOn(console, 'error').mockImplementationOnce(() => {});
  try {
    await review(admin, id).expect(500);
  } finally {
    save.mockRestore();
    log.mockRestore();
  }
  expect(await AttendanceCorrection.findById(id)).toMatchObject({ status: 'pending' });
  expect(await Attendance.countDocuments()).toBe(0);
  expect(await PointsLedger.countDocuments()).toBe(0);
  expect(await User.findById(student._id)).toMatchObject({ totalHours: 0, totalPoints: 0 });
  await review(admin, id).expect(200);
});

test('rejection requires a student-facing note and leaves attendance and credit alone', async () => {
  const { admin, student, event } = await fixture();
  const submitted = await submit(student, event).expect(201);
  const id = submitted.body.request._id;
  await review(admin, id, 'rejected').expect(400);
  await review(admin, id, 'rejected', 'Please send the coordinator your volunteer assignment details.').expect(200);
  const mine = await request(app).get(`${endpoint}/mine`).set('Cookie', cookie(student)).expect(200);
  expect(mine.body.requests[0]).toMatchObject({ status: 'rejected', reviewNote: expect.stringContaining('assignment') });
  expect(await Attendance.countDocuments()).toBe(0);
  expect(await Notification.countDocuments({ user: student._id })).toBe(1);
});

test('attendance that an admin removed can be restored and reversed again', async () => {
  const { admin, student, event } = await fixture();
  const mark = () => request(app).post(`/api/events/${event._id}/attendance/manual`)
    .set('Cookie', cookie(admin)).send({ studentId: student._id });
  const remove = (id) => request(app).delete(`/api/events/${event._id}/attendance/${id}`).set('Cookie', cookie(admin));

  const marked = await mark().expect(201);
  await remove(marked.body.attendance._id).expect(200);
  const submitted = await submit(student, event).expect(201);
  await review(admin, submitted.body.request._id).expect(200);
  const restored = await Attendance.findOne({ event: event._id, student: student._id });
  await remove(restored._id).expect(200);
  expect(await User.findById(student._id)).toMatchObject({ totalHours: 0, totalPoints: 0 });
  expect(await PointsLedger.countDocuments({ source: 'event' })).toBe(2);
  expect(await PointsLedger.countDocuments({ source: 'reversal' })).toBe(2);
});
