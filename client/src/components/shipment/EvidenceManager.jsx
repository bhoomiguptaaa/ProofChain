import { useRef, useState } from 'react';

import { getEvidenceDownloadUrl, uploadEvidence } from '../../api/evidence';
import { formatBytes, formatDateTime, truncateHash } from './helpers';

/** JPEG/PNG/WebP/PDF, matching the server's sniffed allow-list. */
const ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf';

/**
 * Evidence list and uploader. Uploading appends an `EVIDENCE_UPLOADED` event to
 * the chain, so the parent refreshes the timeline as well as this list.
 */
export default function EvidenceManager({ shipmentId, evidence, onUploaded }) {
  const fileInput = useRef(null);
  const [file, setFile] = useState(null);
  const [caption, setCaption] = useState('');
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [uploading, setUploading] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    if (!file) {
      setError({ message: 'Choose a file to upload.' });
      return;
    }

    setUploading(true);

    try {
      const uploaded = await uploadEvidence(shipmentId, file, caption.trim());
      setSuccess(`Uploaded ${uploaded.originalName}.`);
      setFile(null);
      setCaption('');

      if (fileInput.current) {
        fileInput.current.value = '';
      }

      onUploaded();
    } catch (failure) {
      setError(failure);
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="card evidence-card">
      <div className="section-heading-row">
        <div>
          <h2 className="card-title">Evidence</h2>
          <p className="card-text">
            Files are hashed with SHA-256 and the digest is committed to the audit chain, so
            a replaced file no longer matches the record.
          </p>
        </div>
      </div>

      {success && (
        <div className="alert alert-success" role="status">
          {success}
        </div>
      )}

      {evidence.length === 0 ? (
        <p className="text-muted evidence-empty">No evidence has been attached yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Type</th>
                <th scope="col">Size</th>
                <th scope="col">SHA-256</th>
                <th scope="col">Uploaded</th>
                <th scope="col">
                  <span className="visually-hidden">Download</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {evidence.map((item) => (
                <tr key={item._id}>
                  <td>
                    <span className="evidence-name">{item.originalName}</span>
                    {item.caption && (
                      <span className="evidence-caption">{item.caption}</span>
                    )}
                  </td>
                  <td className="mono evidence-mime">{item.mimeType}</td>
                  <td className="num">{formatBytes(item.sizeBytes)}</td>
                  <td className="mono" title={item.sha256}>
                    {truncateHash(item.sha256)}
                  </td>
                  <td className="evidence-date">{formatDateTime(item.createdAt)}</td>
                  <td>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={getEvidenceDownloadUrl(item._id)}
                    >
                      Download
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form className="form evidence-form" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="alert alert-error" role="alert">
            {error.message || 'Could not upload this file.'}
          </div>
        )}

        <div className="form-grid two-col">
          <div className="field">
            <label className="field-label" htmlFor="evidence-file">
              File
            </label>
            <input
              ref={fileInput}
              id="evidence-file"
              className="field-input"
              type="file"
              accept={ACCEPT}
              onChange={(event) => {
                setFile(event.target.files && event.target.files[0]);
                setSuccess(null);
                setError(null);
              }}
            />
            <p className="field-hint">JPG, PNG, WebP or PDF, up to 5 MB.</p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="evidence-caption">
              Caption (optional)
            </label>
            <input
              id="evidence-caption"
              className="field-input"
              type="text"
              maxLength="300"
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
              placeholder="e.g. Photo of crushed pallet on arrival"
            />
          </div>
        </div>

        <div className="form-actions">
          <button
            type="submit"
            className="btn btn-primary"
            disabled={uploading || !file}
            aria-busy={uploading}
          >
            {uploading ? 'Uploading…' : 'Upload evidence'}
          </button>
        </div>
      </form>
    </section>
  );
}
