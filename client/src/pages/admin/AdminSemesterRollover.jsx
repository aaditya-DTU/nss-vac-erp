import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import { usePageTitle } from '../../context/PageTitleContext';

const endpoint = '/semesters';
const emptyForm = { previousName: '', previousStart: '', nextName: '', nextStart: '' };
const sample = 'name,email,rollNo,branch,year,section\r\nSample Student,sample@dtu.ac.in,2K25/MC/01,Mathematics and Computing,2,A\r\n';
const pageSize = 25;
const archiveDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
const actions = {
  add: ['Add account', 'bg-green-100 text-green-800'],
  update: ['Update', 'bg-blue-100 text-blue-800'],
  reactivate: ['Restore sign-in', 'bg-green-100 text-green-800'],
  deactivate: ['Disable sign-in', 'bg-amber-100 text-amber-800'],
  unchanged: ['No profile changes', 'bg-primary-50 text-primary-700'],
  conflict: ['Conflict', 'bg-red-100 text-red-800'],
};
const labels = { name: 'Name', rollNo: 'Roll number', branch: 'Branch', year: 'Year', section: 'Section' };

function Pager({ page, total, onPage }) {
  const pages = Math.ceil(total / pageSize);
  if (pages < 2) return null;
  return (
    <div className="mt-4 flex items-center justify-between gap-2 text-sm">
      <button type="button" className="btn-secondary" onClick={() => onPage(page - 1)} disabled={page <= 1}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className="btn-secondary" onClick={() => onPage(page + 1)} disabled={page >= pages}>Next</button>
    </div>
  );
}

function Preview({ preview, applying, onApply }) {
  const { counts, archiveCounts, pendingSubmissions } = preview;
  const [filter, setFilter] = useState(counts.conflicts ? 'conflict' : 'all');
  const [page, setPage] = useState(1);
  const deactivations = preview.deactivations.map((student) => ({ student, action: 'deactivate', conflicts: [] }));
  const rows = [...preview.rows, ...deactivations].filter((row) => filter === 'all' || row.action === filter);
  const showRows = (value) => {
    setFilter(value);
    setPage(1);
  };

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg text-primary-900">Rollover preview</h2>
          <p className="text-sm text-ink/70">{preview.previous.name} → {preview.upcoming.name}</p>
        </div>
        <button type="button" className="btn-primary" disabled={applying || counts.conflicts > 0} onClick={onApply}>
          {applying ? 'Applying…' : counts.deactivations ? `Apply rollover and disable ${counts.deactivations} sign-in${counts.deactivations === 1 ? '' : 's'}` : 'Apply rollover'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        <span className="badge bg-green-100 text-green-800">{counts.additions} new</span>
        <span className="badge bg-blue-100 text-blue-800">{counts.updates} updates</span>
        <span className="badge bg-primary-50 text-primary-700">{counts.unchanged} unchanged</span>
        {counts.reactivations > 0 && <span className="badge bg-green-100 text-green-800">Restore sign-in ({counts.reactivations})</span>}
        <button type="button" className="badge bg-amber-100 text-amber-800 hover:underline" onClick={() => showRows('deactivate')}>
          Disable sign-in ({counts.deactivations})
        </button>
        <span className="badge bg-red-100 text-red-800">{counts.conflicts} conflicts</span>
      </div>
      <p className="text-sm text-ink/70">The archive will contain {archiveCounts.students} student records, {archiveCounts.tasks} tasks and {archiveCounts.events} events.</p>
      {pendingSubmissions > 0 && <p className="text-sm text-amber-800">{pendingSubmissions} pending task submissions will be preserved with the archived tasks.</p>}
      {counts.conflicts > 0 && <p role="status" className="text-sm text-red-700">Resolve the highlighted rows, then upload the corrected file and generate a new preview.</p>}

      <label className="block max-w-xs text-sm font-medium">
        Show rows
        <select className="input mt-1" value={filter} onChange={(event) => showRows(event.target.value)}>
          <option value="all">All rows</option>
          {Object.entries(actions).map(([value, [label]]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead className="bg-primary-50 text-primary-900"><tr>
              <th className="p-3" scope="col">CSV line</th><th className="p-3" scope="col">Student</th>
              <th className="p-3" scope="col">New roster details</th><th className="p-3" scope="col">Result</th>
            </tr></thead>
            <tbody className="divide-y divide-primary-100">
              {rows.slice((page - 1) * pageSize, page * pageSize).map((row) => {
                const [label, color] = actions[row.action];
                return (
                  <tr key={row.line ?? row.student.email} className="align-top">
                    <td className="p-3">{row.line ?? '—'}</td>
                    <td className="p-3"><p className="font-medium">{row.student.name || '—'}</p><p className="break-all text-xs text-ink/60">{row.student.email}</p></td>
                    <td className="p-3">
                      <p>{row.student.rollNo || '—'}</p>
                      <p className="text-xs text-ink/60">{row.action === 'deactivate' ? 'Outside the new roster' : `${row.student.branch} · Year ${row.student.year || '—'} · Section ${row.student.section || '—'}`}</p>
                    </td>
                    <td className="p-3">
                      <span className={`badge ${color}`}>{label}</span>
                      {(row.action === 'update' || row.action === 'reactivate') && row.changes.length > 0 && <ul className="mt-2 space-y-1 text-xs text-ink/70">
                        {row.changes.map((field) => <li key={field}>{labels[field]} {row.current[field] || '—'} → {row.student[field]}</li>)}
                      </ul>}
                      {row.conflicts.length > 0 && <ul className="mt-2 space-y-1 text-xs text-red-700">{row.conflicts.map((message) => <li key={message}>{message}</li>)}</ul>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-ink/60">No rows match this filter.</p>}
      <Pager page={page} total={rows.length} onPage={setPage} />
    </section>
  );
}

function ArchiveDetails({ id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    api.get(`${endpoint}/archives/${id}`, { signal: controller.signal })
      .then((response) => setData(response.data))
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.response?.data?.message || 'Could not load the archive.');
      });
    return () => controller.abort();
  }, [id]);

  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!data) return <p role="status" className="text-sm text-ink/60">Loading archive…</p>;

  const students = data.students.filter((student) => [student.name, student.email, student.rollNo, student.branch, student.section]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-4">
      <p className="text-sm text-ink/70">{data.semester.startDate} through the day before {data.semester.endBefore} (IST)</p>
      <details open>
        <summary className="cursor-pointer font-medium">Student roster at rollover ({data.students.length})</summary>
        <input aria-label="Search archived students" placeholder="Search name, roll number, branch or section" className="input my-3 max-w-sm" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[31rem] text-left text-sm">
            <thead className="bg-primary-50 text-primary-900"><tr>
              <th scope="col" className="p-3">Student</th><th scope="col" className="p-3">Branch and section</th><th scope="col" className="p-3">Account totals at rollover</th>
            </tr></thead>
            <tbody className="divide-y divide-primary-100">
              {students.slice((page - 1) * pageSize, page * pageSize).map((student) => (
                <tr key={student._id}>
                  <td className="p-3"><p className="font-medium">{student.name}</p><p className="text-xs text-ink/60">{student.rollNo || '—'} · {student.email}</p></td>
                  <td className="p-3">{student.branch || '—'} · Year {student.year || '—'} · Section {student.section || '—'}</td>
                  <td className="p-3">{student.totalHours ?? 0} hrs · {student.totalPoints ?? 0} pts</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!students.length && <p className="mt-2 text-sm text-ink/60">No students match.</p>}
        <Pager page={page} total={students.length} onPage={setPage} />
      </details>
      <details>
        <summary className="cursor-pointer font-medium">Archived tasks ({data.tasks.length})</summary>
        <ul className="divide-y divide-primary-100">
          {data.tasks.map((task) => (
            <li key={task._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>{task.title} · {archiveDate.format(new Date(task.deadline))}</span>
              <a className="text-primary-700 underline" download href={`${api.defaults.baseURL}/tasks/${task._id}/submissions.zip`}>Download submissions ZIP</a>
            </li>
          ))}
        </ul>
      </details>
      <details>
        <summary className="cursor-pointer font-medium">Archived events ({data.events.length})</summary>
        <ul className="divide-y divide-primary-100">
          {data.events.map((event) => (
            <li key={event._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>{event.title} · {archiveDate.format(new Date(event.endTime))}{event.status === 'cancelled' && ' · Cancelled'}</span>
              <a className="text-primary-700 underline" download href={`${api.defaults.baseURL}/events/${event._id}/attendance/report`}>Download attendance report</a>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export default function AdminSemesterRollover() {
  usePageTitle('Semester rollover');
  const [overview, setOverview] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [file, setFile] = useState(null);
  const [fileKey, resetFile] = useState(0);
  const [review, setReview] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [archiveId, setArchiveId] = useState('');

  const load = async (signal) => {
    try {
      const { data } = await api.get(endpoint, { signal });
      if (!signal?.aborted) {
        setOverview(data);
        setError('');
      }
    } catch (err) {
      if (!signal?.aborted) setError(err.response?.data?.message || 'Could not load semesters.');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, []);

  const makePreview = async (event) => {
    event.preventDefault();
    if (!file || status) return;
    setStatus('previewing');
    setReview(null);
    try {
      if (file.size > 1024 * 1024) throw new Error('Choose a CSV file of 1 MB or less.');
      const input = {
        ...form, previousName: overview.current?.name || form.previousName,
        previousStart: overview.current?.startDate || form.previousStart, csv: await file.text(),
      };
      const { data } = await api.post(`${endpoint}/preview`, input);
      if (!Array.isArray(data.deactivations)) throw new Error('The server must be updated before you can preview sign-in changes.');
      setReview({ input, preview: data });
    } catch (err) {
      toast.error(err.response?.data?.message || err.message || 'Could not preview this roster.');
    } finally {
      setStatus('');
    }
  };

  const apply = async () => {
    if (!review || status) return;
    setStatus('applying');
    try {
      const { data } = await api.post(`${endpoint}/apply`, {
        ...review.input, previewId: review.preview.previewId,
        confirmDeactivations: review.preview.counts.deactivations > 0,
      });
      setReview(null);
      setForm(emptyForm);
      setFile(null);
      resetFile((key) => key + 1);
      setArchiveId(data.archiveId);
      toast.success(`${data.current.name} is now the current semester.`);
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not apply the rollover.');
      if (err.response?.status === 409) {
        setReview(null);
        await load();
      }
    } finally {
      setStatus('');
    }
  };

  if (error) return <p role="alert" className="text-red-700">{error} <button className="underline" onClick={() => load()}>Try again</button></p>;
  if (!overview) return <p role="status" className="text-ink/60">Loading semesters…</p>;

  const change = (event) => {
    setForm({ ...form, [event.target.name]: event.target.value });
    setReview(null);
  };

  return (
    <div className="space-y-5">
      <section className="card">
        <h2 className="text-lg text-primary-900">Import the next semester roster</h2>
        <p className="mt-1 text-sm text-ink/70">Tasks and events are archived by their deadline or end date, up to the day before the new semester starts (IST). Rollover applies immediately.</p>
        <form onSubmit={makePreview} className="mt-4">
          <fieldset disabled={Boolean(status)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-medium">Previous semester
                <input className="input mt-1" name="previousName" required maxLength={100} readOnly={Boolean(overview.current)} value={overview.current?.name || form.previousName} onChange={change} />
              </label>
              <label className="text-sm font-medium">Previous start date (IST)
                <input className="input mt-1" name="previousStart" type="date" required readOnly={Boolean(overview.current)} value={overview.current?.startDate || form.previousStart} onChange={change} />
              </label>
              <label className="text-sm font-medium">New semester
                <input className="input mt-1" name="nextName" required maxLength={100} value={form.nextName} onChange={change} />
              </label>
              <label className="text-sm font-medium">New start date (IST)
                <input className="input mt-1" name="nextStart" type="date" required value={form.nextStart} onChange={change} />
              </label>
            </div>
            <label className="block text-sm font-medium">Student roster CSV
              <input key={fileKey} className="input mt-1" type="file" accept=".csv,text/csv" required onChange={(event) => { setFile(event.target.files?.[0] || null); setReview(null); }} />
            </label>
            <p className="text-sm text-ink/70">Upload the complete roster. Applying the rollover disables sign-in for student accounts omitted from the file and preserves their records.</p>
            <p className="text-sm text-ink/70">New students choose <strong>Set or reset your password</strong> on the sign-in page and verify their university email.</p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="btn-primary">{status === 'previewing' ? 'Preparing preview…' : 'Preview rollover'}</button>
              <a className="text-sm text-primary-700 underline" href={`data:text/csv;charset=utf-8,${encodeURIComponent(sample)}`} download="semester-roster-template.csv">Download CSV template</a>
            </div>
          </fieldset>
        </form>
      </section>
      {review && <Preview key={review.preview.previewId} preview={review.preview} applying={status === 'applying'} onApply={apply} />}
      <section className="card space-y-4">
        <h2 className="text-lg text-primary-900">Semester archives</h2>
        {overview.archives.length ? (
          <label className="block max-w-sm text-sm font-medium">Archived semester
            <select className="input mt-1" value={archiveId} onChange={(event) => setArchiveId(event.target.value)}>
              <option value="">Choose a semester</option>
              {overview.archives.map((semester) => <option key={semester._id} value={semester._id}>{semester.name}</option>)}
            </select>
          </label>
        ) : <p className="text-sm text-ink/60">No semesters have been archived yet.</p>}
        {archiveId && <ArchiveDetails id={archiveId} key={archiveId} />}
      </section>
    </div>
  );
}
