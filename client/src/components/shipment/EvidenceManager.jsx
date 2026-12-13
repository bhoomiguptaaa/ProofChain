import { useEffect, useRef, useState } from 'react';
import { Download, FileText, UploadCloud } from 'lucide-react';

import { getEvidenceDownloadUrl, uploadEvidence } from '../../api/evidence';
import CopyButton from './CopyButton';
import { formatBytes, formatDateTime, truncateHash } from './helpers';

/** JPEG/PNG/WebP/PDF, matching the server's sniffed allow-list. */
const ACCEPT = '.jpg,.jpeg,.png,.webp,.pdf';

/** Only these can be shown inline; everything else gets an icon tile. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Evidence list and uploader. Uploading appends an `EVIDENCE_UPLOADED` event to
 * the chain, so the parent refreshes the timeline as well as this list.
 */
export default function EvidenceManager({ shipmentId, evidence, onUploaded }) {
  const fileInput = useRef(null);
  const [file, setFile] = useState(null);
  // Local object URL so an image can be checked before it is uploaded.
  const [previewUrl, setPreviewUrl] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [caption, setCaption] = useState('');
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [uploading, setUploading] = useState(false);

  // Object URLs leak until revoked, so every replacement frees the old one.
  useEffect(
    () => () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    },
    [previewUrl]
  );

  /** Selects a file from the picker or a drop, previewing images locally. */
  function selectFile(next) {
    setSuccess(null);
    setError(null);
    setFile(next || null);
    setPreviewUrl(next && IMAGE_TYPES.has(next.type) ? URL.createObjectURL(next) : null);
  }

  function handleDrop(event) {
    event.preventDefault();
    setDragActive(false);

    const dropped = event.dataTransfer && event.dataTransfer.files;

    if (dropped && dropped.length > 0) {
      selectFile(dropped[0]);
    }
  }

  function handleDragOver(event) {
    event.preventDefault();
    setDragActive(true);
  }

  function handleDragLeave(event) {
    event.preventDefault();

    if (event.currentTarget.contains(event.relatedTarget)) {
      return;
    }

    setDragActive(false);
  }

  function openPicker() {
    if (fileInput.current) {
      fileInput.current.click();
    }
  }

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
      setPreviewUrl(null);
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
        <ul className="evidence-grid">
          {evidence.map((item) => {
            const url = getEvidenceDownloadUrl(item._id);
            const isImage = IMAGE_TYPES.has(item.mimeType);

            return (
              <li className="evidence-item" key={item._id}>
                <a
                  className="evidence-thumb"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${item.originalName} in a new tab`}
                >
                  {isImage ? (
                    <img src={url} alt={item.originalName} loading="lazy" />
                  ) : (
                    <span className="evidence-thumb-file">
                      <FileText aria-hidden="true" />
                      <span>PDF</span>
                    </span>
                  )}
                </a>

                <div className="evidence-meta">
                  <span className="evidence-name">{item.originalName}</span>
                  {item.caption && <span className="evidence-caption">{item.caption}</span>}
                  <span className="evidence-sub">
                    {formatBytes(item.sizeBytes)} · {formatDateTime(item.createdAt)}
                  </span>

                  <div className="evidence-hash-row">
                    <code className="mono" title={item.sha256}>
                      {truncateHash(item.sha256)}
                    </code>
                    <CopyButton
                      value={item.sha256}
                      label={`SHA-256 of ${item.originalName}`}
                      className="btn btn-ghost btn-sm copy-btn"
                    />
                  </div>

                  <a className="btn btn-secondary btn-sm evidence-download" href={url} download>
                    <Download aria-hidden="true" />
                    Download
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <form className="form evidence-form" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="alert alert-error" role="alert">
            {error.message || 'Could not upload this file.'}
          </div>
        )}

        <div className="form-grid two-col">
          <div className="field">
            <span className="field-label" id="evidence-file-label">
              File
            </span>

            {/* The native input stays hidden but focusable order-wise: the
                zone forwards clicks and keyboard activation to it. */}
            <input
              ref={fileInput}
              id="evidence-file"
              className="visually-hidden"
              type="file"
              accept={ACCEPT}
              tabIndex="-1"
              aria-hidden="true"
              onChange={(event) => selectFile(event.target.files && event.target.files[0])}
            />

            <div
              className={`dropzone ${dragActive ? 'is-dragover' : ''} ${
                file ? 'has-file' : ''
              }`}
              role="button"
              tabIndex={0}
              aria-labelledby="evidence-file-label"
              onClick={openPicker}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  openPicker();
                }
              }}
              onDragOver={handleDragOver}
              onDragEnter={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              {previewUrl ? (
                <img className="dropzone-preview" src={previewUrl} alt={file.name} />
              ) : file ? (
                <FileText className="dropzone-icon" aria-hidden="true" />
              ) : (
                <UploadCloud className="dropzone-icon" aria-hidden="true" />
              )}

              <p className="dropzone-title">
                {file
                  ? file.name
                  : dragActive
                    ? 'Drop the file to attach it'
                    : 'Drag and drop a file, or click to browse'}
              </p>

              <p className="dropzone-hint">
                {file
                  ? `${formatBytes(file.size)} · click to choose a different file`
                  : 'JPG, PNG, WebP or PDF, up to 5 MB'}
              </p>
            </div>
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
