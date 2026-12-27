const archiver = require('archiver');
const { once } = require('node:events');
const https = require('node:https');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const MAX_PROOF_BYTES = 10 * 1024 * 1024;

function safeSegment(value, fallback, maxLength) {
  return String(value || '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-')
    .slice(0, maxLength)
    .replace(/[\uD800-\uDFFF]/gu, '')
    .trim()
    .replace(/^[.]+|[.]+$/g, '') || fallback;
}

function archiveFilename(title) {
  return `${safeSegment(title, 'task', 80)}-submissions.zip`;
}

function proofEntryName(submission) {
  const original = path.win32.basename(submission.proofFilename || new URL(submission.proofUrl).pathname);
  const extension = path.extname(original);
  const stem = safeSegment(path.basename(original, extension), 'proof', 80);
  const student = safeSegment(submission.student?.rollNo || submission.student?.name, 'student', 40);
  return `files/${student}-${submission._id}-${stem}${/^\.[a-z0-9]{1,12}$/i.test(extension) ? extension : ''}`;
}

async function readUploadedProof(value, signal) {
  const url = new URL(value);
  if (url.origin !== 'https://res.cloudinary.com' || url.username || url.password) {
    throw new Error('Unexpected proof storage URL.');
  }

  const response = await new Promise((resolve, reject) => {
    const request = https.get(url, { signal, timeout: 15000 }, resolve);
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('Proof download timed out.')));
  });
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error('Proof storage returned an error.');
  }

  // Read one upload at a time so a failed transfer cannot leave a partial ZIP entry.
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_PROOF_BYTES) throw new Error('Proof exceeds the upload size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function csvRow(values) {
  return values.map((value) => {
    const cell = String(value ?? '');
    // Spreadsheet apps can execute formulas in student-supplied CSV cells.
    const text = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(cell) ? `'${cell}` : cell;
    return `"${text.replace(/"/g, '""')}"`;
  }).join(',');
}

async function writeEntries(zip, submissions, signal) {
  const rows = [csvRow([
    'Student name', 'Roll number', 'Review status', 'Submitted at (UTC)', 'Uploaded filename',
    'File in ZIP', 'File status', 'Submitted link', 'Remarks',
  ])];

  for (const submission of submissions) {
    signal.throwIfAborted();
    let entryName = '';
    let fileStatus = 'No upload';
    if (submission.proofUrl) {
      let file;
      try {
        file = await readUploadedProof(submission.proofUrl, signal);
      } catch {
        signal.throwIfAborted();
        fileStatus = 'Could not download upload';
      }
      if (file) {
        entryName = proofEntryName(submission);
        const entryWritten = once(zip, 'entry', { signal });
        zip.append(file, { name: entryName, store: true });
        await entryWritten;
        fileStatus = 'Included';
      }
    }
    rows.push(csvRow([
      submission.student?.name, submission.student?.rollNo, submission.status,
      submission.submittedAt?.toISOString(), submission.proofFilename, entryName, fileStatus,
      submission.proofLink, submission.remarks,
    ]));
  }

  zip.append(`\uFEFF${rows.join('\r\n')}\r\n`, { name: 'submissions.csv' });
  await zip.finalize();
}

async function streamTaskSubmissionsZip(destination, submissions) {
  const controller = new AbortController();
  const zip = archiver('zip');
  try {
    await Promise.all([
      pipeline(zip, destination, { signal: controller.signal }),
      writeEntries(zip, submissions, controller.signal),
    ]);
  } finally {
    controller.abort();
  }
}

module.exports = { archiveFilename, streamTaskSubmissionsZip };
