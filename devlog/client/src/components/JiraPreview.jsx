import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Download, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { useDraftSave } from '../hooks/useDraft';
import { useWorkspace } from '../hooks/data';
import { message, refresh } from '../utils/api';
import { upload } from '../utils/transfer';
import JiraMapping from './JiraMapping';
import ImportReport, { BoardPreview, Totals } from './ImportReport';

const stages = ['Preview', 'Map', 'Validate', 'Confirm', 'Reconcile'];
const headings = ['Choose a Jira export', 'Map fields and values', 'Validate the preview', 'Confirm this import'];

function FileGuide() {
  return (
    <details className="transfer-guide">
      <summary>Supported fields and file limits</summary>
      <p>Export one Jira project as a UTF-8 CSV, with or without a BOM. Include a unique issue key and summary.
        Supply the issue ID for durable matching. DevLog falls back to the key if the ID is absent.</p>
      <p>Map descriptions, types, statuses, priorities, labels, assignees, reporters, parents,
        dependencies, comments and dates. Keep repeated headings for labels and comments.</p>
      <p>Attachments, sprint history and unsupported custom fields are skipped.
        DevLog excludes rows marked restricted or with uncertain visibility. Remove confidential data before uploading.</p>
      <p>Maximum 8 MiB, 10,000 data rows, 128 columns, 16,384 characters per cell and 15 seconds of parsing.
        Titles can have 200 characters. Descriptions and comments can have 6,000 characters each.</p>
      <p>Up to 12 columns on the board, 40 labels of 30 characters, 100 comments and 100 links per issue.
        The file limit is 20,000 comments and 50,000 links. Mapping settings are limited to 256 KiB.</p>
      <p>Map up to 500 people and 100 distinct values each for statuses, issue types and priorities.
        Column headings and source names can have up to 160 characters each.</p>
    </details>
  );
}

function Origin({ file, choose, name, rename, site, change }) {
  return (
    <>
      <p>Upload one project. DevLog reads your CSV privately and never connects to Jira.</p>
      <div className="transfer-file">
        <FileSpreadsheet size={26} />
        <div>
          <strong id="csv-name" aria-live="polite">{file?.name || 'Jira CSV file'}</strong>
          <small>{file ? Math.ceil(file.size / 1024) + ' KiB' : 'UTF-8 · Up to 8 MiB and 10,000 rows'}</small>
          <label>{file ? 'Replace CSV' : 'Choose CSV'}
            <input aria-label="Jira CSV file" aria-describedby="csv-name" type="file" accept=".csv,text/csv"
              required={!file} onChange={(e) => choose(e.target.files[0] || null)} />
          </label>
        </div>
      </div>
      <div className="transfer-origin">
        <label>Source site<input maxLength={253} autoComplete="off" placeholder="example.atlassian.net"
          required value={site} onChange={(e) => change(e.target.value)} />
          <small>Hostname only. Reuse it to compare future exports.</small>
        </label>
        <label>New project name<input maxLength={90} placeholder="Checkout platform"
          required value={name} onChange={(e) => rename(e.target.value)} />
          <small>A new board starts private to you.</small>
        </label>
      </div>
      <div className="transfer-sample">
        <a className="transfer-link" href="/api/imports/sample" download="jira-sample.csv">
          <Download size={15} />Download sample CSV
        </a>
        <small>Fictional data · Use orbit.example.test for the source site.</small>
      </div>
      <FileGuide />
    </>
  );
}

function Confirm({ plan, name, site, file }) {
  return (
    <>
      <p>{plan.compareOnly
        ? 'This source already has a destination. Compare this file with it without changing existing work.'
        : 'DevLog will create a private project and publish it to your workspace only after processing succeeds.'}</p>
      <dl className="transfer-facts">
        <div><dt>Source</dt><dd>{site} · {plan.projectKey}</dd></div>
        <div><dt>CSV</dt><dd>{file.name}</dd></div>
        {!plan.compareOnly && <div><dt>Destination</dt><dd>{name}</dd></div>}
      </dl>
      <Totals totals={plan.totals} preview />
      <p>Only ready rows are eligible. Unresolved references may be omitted.
        No users will be created or invited. No content will be published externally.</p>
      <label className="transfer-consent">
        <input type="checkbox" required />
        I have permission to transfer these records and have excluded confidential and restricted content.
      </label>
    </>
  );
}

export default function JiraPreview({ finish, history }) {
  const { user } = useWorkspace();
  const [file, choose] = useState(null);
  const [name, rename] = useState('');
  const [site, change] = useState('');
  const [step, go] = useState(0);
  const [plan, show] = useState(null);
  const [options, update] = useState(null);
  const [error, report] = useState('');
  const [busy, save] = useDraftSave();
  const heading = useRef(null);
  useLayoutEffect(() => {
    heading.current.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step, plan]);
  const remapped = step === 1 && options.columns?.some((field, index) => plan.columns[index] !== field);

  function move(next) {
    report('');
    go(next);
    if (next === 0) {
      show(null);
      update(null);
    }
  }
  function cancel() {
    choose(null);
    rename('');
    change('');
    move(0);
  }
  function submit(event) {
    event.preventDefault();
    report('');
    if (step === 2) return plan.canConfirm && move(3);
    if (!file || !file.size || file.size > 8 * 1024 * 1024) return report('Choose a nonempty CSV up to 8 MiB.');
    const settings = step === 0 ? { name: name.trim(), site: site.trim().toLowerCase() } : options;
    if (!settings.name) return report('Give the destination a project name.');
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/.test(settings.site))
      return report('Use a hostname such as orbit.example.test, without a protocol or path.');
    if (step === 3) {
      save(() => upload('confirm', { ...settings, token: plan.token }, file), finish, (err) => {
        if (err.response?.status === 409) move(1);
        if (err.response?.status === 403) refresh();
        report(message(err));
      });
    } else {
      save(() => upload('preview', settings, file), (result) => {
        update(settings);
        show(result);
        move(step === 0 || remapped ? 1 : 2);
      }, (err) => {
        if (err.response?.status === 403) refresh();
        report(message(err));
      });
    }
  }

  const action = ['Preview CSV', remapped ? 'Recheck columns' : 'Validate mapping',
    'Review and confirm', plan?.compareOnly ? 'Compare import' : 'Start import'][step];
  return (
    <>
      <ol aria-label="Import steps" className="transfer-steps">
        {stages.map((label, index) => (
          <li key={label} aria-current={index === step ? 'step' : undefined}>
            <span>{index + 1}</span>{label}
          </li>
        ))}
      </ol>
      <form className="transfer-panel" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy} key={step}>
          <div className="transfer-heading">
            <h2 ref={heading} tabIndex={-1}>{plan?.compareOnly && step === 3 ? 'Confirm comparison' : headings[step]}</h2>
            {!!step && <button type="button" className="transfer-link" onClick={cancel}>Cancel preview</button>}
          </div>
          {step === 0 && <Origin {...{ file, choose, site, change, name, rename }} />}
          {step === 1 && (
            <JiraMapping plan={plan} options={options} update={update} user={user} />
          )}
          {step === 2 && (
            <>
              <p>{plan.projectKey} · {file.name} · {plan.rows.length} rows</p>
              <Totals totals={plan.totals} preview />
              <small>Unresolved rows can also be ready. Check their reasons before continuing.</small>
              {plan.compareOnly && <p className="transfer-callout">Existing source found. Confirming will compare rows without writing changes.</p>}
              {plan.addedBacklog && !plan.compareOnly && (
                <p>All imported statuses are completed. New work will start in the empty <strong>{plan.addedBacklog}</strong> column.</p>
              )}
              {plan.warning && <p className="transfer-callout" role="alert">{plan.warning}</p>}
              {!plan.canConfirm && !plan.warning && <p role="alert">Resolve the validation errors before confirming.</p>}
              <BoardPreview rows={plan.rows} workflow={plan.workflow} />
            </>
          )}
          {step === 3 && <Confirm plan={plan} file={file} name={options.name} site={options.site} />}
          {error && <p role="alert">{error}</p>}
          <div className="transfer-actions">
            {!!step && <button className="btn" type="button" onClick={() => move(step - 1)}>Back</button>}
            <small><ShieldCheck size={15} /> {step < 3 ? 'No project writes during preview' : 'Preview valid for 30 minutes'}</small>
            <button className="btn primary" type="submit" disabled={step === 2 && !plan.canConfirm}>
              {busy ? 'Working…' : action}<ArrowRight size={15} />
            </button>
          </div>
        </fieldset>
      </form>
      {step === 2 && <div className="transfer-panel"><ImportReport rows={plan.rows} workflow={plan.workflow} /></div>}
      {step === 0 && history}
    </>
  );
}
