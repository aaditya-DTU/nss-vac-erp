import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import AttendanceCorrectionStatus, { correctionIssueLabel, correctionResolution } from '../../components/AttendanceCorrectionStatus';
import { usePageTitle } from '../../context/PageTitleContext';
import { useSocket } from '../../context/SocketContext';

const endpoint = '/attendance-corrections';

export default function AttendanceCorrections() {
  usePageTitle('Attendance corrections');
  const socket = useSocket();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [explanation, setExplanation] = useState('');
  const [sending, setSending] = useState(false);

  const load = async (signal) => {
    setError('');
    try {
      const [events, mine] = await Promise.all([api.get(`${endpoint}/events`, { signal }), api.get(`${endpoint}/mine`, { signal })]);
      if (!signal?.aborted) setData({ events: events.data.events, requests: mine.data.requests });
    } catch (err) {
      if (!signal?.aborted) setError(err.response?.data?.message || 'Could not load attendance corrections.');
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    const refresh = (notification) => {
      if (notification.link === endpoint) load(controller.signal);
    };
    socket?.on('notification:new', refresh);
    return () => {
      controller.abort();
      socket?.off('notification:new', refresh);
    };
  }, [socket]);

  if (error) return <p role="alert" className="text-red-700">{error} <button className="underline" onClick={() => load()}>Try again</button></p>;
  if (!data) return <p role="status" className="text-ink/60">Loading attendance corrections…</p>;

  const { events, requests } = data;
  const event = events.find((item) => item._id === searchParams.get('event'));
  const issue = event?.checkedIn ? 'missing_credit' : 'missed_checkin';
  const hasPending = event && requests.some((request) => request.event?._id === event._id && request.status === 'pending');

  const submit = async (submitEvent) => {
    submitEvent.preventDefault();
    if (!event || !explanation.trim() || sending || hasPending) return;
    setSending(true);
    try {
      const { data: result } = await api.post(endpoint, { eventId: event._id, issue, explanation });
      setData((previous) => ({ ...previous, requests: [result.request, ...previous.requests] }));
      setExplanation('');
      toast.success('Correction request sent for review.');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not send your request.');
      if (err.response?.status === 409) await load();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <section className="card">
        <h2 className="mb-4 text-lg text-primary-900">Request a correction</h2>
        {events.length ? (
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-sm font-medium">
              Event
              <select
                required
                className="input mt-1"
                value={event?._id || ''}
                disabled={sending}
                onChange={(change) => setSearchParams(change.target.value ? { event: change.target.value } : {}, { replace: true })}
              >
                <option value="">Choose a completed event</option>
                {events.map((item) => (
                  <option key={item._id} value={item._id}>{item.title} · {format(new Date(item.startTime), 'MMM d, yyyy')}</option>
                ))}
              </select>
            </label>
            {event && <p className="text-sm text-ink/70">{correctionIssueLabel(issue)} · Event worth {event.hoursWorth} hrs and {event.pointsWorth} pts</p>}
            {hasPending ? <p role="status" className="text-sm text-amber-700">You already have a pending request for this event.</p> : (
              <>
                <label className="block text-sm font-medium">
                  What happened?
                  <textarea required maxLength={1000} rows={4} className="input mt-1" value={explanation} onChange={(change) => setExplanation(change.target.value)} />
                </label>
                <button className="btn-primary" disabled={sending || !event || !explanation.trim()}>
                  {sending ? 'Sending…' : 'Send request'}
                </button>
              </>
            )}
          </form>
        ) : <p className="text-sm text-ink/60">No completed events are available yet.</p>}
      </section>

      <section className="card">
        <h2 className="mb-3 text-lg text-primary-900">My requests</h2>
        {requests.length ? (
          <ul className="divide-y divide-primary-100">
            {requests.map((request) => (
              <li key={request._id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="break-words font-medium">{request.event?.title || 'Unavailable event'}</p>
                    <p className="text-xs text-ink/60">{correctionIssueLabel(request.issue)} · Requested {format(new Date(request.createdAt), 'MMM d, yyyy')}</p>
                  </div>
                  <AttendanceCorrectionStatus status={request.status} />
                </div>
                <p className="whitespace-pre-wrap break-words text-sm">{request.explanation}</p>
                {request.resolution && <p className="text-sm text-primary-700">{correctionResolution(request.resolution)}</p>}
                {request.reviewNote && <p className="whitespace-pre-wrap break-words text-sm text-ink/70">Admin note: {request.reviewNote}</p>}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-ink/60">You haven’t submitted an attendance correction yet.</p>}
      </section>
    </div>
  );
}
