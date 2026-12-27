import React from 'react';

const statuses = {
  pending: ['Pending review', 'bg-amber-100 text-amber-700'],
  approved: ['Approved', 'bg-green-100 text-green-700'],
  rejected: ['Rejected', 'bg-red-100 text-red-700'],
};

export const correctionIssueLabel = (issue) => issue === 'missed_checkin' ? 'Missed check-in' : 'Missing event credit';

export function correctionResolution({ attendanceAdded, creditAdded, hoursAwarded, pointsAwarded }) {
  const results = [];
  if (attendanceAdded) results.push('Attendance recorded');
  if (creditAdded) results.push(`${hoursAwarded} hrs and ${pointsAwarded} pts awarded`);
  return results.join(' · ') || 'Attendance and credit were already recorded.';
}

export default function AttendanceCorrectionStatus({ status }) {
  const [label, color] = statuses[status];
  return <span className={`badge ${color}`}>{label}</span>;
}
