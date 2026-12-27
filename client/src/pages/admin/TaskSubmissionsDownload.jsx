import React from "react";
import { Download } from "lucide-react";
import api from "../../api/axios";

export default function TaskSubmissionsDownload({ taskId }) {
  return (
    <a
      href={`${api.defaults.baseURL}/tasks/${taskId}/submissions.zip`}
      download
      target="_blank"
      rel="noopener"
      className="btn-secondary inline-flex items-center gap-1.5 text-xs"
    >
      <Download size={14} aria-hidden="true" /> Download submissions ZIP
    </a>
  );
}
