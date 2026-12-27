import { useState } from 'react';
import { Download } from 'lucide-react';
import { Modal } from './Kit';
import { useDraftSave } from '../hooks/useDraft';
import { api, message, refresh } from '../utils/api';
import { saveFile } from '../utils/transfer';

export default function ProjectExport({ project, close }) {
  const [busy, run] = useDraftSave(close);
  const [error, report] = useState('');
  function download(format) {
    report('');
    run(
      () => api.get('/projects/' + project._id + '/export', {
        params: { format }, responseType: 'blob', timeout: 60000,
      }),
      ({ data }) => saveFile(data, 'devlog-' + project._id + '.' + format),
      (err) => {
        if ([403, 404].includes(err.response?.status)) {
          report('Only a current project owner can export this project.');
          refresh();
        } else if (err.response?.status === 413) {
          report(format === 'csv'
            ? 'CSV exceeds 64 MiB or 128 columns. Try JSON for issues with many comments or labels.'
            : 'JSON exceeds the 64 MiB download limit.');
        } else if (err.response?.status === 409) {
          report('A project record needs repair before export. No file was downloaded.');
        } else report(err.response ? 'Export could not finish. Please retry.' : message(err));
      }
    );
  }
  return (
    <Modal label="Export project" close={close} busy={busy}>
      <p className="project-warning">Download a copy of <strong>{project.name}</strong>. Keep this file private.
        It can include descriptions, comments and historical author names.</p>
      <p><strong>JSON</strong> preserves structured issue data, workflow and relationships.</p>
      <p><strong>CSV</strong> uses Jira keys when consistent, otherwise DevLog keys.
        Labels and comments can span repeated columns. Comments include author and date in JSON.
        CSV import limits still apply.</p>
      <small>Each file is limited to 64 MiB. CSV supports up to 128 columns.
        Neither format includes credentials or personal settings. An export cannot restore
        accounts, permissions or all application history.</small>
      {error && <p role="alert">{error}</p>}
      <div className="actions export-actions">
        {['json', 'csv'].map((format) => (
          <button className="btn" key={format} disabled={busy} onClick={() => download(format)}>
            <Download size={15} /> Download {format.toUpperCase()}
          </button>
        ))}
      </div>
      {busy && <p role="status">Preparing download…</p>}
    </Modal>
  );
}
