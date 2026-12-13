import { Link } from 'react-router-dom';

import { useAuth } from '../app/AuthContext';

const FEATURES = [
  {
    title: 'Tamper-evident audit log',
    text: 'Every shipment event is appended to a per-shipment SHA-256 hash chain. Editing, reordering, or deleting history breaks the chain and is reported at the exact sequence number.',
  },
  {
    title: 'Automatic reconciliation',
    text: 'When the warehouse records a receipt, missing and damaged quantities are computed against the PO and a dispute opens automatically, with the financial exposure snapshotted.',
  },
  {
    title: 'Public chain verification',
    text: 'Anyone holding a shipment verification token can confirm the delivery record without an account — no pricing, suppliers, or evidence are exposed.',
  },
];

export default function Home() {
  const { user, loading } = useAuth();

  return (
    <div className="page">
      <div className="container">
        <section className="hero">
          <p className="eyebrow">Shipment integrity, provable</p>
          <h1>Know that your delivery record was not rewritten.</h1>
          <p className="hero-lead">
            ProofChain chains every purchase order, receipt, discrepancy, and dispute event
            into a SHA-256 hash chain. Reconciliation happens automatically, and anyone with a
            verification token can prove the record is intact.
          </p>

          <div className="cta-row">
            {!loading && user ? (
              <Link to="/dashboard" className="btn btn-primary">
                Open shipments
              </Link>
            ) : (
              !loading && (
                <Link to="/login" className="btn btn-primary">
                  Sign in
                </Link>
              )
            )}
            <Link to="/verify" className="btn btn-secondary">
              Verify a proof
            </Link>
          </div>
        </section>

        <section className="section">
          <h2 className="section-heading">How it works</h2>
          <div className="grid-3">
            {FEATURES.map((feature, index) => (
              <div className="card" key={feature.title}>
                <span className="step-number" aria-hidden="true">
                  {index + 1}
                </span>
                <h3 className="card-title">{feature.title}</h3>
                <p className="card-text">{feature.text}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="section">
          <div className="card">
            <h2 className="card-title">Built for procurement, warehouse, and suppliers</h2>
            <p className="card-text">
              Procurement raises purchase orders, suppliers see their own shipments, the
              warehouse reconciles what actually arrived, and every role reads the same
              verifiable timeline. Administrators can act across all four roles.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
