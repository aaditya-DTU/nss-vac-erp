import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import AttendanceCorrectionStatus, { correctionIssueLabel, correctionResolution } from '../../components/AttendanceCorrectionStatus';
import { usePageTitle } from '../../context/PageTitleContext';

const endpoint = '/attendance-corrections';
const filters = [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']];
const formatTime = (value) => format(new Date(value), 'MMM d, yyyy · p');

function RequestDetail({ requestId, onReviewed }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async (signal) => {
    try {
      const { data } = await api.get(`${endpoint}/${requestId}`, { signal });
      if (!signal?.aborted) {
        setDetail(data);
        setError('');
      }
    } catch (err) {
      if (!signal?.aborted) setError(err.response?.data?.message || 'Could not load the request.');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [requestId]);

  const review = async (status) => {
    if (saving) return;
    if (status === 'rejected' && !note.trim()) {
      toast.error('Add a note explaining the rejection.');
      return;
    }
    setSaving(true);
    try {
      await api.patch(`${endpoint}/${requestId}`, { status, reviewNote: note });
      toast.success(`Correction ${status}.`);
      onReviewed();
      await load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not review the request.');
      if (err.response?.status === 409) await load();
    } finally {
      setSaving(false);
    }
  };

  if (error) return <p role="alert" className="card text-red-700">{error} <button className="underline" onClick={() => load()}>Try again</button></p>;
  if (!detail) return <p role="status" className="card text-ink/60">Loading request…</p>;

  const { request, attendance, credits, registered } = detail;
  const { event, student } = request;
  const net = credits.reduce((totals, credit) => ({ hours: totals.hours + credit.hours, points: totals.points + credit.points }), { hours: 0, points: 0 });

  return (
    <article className="card min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="break-words text-lg text-primary-900">{event?.title || 'Unavailable event'}</h2>
          <p className="text-sm text-ink/70">{student?.name || 'Unavailable student'}{student?.rollNo && ` · ${student.rollNo}`}</p>
        </div>
        <AttendanceCorrectionStatus status={request.status} />
      </div>

      <section className="rounded-xl bg-primary-50 p-3">
        <h3 className="font-body text-sm font-semibold">{correctionIssueLabel(request.issue)}</h3>
        <p className="mt-1 text-xs text-ink/60">Requested {formatTime(request.createdAt)}</p>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm">{request.explanation}</p>
      </section>

      <dl className="grid gap-4 border-b border-primary-100 pb-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="font-semibold">Event</dt>
          {event ? (
            <dd className="mt-1 space-y-1 text-ink/70">
              <p>{formatTime(event.startTime)}</p>
              {event.location && <p className="break-words">{event.location}</p>}
              <p>{event.hoursWorth} hrs · {event.pointsWorth} pts</p>
            </dd>
          ) : <dd className="mt-1 text-ink/70">Event record unavailable</dd>}
        </div>
        <div>
          <dt className="font-semibold">Attendance</dt>
          <dd className="mt-1 space-y-1 text-ink/70">
            {event && student && <p>{registered ? 'Registered for this event' : 'No registration on file'}</p>}
            {attendance ? (
              <>
                <p>{attendance.method === 'manual' ? 'Manual check-in' : 'QR check-in'}{attendance.checkedInAt && ` · ${formatTime(attendance.checkedInAt)}`}</p>
                {attendance.markedBy && <p>Marked by {attendance.markedBy.name}</p>}
                {attendance.distanceFromVenueMeters != null && <p>{attendance.distanceFromVenueMeters} m from venue</p>}
              </>
            ) : <p>No check-in on file</p>}
          </dd>
        </div>
      </dl>

      <section>
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <h3 className="font-body font-semibold">Event credit history</h3>
          <span className="text-primary-700">{net.hours} hrs · {net.points} pts recorded</span>
        </div>
        {credits.length ? (
          <ul className="mt-2 divide-y divide-primary-50 text-sm text-ink/70">
            {credits.map((credit) => (
              <li key={credit._id} className="py-2">
                <p>{credit.source === 'reversal' ? 'Reversal' : 'Credit'} · {credit.hours} hrs · {credit.points} pts</p>
                <p className="break-words text-xs">{formatTime(credit.createdAt)}{credit.note && ` · ${credit.note}`}</p>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-ink/60">No event credit entries.</p>}
      </section>

      {request.status === 'pending' ? (
        <div className="space-y-3 border-t border-primary-100 pt-4">
          {student?.isActive === false && <p className="text-sm text-amber-700">This student account is inactive.</p>}
          <label className="block text-sm font-medium">
            Note to student <span className="font-normal text-ink/60">(required to reject)</span>
            <textarea className="input mt-1" rows={3} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary" onClick={() => review('approved')} disabled={saving || !event || !student?.isActive}>Approve correction</button>
            <button type="button" className="btn-secondary text-red-700" onClick={() => review('rejected')} disabled={saving}>Reject request</button>
            {saving && <span role="status" className="text-sm text-ink/60">Saving decision…</span>}
          </div>
        </div>
      ) : (
        <section className="space-y-1 border-t border-primary-100 pt-4 text-sm">
          {request.resolution && <p className="text-primary-700">{correctionResolution(request.resolution)}</p>}
          {request.reviewedAt && <p className="text-ink/60">Reviewed {formatTime(request.reviewedAt)}{request.reviewedBy && ` by ${request.reviewedBy.name}`}</p>}
          {request.reviewNote && <p className="whitespace-pre-wrap break-words">Admin note: {request.reviewNote}</p>}
        </section>
      )}
    </article>
  );
}

export default function AdminAttendanceCorrections() {
  usePageTitle('Attendance corrections');
  const [status, setStatus] = useState('pending');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(null);
  const [queue, setQueue] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setQueue(null);
    setError('');
    api.get(endpoint, { params: { status, page }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (page > 1 && page > data.pages) setPage(Math.max(1, data.pages));
        else setQueue(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.response?.data?.message || 'Could not load the correction queue.');
      });
    return () => controller.abort();
  }, [status, page, refresh]);

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
      <section className={`card min-w-0 ${selectedId ? 'hidden lg:block' : ''}`}>
        <h2 className="mb-3 text-lg text-primary-900">Correction requests</h2>
        <div className="mb-3 flex flex-wrap gap-2" aria-label="Filter requests">
          {filters.map(([value, label]) => (
            <button
              key={value} type="button" aria-pressed={status === value}
              className={`${status === value ? 'btn-primary' : 'btn-secondary'} text-sm`}
              onClick={() => { setStatus(value); setPage(1); setSelectedId(null); }}
            >
              {label}
            </button>
          ))}
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error} <button className="underline" onClick={() => setRefresh((value) => value + 1)}>Try again</button></p>}
        {!error && !queue && <p role="status" className="text-sm text-ink/60">Loading requests…</p>}
        {queue?.requests.length === 0 && <p className="text-sm text-ink/60">No {status} requests.</p>}
        {queue && (
          <ul className="space-y-2">
            {queue.requests.map((request) => (
              <li key={request._id}>
                <button
                  type="button" aria-pressed={selectedId === request._id}
                  onClick={() => setSelectedId(request._id)}
                  className={`w-full rounded-xl border border-primary-100 p-3 text-left hover:bg-primary-50 ${selectedId === request._id ? 'bg-primary-50' : ''}`}
                >
                  <span className="block break-words font-medium">{request.student?.name || 'Unavailable student'}</span>
                  <span className="block break-words text-sm text-ink/70">{request.event?.title || 'Unavailable event'}</span>
                  <span className="block text-xs text-ink/60">{correctionIssueLabel(request.issue)} · {format(new Date(request.createdAt), 'MMM d, yyyy')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {queue?.pages > 1 && (
          <div className="mt-4 flex items-center justify-between gap-2 text-xs">
            <button type="button" className="btn-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page} of {queue.pages}</span>
            <button type="button" className="btn-secondary" disabled={page === queue.pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </section>
      {selectedId && (
        <div className="min-w-0">
          <button type="button" className="btn-secondary mb-3 lg:hidden" onClick={() => setSelectedId(null)}>
            Back to requests
          </button>
          <RequestDetail key={selectedId} requestId={selectedId} onReviewed={() => setRefresh((value) => value + 1)} />
        </div>
      )}
    </div>
  );
}
