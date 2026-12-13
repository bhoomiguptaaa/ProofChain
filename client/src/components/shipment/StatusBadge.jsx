import { STATUS_BADGES, STATUS_LABELS } from './helpers';

/** Status pill shared by the header and any list of shipments. */
export default function StatusBadge({ status }) {
  return (
    <span className={`badge ${STATUS_BADGES[status] || 'badge-neutral'}`}>
      {STATUS_LABELS[status] || status}
    </span>
  );
}
