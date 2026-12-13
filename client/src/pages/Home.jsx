import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BadgeCheck,
  ClipboardList,
  Link2,
  PackageCheck,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';

import { useAuth } from '../app/AuthContext';

const CHAIN_SAMPLE = [
  {
    label: 'PO Created',
    meta: 'Procurement · seq #1',
    icon: ClipboardList,
    prev: 'GENESIS',
    hash: 'f59740dc…',
  },
  {
    label: 'Receipt Recorded',
    meta: 'Warehouse · seq #2',
    icon: PackageCheck,
    prev: 'f59740dc…',
    hash: '2b338c32…',
  },
  {
    label: 'Dispute Opened',
    meta: 'System · seq #3',
    icon: TriangleAlert,
    prev: '2b338c32…',
    hash: '4f241d88…',
  },
];

const FEATURES = [
  {
    icon: ScrollText,
    title: 'Tamper-evident audit log',
    text: 'Every shipment event is appended to a per-shipment SHA-256 hash chain. Editing, reordering, or deleting history breaks the chain and is reported at the exact sequence number.',
  },
  {
    icon: PackageCheck,
    title: 'Automatic reconciliation',
    text: 'When the warehouse records a receipt, missing and damaged quantities are computed against the PO and a dispute opens automatically, with the financial exposure snapshotted.',
  },
  {
    icon: BadgeCheck,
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
            into a SHA-256 hash chain, then signs the chain head with HMAC-SHA256. Anyone with
            a verification token can prove the record is intact.
          </p>

          <div className="cta-row">
            <Link
              to={!loading && user ? '/dashboard' : '/login'}
              className="btn btn-primary"
            >
              Try the demo
              <ArrowRight aria-hidden="true" />
            </Link>
            <Link to="/verify" className="btn btn-secondary">
              <BadgeCheck aria-hidden="true" />
              Verify a proof
            </Link>
          </div>

          <div className="chain-diagram-wrap">
            <div className="chain-diagram-head">
              <p className="chain-diagram-title">
                <ShieldCheck aria-hidden="true" /> One delivery, three chained events
              </p>
              <p className="chain-diagram-sub">
                Each hash covers the previous one, so the timeline cannot be quietly edited.
              </p>
            </div>

            <div className="chain-diagram">
              {CHAIN_SAMPLE.map((node, index) => {
                const Icon = node.icon;

                return (
                  <Fragment key={node.label}>
                    {index > 0 && (
                      <div className="chain-link" aria-hidden="true">
                        <Link2 />
                      </div>
                    )}
                    <div className="chain-node">
                      <div className="chain-node-body">
                        <p className="chain-node-meta">{node.meta}</p>
                        <p className="chain-node-head">
                          <Icon aria-hidden="true" />
                          {node.label}
                        </p>
                      </div>
                      <p className="chain-node-hash">
                        <span className="chain-node-hash-row">
                          <span className="chain-node-hash-label">prev</span>
                          <em>{node.prev}</em>
                        </span>
                        <span className="chain-node-hash-row">
                          <span className="chain-node-hash-label">hash</span>
                          <em>{node.hash}</em>
                        </span>
                      </p>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          </div>
        </section>

        <section className="section">
          <h2 className="section-heading">How it works</h2>
          <div className="grid-3">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;

              return (
                <div className="card" key={feature.title}>
                  <span className="step-number" aria-hidden="true">
                    <Icon />
                  </span>
                  <h3 className="card-title">{feature.title}</h3>
                  <p className="card-text">{feature.text}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="section">
          <div className="card">
            <h2 className="card-title">Built for procurement, warehouse, and suppliers</h2>
            <p className="card-text">
              Procurement raises purchase orders, suppliers see their own shipments and declare
              dispatch quantities, the warehouse reconciles what actually arrived, and every
              role reads the same verifiable timeline. Administrators can act across all four
              roles.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
