process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-do-not-use-in-production';
process.env.ALLOWED_EMAIL_DOMAIN = process.env.ALLOWED_EMAIL_DOMAIN || 'dtu.ac.in';
process.env.NODE_ENV = 'test';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const JSZip = require('jszip');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { Readable } = require('node:stream');
const { connect, clearDatabase, closeDatabase } = require('./testDb');
const User = require('../models/User');
const Task = require('../models/Task');
const Submission = require('../models/Submission');
const { COOKIE_NAME } = require('../utils/authCookie');

let app;

beforeAll(async () => {
  await connect();
  // Required after connect(): app.js itself has no DB dependency at import
  // time, but requiring it after the DB is up keeps this file self-
  // contained and avoids any accidental ordering issues with route modules
  // that touch models at require-time.
  app = require('../app');
});
afterEach(async () => clearDatabase());
afterAll(async () => closeDatabase());

function authCookie(user) {
  const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return `${COOKIE_NAME}=${token}`;
}

async function makeUser(overrides = {}) {
  return User.create({
    name: 'Test User',
    email: `${Date.now()}-${Math.random()}@dtu.ac.in`,
    password: 'password123',
    role: 'student',
    isVerified: true,
    ...overrides,
  });
}

describe('RBAC boundary (middleware/auth.js + middleware/rbac.js)', () => {
  it('rejects a completely unauthenticated request to a protected route', async () => {
    const res = await request(app).get('/api/tasks');
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects a request with a malformed/tampered token', async () => {
    const res = await request(app).get('/api/tasks').set('Cookie', `${COOKIE_NAME}=not.a.valid.jwt`);
    expect(res.status).toBe(401);
  });

  it("rejects a token belonging to a deactivated account, even though the token itself is valid", async () => {
    const user = await makeUser({ isActive: false });
    const res = await request(app).get('/api/tasks').set('Cookie', authCookie(user));
    expect(res.status).toBe(401);
  });

  it('blocks a student from hitting an admin-only route (create task)', async () => {
    const student = await makeUser({ role: 'student' });
    const res = await request(app)
      .post('/api/tasks')
      .set('Cookie', authCookie(student))
      .send({ title: 'Should be blocked', description: 'x', deadline: new Date(Date.now() + 86400000) });

    expect(res.status).toBe(403);
  });

  it('blocks a student from hitting an admin-only route (list all students)', async () => {
    const student = await makeUser({ role: 'student' });
    const res = await request(app).get('/api/users').set('Cookie', authCookie(student));
    expect(res.status).toBe(403);
  });

  it('allows an admin to create a task', async () => {
    const admin = await makeUser({ role: 'admin' });
    const res = await request(app)
      .post('/api/tasks')
      .set('Cookie', authCookie(admin))
      .send({ title: 'Plantation drive', description: 'Plant trees', deadline: new Date(Date.now() + 86400000) });

    expect(res.status).toBe(201);
    expect(res.body.task.title).toBe('Plantation drive');
  });

  it('allows a verified student to read the task list', async () => {
    const student = await makeUser({ role: 'student' });
    const res = await request(app).get('/api/tasks').set('Cookie', authCookie(student));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('blocks an admin token from a student-only route (submitting task proof)', async () => {
    const admin = await makeUser({ role: 'admin' });
    const fakeTaskId = '507f1f77bcf86cd799439011';
    const res = await request(app)
      .post(`/api/submissions/tasks/${fakeTaskId}`)
      .set('Cookie', authCookie(admin))
      .send({ remarks: 'test' });

    expect(res.status).toBe(403);
  });

  it('never trusts a role claimed in the request body over the one in the token', async () => {
    // A student cannot escalate by simply sending role: 'admin' in the
    // payload — the middleware only ever reads role from req.user, which
    // comes from the DB record the token's id points to, never from
    // anything the client sent in the request body.
    const student = await makeUser({ role: 'student' });
    const res = await request(app)
      .post('/api/tasks')
      .set('Cookie', authCookie(student))
      .send({ title: 'Escalation attempt', description: 'x', deadline: new Date(), role: 'admin' });

    expect(res.status).toBe(403);
  });
});

describe('Task submissions ZIP', () => {
  function parseZipBody(response, done) {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.once('error', done);
    response.once('end', () => done(null, Buffer.concat(chunks)));
  }

  function makeTask(admin, overrides = {}) {
    return Task.create({
      title: 'Field report', description: 'Upload your report', deadline: new Date(),
      createdBy: admin._id, ...overrides,
    });
  }

  it('requires an admin session to export submissions', async () => {
    const student = await makeUser();
    const url = '/api/tasks/507f1f77bcf86cd799439011/submissions.zip';
    await request(app).get(url).expect(401);
    await request(app).get(url).set('Cookie', authCookie(student)).expect(403);
  });

  it('exports files and indexes links and unavailable proofs for the requested task', async () => {
    const admin = await makeUser({ role: 'admin' });
    const [task, otherTask, first, second, third] = await Promise.all([
      makeTask(admin, { status: 'archived' }), makeTask(admin),
      makeUser({ rollNo: 'A001' }), makeUser({ rollNo: 'A002' }), makeUser({ rollNo: 'A003' }),
    ]);
    const cloud = 'https://res.cloudinary.com/sample/raw/upload';
    await Submission.create([
      { task: task._id, student: first._id, status: 'approved', proofUrl: `${cloud}/first.pdf`, proofFilename: '../report.pdf' },
      { task: task._id, student: second._id, status: 'rejected', proofUrl: `${cloud}/second.pdf`, proofFilename: 'report.pdf' },
      { task: task._id, student: third._id, proofUrl: `${cloud}/missing.pdf`, proofLink: 'https://example.com/submitted-report', remarks: '=1+1' },
      { task: otherTask._id, student: first._id, proofUrl: `${cloud}/other.pdf`, proofFilename: 'other.pdf' },
    ]);
    const getProof = jest.spyOn(https, 'get').mockImplementation((url, options, callback) => {
      const file = url.pathname.split('/').pop();
      async function* content() {
        yield Buffer.from(file);
        if (file === 'missing.pdf') throw new Error('Cloudinary connection interrupted');
      }
      const upstream = Readable.from(content());
      upstream.statusCode = 200;
      setImmediate(callback, upstream);
      return new EventEmitter();
    });

    try {
      const response = await request(app)
        .get(`/api/tasks/${task._id}/submissions.zip`)
        .set('Cookie', authCookie(admin))
        .buffer(true).parse(parseZipBody)
        .expect(200)
        .expect('Content-Type', 'application/zip')
        .expect('Content-Disposition', /Field report-submissions\.zip/)
        .expect('Cache-Control', 'private, no-store');

      const zip = await JSZip.loadAsync(response.body, { checkCRC32: true });
      const proofs = zip.file(/^files\/A00[12]-[a-f0-9]{24}-report\.pdf$/);
      expect(proofs).toHaveLength(2);
      expect(await Promise.all(proofs.map((file) => file.async('string')))).toEqual(['first.pdf', 'second.pdf']);
      const index = await zip.file('submissions.csv').async('string');
      expect(index).toContain('"approved"');
      expect(index).toContain('"rejected"');
      expect(index).toContain('"Could not download upload","https://example.com/submitted-report","\'=1+1"');
      expect(index).not.toContain('other.pdf');
      expect(getProof.mock.calls.map(([url]) => url.href).sort()).toEqual([
        `${cloud}/first.pdf`, `${cloud}/missing.pdf`, `${cloud}/second.pdf`,
      ]);
    } finally {
      getProof.mockRestore();
    }
  });

  it('returns an index-only ZIP for an empty task and 404 for a missing task', async () => {
    const admin = await makeUser({ role: 'admin' });
    const task = await makeTask(admin);
    const cookie = authCookie(admin);
    const response = await request(app)
      .get(`/api/tasks/${task._id}/submissions.zip`)
      .set('Cookie', cookie)
      .buffer(true).parse(parseZipBody)
      .expect(200);
    const zip = await JSZip.loadAsync(response.body);
    expect(Object.keys(zip.files)).toEqual(['submissions.csv']);
    await request(app).get('/api/tasks/missing/submissions.zip').set('Cookie', cookie).expect(404);
  });
});
