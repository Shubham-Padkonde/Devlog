import { useState } from 'react';
import { Download } from 'lucide-react';
import { Modal } from './Kit';
import { useDraftSave } from '../hooks/useDraft';
import { api, message, refresh } from '../utils/api';
import { saveFile } from '../utils/transfer';

export default function ProjectExport({ project, close }) {
  const [busy, run] = useDraftSave(close);
  const [error, report] = useState('');
  const [warning, warn] = useState(null);
  function download(format) {
    report('');
    const digest = format === 'csv' && warning?.digest;
    warn(null);
    run(
      async () => {
        try {
          return await api.get('/projects/' + project._id + '/export', {
            params: { format }, responseType: 'blob', timeout: 60000,
            headers: digest ? { 'X-DevLog-Accept-CSV': digest } : {},
          });
        } catch (err) {
          if (err.response?.data instanceof Blob && err.response.headers['content-type']?.includes('application/json')) {
            err.response.data = JSON.parse(await err.response.data.text());
          }
          throw err;
        }
      },
      ({ data }) => saveFile(data, 'devlog-' + project._id + '.' + format),
      (err) => {
        const reply = err.response;
        if ([403, 404].includes(reply?.status)) {
          report('Only a current project owner can export this project.');
          refresh();
        } else if (reply?.status === 422 && format === 'csv' && reply.data?.digest) {
          warn(reply.data);
        } else if (reply?.status === 413) {
          report((reply.data?.message || 'This export is too large.') + ' No file was downloaded.');
        } else if (reply?.status === 409) {
          report('A project record needs repair before export. No file was downloaded.');
        } else report(message(err));
      }
    );
  }
  return (
    <Modal label="Export project" close={close} busy={busy}>
      <p className="project-warning">Download a copy of <strong>{project.name}</strong>. Keep this file private.
        It can include descriptions, comments, historical names and Jira account IDs.</p>
      <p><strong>JSON</strong> preserves structured issue data, workflow and relationships.</p>
      <p><strong>CSV</strong> uses Jira keys when consistent, otherwise DevLog keys.
        Original Jira keys are kept separately. Labels and comments can span repeated columns.
        Comments include author and date in JSON.</p>
      <small>Downloads support up to 64 MiB and 128 CSV columns. CSV re-import allows 8 MiB,
        10,000 rows, 100 comments per issue and 20,000 comments per file.
        Neither format restores accounts, permissions or complete activity history.</small>
      {warning && <p role="alert">{warning.message} Choose JSON to preserve the data,
        or download this CSV for inspection.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions export-actions">
        {['json', 'csv'].map((format) => (
          <button className="btn" key={format} disabled={busy} onClick={() => download(format)}>
            <Download size={15} /> {format === 'csv' && warning ? 'Download CSV anyway' : 'Download ' + format.toUpperCase()}
          </button>
        ))}
      </div>
      {busy && <p role="status">Preparing download…</p>}
    </Modal>
  );
}
