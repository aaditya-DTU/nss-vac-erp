import React, { useEffect, useState } from "react";
import { format } from "date-fns";
import { Download, ExternalLink, FileText, Search } from "lucide-react";
import api from "../../api/axios";
import LedgerSummaryModal from "../../components/ledger/LedgerSummaryModal";
import TaskSubmissionsDownload from "./TaskSubmissionsDownload";

const statusBadgeClass = {
  approved: "bg-green-100 text-green-700",
  pending: "bg-amber-100 text-amber-700",
  rejected: "bg-red-100 text-red-700",
  resubmit_requested: "bg-orange-100 text-orange-700",
};

function SubmissionFilePreview({ submissionId, filename }) {
  const [file, setFile] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl;

    api.get(`/submissions/${submissionId}/proof`, {
      responseType: "blob",
      signal: controller.signal,
    }).then(({ data }) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(data);
      setFile({ url: objectUrl, type: data.type });
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [submissionId]);

  const isPdf = file?.type === "application/pdf";
  const isImage = /^image\/(jpeg|png|webp)$/.test(file?.type || "");

  return (
    <div className="mt-3 space-y-2 rounded-xl border border-primary-100 bg-primary-50 p-3">
      {failed ? (
        <p role="alert" className="text-sm text-red-700">Could not load this file.</p>
      ) : !file ? (
        <p role="status" className="text-sm text-ink/60">Loading file…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!isPdf && !isImage && (
              <p className="text-sm text-ink/60">Download this file to open it on your device.</p>
            )}
            <a href={file.url} download={filename} className="btn-secondary inline-flex items-center gap-1.5 !px-3 !py-1 text-xs">
              <Download size={14} aria-hidden="true" /> Download file
            </a>
          </div>
          {isPdf && (
            <iframe src={file.url} title={filename} className="h-[50vh] w-full rounded-lg bg-white" />
          )}
          {isImage && (
            <img src={file.url} alt={filename} className="mx-auto max-h-[50vh] rounded-lg object-contain" />
          )}
        </>
      )}
    </div>
  );
}

export default function PastTaskSummary({ task, onClose }) {
  const taskId = task._id;
  const [submissions, setSubmissions] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [previewId, setPreviewId] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    api.get(`/tasks/${taskId}/submissions`, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setSubmissions(data.submissions);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setLoadError(err.response?.data?.message || "Failed to load submissions.");
        }
      });
    return () => controller.abort();
  }, [taskId]);

  const searchTerms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (submissions || []).filter((submission) => {
    const searchable = [submission.student?.name, submission.student?.rollNo, submission.proofFilename]
      .join(" ").toLowerCase();
    return searchTerms.every((term) => searchable.includes(term));
  }).map((submission) => {
    const { _id, student, status, remarks, proofUrl, proofFilename, proofLink } = submission;
    const filename = proofFilename || "Uploaded file";
    const expanded = previewId === _id;
    const externalLink = /^https?:\/\//i.test(proofLink?.trim() || "") ? proofLink.trim() : null;

    return {
      id: _id,
      primary: `${student?.name || "Unknown"} · ${student?.rollNo || "—"}`,
      secondary: remarks,
      badge: status.replace("_", " "),
      badgeClass: statusBadgeClass[status],
      details: (
        <div className="mt-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            {proofUrl && (
              <>
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-ink/70" title={filename}>
                  <FileText size={14} className="shrink-0 text-primary-600" aria-hidden="true" />
                  <span className="truncate">{filename}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setPreviewId(expanded ? null : _id)}
                  aria-expanded={expanded}
                  className="btn-secondary !px-3 !py-1 text-xs"
                >
                  {expanded ? "Hide preview" : "Preview file"}
                </button>
              </>
            )}
            {externalLink && (
              <a href={externalLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-primary-700 hover:underline">
                <ExternalLink size={14} aria-hidden="true" /> Open submitted link
              </a>
            )}
            {!proofUrl && !externalLink && <span className="text-ink/50">No file uploaded</span>}
          </div>
          {expanded && <SubmissionFilePreview submissionId={_id} filename={filename} />}
        </div>
      ),
    };
  });

  return (
    <LedgerSummaryModal
      open
      onClose={onClose}
      title={`${task.title} — summary`}
      subtitle={`Deadline ${format(new Date(task.deadline), "MMM d, yyyy")}`}
      extraActions={<TaskSubmissionsDownload taskId={taskId} />}
      stats={[
        { label: "Assigned", value: task.stats.assignedCount },
        { label: "Submitted", value: task.stats.submittedCount },
        { label: "Approved", value: task.stats.approvedCount },
      ]}
      loading={!submissions && !loadError}
      rows={rows}
      emptyText={loadError || (searchTerms.length ? "No submissions match your search." : "No students submitted this task.")}
      listHeader={submissions?.length > 0 && (
        <div className="relative mb-4">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-primary-600" aria-hidden="true" />
          <input
            type="search"
            className="input !pl-9 text-sm"
            aria-label="Search submissions by name, roll number, or filename"
            placeholder="Search by name, roll number, or filename"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPreviewId(null);
            }}
          />
        </div>
      )}
    />
  );
}
